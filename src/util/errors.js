/**
 * Typed application errors. The central error handler maps these to HTTP
 * responses, so controllers/services can just `throw` and never hand-roll
 * status codes (the old controller returned 500 for everything).
 */
class AppError extends Error {
  constructor(
    message,
    { status = 500, code = "INTERNAL_ERROR", details } = {},
  ) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

class ValidationError extends AppError {
  constructor(message = "Invalid request", details) {
    super(message, { status: 400, code: "VALIDATION_ERROR", details });
  }
}

class NotFoundError extends AppError {
  constructor(resource = "Resource") {
    super(`${resource} not found`, { status: 404, code: "NOT_FOUND" });
  }
}

class ConflictError extends AppError {
  constructor(message, code = "CONFLICT") {
    super(message, { status: 409, code });
  }
}

class UpstreamError extends AppError {
  constructor(message, { status = 502, code = "UPSTREAM_ERROR" } = {}) {
    super(message, { status, code });
  }
}

module.exports = {
  AppError,
  ValidationError,
  NotFoundError,
  ConflictError,
  UpstreamError,
};
