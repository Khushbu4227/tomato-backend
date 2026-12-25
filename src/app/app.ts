import authRoutes from "../routes/auth.routes.js";
import express from "express";
import helmet from "helmet";
import cors from "cors";
import { errorHandler } from "./error-handler.js";

const app = express();

app.use(helmet());
app.use(cors());
app.use(express.json());
app.use("/api/auth", authRoutes);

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
