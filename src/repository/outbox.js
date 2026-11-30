const { getCorrelationId } = require("../util/context");

async function enqueue(db, { eventType, aggregateId, payload }) {
  await db.execute(
    `INSERT INTO outbox_events (event_type, aggregate_id, payload, correlation_id) VALUES (?, ?, ?, ?)`,
    [
      eventType,
      String(aggregateId),
      JSON.stringify(payload),
      getCorrelationId() || null,
    ],
  );
}

/**
 * Claims a batch. SKIP LOCKED lets several workers poll concurrently without blocking each other
 * or double-sending.
 * The lease (locked_until) recovers events from crashed workers.
 */
async function claimBatch(db, limit, leaseSeconds = 60) {
  const [rows] = await db.query(
    `SELECT * FROM outbox_events
         WHERE (status = 'pending' AND next_attempt_at <= NOW(3))
            OR (status = 'processing' AND locked_until < NOW(3))
         ORDER BY id LIMIT ? FOR UPDATE SKIP LOCKED`,
    [limit],
  );
  if (rows.length) {
    await db.query(
      `UPDATE outbox_events SET status = 'processing', locked_until = NOW(3) + INTERVAL ? SECOND WHERE id IN (?)`,
      [leaseSeconds, rows.map((r) => r.id)],
    );
  }
  return rows;
}

async function markSent(db, id) {
  await db.execute(
    `UPDATE outbox_events SET status = 'sent', locked_until = NULL, last_error = NULL WHERE id = ?`,
    [id],
  );
}

async function markFailed(
  db,
  id,
  attempts,
  error,
  { maxAttempts = 8, baseSeconds = 5 } = {},
) {
  const dead = attempts >= maxAttempts;
  const delay = Math.min(3600, baseSeconds * 2 ** attempts);
  await db.execute(
    `UPDATE outbox_events
         SET status = ?, attempts = ?, last_error = ?, locked_until = NULL,
             next_attempt_at = NOW(3) + INTERVAL ? SECOND
         WHERE id = ?`,
    [
      dead ? "dead" : "pending",
      attempts,
      String(error).slice(0, 255),
      delay,
      id,
    ],
  );
  return dead;
}

module.exports = {
  enqueue,
  claimBatch,
  markSent,
  markFailed,
  getCorrelationId,
};
