const axios = require("axios");
const logger = require("../util/logger");
const { getCorrelationId } = require("../util/context");

/**
 * Notification senders THROW on failure (the old ones swallowed the error).
 * They are only called by the outbox worker, which owns retry/backoff, so a
 * failing notification service can never fail or slow a customer request.
 */
async function post(body) {
  try {
    await axios.post(process.env.NOTIFICATION_SERVICE_URL, body, {
      timeout: Number(process.env.NOTIFICATION_TIMEOUT_MS) || 2000,
      headers: { "X-Correlation-Id": getCorrelationId() },
    });
  } catch (err) {
    logger.error("notification send failed", {
      template: body.template,
      orderId: body.orderId,
      error: err.message,
    });
    throw err;
  }
}

const sendOrderConfirmation = (orderId) =>
  post({ template: "order_confirmation", orderId });
const sendStatusUpdate = (orderId, status) =>
  post({ template: "status_update", orderId, status });
const sendCancellation = (orderId, refund) =>
  post({ template: "order_cancelled", orderId, refund });

module.exports = { sendOrderConfirmation, sendStatusUpdate, sendCancellation };
