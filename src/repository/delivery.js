const TERMINAL = ["delivered", "failed", "cancelled"];

async function findById(db, id, { forUpdate = false } = {}) {
  const [rows] = await db.execute(
    `SELECT * FROM deliveries WHERE id = ?${forUpdate ? " FOR UPDATE" : ""}`,
    [id],
  );
  return rows[0] || null;
}

async function findByOrderId(db, orderId, { forUpdate = false } = {}) {
  const [rows] = await db.execute(
    `SELECT * FROM deliveries WHERE order_id = ?${forUpdate ? " FOR UPDATE" : ""}`,
    [orderId],
  );
  return rows[0] || null;
}

/** Creates the delivery row for an order if missing. UNIQUE(order_id) makes this race-safe and idempotent. */
async function ensureForOrder(db, orderId) {
  await db.execute(
    `INSERT INTO deliveries (order_id, status) VALUES (?, 'pending')
         ON DUPLICATE KEY UPDATE id = id`,
    [orderId],
  );
  return findByOrderId(db, orderId);
}

async function markAssigned(db, id, { partner, trackingNumber }) {
  await db.execute(
    `UPDATE deliveries
         SET status = 'assigned', delivery_partner = ?, tracking_number = ?,
             assigned_at = NOW(3), failure_reason = NULL, delivery_attempts = delivery_attempts + 1
         WHERE id = ?`,
    [partner, trackingNumber || null, id],
  );
}

async function recordFailedAttempt(db, id, reason) {
  await db.execute(
    `UPDATE deliveries SET delivery_attempts = delivery_attempts + 1, failure_reason = ? WHERE id = ?`,
    [String(reason).slice(0, 255), id],
  );
}

// completed_at is only set for terminal states (the original stamped it on EVERY update).
async function updateStatus(db, id, status, failureReason = null) {
  const terminal = TERMINAL.includes(status);
  await db.execute(
    `UPDATE deliveries
         SET status = ?, failure_reason = COALESCE(?, failure_reason),
             completed_at = ${terminal ? "NOW(3)" : "completed_at"}
         WHERE id = ?`,
    [status, failureReason, id],
  );
}

module.exports = {
  findById,
  findByOrderId,
  ensureForOrder,
  markAssigned,
  recordFailedAttempt,
  updateStatus,
  TERMINAL,
};
