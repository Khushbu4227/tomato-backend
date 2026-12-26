import { z } from "zod";

// Validate rider GPS coordinates.
// Supports both latitude/longitude and lat/lng formats.
export const riderLocationSchema = z.union([
  z
    .object({
      latitude: z.number().finite().min(-90).max(90),
      longitude: z.number().finite().min(-180).max(180),
    })
    .strict(),

  z
    .object({
      lat: z.number().finite().min(-90).max(90),
      lng: z.number().finite().min(-180).max(180),
    })
    .strict(),
]);