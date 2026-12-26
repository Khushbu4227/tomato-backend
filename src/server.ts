

import "dotenv/config";

import app from "./app/app.js";

import {
  connectRedis,
  disconnectRedis,
} from "./lib/redis.js";

import {
  startRiderOfflineWorker,
  stopRiderOfflineWorker,
} from "./workers/rider-offline.worker.js";

import {
  startDispatchWorker,
  stopDispatchWorker,
} from "./workers/dispatch.worker.js";

const PORT = Number(process.env.PORT) || 3000;

const startServer = async (): Promise<void> => {
  try {
    // Connect Redis before starting background workers.
    await connectRedis();

    // Start rider offline monitoring.
    startRiderOfflineWorker();

    // Start asynchronous delivery dispatch.
    startDispatchWorker();

    const server = app.listen(PORT, () => {
      console.log(`Tomato Backend running on http://localhost:${PORT}`);
      console.log(`Health check: http://localhost:${PORT}/health`);
    });

    // Gracefully shut down the application.
    const shutdown = (): void => {
      console.log("Shutting down Tomato Backend...");

      stopRiderOfflineWorker();
      stopDispatchWorker();

      server.close(() => {
        void disconnectRedis().finally(() => {
          process.exit(0);
        });
      });
    };

    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (error) {
    console.error("Failed to start Tomato Backend:", error);

    stopRiderOfflineWorker();
    stopDispatchWorker();

    await disconnectRedis().catch(() => undefined);

    process.exit(1);
  }
};

void startServer();
