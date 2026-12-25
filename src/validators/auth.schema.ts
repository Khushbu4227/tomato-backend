import { z } from "zod";

// Customer registration validation
export const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),

  email: z.string().trim().email().max(255),

  phone: z
    .string()
    .trim()
    .regex(/^\+?[1-9]\d{7,14}$/)
    .optional(),

  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(72, "Password is too long"),
});

// Login validation
export const loginSchema = z.object({
  email: z.string().trim().email().max(255),

  password: z.string().min(1, "Password is required").max(72),
});