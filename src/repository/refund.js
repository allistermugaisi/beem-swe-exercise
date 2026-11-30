async function findByOrderId(db, orderId) {
  const [rows] = await db.execute("SELECT * FROM refunds WHERE order_id = ?", [
    orderId,
  ]);
  return rows[0] || null;
}

/** INSERT IGNORE + UNIQUE(order_id): a second attempt is a no-op instead of a second refund row. */
async function insertOnce(db, { orderId, providerRefundId, amount }) {
  const [res] = await db.execute(
    `INSERT IGNORE INTO refunds (order_id, provider_refund_id, amount) VALUES (?, ?, ?)`,
    [orderId, providerRefundId, amount],
  );
  return res.affectedRows === 1;
}

module.exports = { findByOrderId, insertOnce };
