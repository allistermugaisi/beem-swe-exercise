const express = require("express");
const router = express.Router();
const ctrl = require("../controller/order");
const { authenticate } = require("../middleware/auth");

router.post("/orders", authenticate, ctrl.createOrder);
router.get("/orders", authenticate, ctrl.getAllOrders);
router.get("/orders/:id", authenticate, ctrl.getOrder);
router.patch("/orders/:id/status", authenticate, ctrl.updateOrderStatus);
router.post("/orders/:id/cancel", authenticate, ctrl.cancelOrder);

module.exports = router;
