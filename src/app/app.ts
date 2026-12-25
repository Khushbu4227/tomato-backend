
import express from "express";
import helmet from "helmet";
import cors from "cors";

import authRoutes from "../routes/auth.routes.js";
import orderRoutes from "../routes/order.routes.js";

import { errorHandler } from "./error-handler.js";

const app = express();

app.use(helmet());
app.use(cors());
app.use(express.json());

// API routes
app.use("/api/auth", authRoutes);
app.use("/api/orders", orderRoutes);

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
