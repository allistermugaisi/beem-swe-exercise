const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Exponential backoff with "full jitter" (delay = random(0, min(max, base * 2^n))).
 * Jitter prevents many callers retrying in lock-step against a struggling partner.
 */
async function withRetry(
  fn,
  {
    retries = 3,
    baseMs = 200,
    maxMs = 2000,
    shouldRetry = () => true,
    sleep = defaultSleep,
    random = Math.random,
    onRetry = () => {},
  } = {},
) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= retries || !shouldRetry(err)) throw err;
      const delay = Math.floor(
        random() * Math.min(maxMs, baseMs * 2 ** attempt),
      );
      onRetry(err, attempt + 1, delay);
      await sleep(delay);
      attempt += 1;
    }
  }
}

module.exports = { withRetry };
