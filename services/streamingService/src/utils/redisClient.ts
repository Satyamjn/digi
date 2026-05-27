// services/streamingService/src/utils/redisClient.ts
import { createClient } from "redis";

const redis = createClient({
  url: process.env.REDIS_URL || "redis://localhost:6379",
});

redis.on("error", (err: any) => console.error("[Streaming Redis Error]:", err));
redis.on("connect", () => console.log("[Streaming Redis] Connected"));
redis.on("ready", () => console.log("[Streaming Redis] Ready"));

export const connectRedis = async () => {
  if (!redis.isOpen) {
    await redis.connect();
  }
};

export default redis;