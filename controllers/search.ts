import crypto from "node:crypto";
import { Router, type Request } from "express";
import {
  Op,
  QueryTypes,
  type FindOptions,
  type InferAttributes,
} from "sequelize";
import { Subreddit, Post } from "../models/index";
import { sequelize } from "../utils/db";
import { redisClient } from "../utils/redis";
import { validate } from "../utils/middleware/middleware";
import {
  searchSuggestionsSchema,
  searchPostsSchema,
  searchSubredditsSchema,
  type SearchPostsQuery,
  type SearchSubredditsQuery,
  type SearchSuggestionsQuery,
} from "../validators/search.validator";
import { POSTS_ORDER_TYPE, SEARCH_TOP_K } from "../constants/post.constant";
import { SEARCH_SUBREDDITS_MAX_RESULTS } from "../constants/subreddit.constant";
import { generateEmbedding } from "../utils/embeddings";
import { getOnlineSubredditUserCount } from "../websockets/onlineCount";

const SEARCH_RESULTS_TTL_SECONDS = 60 * 10;
const QUERY_EMBEDDING_TTL_SECONDS = 60 * 60 * 24;
const MAX_MATCHING_SUBREDDITS = 50;

const subredditNameText = `"subreddit"."name"::text`;

const searchPostAttributes = [
  "id",
  "title",
  "imageUrl",
  "upVotes",
  "downVotes",
  "commentCount",
  "createdAt",
];
const searchPostInclude = [
  { model: Subreddit, attributes: ["name", "iconUrl"] },
];

const getQueryEmbedding = async (searchWord: string, hash: string) => {
  const key = `search:embedding:${hash}`;
  const cached = await redisClient.get(key);
  if (cached) return cached;

  const embedding = await generateEmbedding(searchWord, "query");
  const vector = `[${embedding.join(",")}]`;
  await redisClient.set(key, vector, { EX: QUERY_EMBEDDING_TTL_SECONDS });
  return vector;
};

const getTopSearchPostIds = async (searchWord: string): Promise<number[]> => {
  const hash = crypto.createHash("sha256").update(searchWord).digest("hex");
  const key = `search:top:${hash}`;
  const cached = await redisClient.get(key);
  if (cached) return JSON.parse(cached) as number[];

  const vector = await getQueryEmbedding(searchWord, hash);
  const rows = await sequelize.transaction(async (transaction) => {
    await sequelize.query(`SET LOCAL hnsw.ef_search = ${SEARCH_TOP_K}`, {
      transaction,
    });
    return sequelize.query<{ id: number }>(
      `SELECT id FROM posts
        WHERE safe = true
        ORDER BY embedding <=> CAST(:vector AS vector) ASC
        LIMIT :k;`,
      {
        replacements: { vector, k: SEARCH_TOP_K },
        type: QueryTypes.SELECT,
        transaction,
      },
    );
  });

  const ids = rows.map((row) => row.id);
  await redisClient.set(key, JSON.stringify(ids), {
    EX: SEARCH_RESULTS_TTL_SECONDS,
  });
  return ids;
};

const searchRouter = Router();

searchRouter.post(
  "/suggestions",
  validate(searchSuggestionsSchema),
  async (
    req: Request<Record<string, string>, unknown, SearchSuggestionsQuery>,
    res,
  ) => {
    const prefix = String(req.body.searchWord)
      .toLowerCase()
      .replace(/[\\%_]/g, "\\$&");
    const lowerSubredditName = sequelize.literal(`lower(${subredditNameText})`);
    const result = await Subreddit.findAll({
      where: sequelize.where(lowerSubredditName, { [Op.like]: `${prefix}%` }),
      attributes: ["id", "name"],
      order: [[lowerSubredditName, "ASC"]],
      limit: 10,
    });
    return res.send({ result });
  },
);

