const { getPool, withTransaction } = require("../config/db");
const orderRepo = require("../repository/order");
const deliveryRepo = require("../repository/delivery");
const refundRepo = require("../repository/refund");
const auditRepo = require("../repository/audit");
const outboxRepo = require("../repository/outbox");
const partnerClient = require("./partnerClient");
const paymentService = require("./payment");
const logger = require("../util/logger");
const { NotFoundError, ConflictError } = require("../util/errors");
const { encodeCursor } = require("../validation");

// Forward-only lifecycle. Cancellation is deliberately NOT here: it has side effects
// (partner call + refund) and goes through cancelOrder().
const ORDER_TRANSITIONS = {
  pending: ["confirmed"],
  confirmed: ["preparing"],
  preparing: ["out_for_delivery"],
  out_for_delivery: ["delivered"],
  delivered: [],
  cancelling: [],
  cancelled: [],
};
const CANCELLABLE = ["pending", "confirmed"];
const DELIVERY_NOT_CANCELLABLE = ["picked_up", "in_transit", "delivered"];

const money = (cents) => (cents / 100).toFixed(2);

/**
 * Order + items + delivery row + notification event commit atomically: either all of it
 * exists or none of it does. Total is computed server-side in integer cents.
 */
async function createOrder(input) {
  const totalCents = input.items.reduce(
    (sum, i) => sum + i.unitPriceCents * i.quantity,
    0,
  );

  return withTransaction(async (conn) => {
    const orderId = await orderRepo.insertOrder(conn, {
      ...input,
      totalAmount: money(totalCents),
    });
    await orderRepo.insertItems(conn, orderId, input.items);
    const delivery = await deliveryRepo.ensureForOrder(conn, orderId);
    await auditRepo.record(conn, {
      entityType: "order",
      entityId: orderId,
      action: "created",
      after: { totalAmount: money(totalCents) },
    });
    await outboxRepo.enqueue(conn, {
      eventType: "order.confirmation",
      aggregateId: orderId,
      payload: { orderId },
    });
    return { orderId, deliveryId: delivery.id, totalAmount: money(totalCents) };
  });
}

async function getOrderById(id) {
  const pool = getPool();
  const order = await orderRepo.findById(pool, id);
  if (!order) throw new NotFoundError("Order");
  const items = await orderRepo.findItemsByOrderIds(pool, [id]);
  return { ...order, items };
}

/** Was: 1 + N queries (one per order). Now: 2 queries total per page, independent of page size. */
async function listOrders(query) {
  const pool = getPool();
  const rows = await orderRepo.list(pool, query);
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;

  const items = await orderRepo.findItemsByOrderIds(
    pool,
    page.map((o) => o.id),
  );
  const byOrder = new Map();
  for (const it of items) {
    if (!byOrder.has(it.order_id)) byOrder.set(it.order_id, []);
    byOrder.get(it.order_id).push(it);
  }

  return {
    data: page.map((o) => ({ ...o, items: byOrder.get(o.id) || [] })),
    pagination: {
      limit: query.limit,
      nextCursor: hasMore ? encodeCursor(page[page.length - 1].id) : null,
    },
  };
}

async function updateOrderStatus(orderId, newStatus) {
  return withTransaction(async (conn) => {
    const order = await orderRepo.findById(conn, orderId, { forUpdate: true });
    if (!order) throw new NotFoundError("Order");
    if (!ORDER_TRANSITIONS[order.status].includes(newStatus)) {
      throw new ConflictError(
        `Cannot move order from '${order.status}' to '${newStatus}'`,
        "INVALID_TRANSITION",
      );
    }
    await orderRepo.updateStatus(conn, orderId, newStatus);
    await auditRepo.record(conn, {
      entityType: "order",
      entityId: orderId,
      action: "status_changed",
      before: { status: order.status },
      after: { status: newStatus },
    });
    await outboxRepo.enqueue(conn, {
      eventType: "order.status_updated",
      aggregateId: orderId,
      payload: { orderId, status: newStatus },
    });
    return orderRepo.findById(conn, orderId);
  });
}

