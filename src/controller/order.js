const orderService = require("../service/order");
const { asyncHandler } = require("../middleware/error");
const v = require("../validation");

// No try/catch here on purpose: asyncHandler forwards errors to the central handler,
// which maps NotFound -> 404, Validation -> 400, Conflict -> 409
const createOrder = asyncHandler(async (req, res) => {
  const input = v.validateCreateOrder(req.body);
  const result = await orderService.createOrder(input);
  res.status(201).location(`/api/v1/orders/${result.orderId}`).json(result);
});

const getAllOrders = asyncHandler(async (req, res) => {
  res.json(await orderService.listOrders(v.validateListQuery(req.query)));
});

const getOrder = asyncHandler(async (req, res) => {
  res.json(await orderService.getOrderById(v.parseId(req.params.id)));
});

const updateOrderStatus = asyncHandler(async (req, res) => {
  const id = v.parseId(req.params.id);
  const status = v.validateStatusBody(req.body, [
    "confirmed",
    "preparing",
    "out_for_delivery",
    "delivered",
  ]);
  res.json(await orderService.updateOrderStatus(id, status));
});

const cancelOrder = asyncHandler(async (req, res) => {
  const result = await orderService.cancelOrder(v.parseId(req.params.id), {
    actor: req.user?.sub || req.user?.id || null,
  });
  res.status(200).json(result);
});

module.exports = {
  createOrder,
  getAllOrders,
  getOrder,
  updateOrderStatus,
  cancelOrder,
};
