import { Router } from "express";
import { createHash } from "node:crypto";
import { Prisma } from "../generated/prisma/client.js";

import { prisma } from "../lib/prisma.js";
import { authenticate } from "../middleware/authenticate.js";
import { authorize } from "../middleware/authorize.js";
import { validateBody } from "../middleware/validate-request.js";

import {
  createOrderSchema,
  updateOrderStatusSchema,
} from "../validators/order.schema.js";

const router = Router();

type OrderRequest = {
  restaurant_id: string;
  items: {
    menu_item_id: string;
    quantity: number;
  }[];
  delivery_address: string;
  delivery_latitude: number;
  delivery_longitude: number;
};

type AuthUser = {
  userId: string;
  role: "CUSTOMER" | "RESTAURANT" | "RIDER" | "ADMIN";
};

type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "READY"
  | "PICKED_UP"
  | "DELIVERED"
  | "CANCELLED";

// Create a stable hash of the request.
const createRequestHash = (body: OrderRequest): string => {
  const canonicalRequest = {
    restaurant_id: body.restaurant_id,
    items: [...body.items].sort((a, b) =>
      a.menu_item_id.localeCompare(b.menu_item_id),
    ),
    delivery_address: body.delivery_address,
    delivery_latitude: body.delivery_latitude,
    delivery_longitude: body.delivery_longitude,
  };

  return createHash("sha256")
    .update(JSON.stringify(canonicalRequest))
    .digest("hex");
};

// Replay a previously completed request.
const replayExistingRequest = (
  record: {
    requestHash: string;
    response: Prisma.JsonValue | null;
  },
  requestHash: string,
  res: import("express").Response,
): void => {
  if (record.requestHash !== requestHash) {
    res.status(409).json({
      status: "error",
      message: "Idempotency key was already used with a different request",
    });
    return;
  }

  if (record.response === null) {
    res.status(409).json({
      status: "error",
      message: "The original request is still being processed",
    });
    return;
  }

  res.status(201).json(record.response);
};

