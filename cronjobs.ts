// Entry point for the scheduled-jobs process, run separately from the API
// and the BullMQ worker.
import "dotenv/config";
import cron from "node-cron";
import logger from "./utils/logger";
import { connectToDatabase, sequelize } from "./utils/db";
import { updateTopCommunities } from "./jobs/update-top-communities-task";

// Jobs currently running, so shutdown can wait for them to finish.
const running = new Set<Promise<void>>();

const runJob = (name: string, job: () => Promise<void>) => async () => {
  const run = job()
    .then(() => logger.info(`${name} completed`))
    .catch((err) => logger.error({ err }, `${name} failed`));
  running.add(run);
  try {
    await run;
  } finally {
    running.delete(run);
  }
};

connectToDatabase();

const tasks = [
  cron.schedule(
    "0 9 * * *", // daily at 09:00
    runJob("updateTopCommunities", updateTopCommunities),
    {
      name: "updateTopCommunities",
      timezone: "Europe/Helsinki",
      noOverlap: true,
    },
  ),
];

logger.info("cron jobs scheduled");

// Stay under Kubernetes' default 30s terminationGracePeriodSeconds.
const SHUTDOWN_TIMEOUT_MS = 20000;
let shuttingDown = false;

const shutdown = async (signal: NodeJS.Signals) => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info({ signal }, "cron shutting down");

  const forceExit = setTimeout(() => {
    logger.error("cron graceful shutdown timed out, forcing exit");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  try {
    await Promise.all(tasks.map((task) => task.stop()));
    await Promise.all(running);
    await sequelize.close();
    logger.info("cron shutdown complete");
    process.exit(0);
  } catch (err) {
    logger.error({ err }, "error during cron shutdown");
    process.exit(1);
  }
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
