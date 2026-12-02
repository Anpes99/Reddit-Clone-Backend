import { Redis } from "ioredis";
import { createAdapter } from "@socket.io/redis-adapter";
import logger from "./logger";

export const createSocketRedisAdapter = () => {
  const pubClient = new Redis(process.env.REDIS_URI as string);

  const subClient = pubClient.duplicate();

  pubClient.on("error", (err) => {
    logger.error({ err }, "Socket.IO Redis pub client error");
  });
  subClient.on("error", (err) => {
    logger.error({ err }, "Socket.IO Redis sub client error");
  });

  return createAdapter(pubClient, subClient);
};
