import Joi from "joi";
import {
  USER_PAGE_CONTENT_SORT_BY_TYPES,
  USER_PAGE_CONTENT_TYPES,
  type UserPageContentSortByType,
  type UserPageContentType,
} from "../constants/user.constant.js";
import {
  createdAtCursorKeys,
  type CreatedAtCursor,
} from "./cursor.validator.js";

export type PostNewUserBody = {
  username: string;
  email: string;
  password: string;
};

export const postNewUserSchema = Joi.object<PostNewUserBody>({
  username: Joi.string()
    .trim()
    .min(3)
    .max(25)
    .regex(
      /^[A-Za-z0-9_-]+$/,
      "Username may contain letters, numbers, underscores and hyphens only",
    )
    .required(),
  email: Joi.string().trim().lowercase().email().required(),
  password: Joi.string().min(4).max(128).required(),
}).unknown(false);

export type UserFeedCursor = CreatedAtCursor & {
  score?: number;
  type?: "post" | "comment";
};

export type GetUserPostsAndCommentsFeedQuery = {
  cursor?: UserFeedCursor;
  contentType: UserPageContentType;
  sortByType?: UserPageContentSortByType;
};

export const getUserPostsAndCommentsFeedSchema =
  Joi.object<GetUserPostsAndCommentsFeedQuery>({
    cursor: Joi.object<UserFeedCursor>({
      ...createdAtCursorKeys,
      score: Joi.number()
        .integer()
        .when("/contentType", {
          not: USER_PAGE_CONTENT_TYPES.OVERVIEW,
          then: Joi.when("/sortByType", {
            is: USER_PAGE_CONTENT_SORT_BY_TYPES.TOP,
            then: Joi.required(),
          }),
        }),
      type: Joi.string().valid("post", "comment").when("/contentType", {
        is: USER_PAGE_CONTENT_TYPES.OVERVIEW,
        then: Joi.required(),
      }),
    }).unknown(false),
    contentType: Joi.string()
      .valid(...Object.values(USER_PAGE_CONTENT_TYPES))
      .required(),
    sortByType: Joi.string().valid(
      ...Object.values(USER_PAGE_CONTENT_SORT_BY_TYPES),
    ),
  }).unknown(false);

export type ForgottenPasswordBody = {
  email: string;
};

export const forgottenPasswordSchema = Joi.object<ForgottenPasswordBody>({
  email: Joi.string().trim().lowercase().email().required(),
}).unknown(false);

export type ResetPasswordBody = {
  password: string;
  passwordResetToken: string;
};

export const resetPasswordSchema = Joi.object<ResetPasswordBody>({
  password: Joi.string().min(4).max(128).required(),
  passwordResetToken: Joi.string().length(64).hex().required(),
}).unknown(false);
