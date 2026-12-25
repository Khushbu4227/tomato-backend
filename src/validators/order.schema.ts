import { z } from "zod";

// Validate order creation request
export const createOrderSchema = z.object({
  restaurant_id: z.uuid(),

  items: z
    .array(
      z.object({
        menu_item_id: z.uuid(),
        quantity: z.number().int().min(1).max(50),
      }),
    )
    .min(1, "At least one item is required")
    .max(50, "Maximum 50 different items are allowed"),

  delivery_address: z
    .string()
    .trim()
    .min(5, "Delivery address is too short")
    .max(500, "Delivery address is too long"),

  delivery_latitude: z.number().min(-90).max(90),

  delivery_longitude: z.number().min(-180).max(180),
});

// Validate order status update request
export const updateOrderStatusSchema = z.object({
  status: z.enum([
    "PLACED",
    "ACCEPTED",
    "READY",
    "PICKED_UP",
    "DELIVERED",
    "CANCELLED",
  ]),
});