const { AsyncLocalStorage } = require("async_hooks");

// Carries the correlation id through async call chains without threading it
// through every function signature.
const storage = new AsyncLocalStorage();

const runWithContext = (ctx, fn) => storage.run(ctx, fn);
const getContext = () => storage.getStore() || {};
const getCorrelationId = () => getContext().correlationId;

module.exports = { runWithContext, getContext, getCorrelationId };
