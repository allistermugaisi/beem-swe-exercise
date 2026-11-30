const axios = require("axios");
const { withRetry } = require("../util/retry");
const { getCorrelationId } = require("../util/context");
const logger = require("../util/logger");
const { UpstreamError } = require("../util/errors");

const TIMEOUT_MS = () =>
  Number(process.env.DELIVERY_PARTNER_TIMEOUT_MS) || 3000;
const RETRIES = () => Number(process.env.DELIVERY_PARTNER_RETRIES ?? 3);

// Retry only what could succeed next time: network failures, timeouts, 429, 5xx.
// A 4xx means *our request* is wrong; retrying it just hammers the partner.
function isRetryable(err) {
  if (!err.response) return true;
  const s = err.response.status;
  return s === 429 || s >= 500;
}

const mockEnabled = () => process.env.DELIVERY_PARTNER_MOCK === "true";

function headers(idempotencyKey) {
  return {
    "X-API-Key": process.env.DELIVERY_PARTNER_API_KEY,
    "Idempotency-Key": idempotencyKey, // a retried POST must not create 2 deliveries
    "X-Correlation-Id": getCorrelationId(),
  };
}

async function call(path, body, idempotencyKey, hooks = {}) {
  return withRetry(
    () =>
      axios.post(`${process.env.DELIVERY_PARTNER_API}${path}`, body, {
        headers: headers(idempotencyKey),
        timeout: TIMEOUT_MS(),
      }),
    {
      retries: RETRIES(),
      baseMs: 200,
      maxMs: 2000,
      shouldRetry: isRetryable,
      onRetry: (err, attempt, delay) =>
        logger.warn("partner call retry", {
          path,
          attempt,
          delayMs: delay,
          error: err.message,
        }),
      ...hooks,
    },
  );
}

/** @returns {{trackingNumber: string, partner: string}} */
async function assign({ orderId, pickupAddress, deliveryAddress }, hooks) {
  if (mockEnabled()) {
    return { trackingNumber: `MOCK-TRK-${orderId}`, partner: "mock_partner" };
  }
  try {
    const res = await call(
      "/assign",
      { orderId, pickupAddress, deliveryAddress },
      `assign-order-${orderId}`,
      hooks,
    );
    return {
      trackingNumber: res.data.trackingNumber,
      partner:
        res.data.partner || process.env.DELIVERY_PARTNER_NAME || "partner_a",
    };
  } catch (err) {
    throw new UpstreamError(`Delivery partner unavailable: ${err.message}`, {
      status: 503,
      code: "PARTNER_UNAVAILABLE",
    });
  }
}

async function cancel({ orderId, trackingNumber }, hooks) {
  if (mockEnabled()) return { cancelled: true };
  try {
    await call(
      "/cancel",
      { orderId, trackingNumber },
      `cancel-order-${orderId}`,
      hooks,
    );
    return { cancelled: true };
  } catch (err) {
    // 404/409 from the partner = already cancelled/unknown: the desired end state is reached.
    if (err.response && [404, 409].includes(err.response.status)) {
      logger.warn(
        "partner reports delivery already gone; treating as cancelled",
        { orderId, status: err.response.status },
      );
      return { cancelled: true };
    }
    throw new UpstreamError(`Delivery partner cancel failed: ${err.message}`, {
      status: 503,
      code: "PARTNER_UNAVAILABLE",
    });
  }
}

module.exports = { assign, cancel, isRetryable };