searchRouter.post(
  "/posts",
  validate(searchPostsSchema),
  async (
    req: Request<Record<string, string>, unknown, SearchPostsQuery>,
    res,
  ) => {
    const { searchQuery, offset, cursor, limit = 10, orderType } = req.body;

    if (orderType !== POSTS_ORDER_TYPE.TOP) {
      const escapedSearchQuery = sequelize.escape(String(searchQuery));
      const rows = await sequelize.transaction(async (transaction) => {
        await sequelize.query(
          "SET LOCAL pg_trgm.word_similarity_threshold = 0.4",
          { transaction },
        );

        const matchingSubreddits = await Subreddit.findAll({
          where: sequelize.literal(
            `${subredditNameText} %> ${escapedSearchQuery}`,
          ),
          attributes: ["id"],
          order: [
            [
              sequelize.literal(
                `${subredditNameText} <->> ${escapedSearchQuery}`,
              ),
              "ASC",
            ],
          ],
          limit: MAX_MATCHING_SUBREDDITS,
          transaction,
        });

        const textMatchOptions: FindOptions<InferAttributes<Post>> = {
          where: {
            safe: true,
            ...(cursor && {
              [Op.and]: [
                {
                  [Op.or]: [
                    { createdAt: { [Op.lt]: cursor.createdAt } },
                    { createdAt: cursor.createdAt, id: { [Op.lt]: cursor.id } },
                  ],
                },
              ],
            }),
            [Op.or]: [
              { title: { [Op.iLike]: `%${String(searchQuery)}%` } },
              sequelize.literal(`${escapedSearchQuery} <% "post"."title"`),
              sequelize.literal(`${escapedSearchQuery} <% "post"."text"`),
            ],
          },
          attributes: searchPostAttributes,
          limit: limit + 1,
          order: [
            ["createdAt", "DESC"],
            ["id", "DESC"],
          ],
          include: searchPostInclude,
          transaction,
        };
        const textMatches = await Post.findAll(textMatchOptions);

        const subredditIds = matchingSubreddits.map(
          (subreddit) => subreddit.id,
        );
        let subredditMatches: Post[] = [];
        if (subredditIds.length) {
          // LATERAL runs the inner query once per subreddit, so each one is an ordered
          // read of posts_subreddit_created_at_id_idx that stops after limit + 1 rows
          const subredditPostIds = await sequelize.query<{ id: number }>(
            `SELECT p.id
               FROM unnest(ARRAY[:subredditIds]::int[]) AS s(id)
               CROSS JOIN LATERAL (
                 SELECT id, created_at FROM posts
                  WHERE subreddit_id = s.id AND safe
                    ${cursor ? "AND (created_at, id) < (:cursorCreatedAt, :cursorId)" : ""}
                  ORDER BY created_at DESC, id DESC
                  LIMIT :take
               ) p
              ORDER BY p.created_at DESC, p.id DESC
              LIMIT :take`,
            {
              replacements: {
                subredditIds,
                take: limit + 1,
                ...(cursor && {
                  cursorCreatedAt: cursor.createdAt,
                  cursorId: cursor.id,
                }),
              },
              type: QueryTypes.SELECT,
              transaction,
            },
          );
          if (subredditPostIds.length) {
            subredditMatches = await Post.findAll({
              where: { id: subredditPostIds.map((row) => row.id) },
              attributes: searchPostAttributes,
              include: searchPostInclude,
              transaction,
            });
          }
        }

        const postsById = new Map(
          [...textMatches, ...subredditMatches].map((post) => [post.id, post]),
        );
        return [...postsById.values()]
          .sort(
            (a, b) =>
              b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id,
          )
          .slice(0, limit + 1);
      });
      const posts = rows.slice(0, limit);
      const cursorPost = posts[posts.length - 1];
      return res.send({
        posts,
        nextCursor:
          rows.length > limit
            ? { createdAt: cursorPost.createdAt, id: cursorPost.id }
            : null,
      });
    } else {
      const searchWord = String(searchQuery).trim().toLowerCase();
      const allRankedPostIds = await getTopSearchPostIds(searchWord);
      const pageIds = allRankedPostIds.slice(offset, offset + limit);

      const rows = pageIds.length
        ? await Post.findAll({
            where: { id: pageIds, safe: true },
            attributes: searchPostAttributes,
            include: searchPostInclude,
          })
        : [];
      // preserve order from pageIds
      const rowsById = new Map(rows.map((post) => [post.id, post]));
      const posts = pageIds
        .map((id) => rowsById.get(id))
        .filter((post) => post !== undefined);

      return res.send({
        posts,
        nextOffset:
          offset + limit < allRankedPostIds.length ? offset + limit : null,
      });

      //    search functionality option using only postgres
      //
      //
      // CREATE EXTENSION IF NOT EXISTS pg_trgm;

      // CREATE INDEX posts_title_trgm_idx
      // ON posts USING GIN (title gin_trgm_ops);

      // CREATE INDEX posts_text_trgm_idx
      // ON posts USING GIN (text gin_trgm_ops);

      //  const titleScore = sequelize.fn(
      //       "similarity",
      //       sequelize.col("title"),
      //       searchWord,
      //     );

      //     const textScore = sequelize.fn(
      //       "similarity",
      //       sequelize.col("text"),
      //       searchWord,
      //     );

      //     const wordScore = sequelize.fn(
      //       "word_similarity",
      //       searchWord,
      //       sequelize.col("title"),
      //     );

      //     const wordScoreSubredditName = sequelize.fn(
      //       "word_similarity",
      //       searchWord,
      //       sequelize.col("subreddit.name"),
      //     );

      //     const overallScore = sequelize.literal(`
      //   GREATEST(
      //     similarity("post"."title", ${escapedSearchWord}),
      //     similarity("post"."text", ${escapedSearchWord}),
      //     word_similarity(${escapedSearchWord}, "post"."title"),
      //     word_similarity(${escapedSearchWord}, "subreddit"."name")
      //   )
      // `);

      //     const options = {
      //       offset,
      //       limit: 50,

      //       attributes: {
      //         include: [
      //           [titleScore, "title_score"],
      //           [textScore, "text_score"],
      //           [wordScore, "word_score"],
      //           [wordScoreSubredditName, "word_score_subreddit_name"],
      //           [overallScore, "overall_score"],
      //         ],
      //       },

      //       where: sequelize.where(overallScore, {
      //         [Op.gte]: 0.2,
      //       }),

      //       order: [
      //         [
      //           sequelize.literal(`
      //         CASE
      //           WHEN word_similarity(
      //             ${escapedSearchWord},
      //             "post"."title"
      //           ) >= 0.6
      //           THEN 1 ELSE 0
      //         END
      //       `),
      //           "DESC",
      //         ],
      //         [
      //           sequelize.literal(`
      //         CASE
      //           WHEN ${overallScore.val} >= 0.6
      //           THEN 1 ELSE 0
      //         END
      //       `),
      //           "DESC",
      //         ],
      //         [wordScore, "DESC"],
      //         [wordScoreSubredditName, "DESC"],
      //         [titleScore, "DESC"],
      //         [textScore, "DESC"],
      //       ],

      //       include: [
      //         {
      //           model: User,
      //           attributes: ["username"],
      //         },
      //         {
      //           model: Subreddit,
      //           attributes: ["name", "iconUrl"],
      //         },
      //       ],
      //     };

      //     const posts = await Post.findAll(options).catch((e) => {
      //       console.error(e);
      //     });
      //  const { limit, offset: offset1, ...countOptions } = options;
      //  const posts = await Post.findAll(options);
      //
      //   return res.send({ posts, totalCount });
      //
    }
  },
);

