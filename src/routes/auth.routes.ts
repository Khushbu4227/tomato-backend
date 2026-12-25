import { Router } from "express";
import { Prisma } from "../generated/prisma/client.js";

import { prisma } from "../lib/prisma.js";
import {
  comparePassword,
  generateToken,
  hashPassword,
} from "../lib/auth.js";

import { validateBody } from "../middleware/validate-request.js";
import {
  loginSchema,
  registerSchema,
} from "../validators/auth.schema.js";

const router = Router();

// CUSTOMER REGISTRATION
router.post(
  "/register",
  validateBody(registerSchema),
  async (req, res, next) => {
    try {
      const { name, email, phone, password } = req.body;

      const normalizedEmail = email.toLowerCase();

      // Check duplicate email
      const existingUser = await prisma.user.findUnique({
        where: { email: normalizedEmail },
      });

      if (existingUser) {
        res.status(409).json({
          status: "error",
          message: "Email is already registered",
        });
        return;
      }

      // Check duplicate phone
      if (phone) {
        const existingPhone = await prisma.user.findUnique({
          where: { phone },
        });

        if (existingPhone) {
          res.status(409).json({
            status: "error",
            message: "Phone number is already registered",
          });
          return;
        }
      }

      const passwordHash = await hashPassword(password);

      const user = await prisma.user.create({
        data: {
          name,
          email: normalizedEmail,
          phone: phone ?? null,
          passwordHash,
          role: "CUSTOMER",
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          role: true,
          createdAt: true,
        },
      });

      const token = generateToken(user.id, user.role);

      res.status(201).json({
        status: "success",
        message: "Registration successful",
        data: {
          user,
          token,
        },
      });
    } catch (error) {
      // Handle duplicate email/phone race conditions
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        res.status(409).json({
          status: "error",
          message: "Email or phone number is already registered",
        });
        return;
      }

      next(error);
    }
  },
);

// USER LOGIN
router.post(
  "/login",
  validateBody(loginSchema),
  async (req, res, next) => {
    try {
      const { email, password } = req.body;

      const user = await prisma.user.findUnique({
        where: {
          email: email.toLowerCase(),
        },
      });

      if (!user || !user.isActive) {
        res.status(401).json({
          status: "error",
          message: "Invalid email or password",
        });
        return;
      }

      const passwordMatches = await comparePassword(
        password,
        user.passwordHash,
      );

      if (!passwordMatches) {
        res.status(401).json({
          status: "error",
          message: "Invalid email or password",
        });
        return;
      }

      const token = generateToken(user.id, user.role);

      res.status(200).json({
        status: "success",
        message: "Login successful",
        data: {
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            phone: user.phone,
            role: user.role,
          },
          token,
        },
      });
    } catch (error) {
      next(error);
    }
  },
);

export default router;