import { z } from "zod";

// Validate UUID IDs
export const idSchema = z.uuid();

// Validate latitude and longitude
export const latitudeSchema = z.number().min(-90).max(90);

export const longitudeSchema = z.number().min(-180).max(180);

// Validate location coordinates
export const locationSchema = z.object({
  lat: latitudeSchema,
  lng: longitudeSchema,
});