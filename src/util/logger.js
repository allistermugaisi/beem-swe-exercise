const winston = require("winston");
const { getCorrelationId } = require("./context");

// Injects the current request's correlation id into every log line.
const withCorrelationId = winston.format((info) => {
  const id = getCorrelationId();
  if (id && !info.correlationId) info.correlationId = id;
  return info;
});

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || "info",
  format: winston.format.combine(
    withCorrelationId(),
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json(),
  ),
  transports: [
    new winston.transports.Console({ silent: process.env.NODE_ENV === "test" }),
  ],
});

module.exports = logger;
