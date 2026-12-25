import { z } from "zod";

// Validate payment webhook body
export const paymentWebhookSchema = z.object({
  id: z.string().min(1),

  type: z.literal("payment.succeeded"),

  data: z.object({
    order_id: z.uuid(),
    amount: z.number().positive(),
  }),
});