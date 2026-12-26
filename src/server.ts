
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

const PORT = Number(process.env.PORT) || 3000;

const startServer = async (): Promise<void> => {
  try {
    // Connect Redis before starting the server.
    await connectRedis();

    // Start background rider offline monitoring.
    startRiderOfflineWorker();

    const server = app.listen(PORT, () => {
      console.log(`Tomato Backend running on http://localhost:${PORT}`);
      console.log(`Health check: http://localhost:${PORT}/health`);
    });

    // Gracefully shut down the application.
    const shutdown = (): void => {
      console.log("Shutting down Tomato Backend...");

      stopRiderOfflineWorker();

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

    await disconnectRedis().catch(() => undefined);

    process.exit(1);
  }
};

void startServer();
