import "express-async-errors";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { Op, QueryTypes } from "sequelize";

jest.mock("../models/index", () => ({
  Post: {
    count: jest.fn(),
    findAll: jest.fn(),
  },
  Subreddit: {
    count: jest.fn(),
    findAll: jest.fn(),
  },
  User: {},
}));

jest.mock("../utils/db", () => ({
  sequelize: {
    query: jest.fn(),
    transaction: jest.fn((callback: (transaction: string) => unknown) =>
      callback("tx"),
    ),
    escape: jest.fn((value: string) => `'${value}'`),
    fn: jest.fn((...args: unknown[]) => ({
      functionName: args[0],
      args: args.slice(1),
    })),
    col: jest.fn((column: string) => ({ column })),
    where: jest.fn((...args: unknown[]) => ({ whereArgs: args })),
    literal: jest.fn((sql: string) => ({ literal: sql })),
  },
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

jest.mock("../utils/redis", () => ({
  redisClient: { get: jest.fn(), set: jest.fn() },
}));

jest.mock("../websockets/onlineCount", () => ({
  getOnlineSubredditUserCount: jest.fn(),
}));

import { sequelize } from "../utils/db";
import { generateEmbedding } from "../utils/embeddings";
import { redisClient } from "../utils/redis";
import { Post, Subreddit } from "../models/index";
import { getOnlineSubredditUserCount } from "../websockets/onlineCount";
import searchRouter from "../controllers/search";
import { errorHandler } from "../utils/middleware/middleware";

const asMock = (fn: unknown) => fn as jest.Mock;

const app = express();
app.use(express.json());
app.use(searchRouter);
app.use(errorHandler);

type TestResponse = {
  statusCode?: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
};

let server: http.Server;

const searchPosts = (payload: unknown) => postJson("/posts", payload);

const searchSubreddits = (payload: unknown) => postJson("/subreddits", payload);

const postJson = (path: string, payload: unknown) =>
  new Promise<TestResponse>((resolve, reject) => {
    const body = JSON.stringify(payload);
    const request = http.request(
      {
        host: "127.0.0.1",
        port: (server.address() as AddressInfo).port,
        path,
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
            body: JSON.parse(responseBody),
          });
        });
      },
    );

    request.on("error", reject);
    request.end(body);
  });

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

beforeEach(() => {
  jest.clearAllMocks();
});

const mockRedisCache = (entries: Record<string, string>) => {
  asMock(redisClient.get).mockImplementation(async (key: string) => {
    const prefix = Object.keys(entries).find((p) => key.startsWith(p));
    return prefix ? entries[prefix] : null;
  });
};

const searchPostRow = (id: number, title: string, subredditName: string) => ({
  id,
  title,
  upVotes: 3,
  downVotes: 0,
  imageUrl: null,
  commentCount: 1,
  createdAt: "2026-10-28T12:00:00.000Z",
  subreddit: { name: subredditName, iconUrl: null },
});

test("top post search runs the vector search once, caches the ranked ids and returns the first page in rank order", async () => {
  mockRedisCache({});
  asMock(generateEmbedding).mockResolvedValue([0.11, 0.22, 0.33]);
  asMock(sequelize.query)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce([{ id: 102 }, { id: 101 }, { id: 103 }]);
  // findAll does not keep the ranked order, the controller has to restore it
  asMock(Post.findAll).mockResolvedValue([
    searchPostRow(101, "Second closest", "pets"),
    searchPostRow(102, "Closest", "cats"),
  ]);

  const response = await searchPosts({
    searchQuery: "  Cats ",
    offset: 0,
    limit: 2,
    orderType: "TOP",
  });

  expect(response.statusCode).toBe(200);
  expect(generateEmbedding).toHaveBeenCalledWith("cats", "query");
  expect(sequelize.query).toHaveBeenNthCalledWith(
    1,
    "SET LOCAL hnsw.ef_search = 300",
    { transaction: "tx" },
  );
  expect(sequelize.query).toHaveBeenNthCalledWith(
    2,
    expect.stringMatching(/ORDER BY embedding <=> CAST\(:vector AS vector\)/),
    {
      replacements: { vector: "[0.11,0.22,0.33]", k: 300 },
      type: QueryTypes.SELECT,
      transaction: "tx",
    },
  );
  expect(redisClient.set).toHaveBeenCalledWith(
    expect.stringMatching(/^search:embedding:/),
    "[0.11,0.22,0.33]",
    { EX: 86400 },
  );
  expect(redisClient.set).toHaveBeenCalledWith(
    expect.stringMatching(/^search:top:/),
    "[102,101,103]",
    { EX: 600 },
  );
  expect(asMock(Post.findAll).mock.calls[0][0]).toMatchObject({
    where: { id: [102, 101], safe: true },
  });
  expect(response.body).toEqual({
    posts: [
      searchPostRow(102, "Closest", "cats"),
      searchPostRow(101, "Second closest", "pets"),
    ],
    nextOffset: 2,
  });
});

test("top post search serves later pages from the cached ids without embedding or vector search", async () => {
  mockRedisCache({ "search:top:": "[5,6,7]" });
  asMock(Post.findAll).mockResolvedValue([searchPostRow(7, "Third", "cats")]);

  const response = await searchPosts({
    searchQuery: "cats",
    offset: 2,
    limit: 2,
    orderType: "TOP",
  });

  expect(response.statusCode).toBe(200);
  expect(generateEmbedding).not.toHaveBeenCalled();
  expect(sequelize.query).not.toHaveBeenCalled();
  expect(asMock(Post.findAll).mock.calls[0][0]).toMatchObject({
    where: { id: [7], safe: true },
  });
  expect(response.body).toEqual({
    posts: [searchPostRow(7, "Third", "cats")],
    nextOffset: null,
  });
});

