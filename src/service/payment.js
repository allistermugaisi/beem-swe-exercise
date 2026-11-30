const crypto = require("crypto");
const logger = require("../util/logger");

// MOCK payment provider. Like Mpesa or PayStack, it is idempotent on `idempotencyKey`:
// the same key always returns the same refund and never moves money twice.
const seen = new Map();

async function refund({ orderId, amount, idempotencyKey }) {
  if (seen.has(idempotencyKey)) return seen.get(idempotencyKey);

  const result = {
    refundId: `re_${crypto.createHash("sha1").update(idempotencyKey).digest("hex").slice(0, 14)}`,
    orderId,
    amount,
    status: "succeeded",
  };
  seen.set(idempotencyKey, result);
  logger.info("mock refund issued", {
    orderId,
    amount,
    refundId: result.refundId,
  });
  return result;
}

module.exports = { refund };
