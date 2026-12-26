
import { Router } from "express";

import { prisma } from "../lib/prisma.js";
import { redisClient } from "../lib/redis.js";
import { authenticate } from "../middleware/authenticate.js";
import { authorize } from "../middleware/authorize.js";
import { validateBody } from "../middleware/validate-request.js";
import { riderLocationSchema } from "../validators/rider.schema.js";

const router = Router();

const RIDER_LOCATION_KEY = "riders:locations";
const RIDER_LAST_SEEN_PREFIX = "riders:last_seen:";
const RIDER_OFFLINE_AFTER_SECONDS = 60;

// UPDATE RIDER LOCATION
router.post(
  "/:id/location",
  authenticate,
  authorize("RIDER"),
  validateBody(riderLocationSchema),
  async (req, res, next) => {
    try {
      const auth = res.locals.auth as {
        userId: string;
      };

      // Normalize Express 5 route parameter.
      const rawRiderId = req.params.id;
      const riderId =
        typeof rawRiderId === "string" ? rawRiderId : undefined;

      // Validate rider ID.
      if (
        !riderId ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          riderId,
        )
      ) {
        res.status(400).json({
          status: "error",
          message: "Invalid rider ID",
        });
        return;
      }

      // Support both { latitude, longitude } and { lat, lng }.
      const body = req.body as
        | { latitude: number; longitude: number }
        | { lat: number; lng: number };

      const latitude =
        "latitude" in body ? body.latitude : body.lat;

      const longitude =
        "longitude" in body ? body.longitude : body.lng;

      // Find rider and verify ownership.
      const rider = await prisma.rider.findUnique({
        where: {
          id: riderId,
        },
        select: {
          id: true,
          userId: true,
          capacity: true,
          activeOrderCount: true,
        },
      });

      if (!rider) {
        res.status(404).json({
          status: "error",
          message: "Rider not found",
        });
        return;
      }

      if (rider.userId !== auth.userId) {
        res.status(403).json({
          status: "error",
          message: "You cannot update another rider's location",
        });
        return;
      }

      const now = new Date();

      // Update rider location in Redis GEO.
      await redisClient.geoAdd(RIDER_LOCATION_KEY, {
        longitude,
        latitude,
        member: rider.id,
      });

      // Automatically expire last-seen key after 60 seconds.
      await redisClient.set(
        `${RIDER_LAST_SEEN_PREFIX}${rider.id}`,
        now.getTime().toString(),
        {
          EX: RIDER_OFFLINE_AFTER_SECONDS,
        },
      );

      // Save latest location in PostgreSQL.
      const updatedRider = await prisma.rider.update({
        where: {
          id: rider.id,
        },
        data: {
          latitude,
          longitude,
          lastLocationAt: now,
          status:
            rider.activeOrderCount >= rider.capacity
              ? "BUSY"
              : "AVAILABLE",
        },
        select: {
          id: true,
          status: true,
          lastLocationAt: true,
        },
      });

      res.status(200).json({
        status: "success",
        message: "Rider location updated successfully",
        data: {
          rider_id: updatedRider.id,
          latitude,
          longitude,
          status: updatedRider.status,
          online: true,
          last_location_at: updatedRider.lastLocationAt,
        },
      });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
