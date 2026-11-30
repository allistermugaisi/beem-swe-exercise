const v = require("../src/validation");
const { ValidationError } = require("../src/util/errors");

const valid = () => ({
  userId: 1001,
  paymentMethod: "card",
  instructions: "ring twice",
  address: {
    street: "1 A St",
    city: "X",
    state: "IL",
    zip: "62701",
    country: "US",
  },
  items: [
    { productId: 5001, productName: "Pizza", quantity: 2, unitPrice: 19.99 },
  ],
});

describe("validateCreateOrder", () => {
  test("normalises money to integer cents and drops unknown/dangerous fields", () => {
    const out = v.validateCreateOrder({
      ...valid(),
      status: "delivered",
      totalAmount: 0.01,
    });
    expect(out.items[0].unitPriceCents).toBe(1999);
    expect(out.status).toBeUndefined();
    expect(out.totalAmount).toBeUndefined();
  });

  test.each([
    [
      "negative quantity",
      (o) => {
        o.items[0].quantity = -1;
      },
    ],
    [
      "3-decimal price",
      (o) => {
        o.items[0].unitPrice = 1.999;
      },
    ],
    [
      "no items",
      (o) => {
        o.items = [];
      },
    ],
    [
      "bad payment method",
      (o) => {
        o.paymentMethod = "bitcoin";
      },
    ],
    [
      "missing city",
      (o) => {
        delete o.address.city;
      },
    ],
    [
      "string userId",
      (o) => {
        o.userId = "1 OR 1=1";
      },
    ],
  ])("rejects %s", (_, mutate) => {
    const o = valid();
    mutate(o);
    expect(() => v.validateCreateOrder(o)).toThrow(ValidationError);
  });
});

describe("parseId / pagination", () => {
  test("parseId only accepts plain positive integers", () => {
    expect(v.parseId("42")).toBe(42);
    for (const bad of [
      "0",
      "-1",
      "1e3",
      "12abc",
      "1; DROP TABLE orders",
      "",
      " 5",
    ]) {
      expect(() => v.parseId(bad)).toThrow(ValidationError);
    }
  });

  test("cursor round-trips and rejects garbage", () => {
    expect(v.decodeCursor(v.encodeCursor(77))).toBe(77);
    expect(() => v.decodeCursor("not-a-cursor")).toThrow(ValidationError);
  });

  test("limit is bounded", () => {
    expect(v.validateListQuery({}).limit).toBe(20);
    expect(() => v.validateListQuery({ limit: "1000" })).toThrow(
      ValidationError,
    );
    expect(() => v.validateListQuery({ status: "hacked" })).toThrow(
      ValidationError,
    );
  });
});
