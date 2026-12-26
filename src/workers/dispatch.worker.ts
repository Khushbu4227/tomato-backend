
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import { redisClient } from "../lib/redis.js";

const RIDER_GEO_KEY = "riders:locations";
const OFFER_DURATION_MS = 30 * 1000;
const RIDER_ONLINE_WINDOW_MS = 60 * 1000;
const RIDER_REOFFER_COOLDOWN_MS = 60 * 1000;
const SEARCH_RADIUS_KM = 50;
const WORKER_INTERVAL_MS = 1000;
const PROCESSING_LEASE_MS = 30 * 1000;
const RETRY_BASE_MS = 3000;
const RETRY_MAX_MS = 30 * 1000;
const MAX_EVENTS_PER_CYCLE = 10;
const MAX_EXPIRED_OFFERS_PER_CYCLE = 50;

type GeoCandidate = {
  riderId: string;
  distanceKm: number;
};

type LockedRow = {
  id: string;
};

type RiderLockRow = {
  userId: string;
  status: string;
  capacity: number;
  activeOrderCount: number;
  lastLocationAt: Date | null;
};

type OfferResult =
  | "CREATED"
  | "OFFER_EXISTS"
  | "ORDER_NOT_DISPATCHABLE"
  | "RIDER_UNAVAILABLE"
  | "RIDER_ALREADY_TRIED";

const getOrderId = (
  payload: Prisma.JsonValue,
): string | null => {
  if (
    payload === null ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  ) {
    return null;
  }

  const orderId = payload["orderId"];
  return typeof orderId === "string" ? orderId : null;
};

// Lock an order using a supported PostgreSQL return type.
const lockOrder = async (
  tx: Prisma.TransactionClient,
  orderId: string,
): Promise<boolean> => {
  const rows = await tx.$queryRaw<LockedRow[]>`
    SELECT "id"::text AS "id"
    FROM "Order"
    WHERE "id" = ${orderId}::uuid
    FOR UPDATE
  `;

  return rows.length === 1;
};

// Search nearest riders using Redis GEO.
const findNearbyRiders = async (
  longitude: number,
  latitude: number,
): Promise<GeoCandidate[]> => {
  const response: unknown = await redisClient.sendCommand([
    "GEOSEARCH",
    RIDER_GEO_KEY,
    "FROMLONLAT",
    longitude.toString(),
    latitude.toString(),
    "BYRADIUS",
    SEARCH_RADIUS_KM.toString(),
    "km",
    "ASC",
    "WITHDIST",
  ]);

  if (!Array.isArray(response)) {
    return [];
  }

  const candidates: GeoCandidate[] = [];

  for (const entry of response) {
    if (
      Array.isArray(entry) &&
      typeof entry[0] === "string"
    ) {
      const distanceKm = Number(entry[1]);

      if (Number.isFinite(distanceKm)) {
        candidates.push({
          riderId: entry[0],
          distanceKm,
        });
      }
    }
  }

  return candidates;
};

const completeOutboxEvent = async (
  eventId: string,
): Promise<void> => {
  await prisma.outboxEvent.updateMany({
    where: {
      id: eventId,
      status: "PROCESSING",
    },
    data: {
      status: "COMPLETED",
      processedAt: new Date(),
    },
  });
};

const retryOutboxEvent = async (
  eventId: string,
  attempts: number,
): Promise<void> => {
  const exponent = Math.min(
    Math.max(attempts - 1, 0),
    4,
  );

  const delayMs = Math.min(
    RETRY_BASE_MS * 2 ** exponent,
    RETRY_MAX_MS,
  );

  await prisma.outboxEvent.updateMany({
    where: {
      id: eventId,
      status: "PROCESSING",
    },
    data: {
      status: "PENDING",
      availableAt: new Date(Date.now() + delayMs),
    },
  });
};