searchRouter.post(
  "/subreddits",
  validate(searchSubredditsSchema),
  async (
    req: Request<Record<string, string>, unknown, SearchSubredditsQuery>,
    res,
  ) => {
    const { searchQuery, offset = 0, limit = 20 } = req.body;
    const escapedSearchWord = sequelize.escape(String(searchQuery));

    const pageLimit = Math.min(limit, SEARCH_SUBREDDITS_MAX_RESULTS - offset);

    const rows = await sequelize.transaction(async (transaction) => {
      await sequelize.query(
        "SET LOCAL pg_trgm.word_similarity_threshold = 0.2",
        { transaction },
      );
      return Subreddit.findAll({
        where: sequelize.literal(
          `${subredditNameText} %> ${escapedSearchWord}`,
        ),
        attributes: ["id", "name", "description", "memberCount", "iconUrl"],
        order: [
          [
            sequelize.literal(`${subredditNameText} <->> ${escapedSearchWord}`),
            "ASC",
          ],
          ["member_count", "DESC"],
          ["id", "ASC"],
        ],
        offset,
        limit: pageLimit + 1,
        transaction,
      });
    });
    const subreddits = rows.slice(0, pageLimit);
    const nextOffset =
      rows.length > pageLimit &&
      offset + pageLimit < SEARCH_SUBREDDITS_MAX_RESULTS
        ? offset + pageLimit
        : null;

    const counts = await Promise.all(
      subreddits.map((subreddit) =>
        getOnlineSubredditUserCount(subreddit.name),
      ),
    );

    const onlineUserCounts: Record<string, number> = {};
    subreddits.forEach((subreddit, i) => {
      onlineUserCounts[subreddit.name] = counts[i];
    });

    return res.send({
      subreddits: subreddits.map((subreddit) => ({
        ...subreddit.dataValues,
        onlineUserCount: onlineUserCounts[subreddit.name],
      })),
      nextOffset,
    });
  },
);

export = searchRouter;
