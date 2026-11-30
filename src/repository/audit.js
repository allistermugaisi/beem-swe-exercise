const { getCorrelationId } = require("../util/context");

async function record(
  db,
  {
    entityType,
    entityId,
    action,
    actor = null,
    before = null,
    after = null,
    metadata = null,
  },
) {
  await db.execute(
    `INSERT INTO audit_log (entity_type, entity_id, action, actor, correlation_id, before_state, after_state, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      entityType,
      String(entityId),
      action,
      actor,
      getCorrelationId() || null,
      before && JSON.stringify(before),
      after && JSON.stringify(after),
      metadata && JSON.stringify(metadata),
    ],
  );
}

module.exports = { record };
