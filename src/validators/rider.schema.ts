import { z } from "zod";

// Validate rider's location ping
export const riderLocationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

// Validate delivery offer acceptance
export const acceptOfferSchema = z.object({
  offer_id: z.uuid(),
});