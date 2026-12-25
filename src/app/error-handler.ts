import type { ErrorRequestHandler } from "express";

export const errorHandler: ErrorRequestHandler = (
  error,
  _req,
  res,
  _next,
) => {
  console.error(
    "Application Error:",
    error instanceof Error ? error.stack : error,
  );

  res.status(500).json({
    status: "error",
    message: "Internal server error",
  });
};

