import Joi from "joi";
import {
  COMMENTS_SORT_BY,
  type CommentsSortBy,
} from "../constants/post.constant.js";
import {
  SORT_ORDER,
  type SortOrder,
} from "../constants/sort-order.constant.js";
import {
  createdAtCursorKeys,
  type CreatedAtCursor,
} from "./cursor.validator.js";

export type PostCommentsCursor = CreatedAtCursor & { score?: number };

export type GetPostCommentsQuery = {
  order?: SortOrder;
  sortBy?: CommentsSortBy;
  cursor?: PostCommentsCursor;
};

export const getPostCommentsSchema = Joi.object<GetPostCommentsQuery>({
  order: Joi.string().valid(SORT_ORDER.ASC, SORT_ORDER.DESC),
  sortBy: Joi.string()
    .valid(...Object.values(COMMENTS_SORT_BY))
    .optional(),
  cursor: Joi.object<PostCommentsCursor>({
    ...createdAtCursorKeys,
    score: Joi.number().integer().when("/sortBy", {
      is: COMMENTS_SORT_BY.CREATED_AT,
      otherwise: Joi.required(),
    }),
  }).unknown(false),
}).unknown(false);

export type PostNewPostCommentBody = {
  text: string;
  directReplyToPost: boolean;
  commentId?: number;
  subredditId: number;
  postId: number;
};

export const postNewPostCommentSchema = Joi.object<PostNewPostCommentBody>({
  text: Joi.string().min(1).max(10000).required(),
  directReplyToPost: Joi.boolean().required(),
  commentId: Joi.number().integer(),
  subredditId: Joi.number().integer().required(),
  postId: Joi.number().integer().required(),
}).unknown(false);

export type UpdateCommentBody = {
  text: string;
};

export const updateCommentSchema = Joi.object<UpdateCommentBody>({
  text: Joi.string().min(1).max(10000).required(),
}).unknown(false);
