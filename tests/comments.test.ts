import "express-async-errors";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { Op } from "sequelize";
import type { NextFunction, Request, Response } from "express";

jest.mock("../models/index", () => ({
  Comment: {
    findByPk: jest.fn(),
    findAll: jest.fn(),
    create: jest.fn(),
  },
  Post: {
    findOne: jest.fn(),
  },
  User: {},
}));

jest.mock("../utils/db", () => ({
  sequelize: {
    literal: jest.fn((sql: string) => ({ val: sql })),
    escape: jest.fn((value: Date) => `'${value.toISOString()}'`),
  },
}));

jest.mock("../config/subreddit-moderator-permissions", () => ({
  hasSubredditPermission: jest.fn(),
}));

jest.mock("../utils/middleware/middleware", () => {
  const actual = jest.requireActual("../utils/middleware/middleware");
  return {
    ...actual,
    requireAuth: (req: Request, res: Response, next: NextFunction) => {
      req.user = { id: 12, username: "test-user" };
      next();
    },
  };
});

jest.mock("../utils/middleware/requestRateLimiters", () => ({
  createCommentRequestLimiter: (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => next(),
}));

import { Comment, Post } from "../models/index";
import { User } from "../models/index";
import commentRouter from "../controllers/comments";
import { errorHandler } from "../utils/middleware/middleware";

const asMock = (fn: unknown) => fn as jest.Mock;

const app = express();
app.use(express.json());
app.use(commentRouter);
app.use(errorHandler);

type TestResponse = {
  statusCode?: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
};

let server: http.Server;

const request = (method: string, path: string, payload?: unknown) =>
  new Promise<TestResponse>((resolve, reject) => {
    const body = payload === undefined ? "" : JSON.stringify(payload);
    const httpRequest = http.request(
      {
        host: "127.0.0.1",
        port: (server.address() as AddressInfo).port,
        path,
        method,
        headers: {
          ...(payload === undefined
            ? {}
            : {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(body),
              }),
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

    httpRequest.on("error", reject);
    httpRequest.end(body);
  });

const postComment = (payload: unknown) => request("POST", "/", payload);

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

test("returns 404 and does not create a reply when the parent comment ID is invalid", async () => {
  asMock(Comment.findByPk).mockResolvedValue(null);

  const response = await postComment({
    text: "A reply to a missing parent",
    directReplyToPost: false,
    commentId: 9999,
    subredditId: 3,
    postId: 17,
  });

  expect(response.statusCode).toBe(404);
  expect(response.body).toEqual({
    code: "PARENT_COMMENT_NOT_FOUND",
    message: "Parent comment not found.",
    details: {},
  });
  expect(Comment.findByPk).toHaveBeenCalledWith(9999);
  expect(Comment.create).not.toHaveBeenCalled();
});

test("creates a top-level comment using the authenticated user's ID", async () => {
  asMock(Comment.create).mockResolvedValue({ id: 21 });

  const response = await postComment({
    text: "A new top-level comment",
    directReplyToPost: true,
    subredditId: 3,
    postId: 17,
  });

  expect(response.statusCode).toBe(200);
  expect(response.body).toBe("comment created");
  expect(Comment.findByPk).not.toHaveBeenCalled();
  expect(Comment.create).toHaveBeenCalledWith({
    text: "A new top-level comment",
    directReplyToPost: true,
    commentId: undefined,
    userId: 12,
    postId: 17,
  });
});

test("rejects a client-supplied user ID", async () => {
  const response = await postComment({
    text: "A comment",
    directReplyToPost: true,
    subredditId: 3,
    postId: 17,
    userId: 99,
  });

  expect(response.statusCode).toBe(400);
  expect(response.body.code).toBe("VALIDATION_FAILED");
  expect(Comment.create).not.toHaveBeenCalled();
});

test("creates a reply when its parent comment exists", async () => {
  asMock(Comment.findByPk).mockResolvedValue({ id: 44, postId: 17 });
  asMock(Comment.create).mockResolvedValue({ id: 45 });

  const response = await postComment({
    text: "A reply",
    directReplyToPost: false,
    commentId: 44,
    subredditId: 3,
    postId: 17,
  });

  expect(response.statusCode).toBe(200);
  expect(response.body).toBe("comment created");
  expect(Comment.findByPk).toHaveBeenCalledWith(44);
  expect(Comment.create).toHaveBeenCalledWith({
    text: "A reply",
    directReplyToPost: false,
    commentId: 44,
    userId: 12,
    postId: 17,
  });
});

test("rejects a reply whose parent comment belongs to a different post", async () => {
  asMock(Comment.findByPk).mockResolvedValue({ id: 44, postId: 18 });

  const response = await postComment({
    text: "A reply on the wrong post",
    directReplyToPost: false,
    commentId: 44,
    subredditId: 3,
    postId: 17,
  });

  expect(response.statusCode).toBe(400);
  expect(response.body).toEqual({
    code: "WRONG_COMMENT_POST",
    message: "Parent comment belongs to a different post.",
    details: {},
  });
  expect(Comment.create).not.toHaveBeenCalled();
});

test("returns a single 500 response when comment creation fails", async () => {
  asMock(Comment.create).mockRejectedValue(new Error("database unavailable"));

  const response = await postComment({
    text: "A comment that fails to save",
    directReplyToPost: true,
    subredditId: 3,
    postId: 17,
  });

  expect(response.statusCode).toBe(500);
  expect(response.body).toEqual({
    code: "INTERNAL_SERVER_ERROR",
    message: "something went wrong",
    details: {},
  });
});

test("retrieves replies for a parent comment with author details", async () => {
  const replies = [
    { id: 51, text: "First reply" },
    { id: 52, text: "Second reply" },
  ];
  asMock(Comment.findAll).mockResolvedValue(replies);

  const response = await request("GET", "/moreComments/44");

  expect(response.statusCode).toBe(200);
  expect(response.body).toEqual(replies);
  expect(Comment.findAll).toHaveBeenCalledWith({
    where: { commentId: "44" },
    include: [
      {
        model: User,
        attributes: ["username", "avatarImageUrl"],
        required: true,
      },
    ],
    order: [
      [
        expect.objectContaining({
          val: '"comment"."up_votes" - "comment"."down_votes"',
        }),
        "DESC",
      ],
      ["createdAt", "ASC"],
    ],
  });
});

describe("GET /post/:postId", () => {
  const makeComments = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      id: 100 - i,
      upVotes: 5,
      downVotes: 1,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 30 - i)),
    }));

  beforeEach(() => {
    asMock(Post.findOne).mockResolvedValue({ id: 56 });
  });

  it("returns the first 20 top comments and the next cursor", async () => {
    asMock(Comment.findAll).mockResolvedValue(makeComments(21));

    const response = await request("GET", "/post/56");

    expect(response.statusCode).toBe(200);
    expect(response.body.comments).toHaveLength(20);
    expect(response.body.nextCursor).toEqual({
      score: 4,
      createdAt: "2026-01-01T00:00:11.000Z",
      id: 81,
    });
    expect(Comment.findAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { postId: 56, directReplyToPost: true },
        order: [
          [{ val: '"comment"."up_votes"-"comment"."down_votes"' }, "DESC"],
          [
            { val: `date_trunc('milliseconds', "comment"."created_at")` },
            "DESC",
          ],
          ["id", "DESC"],
        ],
        limit: 21,
      }),
    );
  });

  it("pages oldest comments forwards in time", async () => {
    asMock(Comment.findAll).mockResolvedValue([]);

    const response = await request(
      "GET",
      "/post/56?sortBy=createdAt&order=ASC&cursor[createdAt]=2026-01-01T00:00:11.000Z&cursor[id]=81",
    );

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({ comments: [], nextCursor: null });
    const { where, order } = asMock(Comment.findAll).mock.calls[0][0];
    expect(where[Op.and]).toEqual([
      {
        val: '(date_trunc(\'milliseconds\', "comment"."created_at"), "comment"."id") > (\'2026-01-01T00:00:11.000Z\', 81)',
      },
    ]);
    expect(order).toEqual([
      [{ val: `date_trunc('milliseconds', "comment"."created_at")` }, "ASC"],
      ["id", "ASC"],
    ]);
  });
});
