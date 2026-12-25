import type { RequestHandler } from "express";
import { verifyToken } from "../lib/auth.js";

// Verify JWT and authenticate user
export const authenticate: RequestHandler = (req, res, next) => {
  const authorization = req.headers.authorization;

  if (!authorization || !authorization.startsWith("Bearer ")) {
    res.status(401).json({
      status: "error",
      message: "Authentication token is required",
    });
    return;
  }

  const token = authorization.slice(7).trim();

  if (!token) {
    res.status(401).json({
      status: "error",
      message: "Invalid authentication token",
    });
    return;
  }

  const user = verifyToken(token);

  if (!user) {
    res.status(401).json({
      status: "error",
      message: "Invalid or expired authentication token",
    });
    return;
  }

  // Store authenticated user information for later middleware/routes
  res.locals.auth = user;

  next();
};