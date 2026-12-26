import { createClient } from "redis";

// Create Redis client.
export const redisClient = createClient({
  url: process.env.REDIS_URL || "redis://127.0.0.1:6379",
});

// Handle Redis connection errors.
redisClient.on("error", (error) => {
  console.error("Redis connection error:", error.message);
});

// Connect to Redis.
export const connectRedis = async (): Promise<void> => {
  if (!redisClient.isOpen) {
    await redisClient.connect();
    console.log("Redis connected successfully");
  }
};

// Disconnect Redis gracefully.
export const disconnectRedis = async (): Promise<void> => {
  if (redisClient.isOpen) {
    await redisClient.quit();
    console.log("Redis disconnected");
  }
};