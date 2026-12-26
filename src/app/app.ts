
import express from "express";
import helmet from "helmet";
import cors from "cors";
import swaggerUi from "swagger-ui-express";

import authRoutes from "../routes/auth.routes.js";
import orderRoutes from "../routes/order.routes.js";
import paymentRoutes from "../routes/payment.routes.js";
import riderRoutes from "../routes/rider.routes.js";
import evalRoutes from "../routes/eval.routes.js";

import openApiSpec from "../docs/openapi.js";

import { errorHandler } from "./error-handler.js";

const app = express();

app.use(helmet());
app.use(cors());

// Preserve original request body for payment webhook signature verification.
app.use(
  express.json({
    verify: (req, _res, buffer) => {
      if (req.url === "/api/payments/webhook") {
        (req as express.Request & { rawBody?: Buffer }).rawBody =
          Buffer.from(buffer);
      }
    },
  }),
);

// API documentation
app.use(
  "/docs",
  swaggerUi.serve,
  swaggerUi.setup(openApiSpec),
);

// OpenAPI JSON specification
app.get("/docs.json", (_req, res) => {
  res.status(200).json(openApiSpec);
});

// API routes
app.use("/api/auth", authRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/riders", riderRoutes);
app.use("/api/eval", evalRoutes);

// Health check route
app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "success",
    message: "Tomato Backend is healthy!",
  });
});

// Handle unknown routes
app.use((_req, res) => {
  res.status(404).json({
    status: "error",
    message: "Route not found",
  });
});

// Centralized error handler
app.use(errorHandler);

export default app;