test("top post search returns an empty result when nothing matches", async () => {
  mockRedisCache({ "search:top:": "[]" });

  const response = await searchPosts({
    searchQuery: "nothing",
    offset: 0,
    limit: 10,
    orderType: "TOP",
  });

  expect(response.statusCode).toBe(200);
  expect(Post.findAll).not.toHaveBeenCalled();
  expect(response.body).toEqual({ posts: [], nextOffset: null });
});

test("new post search returns text matches and the next cursor", async () => {
  const createdAt = new Date("2026-10-28T12:00:00.000Z");
  // limit + 1 rows: the extra row means there is another page
  const rows = [
    { id: 201, title: "New fox post", createdAt },
    { id: 200, title: "Older fox post", createdAt },
    { id: 199, title: "Extra row", createdAt },
  ];
  asMock(Post.findAll).mockResolvedValue(rows);
  asMock(Subreddit.findAll).mockResolvedValue([{ id: 9 }]);
  asMock(sequelize.query)
    .mockResolvedValueOnce(undefined) // SET LOCAL
    .mockResolvedValueOnce([]); // newest post ids per matched subreddit

  const response = await searchPosts({
    searchQuery: "fox",
    limit: 2,
    orderType: "NEW",
  });

  expect(response.statusCode).toBe(200);
  expect(response.body).toEqual({
    posts: [
      { id: 201, title: "New fox post", createdAt: createdAt.toISOString() },
      { id: 200, title: "Older fox post", createdAt: createdAt.toISOString() },
    ],
    nextCursor: { createdAt: createdAt.toISOString(), id: 200 },
  });
  expect(Post.count).not.toHaveBeenCalled();

  const options = asMock(Post.findAll).mock.calls[0][0];
  expect(options).toMatchObject({
    limit: 3,
    order: [
      ["createdAt", "DESC"],
      ["id", "DESC"],
    ],
    attributes: [
      "id",
      "title",
      "imageUrl",
      "upVotes",
      "downVotes",
      "commentCount",
      "createdAt",
    ],
    include: [{ model: expect.anything(), attributes: ["name", "iconUrl"] }],
  });
  expect(options.offset).toBeUndefined();
  expect(options.where[Op.and]).toBeUndefined();
  expect(options.transaction).toBe("tx");
  // indexable <% operators instead of word_similarity() calls, at the old 0.4 cutoff
  expect(sequelize.query).toHaveBeenCalledWith(
    "SET LOCAL pg_trgm.word_similarity_threshold = 0.4",
    { transaction: "tx" },
  );
  expect(asMock(Subreddit.findAll).mock.calls[0][0]).toMatchObject({
    where: { literal: `"subreddit"."name"::text %> 'fox'` },
    attributes: ["id"],
    order: [[{ literal: `"subreddit"."name"::text <->> 'fox'` }, "ASC"]],
    limit: 50,
    transaction: "tx",
  });
  expect(options.where[Op.or]).toEqual([
    { title: { [Op.iLike]: "%fox%" } },
    { literal: `'fox' <% "post"."title"` },
    { literal: `'fox' <% "post"."text"` },
  ]);
  expect(asMock(sequelize.query).mock.calls[1][1]).toMatchObject({
    replacements: { subredditIds: [9], take: 3 },
    transaction: "tx",
  });
  expect(sequelize.fn).not.toHaveBeenCalled();
});

const subredditRow = (id: number, name: string) => ({
  dataValues: {
    id,
    name,
    description: `${name} community`,
    memberCount: 10,
    iconUrl: null,
  },
  name,
});

test("subreddit search reads nearest names from the trigram index and pages with limit + 1 instead of a count", async () => {
  const rows = [
    subredditRow(301, "foxes"),
    subredditRow(302, "wildlife"),
    subredditRow(303, "extra row"),
  ];
  asMock(Subreddit.findAll).mockResolvedValue(rows);
  asMock(getOnlineSubredditUserCount).mockImplementation((name: string) =>
    name === "foxes" ? 5 : 2,
  );

  const response = await searchSubreddits({
    searchQuery: "Fox",
    offset: 2,
    limit: 2,
  });

  expect(response.statusCode).toBe(200);
  expect(response.body).toEqual({
    subreddits: [
      { ...rows[0].dataValues, onlineUserCount: 5 },
      { ...rows[1].dataValues, onlineUserCount: 2 },
    ],
    nextOffset: 4,
  });
  expect(Subreddit.count).not.toHaveBeenCalled();
  expect(sequelize.query).toHaveBeenCalledWith(
    "SET LOCAL pg_trgm.word_similarity_threshold = 0.2",
    { transaction: "tx" },
  );
  expect(asMock(Subreddit.findAll).mock.calls[0][0]).toMatchObject({
    where: { literal: `"subreddit"."name"::text %> 'Fox'` },
    attributes: ["id", "name", "description", "memberCount", "iconUrl"],
    order: [
      [{ literal: `"subreddit"."name"::text <->> 'Fox'` }, "ASC"],
      ["member_count", "DESC"],
      ["id", "ASC"],
    ],
    offset: 2,
    limit: 3,
    transaction: "tx",
  });
  expect(getOnlineSubredditUserCount).toHaveBeenCalledWith("foxes");
  expect(getOnlineSubredditUserCount).toHaveBeenCalledWith("wildlife");
});
