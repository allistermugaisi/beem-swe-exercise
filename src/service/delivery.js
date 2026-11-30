const { getPool, withTransaction } = require("../config/db");
const orderRepo = require("../repository/order");
const deliveryRepo = require("../repository/delivery");
const auditRepo = require("../repository/audit");
const outboxRepo = require("../repository/outbox");
const partnerClient = require("./partnerClient");
const logger = require("../util/logger");
const { NotFoundError, ConflictError } = require("../util/errors");

const DELIVERY_TRANSITIONS = {
  pending: ["assigned", "failed", "cancelled"],
  assigned: ["picked_up", "failed", "cancelled"],
  picked_up: ["in_transit", "delivered", "failed"],
  in_transit: ["delivered", "failed"],
  delivered: [],
  failed: [],
  cancelled: [],
};

const formatAddress = (o) =>
  [
    o.address_street,
    o.address_city,
    o.address_state,
    o.address_zip,
    o.address_country,
  ]
    .filter(Boolean)
    .join(", ");

/**
 * Assign a delivery partner.
 *  - Idempotent: already-assigned orders return the existing delivery (no second partner booking).
 *  - The partner call happens OUTSIDE any DB transaction (never hold locks across the network).
 *  - Fallback: if the partner is down after retries we keep the delivery 'pending', record why,
 *    and tell the caller `degraded: true` (HTTP 202) instead of pretending it worked or returning null.
 */
async function assignDeliveryPartner(orderId) {
  const pool = getPool();
  const order = await orderRepo.findById(pool, orderId);
  if (!order) throw new NotFoundError("Order");
  if (["cancelling", "cancelled", "delivered"].includes(order.status)) {
    throw new ConflictError(
      `Order is '${order.status}'; cannot assign a delivery partner`,
      "ORDER_NOT_ASSIGNABLE",
    );
  }

  const delivery = await deliveryRepo.ensureForOrder(pool, orderId);
  if (delivery.status !== "pending")
    return { delivery, created: false, degraded: false };

  try {
    const partner = await partnerClient.assign({
      orderId,
      pickupAddress:
        process.env.RESTAURANT_ADDRESS || "123 Main St, Springfield, IL",
      deliveryAddress: formatAddress(order),
    });
    return await withTransaction(async (conn) => {
      const locked = await deliveryRepo.findById(conn, delivery.id, {
        forUpdate: true,
      });
      if (locked.status !== "pending")
        return { delivery: locked, created: false, degraded: false }; // lost a race
      await deliveryRepo.markAssigned(conn, delivery.id, partner);
      await auditRepo.record(conn, {
        entityType: "delivery",
        entityId: delivery.id,
        action: "assigned",
        before: { status: "pending" },
        after: { status: "assigned", ...partner },
      });
      return {
        delivery: await deliveryRepo.findById(conn, delivery.id),
        created: true,
        degraded: false,
      };
    });
  } catch (err) {
    if (err.code !== "PARTNER_UNAVAILABLE") throw err;
    logger.error("partner assignment failed; delivery left pending", {
      orderId,
      error: err.message,
    });
    await deliveryRepo.recordFailedAttempt(pool, delivery.id, err.message);
    return {
      delivery: await deliveryRepo.findById(pool, delivery.id),
      created: false,
      degraded: true,
    };
  }
}

async function getDelivery(id) {
  const delivery = await deliveryRepo.findById(getPool(), id);
  if (!delivery) throw new NotFoundError("Delivery");
  return delivery;
}

/** Fixes: validates the state machine, stamps completed_at only when terminal, and keeps Order.status in sync. */
async function updateDeliveryStatus(id, status, failureReason) {
  return withTransaction(async (conn) => {
    const delivery = await deliveryRepo.findById(conn, id, { forUpdate: true });
    if (!delivery) throw new NotFoundError("Delivery");
    if (!DELIVERY_TRANSITIONS[delivery.status].includes(status)) {
      throw new ConflictError(
        `Cannot move delivery from '${delivery.status}' to '${status}'`,
        "INVALID_TRANSITION",
      );
    }
    await deliveryRepo.updateStatus(conn, id, status, failureReason);
    await auditRepo.record(conn, {
      entityType: "delivery",
      entityId: id,
      action: "status_changed",
      before: { status: delivery.status },
      after: { status },
    });

    if (status === "delivered") {
      const order = await orderRepo.findById(conn, delivery.order_id, {
        forUpdate: true,
      });
      if (
        order &&
        order.status !== "delivered" &&
        order.status !== "cancelled"
      ) {
        await orderRepo.updateStatus(conn, order.id, "delivered");
        await outboxRepo.enqueue(conn, {
          eventType: "order.status_updated",
          aggregateId: order.id,
          payload: { orderId: order.id, status: "delivered" },
        });
      }
    }
    return deliveryRepo.findById(conn, id);
  });
}

module.exports = {
  assignDeliveryPartner,
  getDelivery,
  updateDeliveryStatus,
  DELIVERY_TRANSITIONS,
};
