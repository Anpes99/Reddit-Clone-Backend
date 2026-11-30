import http from "http";
import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import app from "./app";
import * as runtime from "./utils/runtime";
import logger from "./utils/logger";
import { sequelize } from "./utils/db";
import { redisClient } from "./utils/redis";
import { createSocketRedisAdapter } from "./utils/socketRedisAdapter";
import registerPostSocketHandlers from "./websockets/posts";
import registerLikeSocketHandlers from "./websockets/likes";
import {
  registerSubredditOnlineCountSocketHandlers,
  startSubredditOnlineCountBroadcast,
} from "./websockets/onlineCount";
import { startUpdateTopCommunitiesTask } from "./jobs/update-top-communities-task";
import "./workers/moderation.worker";
import type { AppServer, SocketUser } from "./websockets/types";

const server = http.createServer(app);
const io: AppServer = new Server(server, {
  adapter: createSocketRedisAdapter(),
});

io.use((socket, next) => {
  const token = socket.handshake.auth.token;

  try {
    const decoded = jwt.verify(token, process.env.SECRET as string);
    socket.data.user = decoded as SocketUser;
    next();
  } catch {
    socket.data.user = null;
    next();
  }
});

registerPostSocketHandlers(io);
registerLikeSocketHandlers(io);
registerSubredditOnlineCountSocketHandlers(io);
startSubredditOnlineCountBroadcast(io);

startUpdateTopCommunitiesTask();

const startServer = () => {
  const PORT = runtime.PORT || 3001;
  server.listen(PORT);
  logger.info("server running on port " + PORT);
};

startServer();

// Kubernetes sends SIGTERM before killing a pod and waits up to
// terminationGracePeriodSeconds (30s by default), so stay under that.
const SHUTDOWN_TIMEOUT_MS = 20000;
let shuttingDown = false;

const shutdown = async (signal: NodeJS.Signals) => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info({ signal }, "shutting down");

  const forceExit = setTimeout(() => {
    logger.error("graceful shutdown timed out, forcing exit");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  try {
    await new Promise<void>((resolve, reject) => {
      io.close((err) => (err ? reject(err) : resolve()));
    });
    await sequelize.close();
    if (redisClient.isOpen) {
      await redisClient.close();
    }
    logger.info("shutdown complete");
    process.exit(0);
  } catch (err) {
    logger.error({ err }, "error during shutdown");
    process.exit(1);
  }
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

export { io };
