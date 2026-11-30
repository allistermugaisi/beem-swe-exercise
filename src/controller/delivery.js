const deliveryService = require("../service/delivery");
const { asyncHandler } = require("../middleware/error");
const v = require("../validation");

// Restored deliveries controller. Differences from controller/order.js (the legacy style):
//  * no per-handler try/catch that turns every failure into 500 (errors propagate to the central handler)
//  * 404 only for genuinely missing resources, 400 for bad input, 409 for illegal state changes
//  * error messages are never leaked from raw exceptions (err.message may contain SQL / internals)
//  * ids are validated before touching the DB; "not found" is thrown, not returned as null
const assignDelivery = asyncHandler(async (req, res) => {
  const { orderId } = v.validateAssignDelivery(req.body);
  const { delivery, created, degraded } =
    await deliveryService.assignDeliveryPartner(orderId);
  if (degraded) {
    // Partner is down: the request was accepted but the work is not done yet.
    return res.status(202).json({
      delivery,
      degraded: true,
      message: "Delivery partner unavailable; assignment pending",
    });
  }
  return res.status(created ? 201 : 200).json({ delivery });
});

const updateDelivery = asyncHandler(async (req, res) => {
  const id = v.parseId(req.params.id);
  const { status, failureReason } = v.validateDeliveryUpdate(req.body);
  res.json({
    delivery: await deliveryService.updateDeliveryStatus(
      id,
      status,
      failureReason,
    ),
  });
});

const getDelivery = asyncHandler(async (req, res) => {
  res.json({
    delivery: await deliveryService.getDelivery(v.parseId(req.params.id)),
  });
});

module.exports = { assignDelivery, updateDelivery, getDelivery };