// CREATE ORDER
router.post(
  "/",
  authenticate,
  authorize("CUSTOMER"),
  validateBody(createOrderSchema),
  async (req, res, next) => {
    try {
      const auth = res.locals.auth as AuthUser;

      const {
        restaurant_id,
        items,
        delivery_address,
        delivery_latitude,
        delivery_longitude,
      } = req.body as OrderRequest;

      // Validate Idempotency-Key.
      const idempotencyKey = req.get("Idempotency-Key")?.trim();

      if (
        !idempotencyKey ||
        idempotencyKey.length < 8 ||
        idempotencyKey.length > 128
      ) {
        res.status(400).json({
          status: "error",
          message: "A valid Idempotency-Key header is required",
        });
        return;
      }

      // Reject duplicate menu item IDs.
      const uniqueItemIds = new Set(
        items.map((item) => item.menu_item_id),
      );

      if (uniqueItemIds.size !== items.length) {
        res.status(400).json({
          status: "error",
          message: "Duplicate menu item IDs are not allowed",
        });
        return;
      }

      // Calculate request hash.
      const requestHash = createRequestHash({
        restaurant_id,
        items,
        delivery_address,
        delivery_latitude,
        delivery_longitude,
      });

      // Check existing idempotency record.
      const existingRecord = await prisma.idempotencyRecord.findUnique({
        where: {
          userId_key: {
            userId: auth.userId,
            key: idempotencyKey,
          },
        },
      });

      if (existingRecord) {
        replayExistingRequest(existingRecord, requestHash, res);
        return;
      }

      // Create order and related records in one transaction.
      const result = await prisma.$transaction(async (tx) => {
        const idempotencyRecord = await tx.idempotencyRecord.create({
          data: {
            userId: auth.userId,
            key: idempotencyKey,
            requestHash,
          },
        });

        // Check restaurant availability.
        const restaurant = await tx.restaurant.findFirst({
          where: {
            id: restaurant_id,
            isActive: true,
          },
          select: {
            id: true,
          },
        });

        if (!restaurant) {
          throw new Error("RESTAURANT_NOT_AVAILABLE");
        }

        // Fetch available menu items.
        const menuItems = await tx.menuItem.findMany({
          where: {
            id: {
              in: items.map((item) => item.menu_item_id),
            },
            restaurantId: restaurant_id,
            isAvailable: true,
          },
        });

        if (menuItems.length !== items.length) {
          throw new Error("INVALID_MENU_ITEMS");
        }

        // Calculate total using Prisma Decimal.
        let total = new Prisma.Decimal(0);

        const orderItems = items.map((item) => {
          const menuItem = menuItems.find(
            (menu) => menu.id === item.menu_item_id,
          );

          if (!menuItem) {
            throw new Error("INVALID_MENU_ITEMS");
          }

          const unitPrice = menuItem.price;
          const subtotal = unitPrice.mul(item.quantity);

          total = total.plus(subtotal);

          return {
            menuItemId: menuItem.id,
            itemName: menuItem.name,
            quantity: item.quantity,
            unitPrice,
            subtotal,
          };
        });

        // Create order, items and pending payment.
        const order = await tx.order.create({
          data: {
            customerId: auth.userId,
            restaurantId: restaurant_id,
            status: "PLACED",
            total,
            deliveryAddress: delivery_address,
            deliveryLatitude: delivery_latitude,
            deliveryLongitude: delivery_longitude,

            items: {
              create: orderItems,
            },

            payment: {
              create: {
                amount: total,
                currency: "INR",
                status: "PENDING",
              },
            },
          },
          include: {
            items: true,
            payment: {
              select: {
                status: true,
                amount: true,
                currency: true,
              },
            },
          },
        });

        if (!order.payment) {
          throw new Error("PAYMENT_CREATION_FAILED");
        }

        // Save an event for asynchronous processing.
        await tx.outboxEvent.create({
          data: {
            eventType: "ORDER_CREATED",
            payload: {
              orderId: order.id,
              customerId: auth.userId,
            },
          },
        });

        const response = {
          status: "success",
          message: "Order created successfully. Payment is pending.",
          data: {
            id: order.id,
            status: order.status,
            total: order.total.toFixed(2),
            payment: {
              status: order.payment.status,
              amount: order.payment.amount.toFixed(2),
              currency: order.payment.currency,
            },
            items: order.items.map((item) => ({
              id: item.id,
              name: item.itemName,
              quantity: item.quantity,
              unit_price: item.unitPrice.toFixed(2),
              subtotal: item.subtotal.toFixed(2),
            })),
          },
        };

        // Save response for future retries.
        await tx.idempotencyRecord.update({
          where: {
            id: idempotencyRecord.id,
          },
          data: {
            response: response as Prisma.InputJsonValue,
          },
        });

        return response;
      });

      res.status(201).json(result);
    } catch (error) {
      // Handle simultaneous requests with the same key.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        try {
          const auth = res.locals.auth as AuthUser;
          const idempotencyKey = req.get("Idempotency-Key")?.trim();

          if (idempotencyKey) {
            const existingRecord =
              await prisma.idempotencyRecord.findUnique({
                where: {
                  userId_key: {
                    userId: auth.userId,
                    key: idempotencyKey,
                  },
                },
              });

            if (existingRecord) {
              replayExistingRequest(
                existingRecord,
                createRequestHash(req.body as OrderRequest),
                res,
              );
              return;
            }
          }
        } catch (lookupError) {
          next(lookupError);
          return;
        }
      }

      if (error instanceof Error) {
        if (error.message === "RESTAURANT_NOT_AVAILABLE") {
          res.status(404).json({
            status: "error",
            message: "Restaurant not found or unavailable",
          });
          return;
        }

        if (error.message === "INVALID_MENU_ITEMS") {
          res.status(400).json({
            status: "error",
            message: "One or more menu items are unavailable or invalid",
          });
          return;
        }
      }

      next(error);
    }
  },
);

