import type { AppServer, SocketUser } from "./types";
import type Subreddit from "../models/Subreddit";
import { redisClient } from "../utils/redis";
import logger from "../utils/logger";

const ONLINE_TIMEOUT_MS = 60_000;

const KEY_TTL_SECONDS = (ONLINE_TIMEOUT_MS / 1000) * 2;
const BROADCAST_INTERVAL_MS = 5000;
const ROOM_PREFIX = "subreddit:";

const presenceKey = (subredditName: Subreddit["name"]) =>
  `online:subreddit:${subredditName}`;

const refreshPresence = async (
  userId: SocketUser["id"],
  subredditName: Subreddit["name"],
) => {
  const key = presenceKey(subredditName);
  await redisClient
    .multi()
    .zAdd(key, { score: Date.now(), value: String(userId) })
    .expire(key, KEY_TTL_SECONDS)
    .exec();
};

const leaveSubreddit = async (
  userId: SocketUser["id"] | undefined,
  subredditName: Subreddit["name"],
) => {
  if (userId === undefined) return;
  await redisClient.zRem(presenceKey(subredditName), String(userId));
};

export const getOnlineSubredditUserCount = async (
  subredditName: Subreddit["name"],
): Promise<number> => {
  const key = presenceKey(subredditName);
  const [, count] = await redisClient
    .multi()
    .zRemRangeByScore(key, "-inf", Date.now() - ONLINE_TIMEOUT_MS)
    .zCard(key)
    .exec();
  return Number(count) || 0;
};

// Rooms this instance has sockets in. With the Redis adapter, adapter.rooms
// only contains local rooms.
const getLocalSubredditNames = (io: AppServer) => {
  const names: Subreddit["name"][] = [];
  for (const room of io.of("/").adapter.rooms.keys()) {
    if (room.startsWith(ROOM_PREFIX))
      names.push(room.slice(ROOM_PREFIX.length));
  }
  return names;
};

const publishCount = async (
  io: AppServer,
  subredditName: Subreddit["name"],
) => {
  const count = await getOnlineSubredditUserCount(subredditName);
  io.local
    .to(`${ROOM_PREFIX}${subredditName}`)
    .emit("subreddit:online-count", count);
};

const logPresenceError = (err: unknown, event: string) => {
  logger.error({ err, event }, "Subreddit presence update failed");
};

export const registerSubredditOnlineCountSocketHandlers = (io: AppServer) => {
  io.on("connection", (socket) => {
    const userId = socket.data?.user?.id;
    let currentSubredditName: Subreddit["name"] | null = null;

    socket.on("subreddit:view", async ({ subredditName }) => {
      if (typeof subredditName !== "string" || !subredditName) return;

      try {
        if (currentSubredditName) {
          const previous = currentSubredditName;

          await socket.leave(`${ROOM_PREFIX}${previous}`);
          await leaveSubreddit(userId, previous);
          await publishCount(io, previous);
        }

        currentSubredditName = subredditName;

        await socket.join(`${ROOM_PREFIX}${subredditName}`);
        if (userId) {
          await refreshPresence(userId, subredditName);
        }

        await publishCount(io, subredditName);
      } catch (err) {
        logPresenceError(err, "subreddit:view");
      }
    });

    socket.on("presence:refresh", async () => {
      if (!currentSubredditName || !userId) return;

      try {
        await refreshPresence(userId, currentSubredditName);
      } catch (err) {
        logPresenceError(err, "presence:refresh");
      }
    });

    socket.on("disconnect", async () => {
      if (!currentSubredditName) return;

      const subredditName = currentSubredditName;

      try {
        await leaveSubreddit(userId, subredditName);
        await publishCount(io, subredditName);
      } catch (err) {
        logPresenceError(err, "disconnect");
      }
    });
  });
};

export const startSubredditOnlineCountBroadcast = (io: AppServer) => {
  setInterval(() => {
    for (const subredditName of getLocalSubredditNames(io)) {
      publishCount(io, subredditName).catch((err) =>
        logPresenceError(err, "broadcast"),
      );
    }
  }, BROADCAST_INTERVAL_MS);
};
