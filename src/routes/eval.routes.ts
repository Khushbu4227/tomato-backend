
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { prisma } from "../lib/prisma.js";
import { redisClient } from "../lib/redis.js";
import { generateToken, hashPassword } from "../lib/auth.js";

const router = Router();

const RIDER_GEO_KEY = "riders:locations";
const RIDER_LAST_SEEN_PREFIX = "riders:last_seen:";
const RIDER_LOCATION_TTL_SECONDS = 60;

const actorsSchema = z.object({
  riders: z.number().int().min(0).max(500),
  restaurants: z.number().int().min(0).max(500),
  customers: z.number().int().min(0).max(500),
  near: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  rider_capacity: z.number().int().min(1).max(10),
});

router.post("/actors", async (req, res, next) => {
  try {
    // Keep the evaluation endpoint disabled unless explicitly enabled.
    if (process.env.ENABLE_EVAL_ACTORS !== "true") {
      res.status(404).json({
        status: "error",
        message: "Evaluation endpoint is disabled",
      });
      return;
    }

    const validation = actorsSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        status: "error",
        message: "Invalid evaluation actor request",
        errors: validation.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      });
      return;
    }

    if (!redisClient.isReady) {
      res.status(503).json({
        status: "error",
        message: "Location service is unavailable",
      });
      return;
    }

    const {
      riders: riderCount,
      restaurants: restaurantCount,
      customers: customerCount,
      near,
      rider_capacity,
    } = validation.data;

    const passwordHash = await hashPassword(randomUUID());
    const now = new Date();

    const actors = await prisma.$transaction(async (tx) => {
      const riders: {
        id: string;
        token: string;
        capacity: number;
      }[] = [];

      const restaurants: {
        id: string;
        token: string;
      }[] = [];

      const customers: {
        id: string;
        token: string;
      }[] = [];

      // Create rider accounts and rider profiles.
      for (let index = 0; index < riderCount; index += 1) {
        const user = await tx.user.create({
          data: {
            name: `Evaluation Rider ${index + 1}`,
            email: `eval-rider-${randomUUID()}@tomato.local`,
            passwordHash,
            role: "RIDER",
            isActive: true,
            riderProfile: {
              create: {
                status: "AVAILABLE",
                capacity: rider_capacity,
                activeOrderCount: 0,
                latitude: near.lat,
                longitude: near.lng,
                lastLocationAt: now,
              },
            },
          },
          select: {
            id: true,
            riderProfile: {
              select: {
                id: true,
                capacity: true,
              },
            },
          },
        });

        if (!user.riderProfile) {
          throw new Error("EVALUATION_RIDER_CREATION_FAILED");
        }

        riders.push({
          id: user.riderProfile.id,
          token: generateToken(user.id, "RIDER"),
          capacity: user.riderProfile.capacity,
        });
      }

      // Create restaurant accounts and profiles.
      for (
        let index = 0;
        index < restaurantCount;
        index += 1
      ) {
        const user = await tx.user.create({
          data: {
            name: `Evaluation Restaurant Owner ${index + 1}`,
            email: `eval-restaurant-${randomUUID()}@tomato.local`,
            passwordHash,
            role: "RESTAURANT",
            isActive: true,
            restaurantProfile: {
              create: {
                name: `Evaluation Restaurant ${index + 1}`,
                address: "Evaluation Location",
                latitude: near.lat,
                longitude: near.lng,
                isActive: true,
              },
            },
          },
          select: {
            id: true,
            restaurantProfile: {
              select: {
                id: true,
              },
            },
          },
        });

        if (!user.restaurantProfile) {
          throw new Error(
            "EVALUATION_RESTAURANT_CREATION_FAILED",
          );
        }

        restaurants.push({
          id: user.restaurantProfile.id,
          token: generateToken(user.id, "RESTAURANT"),
        });
      }

      // Create customer accounts.
      for (let index = 0; index < customerCount; index += 1) {
        const user = await tx.user.create({
          data: {
            name: `Evaluation Customer ${index + 1}`,
            email: `eval-customer-${randomUUID()}@tomato.local`,
            passwordHash,
            role: "CUSTOMER",
            isActive: true,
          },
          select: {
            id: true,
          },
        });

        customers.push({
          id: user.id,
          token: generateToken(user.id, "CUSTOMER"),
        });
      }

      return {
        riders,
        restaurants,
        customers,
      };
    });

    // Register all created riders in Redis GEO.
    await Promise.all(
      actors.riders.map(async (rider) => {
        await redisClient.geoAdd(RIDER_GEO_KEY, {
          longitude: near.lng,
          latitude: near.lat,
          member: rider.id,
        });

        await redisClient.set(
          `${RIDER_LAST_SEEN_PREFIX}${rider.id}`,
          now.getTime().toString(),
          {
            EX: RIDER_LOCATION_TTL_SECONDS,
          },
        );
      }),
    );

    // Return exactly the evaluator's required response shape.
    res.status(201).json(actors);
  } catch (error) {
    next(error);
  }
});

export default router;