// Create offer with order and rider row locks.
const createOffer = async (
  orderId: string,
  riderId: string,
): Promise<OfferResult> => {
  return prisma.$transaction(async (tx) => {
    const orderLocked = await lockOrder(tx, orderId);

    if (!orderLocked) {
      return "ORDER_NOT_DISPATCHABLE";
    }

    const now = new Date();

    const onlineCutoff = new Date(
      now.getTime() - RIDER_ONLINE_WINDOW_MS,
    );

    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        riderId: true,
      },
    });

    if (
      !order ||
      order.status !== "READY" ||
      order.riderId !== null
    ) {
      return "ORDER_NOT_DISPATCHABLE";
    }

    const existingOffer = await tx.deliveryOffer.findFirst({
      where: {
        orderId,
        status: "PENDING",
        expiresAt: { gt: now },
      },
      select: { id: true },
    });

    if (existingOffer) {
      return "OFFER_EXISTS";
    }

    // Lock and fetch rider in one query.
    const riderRows = await tx.$queryRaw<RiderLockRow[]>`
      SELECT
        "userId"::text AS "userId",
        "status"::text AS "status",
        "capacity",
        "activeOrderCount",
        "lastLocationAt"
      FROM "Rider"
      WHERE "id" = ${riderId}::uuid
      FOR UPDATE
    `;

    const rider = riderRows[0];

    if (
      !rider ||
      rider.status !== "AVAILABLE" ||
      rider.activeOrderCount >= rider.capacity ||
      !rider.lastLocationAt ||
      rider.lastLocationAt < onlineCutoff
    ) {
      return "RIDER_UNAVAILABLE";
    }

    const recentOffer = await tx.deliveryOffer.findFirst({
      where: {
        orderId,
        riderId,
        createdAt: {
          gte: new Date(
            now.getTime() - RIDER_REOFFER_COOLDOWN_MS,
          ),
        },
      },
      select: { id: true },
    });

    if (recentOffer) {
      return "RIDER_ALREADY_TRIED";
    }

    const offer = await tx.deliveryOffer.create({
      data: {
        orderId,
        riderId,
        status: "PENDING",
        expiresAt: new Date(
          now.getTime() + OFFER_DURATION_MS,
        ),
      },
    });

    console.log(
      `Dispatch offer created: order=${orderId}, rider=${riderId}, offer=${offer.id}`,
    );

    return "CREATED";
  });
};

// Process one ORDER_READY event.
const processNextOutboxEvent = async (): Promise<boolean> => {
  const now = new Date();

  const staleProcessingBefore = new Date(
    now.getTime() - PROCESSING_LEASE_MS,
  );

  const event = await prisma.outboxEvent.findFirst({
    where: {
      eventType: "ORDER_READY",
      OR: [
        {
          status: "PENDING",
          availableAt: { lte: now },
        },
        {
          status: "PROCESSING",
          updatedAt: { lt: staleProcessingBefore },
        },
      ],
    },
    orderBy: {
      createdAt: "asc",
    },
  });

  if (!event) {
    return false;
  }

  const claimed = await prisma.outboxEvent.updateMany({
    where: {
      id: event.id,
      OR: [
        {
          status: "PENDING",
          availableAt: { lte: now },
        },
        {
          status: "PROCESSING",
          updatedAt: { lt: staleProcessingBefore },
        },
      ],
    },
    data: {
      status: "PROCESSING",
      attempts: { increment: 1 },
    },
  });

  if (claimed.count !== 1) {
    return true;
  }

  const attempts = event.attempts + 1;

  try {
    const orderId = getOrderId(event.payload);

    if (!orderId) {
      await prisma.outboxEvent.updateMany({
        where: {
          id: event.id,
          status: "PROCESSING",
        },
        data: {
          status: "FAILED",
          processedAt: new Date(),
        },
      });

      return true;
    }

    // Use restaurant pickup coordinates for nearest rider search.
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        riderId: true,
        restaurant: {
          select: {
            latitude: true,
            longitude: true,
          },
        },
      },
    });

    if (
      !order ||
      order.status !== "READY" ||
      order.riderId !== null
    ) {
      await completeOutboxEvent(event.id);
      return true;
    }

    const existingOffer = await prisma.deliveryOffer.findFirst({
      where: {
        orderId,
        status: "PENDING",
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });

    if (existingOffer) {
      await completeOutboxEvent(event.id);
      return true;
    }

    const candidates = await findNearbyRiders(
      order.restaurant.longitude,
      order.restaurant.latitude,
    );

    if (candidates.length === 0) {
      await retryOutboxEvent(event.id, attempts);
      return true;
    }

    const onlineCutoff = new Date(
      Date.now() - RIDER_ONLINE_WINDOW_MS,
    );

    const recentOffers = await prisma.deliveryOffer.findMany({
      where: {
        orderId,
        createdAt: {
          gte: new Date(
            Date.now() - RIDER_REOFFER_COOLDOWN_MS,
          ),
        },
      },
      select: { riderId: true },
    });

    const excludedRiders = new Set(
      recentOffers.map((offer) => offer.riderId),
    );

    const eligibleIds = candidates
      .filter(
        (candidate) => !excludedRiders.has(candidate.riderId),
      )
      .map((candidate) => candidate.riderId);

    if (eligibleIds.length === 0) {
      await retryOutboxEvent(event.id, attempts);
      return true;
    }

    const riders = await prisma.rider.findMany({
      where: {
        id: { in: eligibleIds },
        status: "AVAILABLE",
        lastLocationAt: { gte: onlineCutoff },
      },
      select: {
        id: true,
        capacity: true,
        activeOrderCount: true,
      },
    });

    const riderById = new Map(
      riders.map((rider) => [rider.id, rider]),
    );

    // Try candidates in nearest-first order.
    for (const candidate of candidates) {
      if (excludedRiders.has(candidate.riderId)) {
        continue;
      }

      const rider = riderById.get(candidate.riderId);

      if (
        !rider ||
        rider.activeOrderCount >= rider.capacity
      ) {
        continue;
      }

      const result = await createOffer(
        orderId,
        candidate.riderId,
      );

      if (result === "CREATED") {
        await completeOutboxEvent(event.id);
        return true;
      }

      if (
        result === "OFFER_EXISTS" ||
        result === "ORDER_NOT_DISPATCHABLE"
      ) {
        await completeOutboxEvent(event.id);
        return true;
      }
    }

    await retryOutboxEvent(event.id, attempts);
    return true;
  } catch (error) {
    console.error(
      `Dispatch event processing failed: ${event.id}`,
      error,
    );

    await retryOutboxEvent(event.id, attempts);
    return true;
  }
};

