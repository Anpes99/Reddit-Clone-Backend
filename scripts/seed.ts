// Fills a local database with demo users, communities, posts, comments and
// votes. Run in Docker with: docker compose exec app npm run seed
// Every seeded user logs in with the password "password".
import "dotenv/config";

import bcrypt from "bcrypt";
import moment from "moment";
import type { Transaction } from "sequelize";
import { disableQueryLogging, sequelize } from "../utils/db";
import {
  User,
  Subreddit,
  SubredditModerators,
  UserSubreddits,
  Post,
  Comment,
  UserRatedPosts,
  UserRatedComments,
  SubredditLeaderboard,
  SubredditLeaderboardSubreddit,
} from "../models/index";
import type SubredditModel from "../models/Subreddit";
import { SUBREDDIT_MODERATOR_ROLE } from "../constants/subreddit.constant";

const LOCAL_DATABASE_HOSTS = ["localhost", "127.0.0.1", "db"];
const PASSWORD = "password";

// Deterministic random numbers so every seed run produces the same data.
const createRandom = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const random = createRandom(42);
const randomInt = (min: number, max: number) =>
  min + Math.floor(random() * (max - min + 1));
const pick = <T>(items: readonly T[]): T =>
  items[Math.floor(random() * items.length)];

const LOREM_WORDS =
  `lorem ipsum dolor sit amet consectetur adipiscing elit sed do
eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam
quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat
duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla
pariatur excepteur sint occaecat cupidatat non proident sunt culpa qui officia
deserunt mollit anim id est laborum`.split(/\s+/);

const loremWords = (count: number) => {
  const words = Array.from({ length: count }, () => pick(LOREM_WORDS));
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};
const loremSentences = (count: number) =>
  Array.from({ length: count }, () => `${loremWords(randomInt(6, 14))}.`).join(
    " ",
  );

const USER_COUNT = 6;
const SUBREDDIT_COUNT = 5;
const POSTS_PER_SUBREDDIT = 50;

const getAvatarImageUrl = (seed: string) =>
  `https://api.dicebear.com/10.x/voxel-art/svg?scale=1.25&seed=${encodeURIComponent(seed)}`;

const USERS = Array.from({ length: USER_COUNT }, (_, index) => ({
  username: `demo_user${index + 1}`,
  introduction: loremSentences(1),
  avatarImageUrl: getAvatarImageUrl(`demo_user${index + 1}`),
}));

const getIconUrl = (seed: string) =>
  `https://api.dicebear.com/10.x/icons/svg?seed=${encodeURIComponent(seed)}`;

// Communities are created by the users in turn (demo_user1 creates
// demo_community1, wrapping around when there are more communities than
// users). Earlier communities get more members so the top communities list
// has a clear order. demo_user2 also moderates demo_community1.
const SUBREDDITS = Array.from({ length: SUBREDDIT_COUNT }, (_, index) => {
  const creator = USERS[index % USER_COUNT].username;
  const others = USERS.map((u) => u.username).filter((u) => u !== creator);
  const name = `demo_community${index + 1}`;

  return {
    name,
    description: loremSentences(1),
    iconUrl: getIconUrl(name),
    creator,
    moderator: index === 0 && USER_COUNT > 1 ? USERS[1].username : undefined,
    members: others.slice(0, Math.max(0, USER_COUNT - 1 - index)),
  };
});

// Comments are [author, text, replies], nested up to two replies deep.
type SeedComment = [author: string, text: string, replies: SeedComment[]];

const createLoremComments = (
  authors: string[],
  depth: number,
): SeedComment[] => {
  const count = depth === 0 ? randomInt(0, 3) : randomInt(0, 2);

  return Array.from({ length: count }, () => [
    pick(authors),
    loremSentences(randomInt(1, 3)),
    depth < 2 ? createLoremComments(authors, depth + 1) : [],
  ]);
};

// Interleaved across communities so the "new" feed mixes them instead of
// showing one community's posts in a block.
const POSTS = Array.from({ length: POSTS_PER_SUBREDDIT }).flatMap(() =>
  SUBREDDITS.map(({ name, creator, members }) => ({
    subreddit: name,
    author: pick([creator, ...members]),
    title: loremWords(randomInt(4, 9)),
    text: loremSentences(randomInt(2, 6)),
    comments: createLoremComments([creator, ...members], 0),
  })),
);
// Posts span the past week. The newest is still a few hours old, so its
// comments (up to ~4.5 hours later) don't land in the future.
const POST_SPAN_MINUTES = 7 * 24 * 60;
const NEWEST_POST_AGE_MINUTES = 6 * 60;
const POST_STEP_MINUTES =
  (POST_SPAN_MINUTES - NEWEST_POST_AGE_MINUTES) / Math.max(1, POSTS.length - 1);