// UPDATE ORDER STATUS
router.post(
  "/:id/status",
  authenticate,
  authorize("CUSTOMER", "RESTAURANT", "RIDER", "ADMIN"),
  validateBody(updateOrderStatusSchema),
  async (req, res, next) => {
    try {
      const auth = res.locals.auth as AuthUser;

      // Express 5 route parameter can be a string or string array.
      const rawOrderId = req.params.id;
      const orderId =
        typeof rawOrderId === "string" ? rawOrderId : undefined;

      const requestedStatus = (
        req.body as { status: OrderStatus }
      ).status;

      // Validate order ID.
      if (
        !orderId ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          orderId,
        )
      ) {
        res.status(400).json({
          status: "error",
          message: "Invalid order ID",
        });
        return;
      }

      const result = await prisma.$transaction(async (tx) => {
        // Find the order.
        const order = await tx.order.findUnique({
          where: {
            id: orderId,
          },
        });

        if (!order) {
          throw new Error("ORDER_NOT_FOUND");
        }

        // Verify customer ownership.
        if (
          auth.role === "CUSTOMER" &&
          order.customerId !== auth.userId
        ) {
          throw new Error("ORDER_FORBIDDEN");
        }

        // Verify restaurant ownership.
        if (auth.role === "RESTAURANT") {
          const restaurant = await tx.restaurant.findUnique({
            where: {
              id: order.restaurantId,
            },
            select: {
              userId: true,
            },
          });

          if (!restaurant || restaurant.userId !== auth.userId) {
            throw new Error("ORDER_FORBIDDEN");
          }
        }

        // Verify assigned rider ownership.
        if (auth.role === "RIDER") {
          if (!order.riderId) {
            throw new Error("ORDER_FORBIDDEN");
          }

          const rider = await tx.rider.findUnique({
            where: {
              id: order.riderId,
            },
            select: {
              userId: true,
            },
          });

          if (!rider || rider.userId !== auth.userId) {
            throw new Error("ORDER_FORBIDDEN");
          }
        }

        // Check legal transitions and role permissions.
        let allowed = false;

        if (
          auth.role === "CUSTOMER" ||
          auth.role === "ADMIN"
        ) {
          allowed =
            requestedStatus === "CANCELLED" &&
            order.status === "PLACED";
        }

        if (auth.role === "RESTAURANT") {
          allowed =
            requestedStatus === "READY" &&
            order.status === "ACCEPTED";
        }

        if (auth.role === "RIDER") {
          allowed =
            (requestedStatus === "PICKED_UP" &&
              order.status === "READY") ||
            (requestedStatus === "DELIVERED" &&
              order.status === "PICKED_UP");
        }

        if (!allowed) {
          throw new Error("INVALID_STATUS_TRANSITION");
        }

        // Conditional update protects against concurrent status changes.
        const updated = await tx.order.updateMany({
          where: {
            id: orderId,
            status: order.status,
          },
          data: {
            status: requestedStatus,
          },
        });

        if (updated.count !== 1) {
          throw new Error("ORDER_STATUS_CONFLICT");
        }

        // Queue dispatch when restaurant marks food READY.
        if (requestedStatus === "READY") {
          await tx.outboxEvent.create({
            data: {
              eventType: "ORDER_READY",
              payload: {
                orderId,
              },
            },
          });
        }

        return {
          id: order.id,
          status: requestedStatus,
          total: order.total.toFixed(2),
        };
      });

      res.status(200).json({
        status: "success",
        message: "Order status updated successfully",
        data: result,
      });
    } catch (error) {
      if (error instanceof Error) {
        if (error.message === "ORDER_NOT_FOUND") {
          res.status(404).json({
            status: "error",
            message: "Order not found",
          });
          return;
        }

        if (error.message === "ORDER_FORBIDDEN") {
          res.status(403).json({
            status: "error",
            message: "You cannot update this order",
          });
          return;
        }

        if (
          error.message === "INVALID_STATUS_TRANSITION" ||
          error.message === "ORDER_STATUS_CONFLICT"
        ) {
          res.status(409).json({
            status: "error",
            message: "Invalid or conflicting order status transition",
          });
          return;
        }
      }

      next(error);
    }
  },
);

