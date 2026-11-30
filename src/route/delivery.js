const express = require("express");
const router = express.Router();
const ctrl = require("../controller/delivery");
const { authenticate } = require("../middleware/auth");

router.post("/deliveries", authenticate, ctrl.assignDelivery);
router.get("/deliveries/:id", authenticate, ctrl.getDelivery);
router.patch("/deliveries/:id", authenticate, ctrl.updateDelivery);

module.exports = router;