// Lorem ipsum has no meaning to search for, so posts get random unit vectors
// instead of real embeddings and the seed needs no API key. Not all zeros:
// cosine distance to a zero vector is undefined.
const createRandomEmbedding = () => {
  const values = Array.from({ length: 512 }, () => random() - 0.5);
  const length = Math.hypot(...values);
  return values.map((value) => value / length);
};

type SeedVote = { username: string; rating: number };

// Each user other than the author votes with some probability, mostly up.
const createVotes = (author: string): SeedVote[] =>
  USERS.flatMap(({ username }) => {
    if (username === author || random() < 0.35) return [];
    return [{ username, rating: random() < 0.85 ? 1 : -1 }];
  });

const countVotes = (votes: SeedVote[]) => ({
  upVotes: votes.filter((vote) => vote.rating === 1).length,
  downVotes: votes.filter((vote) => vote.rating === -1).length,
});

type PlannedComment = {
  author: string;
  text: string;
  createdAt: Date;
  votes: SeedVote[];
  replies: PlannedComment[];
};

// Each comment is posted up to 90 minutes after its parent.
const planComments = (
  comments: SeedComment[],
  parentCreatedAt: Date,
): PlannedComment[] =>
  comments.map(([author, text, replies]) => {
    const createdAt = moment(parentCreatedAt)
      .add(Math.ceil(random() * 90), "minutes")
      .toDate();
    return {
      author,
      text,
      createdAt,
      votes: createVotes(author),
      replies: planComments(replies, createdAt),
    };
  });

// All random data is drawn here, before any database work, so the seed stays
// deterministic however the inserts are batched. Newest post last.
const PLANNED_POSTS = POSTS.map((post, index) => {
  const createdAt = moment()
    .subtract(
      NEWEST_POST_AGE_MINUTES + (POSTS.length - 1 - index) * POST_STEP_MINUTES,
      "minutes",
    )
    .toDate();
  return {
    ...post,
    createdAt,
    embedding: createRandomEmbedding(),
    votes: createVotes(post.author),
    comments: planComments(post.comments, createdAt),
  };
});

const assertLocalDatabase = () => {
  const host = new URL(process.env.DATABASE_URI as string).hostname;

  if (!LOCAL_DATABASE_HOSTS.includes(host)) {
    throw new Error(
      `Refusing to seed: DATABASE_URI points to "${host}", not a local database.`,
    );
  }
};

// One multi-row INSERT per chunk instead of one INSERT per row. Postgres
// returns the rows in input order, so results line up with `rows`.
const insertInChunks = async <Row, Result>(
  rows: Row[],
  insert: (chunk: Row[]) => Promise<Result[]>,
  chunkSize = 1000,
) => {
  const results: Result[] = [];
  for (let start = 0; start < rows.length; start += chunkSize) {
    results.push(...(await insert(rows.slice(start, start + chunkSize))));
  }
  return results;
};

// Replaces any leaderboard the hourly job already made for this date.
const createLeaderboard = async (
  date: string,
  subreddits: SubredditModel[],
  transaction: Transaction,
) => {
  await SubredditLeaderboard.destroy({ where: { date }, transaction });

  const leaderboard = await SubredditLeaderboard.create(
    { date },
    { transaction },
  );

  await SubredditLeaderboardSubreddit.bulkCreate(
    subreddits.map((subreddit, index) => ({
      subredditLeaderboardId: leaderboard.id,
      subredditId: subreddit.id,
      rank: index + 1,
    })),
    { transaction },
  );
};

type CommentToInsert = {
  comment: PlannedComment;
  postId: number;
  parentId: number | null;
};

