const request = require("supertest");
const jwt = require("jsonwebtoken");

jest.mock("../src/config/db", () => ({
  getPool: jest.fn(),
  withTransaction: jest.fn(),
  ping: jest.fn().mockResolvedValue(),
  closePool: jest.fn(),
}));
jest.mock("../src/service/delivery");

const deliveryService = require("../src/service/delivery");
const { NotFoundError, ConflictError } = require("../src/util/errors");
const app = require("../src/app");

const token = jwt.sign({ sub: "u1" }, process.env.JWT_SECRET, {
  algorithm: "HS256",
});
const auth = { Authorization: `Bearer ${token}` };

beforeEach(() => jest.resetAllMocks());

test("401 (not 403) without a token, 401 for a bad one", async () => {
  await request(app).get("/api/v1/deliveries/1").expect(401);
  await request(app)
    .get("/api/v1/deliveries/1")
    .set({ Authorization: "Bearer nope" })
    .expect(401);
});

test("GET returns 404 for a missing delivery (not 500)", async () => {
  deliveryService.getDelivery.mockRejectedValue(new NotFoundError("Delivery"));
  const res = await request(app)
    .get("/api/v1/deliveries/9")
    .set(auth)
    .expect(404);
  expect(res.body.error.code).toBe("NOT_FOUND");
});

test("GET with a malformed id is a 400 and never reaches the service", async () => {
  await request(app).get("/api/v1/deliveries/abc").set(auth).expect(400);
  expect(deliveryService.getDelivery).not.toHaveBeenCalled();
});

test("POST assign: 201 on new, 200 on replay, 202 when partner is down", async () => {
  deliveryService.assignDeliveryPartner.mockResolvedValueOnce({
    delivery: { id: 1 },
    created: true,
    degraded: false,
  });
  await request(app)
    .post("/api/v1/deliveries")
    .set(auth)
    .send({ orderId: 1 })
    .expect(201);

  deliveryService.assignDeliveryPartner.mockResolvedValueOnce({
    delivery: { id: 1 },
    created: false,
    degraded: false,
  });
  await request(app)
    .post("/api/v1/deliveries")
    .set(auth)
    .send({ orderId: 1 })
    .expect(200);

  deliveryService.assignDeliveryPartner.mockResolvedValueOnce({
    delivery: { id: 1 },
    created: false,
    degraded: true,
  });
  const res = await request(app)
    .post("/api/v1/deliveries")
    .set(auth)
    .send({ orderId: 1 })
    .expect(202);
  expect(res.body.degraded).toBe(true);
});

test("POST assign validates the body", async () => {
  await request(app)
    .post("/api/v1/deliveries")
    .set(auth)
    .send({ orderId: "x" })
    .expect(400);
});

test("PATCH maps an illegal transition to 409 and bad status to 400", async () => {
  deliveryService.updateDeliveryStatus.mockRejectedValue(
    new ConflictError("nope", "INVALID_TRANSITION"),
  );
  await request(app)
    .patch("/api/v1/deliveries/1")
    .set(auth)
    .send({ status: "delivered" })
    .expect(409);
  await request(app)
    .patch("/api/v1/deliveries/1")
    .set(auth)
    .send({ status: "teleported" })
    .expect(400);
});

test("unexpected errors do not leak internals and carry a correlation id", async () => {
  deliveryService.getDelivery.mockRejectedValue(
    new Error("ER_BAD_FIELD_ERROR: secret column"),
  );
  const res = await request(app)
    .get("/api/v1/deliveries/1")
    .set(auth)
    .set("X-Correlation-Id", "abcdef123456")
    .expect(500);
  expect(JSON.stringify(res.body)).not.toMatch(/secret column/);
  expect(res.body.error.correlationId).toBe("abcdef123456");
  expect(res.headers["x-correlation-id"]).toBe("abcdef123456");
});

test("health endpoints are public; /readyz flips to 503 while draining", async () => {
  await request(app).get("/healthz").expect(200);
  await request(app).get("/readyz").expect(200);
  app.locals.shuttingDown = true;
  await request(app).get("/readyz").expect(503);
  app.locals.shuttingDown = false;
});