// GET ORDER DETAILS
router.get(
  "/:id",
  authenticate,
  authorize("CUSTOMER", "RESTAURANT", "RIDER", "ADMIN"),
  async (req, res, next) => {
    try {
      const auth = res.locals.auth as AuthUser;

      const rawOrderId = req.params.id;
      const orderId =
        typeof rawOrderId === "string" ? rawOrderId : undefined;

      // Validate order ID before querying PostgreSQL.
      if (
        !orderId ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          orderId,
        )
      ) {
        res.status(400).json({
          status: "error",
          message: "Invalid order ID",
        });
        return;
      }

      const order = await prisma.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          customerId: true,
          status: true,
          total: true,
          deliveryAddress: true,
          deliveryLatitude: true,
          deliveryLongitude: true,
          createdAt: true,
          updatedAt: true,
          customer: {
            select: {
              id: true,
              name: true,
              email: true,
              phone: true,
            },
          },
          restaurant: {
            select: {
              id: true,
              name: true,
              userId: true,
              latitude: true,
              longitude: true,
            },
          },
          rider: {
            select: {
              id: true,
              userId: true,
              status: true,
              latitude: true,
              longitude: true,
              lastLocationAt: true,
              user: {
                select: {
                  id: true,
                  name: true,
                  phone: true,
                },
              },
            },
          },
          items: {
            select: {
              id: true,
              itemName: true,
              quantity: true,
              unitPrice: true,
              subtotal: true,
            },
          },
          payment: {
            select: {
              status: true,
              amount: true,
              currency: true,
              createdAt: true,
              updatedAt: true,
            },
          },
        },
      });

      if (!order) {
        res.status(404).json({
          status: "error",
          message: "Order not found",
        });
        return;
      }

      // Customers can only view their own orders.
      // Restaurant owners can only view orders for their restaurant.
      // Riders can only view orders assigned to them.
      const isAllowed =
        auth.role === "ADMIN" ||
        (auth.role === "CUSTOMER" &&
          order.customerId === auth.userId) ||
        (auth.role === "RESTAURANT" &&
          order.restaurant.userId === auth.userId) ||
        (auth.role === "RIDER" &&
          order.rider?.userId === auth.userId);

      if (!isAllowed) {
        res.status(403).json({
          status: "error",
          message: "You cannot view this order",
        });
        return;
      }

      res.status(200).json({
        status: "success",
        message: "Order retrieved successfully",
        data: {
          id: order.id,
          status: order.status,
          total: order.total.toFixed(2),
          delivery_address: order.deliveryAddress,
          delivery_latitude: order.deliveryLatitude,
          delivery_longitude: order.deliveryLongitude,
          created_at: order.createdAt,
          updated_at: order.updatedAt,
          customer: order.customer,
          restaurant: {
            id: order.restaurant.id,
            name: order.restaurant.name,
            latitude: order.restaurant.latitude,
            longitude: order.restaurant.longitude,
          },
          rider: order.rider
            ? {
                id: order.rider.id,
                name: order.rider.user.name,
                phone: order.rider.user.phone,
                status: order.rider.status,
                latitude: order.rider.latitude,
                longitude: order.rider.longitude,
                last_location_at: order.rider.lastLocationAt,
              }
            : null,
          items: order.items.map((item) => ({
            id: item.id,
            name: item.itemName,
            quantity: item.quantity,
            unit_price: item.unitPrice.toFixed(2),
            subtotal: item.subtotal.toFixed(2),
          })),
          payment: order.payment
            ? {
                status: order.payment.status,
                amount: order.payment.amount.toFixed(2),
                currency: order.payment.currency,
                created_at: order.payment.createdAt,
                updated_at: order.payment.updatedAt,
              }
            : null,
        },
      });
    } catch (error) {
      next(error);
    }
  },
);


// GET ORDER LIVE TRACKING (SSE)
// Sends the latest rider location and an approximate ETA every five seconds.
// ETA is a rough estimate based on straight-line distance, a road-distance
// multiplier, and an assumed average city speed. It is not turn-by-turn routing.
const TRACKING_INTERVAL_MS = 5 * 1000;
const TRACKING_RIDER_ONLINE_WINDOW_MS = 60 * 1000;
const ASSUMED_CITY_SPEED_KMH = 20;
const ESTIMATED_ROAD_DISTANCE_FACTOR = 1.3;

const calculateTrackingDistanceKm = (
  latitude1: number,
  longitude1: number,
  latitude2: number,
  longitude2: number,
): number => {
  const toRadians = (degrees: number): number =>
    (degrees * Math.PI) / 180;

  const earthRadiusKm = 6371;
  const latitudeDifference = toRadians(latitude2 - latitude1);
  const longitudeDifference = toRadians(longitude2 - longitude1);

  const a =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(toRadians(latitude1)) *
      Math.cos(toRadians(latitude2)) *
      Math.sin(longitudeDifference / 2) ** 2;

  return (
    2 *
    earthRadiusKm *
    Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  );
};

