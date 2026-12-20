import Joi from "joi";
import {
  POSTS_ORDER_TYPE,
  SEARCH_TOP_K,
  type PostsOrderType,
} from "../constants/post.constant.js";
import { SEARCH_SUBREDDITS_MAX_RESULTS } from "../constants/subreddit.constant.js";
import {
  createdAtCursorSchema,
  type CreatedAtCursor,
} from "./cursor.validator.js";

export type SearchSuggestionsQuery = {
  searchWord?: string;
};

export const searchSuggestionsSchema = Joi.object<SearchSuggestionsQuery>({
  searchWord: Joi.string().min(1).max(500),
}).unknown(false);

export type SearchPostsQuery = {
  searchQuery?: string;
  offset: number;
  cursor?: CreatedAtCursor | null;
  limit?: number;
  orderType?: PostsOrderType;
};

export const searchPostsSchema = Joi.object<SearchPostsQuery>({
  searchQuery: Joi.string().min(1).max(500),
  offset: Joi.number().integer().min(0).max(SEARCH_TOP_K).default(0),
  cursor: createdAtCursorSchema.allow(null),
  limit: Joi.number().integer().min(1).max(100),
  orderType: Joi.string().valid(...Object.values(POSTS_ORDER_TYPE)),
}).unknown(false);

export type SearchSubredditsQuery = {
  searchQuery?: string;
  offset?: number;
  limit?: number;
};

export const searchSubredditsSchema = Joi.object<SearchSubredditsQuery>({
  searchQuery: Joi.string().min(1).max(500),
  offset: Joi.number()
    .integer()
    .min(0)
    .max(SEARCH_SUBREDDITS_MAX_RESULTS - 1),
  limit: Joi.number().integer().min(1).max(100),
}).unknown(false);
