// Exercises the real cancelOrder() orchestration against in-memory fakes of the repositories.
jest.mock("../src/config/db", () => ({
  getPool: () => ({}),
  withTransaction: (fn) => fn({}),
}));
jest.mock("../src/repository/order");
jest.mock("../src/repository/delivery");
jest.mock("../src/repository/refund");
jest.mock("../src/repository/audit");
jest.mock("../src/repository/outbox");
jest.mock("../src/service/partnerClient");

const orderRepo = require("../src/repository/order");
const deliveryRepo = require("../src/repository/delivery");
const refundRepo = require("../src/repository/refund");
const auditRepo = require("../src/repository/audit");
const outboxRepo = require("../src/repository/outbox");
const partnerClient = require("../src/service/partnerClient");
const paymentService = require("../src/service/payment");
const { cancelOrder } = require("../src/service/order");

let order, delivery, refunds;

// spyOn survives resetAllMocks with an empty implementation, so restore explicitly.
afterEach(() => jest.restoreAllMocks());

beforeEach(() => {
  jest.resetAllMocks();
  order = {
    id: 1,
    status: "pending",
    payment_status: "paid",
    total_amount: "49.99",
    cancelled_at: null,
  };
  delivery = {
    id: 7,
    order_id: 1,
    status: "assigned",
    tracking_number: "TRK-1",
  };
  refunds = new Map();

  orderRepo.findById.mockImplementation(async () => ({ ...order }));
  orderRepo.updateStatus.mockImplementation(async (_, __, s) => {
    order.status = s;
  });
  orderRepo.setPaymentStatus.mockImplementation(async (_, __, s) => {
    order.payment_status = s;
  });
  orderRepo.markCancelled.mockImplementation(async () => {
    order.status = "cancelled";
    order.cancelled_at = new Date("2026-01-01");
  });
  deliveryRepo.findByOrderId.mockImplementation(async () => ({ ...delivery }));
  deliveryRepo.updateStatus.mockImplementation(async (_, __, s) => {
    delivery.status = s;
  });
  refundRepo.findByOrderId.mockImplementation(
    async (_, id) => refunds.get(id) || null,
  );
  refundRepo.insertOnce.mockImplementation(async (_, r) => {
    if (refunds.has(r.orderId)) return false;
    refunds.set(r.orderId, {
      provider_refund_id: r.providerRefundId,
      amount: r.amount,
      status: "succeeded",
    });
    return true;
  });
  partnerClient.cancel.mockResolvedValue({ cancelled: true });
});

test("cancels a paid order: partner cancelled, refunded once, audited, notified", async () => {
  const res = await cancelOrder(1, { actor: "u1" });
  expect(res).toMatchObject({
    orderId: 1,
    status: "cancelled",
    alreadyCancelled: false,
  });
  expect(res.refund.amount).toBe("49.99");
  expect(partnerClient.cancel).toHaveBeenCalledTimes(1);
  expect(order.payment_status).toBe("refunded");
  expect(delivery.status).toBe("cancelled");
  expect(auditRepo.record.mock.calls.map((c) => c[1].action)).toEqual([
    "cancel_requested",
    "cancelled",
  ]);
  expect(outboxRepo.enqueue).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ eventType: "order.cancelled" }),
  );
});

test("IDEMPOTENT: calling twice returns the same refund and never refunds or calls the partner again", async () => {
  const spy = jest.spyOn(paymentService, "refund");
  const first = await cancelOrder(1);
  const second = await cancelOrder(1);

  expect(second.alreadyCancelled).toBe(true);
  expect(second.refund).toEqual(first.refund);
  expect(spy).toHaveBeenCalledTimes(1);
  expect(partnerClient.cancel).toHaveBeenCalledTimes(1);
  expect(refunds.size).toBe(1);
});

test("unpaid (cash) order is cancelled without a refund", async () => {
  order.payment_status = "pending";
  const res = await cancelOrder(1);
  expect(res.refund).toBeNull();
  expect(res.status).toBe("cancelled");
});

test.each(["preparing", "out_for_delivery", "delivered"])(
  "409 when order status is %s",
  async (status) => {
    order.status = status;
    await expect(cancelOrder(1)).rejects.toMatchObject({
      status: 409,
      code: "ORDER_NOT_CANCELLABLE",
    });
    expect(partnerClient.cancel).not.toHaveBeenCalled();
  },
);

test("409 when the courier already picked the order up", async () => {
  order.status = "confirmed";
  delivery.status = "picked_up";
  await expect(cancelOrder(1)).rejects.toMatchObject({
    status: 409,
    code: "DELIVERY_IN_PROGRESS",
  });
  expect(order.status).toBe("confirmed"); // untouched
});

test('partner outage leaves the order in "cancelling" with NO refund; a retry then completes it', async () => {
  partnerClient.cancel.mockRejectedValueOnce(
    Object.assign(new Error("down"), {
      status: 503,
      code: "PARTNER_UNAVAILABLE",
    }),
  );
  await expect(cancelOrder(1)).rejects.toMatchObject({ status: 503 });
  expect(order.status).toBe("cancelling");
  expect(refunds.size).toBe(0);

  const res = await cancelOrder(1); // resume
  expect(res.status).toBe("cancelled");
  expect(refunds.size).toBe(1);
});

test("404 for an unknown order", async () => {
  orderRepo.findById.mockResolvedValue(null);
  await expect(cancelOrder(999)).rejects.toMatchObject({ status: 404 });
});
