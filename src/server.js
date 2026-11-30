require("dotenv").config();
const http = require("http");
const app = require("./app");
const db = require("./config/db");
const outbox = require("./worker/outbox");
const logger = require("./util/logger");

const PORT = process.env.PORT || 3000;
const SHUTDOWN_TIMEOUT_MS = Number(process.env.SHUTDOWN_TIMEOUT_MS) || 10000;

(async () => {
  if (!process.env.JWT_SECRET) {
    logger.error("JWT_SECRET is required");
    process.exit(1);
  }

  try {
    await db.ping(5000); // fail fast at boot if the DB is unreachable
    logger.info("DB connected");
  } catch (err) {
    logger.error("DB unreachable at startup", { error: err.message });
    process.exit(1);
  }

  const server = http.createServer(app);
  const stopWorker =
    process.env.OUTBOX_WORKER === "false" ? async () => {} : outbox.start();
  server.listen(PORT, () => logger.info(`Listening on ${PORT}`));

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("shutdown started", { signal });
    app.locals.shuttingDown = true; // /readyz -> 503 so the LB stops sending traffic

    const force = setTimeout(() => {
      logger.error("shutdown timed out; forcing exit");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    force.unref();

    try {
      await new Promise((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      ); // drain in-flight requests
      if (server.closeIdleConnections) server.closeIdleConnections();
      await stopWorker();
      await db.closePool();
      logger.info("shutdown complete");
      process.exit(0);
    } catch (err) {
      logger.error("error during shutdown", { error: err.message });
      process.exit(1);
    }
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("unhandledRejection", (reason) =>
    logger.error("unhandledRejection", { reason: String(reason) }),
  );
})();
