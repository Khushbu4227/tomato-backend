
import { prisma } from "../lib/prisma.js";

const RIDER_OFFLINE_AFTER_MS = 60 * 1000;
const WORKER_INTERVAL_MS = 10 * 1000;

let workerInterval: ReturnType<typeof setInterval> | null = null;
let isProcessing = false;

// Find riders who have not sent a location update for 60 seconds.
const markOfflineRiders = async (): Promise<void> => {
  if (isProcessing) {
    return;
  }

  isProcessing = true;

  try {
    const cutoffTime = new Date(
      Date.now() - RIDER_OFFLINE_AFTER_MS,
    );

    const staleRiders = await prisma.rider.findMany({
      where: {
        status: {
          not: "OFFLINE",
        },
        OR: [
          {
            lastLocationAt: null,
          },
          {
            lastLocationAt: {
              lt: cutoffTime,
            },
          },
        ],
      },
      select: {
        id: true,
      },
    });

    if (staleRiders.length === 0) {
      return;
    }

    const riderIds = staleRiders.map((rider) => rider.id);

    // Recheck the timestamp during update to avoid
    // marking a rider offline if a fresh ping arrived.
    const result = await prisma.rider.updateMany({
      where: {
        id: {
          in: riderIds,
        },
        status: {
          not: "OFFLINE",
        },
        OR: [
          {
            lastLocationAt: null,
          },
          {
            lastLocationAt: {
              lt: cutoffTime,
            },
          },
        ],
      },
      data: {
        status: "OFFLINE",
      },
    });

    if (result.count > 0) {
      console.log(
        `${result.count} inactive rider(s) marked OFFLINE`,
      );
    }
  } catch (error) {
    console.error("Rider offline worker error:", error);
  } finally {
    isProcessing = false;
  }
};

// Start the background worker.
export const startRiderOfflineWorker = (): void => {
  if (workerInterval) {
    return;
  }

  console.log("Rider offline worker started");

  // Run once immediately.
  void markOfflineRiders();

  // Check for inactive riders every 10 seconds.
  workerInterval = setInterval(() => {
    void markOfflineRiders();
  }, WORKER_INTERVAL_MS);
};

// Stop the background worker.
export const stopRiderOfflineWorker = (): void => {
  if (workerInterval) {
    clearInterval(workerInterval);
    workerInterval = null;
    console.log("Rider offline worker stopped");
  }
};
