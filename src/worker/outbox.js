const { getPool, withTransaction } = require("../config/db");
const outboxRepo = require("../repository/outbox");
const notification = require("../service/notification");
const logger = require("../util/logger");
const { runWithContext } = require("../util/context");

const HANDLERS = {
  "order.confirmation": (p) => notification.sendOrderConfirmation(p.orderId),
  "order.status_updated": (p) =>
    notification.sendStatusUpdate(p.orderId, p.status),
  "order.cancelled": (p) => notification.sendCancellation(p.orderId, p.refund),
};

async function processBatch(batchSize = 10) {
  const events = await withTransaction((conn) =>
    outboxRepo.claimBatch(conn, batchSize),
  );
  const pool = getPool();

  for (const ev of events) {
    // Re-attach the originating request's correlation id so logs line up across the async hop.
    await runWithContext(
      { correlationId: ev.correlation_id || undefined },
      async () => {
        try {
          const handler = HANDLERS[ev.event_type];
          if (!handler) throw new Error(`no handler for ${ev.event_type}`);
          const payload =
            typeof ev.payload === "string"
              ? JSON.parse(ev.payload)
              : ev.payload;
          await handler(payload);
          await outboxRepo.markSent(pool, ev.id);
        } catch (err) {
          const dead = await outboxRepo.markFailed(
            pool,
            ev.id,
            ev.attempts + 1,
            err.message,
          );
          logger[dead ? "error" : "warn"]("outbox event failed", {
            eventId: ev.id,
            type: ev.event_type,
            attempts: ev.attempts + 1,
            dead,
            error: err.message,
          });
        }
      },
    );
  }
  return events.length;
}

// Non-overlapping polling loop (setTimeout chain, not setInterval) with a clean stop().
function start({
  intervalMs = Number(process.env.OUTBOX_POLL_MS) || 2000,
} = {}) {
  let stopped = false;
  let timer;
  let inFlight = Promise.resolve();

  const tick = () => {
    inFlight = processBatch()
      .catch((err) =>
        logger.error("outbox tick failed", { error: err.message }),
      )
      .then((n) => {
        if (!stopped) timer = setTimeout(tick, n ? 0 : intervalMs);
      });
  };
  tick();

  return async function stop() {
    stopped = true;
    clearTimeout(timer);
    await inFlight;
  };
}

module.exports = { start, processBatch };
