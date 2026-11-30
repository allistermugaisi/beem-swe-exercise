const { ValidationError } = require("../util/errors");

const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "preparing",
  "out_for_delivery",
  "delivered",
  "cancelling",
  "cancelled",
];
const DELIVERY_STATUSES = [
  "pending",
  "assigned",
  "picked_up",
  "in_transit",
  "delivered",
  "failed",
  "cancelled",
];
const PAYMENT_METHODS = ["card", "cash"];
const MAX_ITEMS = 100;
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

const isPlainObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isNonEmptyString = (v, max) =>
  typeof v === "string" && v.trim().length > 0 && v.length <= max;
const isPositiveInt = (v) => Number.isSafeInteger(v) && v > 0;
// money with at most 2 decimal places, e.g. 19.99
const isMoney = (v) =>
  typeof v === "number" &&
  Number.isFinite(v) &&
  v >= 0 &&
  Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;

/** Path params arrive as strings: "12abc", "1e3", "-1" must all be rejected. */
function parseId(value, name = "id") {
  if (typeof value !== "string" || !/^[1-9]\d{0,9}$/.test(value)) {
    throw new ValidationError(`${name} must be a positive integer`);
  }
  return Number(value);
}

function validateCreateOrder(body) {
  const errors = [];
  if (!isPlainObject(body))
    throw new ValidationError("Body must be a JSON object");

  if (!isPositiveInt(body.userId))
    errors.push({ field: "userId", message: "must be a positive integer" });
  if (!PAYMENT_METHODS.includes(body.paymentMethod)) {
    errors.push({
      field: "paymentMethod",
      message: `must be one of ${PAYMENT_METHODS.join(", ")}`,
    });
  }

  const a = body.address;
  if (!isPlainObject(a)) {
    errors.push({ field: "address", message: "is required" });
  } else {
    for (const [k, max] of [
      ["street", 255],
      ["city", 100],
      ["state", 50],
      ["zip", 20],
      ["country", 50],
    ]) {
      if (!isNonEmptyString(a[k], max))
        errors.push({
          field: `address.${k}`,
          message: `required string (max ${max})`,
        });
    }
  }

  if (
    body.instructions !== undefined &&
    body.instructions !== null &&
    !(typeof body.instructions === "string" && body.instructions.length <= 1000)
  ) {
    errors.push({
      field: "instructions",
      message: "must be a string (max 1000)",
    });
  }

  if (
    !Array.isArray(body.items) ||
    body.items.length === 0 ||
    body.items.length > MAX_ITEMS
  ) {
    errors.push({
      field: "items",
      message: `must be an array of 1-${MAX_ITEMS} items`,
    });
  } else {
    body.items.forEach((it, i) => {
      if (!isPlainObject(it))
        return errors.push({
          field: `items[${i}]`,
          message: "must be an object",
        });
      if (!isPositiveInt(it.productId))
        errors.push({
          field: `items[${i}].productId`,
          message: "must be a positive integer",
        });
      if (!isNonEmptyString(it.productName, 255))
        errors.push({
          field: `items[${i}].productName`,
          message: "required string (max 255)",
        });
      if (!isPositiveInt(it.quantity) || it.quantity > 1000)
        errors.push({
          field: `items[${i}].quantity`,
          message: "must be an integer 1-1000",
        });
      if (!isMoney(it.unitPrice) || it.unitPrice <= 0)
        errors.push({
          field: `items[${i}].unitPrice`,
          message: "must be a positive amount with max 2 decimals",
        });
    });
  }

  if (errors.length) throw new ValidationError("Invalid order payload", errors);

  // Normalised copy: only whitelisted fields, so clients can't smuggle in
  // `status`, `totalAmount`, `paymentStatus`... (the old code trusted all of them).
  return {
    userId: body.userId,
    paymentMethod: body.paymentMethod,
    instructions: body.instructions ?? null,
    address: {
      street: a.street.trim(),
      city: a.city.trim(),
      state: a.state.trim(),
      zip: a.zip.trim(),
      country: a.country.trim(),
    },
    items: body.items.map((it) => ({
      productId: it.productId,
      productName: it.productName.trim(),
      quantity: it.quantity,
      unitPriceCents: Math.round(it.unitPrice * 100),
    })),
  };
}

function validateStatusBody(body, allowed) {
  if (
    !isPlainObject(body) ||
    typeof body.status !== "string" ||
    !allowed.includes(body.status)
  ) {
    throw new ValidationError(`status must be one of: ${allowed.join(", ")}`);
  }
  return body.status;
}

function validateAssignDelivery(body) {
  if (!isPlainObject(body) || !isPositiveInt(body.orderId)) {
    throw new ValidationError("orderId must be a positive integer");
  }
  return { orderId: body.orderId };
}

function validateDeliveryUpdate(body) {
  const status = validateStatusBody(body, DELIVERY_STATUSES);
  let failureReason = null;
  if (body.failureReason !== undefined) {
    if (!isNonEmptyString(body.failureReason, 255))
      throw new ValidationError("failureReason must be a string (max 255)");
    failureReason = body.failureReason;
  }
  return { status, failureReason };
}

function encodeCursor(id) {
  return Buffer.from(JSON.stringify({ id }), "utf8").toString("base64url");
}

function decodeCursor(cursor) {
  try {
    const { id } = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (!isPositiveInt(id)) throw new Error("bad id");
    return id;
  } catch (_) {
    throw new ValidationError("cursor is invalid");
  }
}

function validateListQuery(query) {
  let limit = DEFAULT_LIMIT;
  if (query.limit !== undefined) {
    if (
      typeof query.limit !== "string" ||
      !/^\d{1,3}$/.test(query.limit) ||
      Number(query.limit) < 1 ||
      Number(query.limit) > MAX_LIMIT
    ) {
      throw new ValidationError(`limit must be an integer 1-${MAX_LIMIT}`);
    }
    limit = Number(query.limit);
  }
  const out = { limit };
  if (query.cursor !== undefined)
    out.cursorId = decodeCursor(String(query.cursor));
  if (query.status !== undefined) {
    if (!ORDER_STATUSES.includes(query.status))
      throw new ValidationError(
        `status must be one of: ${ORDER_STATUSES.join(", ")}`,
      );
    out.status = query.status;
  }
  if (query.userId !== undefined) {
    out.userId = parseId(String(query.userId), "userId");
  }
  return out;
}

module.exports = {
  ORDER_STATUSES,
  DELIVERY_STATUSES,
  PAYMENT_METHODS,
  parseId,
  validateCreateOrder,
  validateStatusBody,
  validateAssignDelivery,
  validateDeliveryUpdate,
  validateListQuery,
  encodeCursor,
  decodeCursor,
};