router.get(
  "/:id/track",
  authenticate,
  authorize("CUSTOMER", "RESTAURANT", "RIDER", "ADMIN"),
  async (req, res, next) => {
    try {
      const auth = res.locals.auth as AuthUser;
      const rawOrderId = req.params.id;
      const orderId =
        typeof rawOrderId === "string" ? rawOrderId : undefined;

      if (
        !orderId ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          orderId,
        )
      ) {
        res.status(400).json({
          status: "error",
          message: "Invalid order ID",
        });
        return;
      }

      // Authorize once before opening the long-lived stream.
      const orderAccess = await prisma.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          customerId: true,
          restaurant: {
            select: { userId: true },
          },
          rider: {
            select: { userId: true },
          },
        },
      });

      if (!orderAccess) {
        res.status(404).json({
          status: "error",
          message: "Order not found",
        });
        return;
      }

      const isAllowed =
        auth.role === "ADMIN" ||
        (auth.role === "CUSTOMER" &&
          orderAccess.customerId === auth.userId) ||
        (auth.role === "RESTAURANT" &&
          orderAccess.restaurant.userId === auth.userId) ||
        (auth.role === "RIDER" &&
          orderAccess.rider?.userId === auth.userId);

      if (!isAllowed) {
        res.status(403).json({
          status: "error",
          message: "You cannot track this order",
        });
        return;
      }

      // Set SSE headers only after validation and authorization succeed.
      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();
      res.write("retry: 5000\n\n");
      res.write(": tracking connection established\n\n");

      let interval: ReturnType<typeof setInterval> | undefined;
      let isPolling = false;
      let streamClosed = false;

      const cleanup = (): void => {
        streamClosed = true;
        if (interval) {
          clearInterval(interval);
          interval = undefined;
        }
      };

      // The response close event fires when the client disconnects.
      res.on("close", cleanup);

      const sendTrackingUpdate = async (): Promise<void> => {
        if (
          streamClosed ||
          isPolling ||
          res.writableEnded ||
          res.destroyed
        ) {
          return;
        }

        isPolling = true;

        try {
          const currentOrder = await prisma.order.findUnique({
            where: { id: orderId },
            select: {
              id: true,
              status: true,
              deliveryLatitude: true,
              deliveryLongitude: true,
              rider: {
                select: {
                  id: true,
                  status: true,
                  latitude: true,
                  longitude: true,
                  lastLocationAt: true,
                  user: {
                    select: { name: true },
                  },
                },
              },
            },
          });

          if (!currentOrder) {
            res.write(
              `event: tracking_error\ndata: ${JSON.stringify({ message: "Order not found" })}\n\n`,
            );
            cleanup();
            res.end();
            return;
          }

          const rider = currentOrder.rider;
          const now = Date.now();
          const lastLocationAt = rider?.lastLocationAt ?? null;
          const locationAgeMs = lastLocationAt
            ? now - lastLocationAt.getTime()
            : null;

          const isRiderOnline =
            locationAgeMs !== null &&
            locationAgeMs >= 0 &&
            locationAgeMs <= TRACKING_RIDER_ONLINE_WINDOW_MS;

          let distanceKm: number | null = null;
          let etaMinutes: number | null = null;

          if (
            rider &&
            isRiderOnline &&
            rider.latitude !== null &&
            rider.longitude !== null
          ) {
            distanceKm = calculateTrackingDistanceKm(
              rider.latitude,
              rider.longitude,
              currentOrder.deliveryLatitude,
              currentOrder.deliveryLongitude,
            );

            const estimatedRoadDistanceKm =
              distanceKm * ESTIMATED_ROAD_DISTANCE_FACTOR;

            etaMinutes = Math.ceil(
              (estimatedRoadDistanceKm / ASSUMED_CITY_SPEED_KMH) * 60,
            );
          }

          const payload = {
            order_id: currentOrder.id,
            order_status: currentOrder.status,
            timestamp: new Date().toISOString(),
            rider: rider
              ? {
                  id: rider.id,
                  name: rider.user.name,
                  status: rider.status,
                  online: isRiderOnline,
                  latitude: rider.latitude,
                  longitude: rider.longitude,
                  last_location_at: lastLocationAt,
                }
              : null,
            distance_km: distanceKm === null
              ? null
              : Number(distanceKm.toFixed(2)),
            estimated_eta_minutes: etaMinutes,
            eta_note:
              etaMinutes === null
                ? "ETA unavailable until a fresh rider location is received"
                : "Approximate ETA using straight-line distance, a 1.3 road-distance factor and an assumed 20 km/h city speed; actual route and traffic may differ",
          };

          if (streamClosed || res.destroyed || res.writableEnded) {
            return;
          }

          res.write(
            `event: tracking\ndata: ${JSON.stringify(payload)}\n\n`,
          );

          if (
            currentOrder.status === "DELIVERED" ||
            currentOrder.status === "CANCELLED"
          ) {
            res.write(
              `event: tracking_complete\ndata: ${JSON.stringify({ order_status: currentOrder.status })}\n\n`,
            );
            cleanup();
            res.end();
          }
        } catch (error) {
          console.error("Order tracking stream error:", error);

          if (!streamClosed && !res.destroyed && !res.writableEnded) {
            res.write(
              `event: tracking_error\ndata: ${JSON.stringify({ message: "Unable to retrieve tracking update" })}\n\n`,
            );
            cleanup();
            res.end();
          }
        } finally {
          isPolling = false;
        }
      };

      // Send the first update immediately, then every five seconds.
      await sendTrackingUpdate();

      if (!streamClosed && !res.writableEnded && !res.destroyed) {
        interval = setInterval(() => {
          void sendTrackingUpdate();
        }, TRACKING_INTERVAL_MS);
      }
    } catch (error) {
      next(error);
    }
  },
);

export default router;
