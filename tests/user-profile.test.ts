import "express-async-errors";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import { Op, QueryTypes } from "sequelize";

jest.mock("../models/index", () => ({
  User: {
    findOne: jest.fn(),
  },
  Post: {
    findAll: jest.fn(),
    count: jest.fn(),
  },
  Subreddit: {},
  Comment: {
    findAll: jest.fn(),
    count: jest.fn(),
  },
  UserSubreddits: {
    count: jest.fn(),
  },
  PasswordResetToken: {},
}));

jest.mock("../utils/db", () => ({
  sequelize: {
    query: jest.fn(),
    literal: jest.fn((sql) => ({ literal: sql })),
    escape: jest.fn(
      (value: unknown) =>
        `'${value instanceof Date ? value.toISOString() : String(value)}'`,
    ),
  },
}));

jest.mock("../config/subreddit-moderator-permissions", () => ({
  hasSubredditPermission: jest.fn(),
}));

jest.mock("../utils/middleware/middleware", () =>
  jest.requireActual("../utils/middleware/middleware"),
);

jest.mock("../utils/middleware/requestRateLimiters", () => ({
  signUpLimiter: (req: Request, res: Response, next: NextFunction) => next(),
  signUpPerDayLimiter: (req: Request, res: Response, next: NextFunction) =>
    next(),
}));

jest.mock("../constants/user.constant", () => ({
  USER_PAGE_CONTENT_TYPES: {
    POSTS: "posts",
    COMMENTS: "comments",
    OVERVIEW: "overview",
  },
  USER_PAGE_CONTENT_SORT_BY_TYPES: {
    NEW: "new",
    TOP: "top",
  },
}));

jest.mock("../constants/sort-order.constant", () => ({
  SORT_ORDER: {
    ASC: "ASC",
    DESC: "DESC",
  },
}));

jest.mock("../queries/user/getUserPageOverviewPageFeedQuery", () => ({
  getUserPageOverviewPageFeedQuery: "overview-feed-query",
}));

jest.mock("../utils/email", () => ({
  sendVerificationEmail: jest.fn(),
  sendPasswordResetEmail: jest.fn(),
  hashPasswordResetToken: jest.fn(),
}));

import { User, Post, Comment, UserSubreddits } from "../models/index";
import { sequelize } from "../utils/db";
import usersRouter from "../controllers/users";
import { errorHandler } from "../utils/middleware/middleware";

const asMock = (fn: unknown) => fn as jest.Mock;

const app = express();
app.use(express.json());
app.use("/users", usersRouter);
app.use(errorHandler);

type TestResponse = {
  statusCode?: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
};

let server: http.Server;

const getJson = (path: string) =>
  new Promise<TestResponse>((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port: (server.address() as AddressInfo).port,
        path,
        method: "GET",
        headers: { Connection: "close" },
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
    request.end();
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

describe("GET /users/:username profile", () => {
  it("returns profile details and contribution counts", async () => {
    const createdAt = "2024-01-02T03:04:05.000Z";
    asMock(User.findOne).mockResolvedValue({
      id: 12,
      username: "test-user",
      introduction: "Hello",
      avatarImageUrl: "https://example.test/avatar.png",
      profilePageBackgroundImageUrl: "https://example.test/background.png",
      createdAt,
      karma: 42,
      subredditsModerated: [
        {
          name: "subreddit123",
          iconUrl: "https://example.test/icon.png",
          subredditModerators: { role: "owner" },
        },
      ],
    });
    asMock(UserSubreddits.count).mockResolvedValue(3);
    asMock(sequelize.query).mockResolvedValue([{ totalcount: "9" }]);

    const response = await getJson("/users/test-user");

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      username: "test-user",
      introduction: "Hello",
      avatarImageUrl: "https://example.test/avatar.png",
      profilePageBackgroundImageUrl: "https://example.test/background.png",
      createdAt,
      subredditsJoinedCount: 3,
      contributionsCount: "9",
      karma: 42,
      moderatedSubreddits: [
        {
          name: "subreddit123",
          iconUrl: "https://example.test/icon.png",
          role: "owner",
        },
      ],
    });
    expect(UserSubreddits.count).toHaveBeenCalledWith({
      where: { userId: 12 },
    });
    expect(sequelize.query).toHaveBeenCalledWith(
      expect.stringContaining("COUNT(*) FROM posts"),
      {
        replacements: { userId: 12 },
        type: QueryTypes.SELECT,
      },
    );
  });

  it("returns 404 for an unknown profile", async () => {
    asMock(User.findOne).mockResolvedValue(null);

    const response = await getJson("/users/missing-user");

    expect(response.statusCode).toBe(404);
    expect(response.body).toEqual({
      code: "USER_NOT_FOUND",
      message: "user not found",
      details: {},
    });
    expect(UserSubreddits.count).not.toHaveBeenCalled();
    expect(sequelize.query).not.toHaveBeenCalled();
  });
});

