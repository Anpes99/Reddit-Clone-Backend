import { Router, type Request } from "express";
import { Op, type Order } from "sequelize";
import { hasSubredditPermission } from "../config/subreddit-moderator-permissions";
import { DELETED_COMMENT_TEXT } from "../constants/comment.constant";
import { COMMENTS_SORT_BY } from "../constants/post.constant";
import { SORT_ORDER } from "../constants/sort-order.constant";
import { SUBREDDIT_PERMISSIONS } from "../constants/subreddit.constant";
import { AppError } from "../errors";
import { Comment, Post, SubredditModerators, User } from "../models/index";
import { sequelize } from "../utils/db";
import { validate, requireAuth } from "../utils/middleware/middleware";
import { createCommentRequestLimiter } from "../utils/middleware/requestRateLimiters";
import {
  getPostCommentsSchema,
  postNewPostCommentSchema,
  updateCommentSchema,
  type GetPostCommentsQuery,
  type PostNewPostCommentBody,
  type UpdateCommentBody,
} from "../validators/comment.validator";

const commentRouter = Router();

const POST_COMMENTS_PAGE_SIZE = 20;

commentRouter.post(
  "/",
  requireAuth,
  createCommentRequestLimiter,
  validate(postNewPostCommentSchema),
  async (
    req: Request<Record<string, string>, unknown, PostNewPostCommentBody>,
    res,
  ) => {
    const { text, directReplyToPost, subredditId, commentId, postId } =
      req.body;

    if (!(
      text &&
      typeof directReplyToPost === "boolean" &&
      subredditId &&
      postId
    )) {
      throw new AppError({
        status: 400,
        code: "MISSING_INFORMATION",
        message: "Please include required information",
        details: {},
      });
    }

    if (commentId) {
      const parentComment = await Comment.findByPk(commentId);

      if (!parentComment) {
        throw new AppError({
          status: 404,
          code: "PARENT_COMMENT_NOT_FOUND",
          message: "Parent comment not found.",
          details: {},
        });
      }

      if (parentComment.postId !== postId) {
        throw new AppError({
          status: 400,
          code: "WRONG_COMMENT_POST",
          message: "Parent comment belongs to a different post.",
          details: {},
        });
      }
    }

    await Comment.create({
      text,
      directReplyToPost,
      commentId,
      userId: req.user!.id,
      postId,
    });

    return res.json("comment created");
  },
);

// Top level comments of a post, one cursor page at a time.
commentRouter.get(
  "/post/:postId",
  validate(getPostCommentsSchema, "query"),
  async (
    req: Request<{ postId: string }, unknown, unknown, GetPostCommentsQuery>,
    res,
  ) => {
    const { cursor } = req.query;
    const order = req.query.order || SORT_ORDER.DESC;
    const sortBy = req.query.sortBy || COMMENTS_SORT_BY.UP_VOTES;

    const post = await Post.findOne({
      where: { id: req.params.postId, safe: true },
      attributes: ["id"],
    });
    if (!post) {
      throw new AppError({
        status: 404,
        code: "POST_NOT_FOUND",
        message: "post not found",
        details: {},
      });
    }

    const createdAtMs = `date_trunc('milliseconds', "comment"."created_at")`;
    const comparison = order === SORT_ORDER.ASC ? ">" : "<";

    let orderBy: Order;
    let cursorCondition: string | null = null;

    if (sortBy === COMMENTS_SORT_BY.UP_VOTES) {
      orderBy = [
        [
          sequelize.literal('"comment"."up_votes"-"comment"."down_votes"'),
          order,
        ],
        [sequelize.literal(createdAtMs), order],
        ["id", order],
      ];
      if (cursor) {
        cursorCondition = `("comment"."up_votes" - "comment"."down_votes", ${createdAtMs}, "comment"."id") ${comparison} (${cursor.score}, ${sequelize.escape(cursor.createdAt)}, ${cursor.id})`;
      }
    } else if (sortBy === COMMENTS_SORT_BY.CREATED_AT) {
      orderBy = [
        [sequelize.literal(createdAtMs), order],
        ["id", order],
      ];
      if (cursor) {
        cursorCondition = `(${createdAtMs}, "comment"."id") ${comparison} (${sequelize.escape(cursor.createdAt)}, ${cursor.id})`;
      }
    } else {
      throw new Error(`unknown comment sortBy: ${String(sortBy)}`);
    }

    const rows = await Comment.findAll({
      where: {
        postId: post.id,
        directReplyToPost: true,
        ...(cursorCondition && {
          [Op.and]: [sequelize.literal(cursorCondition)],
        }),
      },
      include: [
        {
          model: User,
          attributes: ["username", "avatarImageUrl"],
          required: true,
        },
      ],
      order: orderBy,
      limit: POST_COMMENTS_PAGE_SIZE + 1,
    });

    const comments = rows.slice(0, POST_COMMENTS_PAGE_SIZE);
    const cursorComment = comments[comments.length - 1];
    const nextCursor =
      rows.length > POST_COMMENTS_PAGE_SIZE
        ? {
            ...(sortBy === COMMENTS_SORT_BY.UP_VOTES && {
              score: cursorComment.upVotes - cursorComment.downVotes,
            }),
            createdAt: cursorComment.createdAt,
            id: cursorComment.id,
          }
        : null;

    return res.send({ comments, nextCursor });
  },
);

