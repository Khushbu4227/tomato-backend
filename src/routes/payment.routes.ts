
import { Router } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Prisma } from "../generated/prisma/client.js";

import { prisma } from "../lib/prisma.js";
import { paymentWebhookSchema } from "../validators/payment.schema.js";

const router = Router();

const MAX_TIMESTAMP_AGE_SECONDS = 300;

// Verify HMAC-SHA256 webhook signature.
const verifyWebhookSignature = (
  signatureHeader: string | undefined,
  rawBody: Buffer | undefined,
): boolean => {
  const secret = process.env["PAYMENT_WEBHOOK_SECRET"];

  if (!secret || !signatureHeader || !rawBody) {
    return false;
  }

  const timestampMatch = signatureHeader.match(/(?:^|,)t=(\d+)/);
  const signatureMatch = signatureHeader.match(/(?:^|,)v1=([a-f0-9]{64})/i);

  if (!timestampMatch || !signatureMatch) {
    return false;
  }

  const timestamp = Number(timestampMatch[1]);
  const currentTimestamp = Math.floor(Date.now() / 1000);

  if (
    !Number.isSafeInteger(timestamp) ||
    Math.abs(currentTimestamp - timestamp) > MAX_TIMESTAMP_AGE_SECONDS
  ) {
    return false;
  }

  const expectedSignature = createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest();

  const receivedSignature = Buffer.from(signatureMatch[1]!, "hex");

  if (receivedSignature.length !== expectedSignature.length) {
    return false;
  }

  return timingSafeEqual(expectedSignature, receivedSignature);
};

// PAYMENT WEBHOOK
router.post("/webhook", async (req, res, next) => {
  try {
    // 1. Verify signature before trusting the request body.
    const isValidSignature = verifyWebhookSignature(
      req.get("X-Signature"),
      req.rawBody,
    );

    if (!isValidSignature) {
      res.status(401).json({
        status: "error",
        message: "Invalid or expired webhook signature",
      });
      return;
    }

    // 2. Validate request body.
    const validation = paymentWebhookSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        status: "error",
        message: "Invalid payment webhook payload",
        errors: validation.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      });
      return;
    }

    const event = validation.data;

    // 3. Process payment atomically.
    const result = await prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({
        where: {
          orderId: event.data.order_id,
        },
        include: {
          order: true,
        },
      });

      if (!payment) {
        throw new Error("PAYMENT_NOT_FOUND");
      }

      // 4. Verify payment amount.
      if (
        payment.amount.comparedTo(
          new Prisma.Decimal(event.data.amount),
        ) !== 0
      ) {
        throw new Error("PAYMENT_AMOUNT_MISMATCH");
      }

      // 5. Handle already processed events.
      if (payment.webhookEventId === event.id) {
        return {
          alreadyProcessed: true,
          orderId: payment.orderId,
        };
      }

      if (payment.status === "SUCCEEDED") {
        throw new Error("PAYMENT_ALREADY_COMPLETED");
      }

      if (payment.status !== "PENDING") {
        throw new Error("PAYMENT_NOT_PENDING");
      }

      if (payment.order.status !== "PLACED") {
        throw new Error("ORDER_NOT_IN_PLACED_STATE");
      }

      // 6. Update payment and order in the same transaction.
      const updatedPayment = await tx.payment.updateMany({
        where: {
          id: payment.id,
          status: "PENDING",
          webhookEventId: null,
        },
        data: {
          status: "SUCCEEDED",
          webhookEventId: event.id,
        },
      });

      if (updatedPayment.count !== 1) {
        throw new Error("PAYMENT_ALREADY_PROCESSED");
      }

      const updatedOrder = await tx.order.updateMany({
        where: {
          id: payment.orderId,
          status: "PLACED",
        },
        data: {
          status: "ACCEPTED",
        },
      });

      if (updatedOrder.count !== 1) {
        throw new Error("ORDER_STATUS_UPDATE_FAILED");
      }

      // 7. Save an outbox event for asynchronous processing.
      await tx.outboxEvent.create({
        data: {
          eventType: "PAYMENT_SUCCEEDED",
          payload: {
            orderId: payment.orderId,
            paymentId: payment.id,
            webhookEventId: event.id,
          },
        },
      });

      return {
        alreadyProcessed: false,
        orderId: payment.orderId,
      };
    });

    res.status(200).json({
      status: "success",
      message: result.alreadyProcessed
        ? "Webhook event already processed"
        : "Payment verified successfully",
      data: {
        order_id: result.orderId,
        payment_status: "SUCCEEDED",
        order_status: "ACCEPTED",
      },
    });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "PAYMENT_NOT_FOUND") {
        res.status(404).json({
          status: "error",
          message: "Payment not found",
        });
        return;
      }

      if (error.message === "PAYMENT_AMOUNT_MISMATCH") {
        res.status(400).json({
          status: "error",
          message: "Payment amount does not match order total",
        });
        return;
      }

      if (
        error.message === "PAYMENT_ALREADY_COMPLETED" ||
        error.message === "PAYMENT_NOT_PENDING" ||
        error.message === "ORDER_NOT_IN_PLACED_STATE" ||
        error.message === "PAYMENT_ALREADY_PROCESSED" ||
        error.message === "ORDER_STATUS_UPDATE_FAILED"
      ) {
        res.status(409).json({
          status: "error",
          message: "Payment or order has already been processed or changed",
        });
        return;
      }
    }

    next(error);
  }
});

export default router;
