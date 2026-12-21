import { Op, type InferAttributes, type WhereOptions } from "sequelize";
import { SORT_ORDER } from "../constants/sort-order.constant";
import { User, Post, Subreddit } from "../models/index";
import { sequelize } from "../utils/db";
import type { AppServer } from "./types";

const FEED_PAGE_SIZE = 5;

const FEED_POST_ATTRIBUTES = [
  "id",
  "title",
  "imageUrl",
  "upVotes",
  "downVotes",
  "commentCount",
  "createdAt",
] as const;

export = function (io: AppServer) {
  io.on("connection", (socket) => {
    socket.on("fetch_new_posts", async ({ cursor, subredditId }, cb) => {
      const where: WhereOptions<InferAttributes<Post>> = { safe: true };
      if (subredditId) where.subredditId = Number(subredditId);

      if (cursor) {
        const createdAt = new Date(cursor.createdAt);
        const id = Number(cursor.id);
        if (Number.isNaN(createdAt.getTime()) || !Number.isInteger(id))
          return cb({ posts: [], nextCursor: null });
        Object.assign(where, {
          [Op.or]: [
            { createdAt: { [Op.lt]: createdAt } },
            { createdAt, id: { [Op.lt]: id } },
          ],
        });
      }

      const rows = await Post.findAll({
        where,
        attributes: [...FEED_POST_ATTRIBUTES],
        order: [
          ["createdAt", SORT_ORDER.DESC],
          ["id", SORT_ORDER.DESC],
        ],
        limit: FEED_PAGE_SIZE + 1,
        include: [
          {
            model: User,
            attributes: ["username"],
          },
          {
            model: Subreddit,
            as: "subreddit",
            attributes: ["name", "iconUrl"],
          },
        ],
      });

      const posts = rows.slice(0, FEED_PAGE_SIZE);
      const cursorPost = posts[posts.length - 1];
      cb({
        posts,
        nextCursor:
          rows.length > FEED_PAGE_SIZE
            ? {
                createdAt: cursorPost.createdAt.toISOString(),
                id: cursorPost.id,
              }
            : null,
      });
    });

    socket.on("fetch_top_posts", async ({ cursor, subredditId }, cb) => {
      const where: WhereOptions<InferAttributes<Post>> = { safe: true };
      if (subredditId) where.subredditId = Number(subredditId);

      if (cursor) {
        const score = Number(cursor.score);
        const createdAt = new Date(cursor.createdAt);
        const id = Number(cursor.id);
        if (
          !Number.isInteger(score) ||
          Number.isNaN(createdAt.getTime()) ||
          !Number.isInteger(id)
        )
          return cb({ posts: [], nextCursor: null });
        Object.assign(where, {
          [Op.and]: [
            sequelize.literal(
              `("post"."up_votes" - "post"."down_votes", "post"."created_at", "post"."id") < (${score}, ${sequelize.escape(createdAt)}, ${id})`,
            ),
          ],
        });
      }

      const rows = await Post.findAll({
        where,
        attributes: [...FEED_POST_ATTRIBUTES],
        limit: FEED_PAGE_SIZE + 1,
        include: [
          {
            model: User,
            attributes: ["username"],
          },
          {
            model: Subreddit,
            as: "subreddit",
            attributes: ["name", "iconUrl"],
          },
        ],
        order: [
          [sequelize.literal('"up_votes"-"down_votes"'), SORT_ORDER.DESC],
          ["createdAt", SORT_ORDER.DESC],
          ["id", SORT_ORDER.DESC],
        ],
      });

      const posts = rows.slice(0, FEED_PAGE_SIZE);
      const cursorPost = posts[posts.length - 1];
      cb({
        posts,
        nextCursor:
          rows.length > FEED_PAGE_SIZE
            ? {
                score: cursorPost.upVotes - cursorPost.downVotes,
                createdAt: cursorPost.createdAt.toISOString(),
                id: cursorPost.id,
              }
            : null,
      });
    });
  });
};
