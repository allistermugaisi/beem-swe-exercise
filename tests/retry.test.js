const { withRetry } = require("../src/util/retry");
const { isRetryable } = require("../src/service/partnerClient");

const noSleep = () => Promise.resolve();

test("retries transient failures then succeeds", async () => {
  let calls = 0;
  const out = await withRetry(
    async () => {
      calls += 1;
      if (calls < 3) throw new Error("boom");
      return "ok";
    },
    { retries: 3, sleep: noSleep },
  );
  expect(out).toBe("ok");
  expect(calls).toBe(3);
});

test("gives up after N retries and rethrows the last error", async () => {
  let calls = 0;
  await expect(
    withRetry(
      async () => {
        calls += 1;
        throw new Error("down");
      },
      { retries: 2, sleep: noSleep },
    ),
  ).rejects.toThrow("down");
  expect(calls).toBe(3); // 1 try + 2 retries
});

test("backoff grows exponentially (full jitter upper bound)", async () => {
  const delays = [];
  await withRetry(
    async () => {
      throw new Error("x");
    },
    {
      retries: 3,
      baseMs: 100,
      maxMs: 10000,
      random: () => 0.999999,
      sleep: noSleep,
      onRetry: (e, n, d) => delays.push(d),
    },
  ).catch(() => {});
  expect(delays[0]).toBeLessThan(100);
  expect(delays[1]).toBeLessThan(200);
  expect(delays[2]).toBeLessThan(400);
  expect(delays[2]).toBeGreaterThan(delays[0]);
});

test("does not retry client errors (4xx) but retries 429/5xx/network", () => {
  expect(isRetryable({ response: { status: 400 } })).toBe(false);
  expect(isRetryable({ response: { status: 404 } })).toBe(false);
  expect(isRetryable({ response: { status: 429 } })).toBe(true);
  expect(isRetryable({ response: { status: 503 } })).toBe(true);
  expect(isRetryable({ code: "ECONNABORTED" })).toBe(true);
});
