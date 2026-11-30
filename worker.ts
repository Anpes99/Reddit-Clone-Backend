// Entry point for the background worker process, which runs all BullMQ
// workers separately from the API so the two can be scaled independently.
import "dotenv/config";
import logger from "./utils/logger";
import { connectToDatabase, sequelize } from "./utils/db";
import { bullConnection } from "./utils/bullmq";
import { worker as moderationWorker } from "./workers/moderation.worker";

connectToDatabase();
logger.info("worker running");

// Stay under Kubernetes' default 30s terminationGracePeriodSeconds.
const SHUTDOWN_TIMEOUT_MS = 20000;
let shuttingDown = false;

const shutdown = async (signal: NodeJS.Signals) => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info({ signal }, "worker shutting down");

  const forceExit = setTimeout(() => {
    logger.error("worker graceful shutdown timed out, forcing exit");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  try {
    // Stops taking new jobs and waits for active ones to finish.
    await moderationWorker.close();
    await sequelize.close();
    await bullConnection.quit();
    logger.info("worker shutdown complete");
    process.exit(0);
  } catch (err) {
    logger.error({ err }, "error during worker shutdown");
    process.exit(1);
  }
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
