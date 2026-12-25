import bcrypt from "bcryptjs";
import jwt, { type JwtPayload } from "jsonwebtoken";

// Allowed user roles
export type UserRole =
  | "CUSTOMER"
  | "RESTAURANT"
  | "RIDER"
  | "ADMIN";

// Get JWT secret from environment variables
const getJwtSecret = (): string => {
  const secret = process.env["JWT_SECRET"];

  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET must be at least 32 characters long");
  }

  return secret;
};

// Hash password before storing it in database
export const hashPassword = async (
  password: string,
): Promise<string> => {
  return bcrypt.hash(password, 12);
};

// Compare entered password with stored password hash
export const comparePassword = async (
  password: string,
  hashedPassword: string,
): Promise<boolean> => {
  return bcrypt.compare(password, hashedPassword);
};

// Generate JWT token after successful login
export const generateToken = (
  userId: string,
  role: UserRole,
): string => {
  return jwt.sign(
    {
      sub: userId,
      role,
    },
    getJwtSecret(),
    {
      expiresIn: "1h",
      issuer: "tomato-backend",
      audience: "tomato-api",
    },
  );
};

// Verify JWT token
export const verifyToken = (
  token: string,
): { userId: string; role: UserRole } | null => {
  try {
    const decoded = jwt.verify(token, getJwtSecret(), {
      issuer: "tomato-backend",
      audience: "tomato-api",
    });

    if (typeof decoded === "string") {
      return null;
    }

    const payload = decoded as JwtPayload;

    const allowedRoles: UserRole[] = [
      "CUSTOMER",
      "RESTAURANT",
      "RIDER",
      "ADMIN",
    ];

    if (
      typeof payload.sub !== "string" ||
      !allowedRoles.includes(payload.role as UserRole)
    ) {
      return null;
    }

    return {
      userId: payload.sub,
      role: payload.role as UserRole,
    };
  } catch {
    return null;
  }
};