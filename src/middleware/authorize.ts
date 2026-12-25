import type { RequestHandler } from "express";
import type { UserRole } from "../lib/auth.js";

// Allow only specified roles to access a route
export const authorize = (...allowedRoles: UserRole[]): RequestHandler => {
  return (_req, res, next) => {
    const user = res.locals.auth as
      | { userId: string; role: UserRole }
      | undefined;

    if (!user) {
      res.status(401).json({
        status: "error",
        message: "Authentication required",
      });
      return;
    }

    if (!allowedRoles.includes(user.role)) {
      res.status(403).json({
        status: "error",
        message: "You do not have permission to perform this action",
      });
      return;
    }

    next();
  };
};