commentRouter.get("/moreComments/:id", async (req, res) => {
  const id = req.params.id;
  const comments = await Comment.findAll({
    where: { commentId: id },
    include: [
      {
        model: User,
        attributes: ["username", "avatarImageUrl"],
        required: true,
      },
    ],
    order: [
      [
        sequelize.literal('"comment"."up_votes" - "comment"."down_votes"'),
        "DESC",
      ],
      ["createdAt", "ASC"],
    ],
  });
  return res.json(comments);
});

commentRouter.patch(
  "/:id",
  requireAuth,
  validate(updateCommentSchema),
  async (req: Request<{ id: string }, unknown, UpdateCommentBody>, res) => {
    const { text } = req.body;

    const comment = await Comment.findByPk(req.params.id);
    if (!comment) {
      throw new AppError({
        status: 404,
        code: "COMMENT_NOT_FOUND",
        message: "comment not found",
        details: {},
      });
    }

    if (comment.userId !== req.user!.id) {
      throw new AppError({
        status: 403,
        code: "FORBIDDEN",
        message: "forbidden",
        details: {},
      });
    }

    if (comment.isDeleted) {
      throw new AppError({
        status: 409,
        code: "COMMENT_DELETED",
        message: "deleted comments can't be edited",
        details: {},
      });
    }

    await comment.update({ text });

    return res.json({ comment: { id: comment.id, text: comment.text } });
  },
);

commentRouter.delete(
  "/:id",
  requireAuth,
  async (req: Request<{ id: string }>, res) => {
    const userId = req.user!.id;

    const comment = await Comment.findByPk(req.params.id, {
      include: [{ model: Post, attributes: ["subredditId"] }],
    });
    if (!comment) {
      throw new AppError({
        status: 404,
        code: "COMMENT_NOT_FOUND",
        message: "comment not found",
        details: {},
      });
    }

    if (comment.userId !== userId) {
      const moderator = await SubredditModerators.findOne({
        where: { subredditId: comment.post!.subredditId, userId },
        attributes: ["role"],
      });

      if (
        !moderator ||
        !hasSubredditPermission(
          moderator.role,
          SUBREDDIT_PERMISSIONS.POSTS_MANAGE,
        )
      ) {
        throw new AppError({
          status: 403,
          code: "FORBIDDEN",
          message: "forbidden",
          details: {},
        });
      }
    }

    await comment.update({ isDeleted: true, text: DELETED_COMMENT_TEXT });

    return res.status(204).end();
  },
);

export = commentRouter;
