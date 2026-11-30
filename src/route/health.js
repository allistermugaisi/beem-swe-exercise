const express = require("express");
const db = require("../config/db");
const logger = require("../util/logger");

module.exports = function healthRouter(app) {
  const router = express.Router();

  // Liveness: "is the process up?" Must NOT touch dependencies, or a DB blip makes the
  // orchestrator restart healthy pods or containers and turns a small outage into a big one.
  router.get("/healthz", (req, res) => res.json({ status: "ok" }));

  // Readiness: "should I receive traffic?" Checks the DB and drain state.
  router.get("/readyz", async (req, res) => {
    if (app.locals.shuttingDown)
      return res.status(503).json({ status: "shutting_down" });
    try {
      await db.ping();
      return res.json({ status: "ready" });
    } catch (err) {
      logger.warn("readiness check failed", { error: err.message });
      return res.status(503).json({ status: "not_ready" });
    }
  });
  return router;
};