async function cancelledResult(db, orderId, alreadyCancelled) {
  const order = await orderRepo.findById(db, orderId);
  const refund = await refundRepo.findByOrderId(db, orderId);
  return {
    orderId,
    status: order.status,
    cancelledAt: order.cancelled_at,
    refund: refund
      ? {
          refundId: refund.provider_refund_id,
          amount: refund.amount,
          status: refund.status,
        }
      : null,
    alreadyCancelled,
  };
}

/**
 * Cancel flow, split in 3 phases so we never hold a DB transaction open across a network call:
 *   1. TX  : lock order, validate, mark 'cancelling' (+ audit)           -> short, local
 *   2. I/O : partner cancel, then refund; BOTH idempotent by key           -> retried safely
 *   3. TX  : lock order, record refund, mark 'cancelled', audit, outbox   -> short, local
 * If the process dies between 2 and 3 the order sits in 'cancelling'; calling cancel again resumes
 * and the idempotency keys guarantee no second partner cancel or refund.
 */
async function cancelOrder(orderId, { actor = null } = {}) {
  const pool = getPool();

  // phase 1
  const start = await withTransaction(async (conn) => {
    const order = await orderRepo.findById(conn, orderId, { forUpdate: true });
    if (!order) throw new NotFoundError("Order");
    if (order.status === "cancelled") return { alreadyCancelled: true };
    if (![...CANCELLABLE, "cancelling"].includes(order.status)) {
      throw new ConflictError(
        `Order in status '${order.status}' cannot be cancelled`,
        "ORDER_NOT_CANCELLABLE",
      );
    }
    const delivery = await deliveryRepo.findByOrderId(conn, orderId);
    if (delivery && DELIVERY_NOT_CANCELLABLE.includes(delivery.status)) {
      throw new ConflictError(
        `Delivery already '${delivery.status}'`,
        "DELIVERY_IN_PROGRESS",
      );
    }
    if (order.status !== "cancelling") {
      await orderRepo.updateStatus(conn, orderId, "cancelling");
      await auditRepo.record(conn, {
        entityType: "order",
        entityId: orderId,
        action: "cancel_requested",
        actor,
        before: { status: order.status },
        after: { status: "cancelling" },
      });
    }
    return { order, delivery };
  });
  if (start.alreadyCancelled) return cancelledResult(pool, orderId, true);

  const { order, delivery } = start;

  // phase 2
  let partnerCancelled = false;
  if (delivery && delivery.tracking_number && delivery.status === "assigned") {
    await partnerClient.cancel({
      orderId,
      trackingNumber: delivery.tracking_number,
    });
    partnerCancelled = true;
  }

  let refund = null;
  if (order.payment_status === "paid") {
    refund = await paymentService.refund({
      orderId,
      amount: order.total_amount,
      idempotencyKey: `refund-order-${orderId}`,
    });
  }

  // phase 3
  return withTransaction(async (conn) => {
    const locked = await orderRepo.findById(conn, orderId, { forUpdate: true });
    if (locked.status === "cancelled")
      return cancelledResult(conn, orderId, true); // a concurrent call won the race

    if (refund) {
      await refundRepo.insertOnce(conn, {
        orderId,
        providerRefundId: refund.refundId,
        amount: refund.amount,
      });
      await orderRepo.setPaymentStatus(conn, orderId, "refunded");
    }
    await orderRepo.markCancelled(conn, orderId);
    if (delivery)
      await deliveryRepo.updateStatus(conn, delivery.id, "cancelled");

    await auditRepo.record(conn, {
      entityType: "order",
      entityId: orderId,
      action: "cancelled",
      actor,
      before: { status: order.status, paymentStatus: order.payment_status },
      after: {
        status: "cancelled",
        paymentStatus: refund ? "refunded" : order.payment_status,
      },
      metadata: { partnerCancelled, refundId: refund?.refundId || null },
    });
    await outboxRepo.enqueue(conn, {
      eventType: "order.cancelled",
      aggregateId: orderId,
      payload: {
        orderId,
        refund: refund
          ? { refundId: refund.refundId, amount: refund.amount }
          : null,
      },
    });

    logger.info("order cancelled", { orderId, refunded: Boolean(refund) });
    return cancelledResult(conn, orderId, false);
  });
}

module.exports = {
  createOrder,
  getOrderById,
  listOrders,
  updateOrderStatus,
  cancelOrder,
  ORDER_TRANSITIONS,
};
