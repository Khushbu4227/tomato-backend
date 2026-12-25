
import { Router } from "express";
import { createHash } from "node:crypto";
import { Prisma } from "../generated/prisma/client.js";

import { prisma } from "../lib/prisma.js";
import { authenticate } from "../middleware/authenticate.js";
import { authorize } from "../middleware/authorize.js";
import { validateBody } from "../middleware/validate-request.js";
import { createOrderSchema } from "../validators/order.schema.js";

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
      const auth = res.locals.auth as { userId: string };

      const {
        restaurant_id,
        items,
        delivery_address,
        delivery_latitude,
        delivery_longitude,
      } = req.body as OrderRequest;

      // 1. Validate Idempotency-Key.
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

      // 2. Reject duplicate menu item IDs.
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

      // 3. Calculate request hash.
      const requestHash = createRequestHash({
        restaurant_id,
        items,
        delivery_address,
        delivery_latitude,
        delivery_longitude,
      });

      // 4. Check existing idempotency record.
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

      // 5. Create order and related records in one transaction.
      const result = await prisma.$transaction(async (tx) => {
        // Reserve the idempotency key.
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

        // Fetch available menu items from this restaurant.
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

        // Ensure payment was created successfully.
        if (!order.payment) {
          throw new Error("PAYMENT_CREATION_FAILED");
        }

        // Save an event for asynchronous processing.
        // Dispatch will happen only after payment and food readiness.
        await tx.outboxEvent.create({
          data: {
            eventType: "ORDER_CREATED",
            payload: {
              orderId: order.id,
              customerId: auth.userId,
            },
          },
        });

        // Prepare API response.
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
      // Handle simultaneous requests with the same idempotency key.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        try {
          const auth = res.locals.auth as { userId: string };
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

      // Handle known business errors.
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

export default router;
