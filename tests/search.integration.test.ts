import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

jest.mock("../models/index", () => ({
  Post: {},
  Subreddit: {},
  User: {},
}));

jest.mock("../config/subreddit-moderator-permissions", () => ({
  hasSubredditPermission: jest.fn(),
}));

jest.mock("../utils/middleware/middleware", () =>
  jest.requireActual("../utils/middleware/middleware"),
);

jest.mock("../constants/post.constant.js", () => ({
  POSTS_ORDER_TYPE: { TOP: "TOP", NEW: "NEW" },
  SEARCH_TOP_K: 300,
}));

jest.mock("../constants/sort-order.constant.js", () => ({
  SORT_ORDER: { ASC: "ASC", DESC: "DESC" },
}));

jest.mock("../constants/subreddit.constant.js", () => ({
  SUBREDDIT_ORDER_BY_TYPES: { MEMBER_COUNT: "MEMBER_COUNT" },
  SEARCH_SUBREDDITS_MAX_RESULTS: 250,
}));

jest.mock("../utils/embeddings", () => ({
  generateEmbedding: jest.fn(),
}));

jest.mock("../utils/redis", () => {
  const store = new Map<string, string>();
  return {
    redisClient: {
      get: jest.fn(async (key: string) => store.get(key) ?? null),
      set: jest.fn(async (key: string, value: string) => {
        store.set(key, value);
        return "OK";
      }),
    },
  };
});

jest.mock("../websockets/onlineCount", () => ({
  getOnlineSubredditUserCount: jest.fn(),
}));

import { QueryTypes } from "sequelize";
import { disableQueryLogging, sequelize } from "../utils/db";
import { generateEmbedding } from "../utils/embeddings";
import searchRouter from "../controllers/search";

disableQueryLogging();

const app = express();
app.use(express.json());
app.use(searchRouter);

type TestResponse = {
  statusCode?: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
};

let server: http.Server;
let fixtureUserId: number;
let fixtureSubredditId: number;
let queryVector: number[];
let exactMatchPostId: number;

const searchPosts = (payload: unknown) =>
  new Promise<TestResponse>((resolve, reject) => {
    const body = JSON.stringify(payload);
    const request = http.request(
      {
        host: "127.0.0.1",
        port: (server.address() as AddressInfo).port,
        path: "/posts",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          Connection: "close",
        },
      },
      (response) => {
        let responseBody = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          responseBody += chunk;
        });
        response.on("end", () => {
          resolve({
            statusCode: response.statusCode,
            body: responseBody ? JSON.parse(responseBody) : null,
          });
        });
      },
    );

    request.on("error", reject);
    request.end(body);
  });

const insertPost = async ({
  title,
  embedding,
  userId,
  subredditId,
}: {
  title: string;
  embedding: number[];
  userId: number;
  subredditId: number;
}) => {
  const [post] = await sequelize.query<{ id: number }>(
    `INSERT INTO public.posts
      (title, text, user_id, subreddit_id, created_at, updated_at, embedding, safe, moderation_status)
     VALUES
      (:title, :text, :userId, :subredditId, NOW(), NOW(), CAST(:embedding AS vector), true, 'completed')
     RETURNING id;`,
    {
      replacements: {
        title,
        text: "Search integration test fixture",
        userId,
        subredditId,
        embedding: `[${embedding.join(",")}]`,
      },
      type: QueryTypes.SELECT,
    },
  );

  return post.id;
};

beforeAll(async () => {
  if (process.env.NODE_ENV !== "test" || !process.env.TEST_DATABASE_URI) {
    throw new Error(
      "The search integration test requires NODE_ENV=test and TEST_DATABASE_URI.",
    );
  }

  jest.requireActual("../scripts/verify-test-database");
  await sequelize.authenticate();

  const fixtureSuffix = crypto.randomUUID();
  const [user] = await sequelize.query<{ id: number }>(
    `INSERT INTO public.users
      (username, password_hash, email, email_verified, created_at, updated_at)
     VALUES
      (:username, 'test-password-hash', :email, true, NOW(), NOW())
     RETURNING id;`,
    {
      replacements: {
        username: `search-test-${fixtureSuffix}`,
        email: `search-test-${fixtureSuffix}@example.test`,
      },
      type: QueryTypes.SELECT,
    },
  );
  fixtureUserId = user.id;

  const [subreddit] = await sequelize.query<{ id: number }>(
    `INSERT INTO public.subreddits
      (name, description, creator_id, created_at, updated_at)
     VALUES
      (:name, 'Search integration test fixture', :creatorId, NOW(), NOW())
     RETURNING id;`,
    {
      replacements: {
        name: `search-test-${fixtureSuffix}`,
        creatorId: fixtureUserId,
      },
      type: QueryTypes.SELECT,
    },
  );
  fixtureSubredditId = subreddit.id;

  queryVector = Array.from(
    crypto.randomBytes(512),
    (value) => (value - 127.5) / 127.5,
  );
  exactMatchPostId = await insertPost({
    title: `Exact semantic match ${fixtureSuffix}`,
    embedding: queryVector,
    userId: fixtureUserId,
    subredditId: fixtureSubredditId,
  });
  await insertPost({
    title: `Distant semantic match ${fixtureSuffix}`,
    embedding: queryVector.map((value) => -value),
    userId: fixtureUserId,
    subredditId: fixtureSubredditId,
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
});

afterAll(async () => {
  try {
    if (fixtureUserId) {
      await sequelize.query(
        "DELETE FROM public.posts WHERE user_id = :userId",
        {
          replacements: { userId: fixtureUserId },
        },
      );
    }
    if (fixtureSubredditId) {
      await sequelize.query(
        "DELETE FROM public.subreddits WHERE id = :subredditId",
        { replacements: { subredditId: fixtureSubredditId } },
      );
    }
    if (fixtureUserId) {
      await sequelize.query("DELETE FROM public.users WHERE id = :userId", {
        replacements: { userId: fixtureUserId },
      });
    }
  } finally {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
    await sequelize.close();
  }
});

beforeEach(() => {
  jest.clearAllMocks();
  (generateEmbedding as jest.Mock).mockResolvedValue(queryVector);
});

test("top post search ranks the exact vector match first in PostgreSQL and pages from the cache", async () => {
  const searchQuery = `semantic test query ${crypto.randomUUID()}`;
  const firstPage = await searchPosts({
    searchQuery,
    offset: 0,
    limit: 1,
    orderType: "TOP",
  });

  expect(firstPage.statusCode).toBe(200);
  expect(generateEmbedding).toHaveBeenCalledWith(searchQuery, "query");
  expect(firstPage.body.posts).toHaveLength(1);
  expect(firstPage.body.posts[0].id).toBe(exactMatchPostId);
  expect(firstPage.body.posts[0].title).toMatch(/^Exact semantic match /);
  expect(firstPage.body.posts[0]).not.toHaveProperty("embedding");
  expect(firstPage.body.nextOffset).toBe(1);

  const secondPage = await searchPosts({
    searchQuery,
    offset: 1,
    limit: 1,
    orderType: "TOP",
  });

  expect(secondPage.statusCode).toBe(200);
  expect(generateEmbedding).toHaveBeenCalledTimes(1);
  expect(secondPage.body.posts).toHaveLength(1);
  expect(secondPage.body.posts[0].id).not.toBe(exactMatchPostId);
});
