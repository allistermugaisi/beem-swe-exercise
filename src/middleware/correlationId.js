const { v4: uuidv4 } = require("uuid");
const { runWithContext } = require("../util/context");
const logger = require("../util/logger");

const SAFE_ID = /^[A-Za-z0-9._-]{8,64}$/;

/** Accepts an inbound X-Correlation-Id (if well-formed) or mints one, echoes it back,
 *  and exposes it to every log line + outbound call via AsyncLocalStorage. */
function correlationId(req, res, next) {
  const inbound = req.headers["x-correlation-id"];
  const id =
    typeof inbound === "string" && SAFE_ID.test(inbound) ? inbound : uuidv4();
  req.correlationId = id;
  res.setHeader("X-Correlation-Id", id);
  runWithContext({ correlationId: id }, next);
}

function requestLogger(req, res, next) {
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    logger.info("http_request", {
      method: req.method,
      path: req.originalUrl.split("?")[0],
      status: res.statusCode,
      durationMs: Number(process.hrtime.bigint() - start) / 1e6,
    });
  });
  next();
}

module.exports = { correlationId, requestLogger };