const seed = async () => {
  assertLocalDatabase();
  disableQueryLogging();

  if (await User.findOne({ where: { username: USERS[0].username } })) {
    console.log(
      "Database is already seeded. To start over, run: docker compose down -v",
    );
    return;
  }

  const passwordHash = await bcrypt.hash(PASSWORD, 10);

  await sequelize.transaction(async (transaction) => {
    const users = await User.bulkCreate(
      USERS.map(({ username, introduction, avatarImageUrl }) => ({
        username,
        introduction,
        avatarImageUrl,
        email: `${username}@example.com`,
        emailVerified: true,
        passwordHash,
      })),
      { transaction, returning: ["id"] },
    );
    const userIds: Record<string, number> = Object.fromEntries(
      USERS.map(({ username }, index) => [username, users[index].id]),
    );

    const subreddits = await Subreddit.bulkCreate(
      SUBREDDITS.map(({ name, description, iconUrl, creator }) => ({
        name,
        description,
        iconUrl,
        creatorId: userIds[creator],
      })),
      { transaction, returning: ["id"] },
    );
    const subredditIds: Record<string, number> = Object.fromEntries(
      SUBREDDITS.map(({ name }, index) => [name, subreddits[index].id]),
    );

    await SubredditModerators.bulkCreate(
      SUBREDDITS.flatMap(({ name, creator, moderator }) => [
        {
          userId: userIds[creator],
          subredditId: subredditIds[name],
          role: SUBREDDIT_MODERATOR_ROLE.OWNER,
        },
        ...(moderator
          ? [
              {
                userId: userIds[moderator],
                subredditId: subredditIds[name],
                role: SUBREDDIT_MODERATOR_ROLE.MODERATOR,
              },
            ]
          : []),
      ]),
      { transaction },
    );

    await insertInChunks(
      SUBREDDITS.flatMap(({ name, creator, members }) =>
        [creator, ...members].map((member) => ({
          userId: userIds[member],
          subredditId: subredditIds[name],
        })),
      ),
      (chunk) => UserSubreddits.bulkCreate(chunk, { transaction }),
    );

    // Smaller chunks: each post carries a 512-number embedding.
    const posts = await insertInChunks(
      PLANNED_POSTS,
      (chunk) =>
        Post.bulkCreate(
          chunk.map((post) => ({
            title: post.title,
            text: post.text,
            userId: userIds[post.author],
            subredditId: subredditIds[post.subreddit],
            embedding: post.embedding,
            safe: true,
            ...countVotes(post.votes),
            createdAt: post.createdAt,
            updatedAt: post.createdAt,
          })),
          { transaction, returning: ["id"] },
        ),
      200,
    );

    await insertInChunks(
      PLANNED_POSTS.flatMap((post, index) =>
        post.votes.map(({ username, rating }) => ({
          userId: userIds[username],
          postId: posts[index].id,
          rating,
        })),
      ),
      (chunk) => UserRatedPosts.bulkCreate(chunk, { transaction }),
    );

    // Comments go in one reply depth at a time, since replies need their
    // parent's id.
    let level: CommentToInsert[] = PLANNED_POSTS.flatMap((post, index) =>
      post.comments.map((comment) => ({
        comment,
        postId: posts[index].id,
        parentId: null,
      })),
    );
    while (level.length > 0) {
      const comments = await insertInChunks(level, (chunk) =>
        Comment.bulkCreate(
          chunk.map(({ comment, postId, parentId }) => ({
            postId,
            userId: userIds[comment.author],
            commentId: parentId,
            directReplyToPost: parentId === null,
            text: comment.text,
            ...countVotes(comment.votes),
            createdAt: comment.createdAt,
            updatedAt: comment.createdAt,
          })),
          { transaction, returning: ["id"] },
        ),
      );

      await insertInChunks(
        level.flatMap(({ comment }, index) =>
          comment.votes.map(({ username, rating }) => ({
            userId: userIds[username],
            commentId: comments[index].id,
            rating,
          })),
        ),
        (chunk) => UserRatedComments.bulkCreate(chunk, { transaction }),
      );

      level = level.flatMap(({ comment, postId }, index) =>
        comment.replies.map((reply) => ({
          comment: reply,
          postId,
          parentId: comments[index].id,
        })),
      );
    }

    // Today's ranking by member count, and last week's with the top two
    // swapped so the sidebar shows rank changes.
    const ranked = await Subreddit.findAll({
      order: [
        ["memberCount", "DESC"],
        ["id", "ASC"],
      ],
      transaction,
    });
    const lastWeek =
      ranked.length > 1 ? [ranked[1], ranked[0], ...ranked.slice(2)] : ranked;
    await createLeaderboard(
      moment().subtract(7, "days").format("YYYY-MM-DD"),
      lastWeek,
      transaction,
    );
    await createLeaderboard(moment().format("YYYY-MM-DD"), ranked, transaction);
  });

  console.log(
    `Seeded ${USERS.length} users, ${SUBREDDITS.length} communities and ${POSTS.length} posts.`,
  );
  console.log(
    `Log in as any of: ${USERS.map((u) => u.username).join(", ")} (password: "${PASSWORD}")`,
  );
};

seed()
  .catch((error) => {
    console.error("Seeding failed:", error);
    process.exitCode = 1;
  })
  .finally(() => sequelize.close());
