import { Router } from "express";
import axios from "axios";
import { AppError } from "../errors";
import { isUnsafeArticle } from "../utils/imageContentModerationOpenAI";
import type { NewsApiTopHeadlinesResponse } from "../types/news";
import { redisClient } from "../utils/redis";

const newsRouter = Router();

const NEWS_CACHE_KEY = "news:top-headlines:us";
const NEWS_CACHE_TTL_SECONDS = 60 * 60;

newsRouter.get("", async (req, res, next) => {
  try {
    const cached = await redisClient.get(NEWS_CACHE_KEY);
    if (cached !== null) {
      return res.json({ articles: JSON.parse(cached) });
    }

    const result = await axios.get<NewsApiTopHeadlinesResponse>(
      `https://newsapi.org/v2/top-headlines?pageSize=30&country=us&apiKey=${process.env.NEWS_API_KEY}`,
    );

    const articles = result.data.articles.filter(
      (article) => article.urlToImage,
    );

    const moderationResults = await Promise.all(
      articles.map(async (article) => {
        try {
          const unsafe = await isUnsafeArticle(article);

          return {
            article,
            safe: !unsafe,
          };
        } catch (error) {
          return {
            article,
            safe: false,
          };
        }
      }),
    );

    const safeArticles = moderationResults
      .filter((result) => result.safe)
      .map((result) => result.article);

    if (safeArticles.length > 0) {
      await redisClient.set(NEWS_CACHE_KEY, JSON.stringify(safeArticles), {
        EX: NEWS_CACHE_TTL_SECONDS,
      });
    }

    return res.json({
      articles: safeArticles,
    });
  } catch (e) {
    next(
      new AppError({
        status: 502,
        code: "NEWS_UNAVAILABLE",
        message: "News unavailable",
        details: {},
      }),
    );
  }
});
export = newsRouter;