// Expire offers and create redispatch events.
const expirePendingOffers = async (): Promise<void> => {
  const now = new Date();

  const expiredOffers = await prisma.deliveryOffer.findMany({
    where: {
      status: "PENDING",
      expiresAt: { lte: now },
    },
    orderBy: { expiresAt: "asc" },
    take: MAX_EXPIRED_OFFERS_PER_CYCLE,
    select: {
      id: true,
      orderId: true,
    },
  });

  for (const offer of expiredOffers) {
    await prisma.$transaction(async (tx) => {
      const orderLocked = await lockOrder(tx, offer.orderId);

      if (!orderLocked) {
        return;
      }

      const expired = await tx.deliveryOffer.updateMany({
        where: {
          id: offer.id,
          status: "PENDING",
          expiresAt: { lte: now },
        },
        data: {
          status: "EXPIRED",
          respondedAt: now,
        },
      });

      if (expired.count !== 1) {
        return;
      }

      const order = await tx.order.findUnique({
        where: { id: offer.orderId },
        select: {
          status: true,
          riderId: true,
        },
      });

      if (
        !order ||
        order.status !== "READY" ||
        order.riderId !== null
      ) {
        return;
      }

      const otherPendingOffer = await tx.deliveryOffer.findFirst({
        where: {
          orderId: offer.orderId,
          status: "PENDING",
          expiresAt: { gt: now },
        },
        select: { id: true },
      });

      if (otherPendingOffer) {
        return;
      }

      await tx.outboxEvent.create({
        data: {
          eventType: "ORDER_READY",
          payload: {
            orderId: offer.orderId,
          },
        },
      });

      console.log(
        `Delivery offer expired; redispatch queued: order=${offer.orderId}`,
      );
    });
  }
};

let workerInterval: ReturnType<typeof setInterval> | null = null;
let isProcessing = false;

const runDispatchCycle = async (): Promise<void> => {
  if (isProcessing) {
    return;
  }

  isProcessing = true;

  try {
    await expirePendingOffers();

    for (
      let index = 0;
      index < MAX_EVENTS_PER_CYCLE;
      index += 1
    ) {
      const processed = await processNextOutboxEvent();

      if (!processed) {
        break;
      }
    }
  } catch (error) {
    console.error("Dispatch worker cycle failed:", error);
  } finally {
    isProcessing = false;
  }
};

export const startDispatchWorker = (): void => {
  if (workerInterval) {
    return;
  }

  console.log("Dispatch worker started");

  void runDispatchCycle();

  workerInterval = setInterval(() => {
    void runDispatchCycle();
  }, WORKER_INTERVAL_MS);
};

export const stopDispatchWorker = (): void => {
  if (workerInterval) {
    clearInterval(workerInterval);
    workerInterval = null;
    console.log("Dispatch worker stopped");
  }
};
