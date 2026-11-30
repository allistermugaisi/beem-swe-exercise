const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
require("dotenv").config();

const { correlationId, requestLogger } = require("./middleware/correlationId");
const { notFoundHandler, errorHandler } = require("./middleware/error");
const healthRouter = require("./route/health");
const orderRoutes = require("./route/order");
const deliveryRoutes = require("./route/delivery");

const app = express();
app.locals.shuttingDown = false;

app.disable("x-powered-by");
app.use(correlationId);
app.use(requestLogger);
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: "100kb" }));

// Unauthenticated, and mounted before the API so probes are cheap and never blocked by auth.
app.use(healthRouter(app));

app.use("/api/v1", orderRoutes);
app.use("/api/v1", deliveryRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