describe("GET /users/:username/feed", () => {
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  const cursorQuery = (cursor: Record<string, string | number>) =>
    Object.entries(cursor)
      .map(([key, value]) => `&cursor[${key}]=${value}`)
      .join("");

  beforeEach(() => {
    asMock(User.findOne).mockResolvedValue({ id: 12, username: "test-user" });
  });

  it("returns the user's newest posts and the next cursor", async () => {
    const posts = Array.from({ length: 11 }, (_, i) => ({
      id: 30 - i,
      title: `Post ${30 - i}`,
      upVotes: 0,
      downVotes: 0,
      createdAt,
    }));
    asMock(Post.findAll).mockResolvedValue(posts);

    const response = await getJson(
      "/users/test-user/feed?contentType=posts&sortByType=new",
    );

    expect(response.statusCode).toBe(200);
    expect(response.body.feedItems).toHaveLength(10);
    expect(response.body.feedItems[0]).toEqual({
      data: { ...posts[0], createdAt: createdAt.toISOString() },
      type: "post",
    });
    expect(response.body.nextCursor).toEqual({
      createdAt: createdAt.toISOString(),
      id: 21,
    });
    expect(Post.findAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 12, safe: true },
        order: [
          ["createdAt", "DESC"],
          ["id", "DESC"],
        ],
        limit: 11,
        include: expect.arrayContaining([
          {
            model: User,
            attributes: ["username"],
            where: { username: "test-user" },
            required: true,
          },
        ]),
      }),
    );
    expect(Post.count).not.toHaveBeenCalled();
  });

  it("orders top posts by score and returns a cursor with the score", async () => {
    const posts = Array.from({ length: 11 }, (_, i) => ({
      id: 30 - i,
      upVotes: 20 - i,
      downVotes: 1,
      createdAt,
    }));
    asMock(Post.findAll).mockResolvedValue(posts);

    const response = await getJson(
      "/users/test-user/feed?contentType=posts&sortByType=top",
    );

    expect(response.statusCode).toBe(200);
    expect(response.body.feedItems).toHaveLength(10);
    expect(response.body.nextCursor).toEqual({
      score: 10,
      createdAt: createdAt.toISOString(),
      id: 21,
    });
    expect(Post.findAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 12, safe: true },
        order: [
          [{ literal: '"up_votes"-"down_votes"' }, "DESC"],
          ["createdAt", "DESC"],
          ["id", "DESC"],
        ],
        limit: 11,
      }),
    );
  });

  it("continues top comments after the cursor", async () => {
    const comment = {
      get: jest.fn(() => ({
        id: 31,
        text: "A comment",
        post: {
          id: 21,
          subreddit: { name: "testing", iconUrl: null },
        },
        comment: null,
      })),
      post: {
        id: 21,
        subreddit: { name: "testing", iconUrl: null },
      },
      comment: null,
    };
    asMock(Comment.findAll).mockResolvedValue([comment]);

    const response = await getJson(
      "/users/test-user/feed?contentType=comments&sortByType=top" +
        cursorQuery({ score: -2, createdAt: createdAt.toISOString(), id: 40 }),
    );

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      feedItems: [
        {
          data: {
            id: 31,
            text: "A comment",
            post: {
              id: 21,
              subreddit: { name: "testing", iconUrl: null },
            },
            comment: null,
            subreddit: { name: "testing", iconUrl: null },
          },
          type: "comment",
        },
      ],
      nextCursor: null,
    });
    expect(comment.get).toHaveBeenCalledWith({ plain: true });
    expect(Comment.findAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: 12,
          [Op.and]: [
            {
              literal:
                '("comment"."up_votes" - "comment"."down_votes", "comment"."created_at", "comment"."id") < (-2, \'2026-01-01T00:00:00.000Z\', 40)',
            },
          ],
        },
        order: [
          [{ literal: 'comment."up_votes"-comment."down_votes"' }, "DESC"],
          ["createdAt", "DESC"],
          ["id", "DESC"],
        ],
        limit: 11,
      }),
    );
    expect(Comment.count).not.toHaveBeenCalled();
  });

  it("returns overview items after the cursor", async () => {
    const overviewRows = [
      {
        data: { id: 21, title: "A post" },
        id: 21,
        type: "post",
        subreddit: { name: "testing", iconUrl: null },
        user: { username: "test-user" },
        post: null,
        createdAt,
      },
    ];
    asMock(sequelize.query).mockResolvedValueOnce(overviewRows);

    const response = await getJson(
      "/users/test-user/feed?contentType=overview" +
        cursorQuery({
          createdAt: createdAt.toISOString(),
          type: "comment",
          id: 40,
        }),
    );

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      feedItems: [
        {
          data: {
            id: 21,
            title: "A post",
            subreddit: { name: "testing", iconUrl: null },
            user: { username: "test-user" },
            post: null,
          },
          type: "post",
        },
      ],
      nextCursor: null,
    });
    expect(sequelize.query).toHaveBeenCalledTimes(1);
    expect(sequelize.query).toHaveBeenCalledWith("overview-feed-query", {
      replacements: {
        userId: 12,
        hasCursor: true,
        cursorCreatedAt: createdAt,
        cursorType: "comment",
        cursorId: 40,
        limit: 11,
      },
      type: QueryTypes.SELECT,
    });
  });

  it("returns 404 when the feed user does not exist", async () => {
    asMock(User.findOne).mockResolvedValue(null);

    const response = await getJson(
      "/users/missing-user/feed?contentType=posts",
    );

    expect(response.statusCode).toBe(404);
    expect(response.body).toEqual({
      code: "USER_NOT_FOUND",
      message: "user not found",
      details: {},
    });
    expect(Post.findAll).not.toHaveBeenCalled();
    expect(Comment.findAll).not.toHaveBeenCalled();
    expect(sequelize.query).not.toHaveBeenCalled();
  });
});
