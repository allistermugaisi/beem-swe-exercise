const logger = require("../util/logger");
const { AppError, NotFoundError } = require("../util/errors");

/** Express 4 doesn't catch async rejections; wrap handlers so errors reach the error middleware. */
const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

const notFoundHandler = (req, res, next) => next(new NotFoundError("Route"));

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  let appErr = err;
  if (err.type === "entity.parse.failed") {
    appErr = new AppError("Malformed JSON body", {
      status: 400,
      code: "BAD_JSON",
    });
  } else if (err.type === "entity.too.large") {
    appErr = new AppError("Payload too large", {
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
    });
  }

  if (appErr instanceof AppError) {
    if (appErr.status >= 500)
      logger.error("request_failed", {
        code: appErr.code,
        error: appErr.message,
      });
    return res.status(appErr.status).json({
      error: {
        code: appErr.code,
        message: appErr.message,
        details: appErr.details,
        correlationId: req.correlationId,
      },
    });
  }

  // Unknown error: log everything, tell the client nothing internal.
  logger.error("unhandled_error", { error: err.message, stack: err.stack });
  return res.status(500).json({
    error: {
      code: "INTERNAL_ERROR",
      message: "Internal server error",
      correlationId: req.correlationId,
    },
  });
}

module.exports = { asyncHandler, notFoundHandler, errorHandler };
