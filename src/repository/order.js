// Every function takes `db` (the pool, or a transaction connection) as first arg so
// the service layer decides the transaction boundary, not the repository.

async function insertOrder(db, o) {
  const [res] = await db.execute(
    `INSERT INTO orders (user_id, status, total_amount, payment_method, payment_status,
                             address_street, address_city, address_state, address_zip,
                             address_country, instructions)
         VALUES (?, 'pending', ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
    [
      o.userId,
      o.totalAmount,
      o.paymentMethod,
      o.address.street,
      o.address.city,
      o.address.state,
      o.address.zip,
      o.address.country,
      o.instructions,
    ],
  );
  return res.insertId;
}

// One multi-row INSERT instead of one round trip per item.
async function insertItems(db, orderId, items) {
  const rows = items.map((i) => [
    orderId,
    i.productId,
    i.productName,
    i.quantity,
    (i.unitPriceCents / 100).toFixed(2),
    ((i.unitPriceCents * i.quantity) / 100).toFixed(2),
  ]);
  await db.query(
    `INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price, subtotal)
         VALUES ?`,
    [rows],
  );
}

async function findById(db, id, { forUpdate = false } = {}) {
  const [rows] = await db.execute(
    `SELECT * FROM orders WHERE id = ?${forUpdate ? " FOR UPDATE" : ""}`,
    [id],
  );
  return rows[0] || null;
}

async function findItemsByOrderIds(db, orderIds) {
  if (orderIds.length === 0) return [];
  // `query` (not `execute`) because mysql2 expands `IN (?)` arrays client-side.
  const [rows] = await db.query(
    "SELECT * FROM order_items WHERE order_id IN (?) ORDER BY id",
    [orderIds],
  );
  return rows;
}

/**
 * Keyset (cursor) pagination on the primary key: WHERE id < :cursor ORDER BY id DESC.
 * Cost is O(limit) via the PK/secondary index no matter how deep the page is,
 * whereas OFFSET n must walk and discard n rows. Fetches limit+1 to know if there is a next page.
 */
async function list(db, { limit, cursorId, status, userId }) {
  const where = [];
  const params = [];
  if (cursorId) {
    where.push("id < ?");
    params.push(cursorId);
  }
  if (status) {
    where.push("status = ?");
    params.push(status);
  }
  if (userId) {
    where.push("user_id = ?");
    params.push(userId);
  }
  params.push(limit + 1);
  // `query` + numeric LIMIT: avoids the prepared-statement "Incorrect arguments" quirk
  // with LIMIT ? on MySQL >= 8.0.22. Values are escaped by mysql2 and validated upstream.
  const [rows] = await db.query(
    `SELECT * FROM orders ${where.length ? "WHERE " + where.join(" AND ") : ""}
         ORDER BY id DESC LIMIT ?`,
    params,
  );
  return rows;
}

async function updateStatus(db, id, status) {
  await db.execute("UPDATE orders SET status = ? WHERE id = ?", [status, id]);
}

async function markCancelled(db, id) {
  await db.execute(
    `UPDATE orders SET status = 'cancelled', cancelled_at = NOW(3) WHERE id = ?`,
    [id],
  );
}

async function setPaymentStatus(db, id, paymentStatus) {
  await db.execute("UPDATE orders SET payment_status = ? WHERE id = ?", [
    paymentStatus,
    id,
  ]);
}

module.exports = {
  insertOrder,
  insertItems,
  findById,
  findItemsByOrderIds,
  list,
  updateStatus,
  markCancelled,
  setPaymentStatus,
};
