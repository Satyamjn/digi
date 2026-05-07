import "dotenv/config";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
const redisUrl = process.env.REDIS_QUEUE_URL ||
    process.env.REDIS_WRITE_URL ||
    process.env.REDIS_URL;
const redisHost = process.env.REDIS_HOST || "127.0.0.1";
const redisPort = Number(process.env.REDIS_PORT || 6379);
const redisPassword = process.env.REDIS_PASSWORD;
export const buildRedisConnection = (label) => {
    const client = redisUrl
        ? new Redis(redisUrl, {
            maxRetriesPerRequest: null,
            enableReadyCheck: false,
            retryStrategy: (times) => Math.min(times * 500, 5000),
        })
        : new Redis({
            host: redisHost,
            port: redisPort,
            ...(redisPassword ? { password: redisPassword } : {}),
            maxRetriesPerRequest: null,
            enableReadyCheck: false,
            retryStrategy: (times) => Math.min(times * 500, 5000),
        });
    client.on("ready", async () => {
        try {
            const roleResult = await client.call("ROLE");
            const role = Array.isArray(roleResult)
                ? String(roleResult[0])
                : "unknown";
            if (role !== "master") {
                console.warn(`[redis:${label}] Role is "${role}" — NOT writable! ` +
                    "BullMQ writes will fail. Check REDIS_QUEUE_URL or REDIS_WRITE_URL.");
            }
            else {
                console.info(`[redis:${label}] Connected — role: master ✓`);
            }
        }
        catch (err) {
            console.warn(`[redis:${label}] Could not check ROLE.`, err);
        }
    });
    client.on("error", (err) => {
        console.error(`[redis:${label}] Connection error:`, err.message);
    });
    return client;
};
// ─────────────────────────────────────────────
// Queues — har ek ka alag connection
// ─────────────────────────────────────────────
export const videoQueue = new Queue("video-processing", {
    connection: buildRedisConnection("videoQueue"),
    defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 5000 },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 200 },
    },
});
export const publishQueue = new Queue("publish-queue", {
    connection: buildRedisConnection("publishQueue"),
    defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 5000 },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 200 },
    },
});
//# sourceMappingURL=queue.js.map