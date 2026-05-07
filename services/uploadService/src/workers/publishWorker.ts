// publish.worker.ts
import { Worker, Queue } from "bullmq";
import { eq, and, inArray } from "drizzle-orm";
import { connection } from "../config/queue.js";
import { db } from "../config/db.js";
import {
  uploads,
  videos,
  videoAssets,
  processingJobs,
  uploadAssets,
} from "@digiiplex6112/db";

// ─── Configuration ──────────────────────────────────────────────────────────
const MAX_PUBLISH_RETRIES = 3;
const RETRY_DELAY_MS = 1500;
const WORKER_CONCURRENCY = 4;

// ─── Types ─────────────────────────────────────────────────────────────────
type VideoStatus = "PUBLISHED" | "DRAFT" | "ARCHIVED" | "DELETED" | "BLOCKED";
type UploadStatus = "INITIATED" | "READY" | "IN_REVIEW" | "APPROVED" | "PUBLISHED" | "REJECTED" | "CANCELLED";

interface PublishJobData {
  uploadId: string;
  scheduledAt?: string;
  metadata?: {
    title?: string;
    isPremium?: boolean;
    releaseDate?: string;
    [key: string]: any;
  };
}

interface PublishResult {
  success: boolean;
  uploadId: string;
  publishedAt?: string;
  skipped?: boolean;
  reason?: string;
  videoId?: string;
  processingTime?: number;
}

interface ValidationResult {
  valid: boolean;
  reason?: string;
  upload?: typeof uploads.$inferSelect;
  video?: typeof videos.$inferSelect;
}

interface PublishExecuteResult {
  success: boolean;
  videoId: string;
  publishedAt: Date;
}

interface BatchPublishResult {
  published: string[];
  failed: Array<{ uploadId: string; error: string }>;
  skipped: Array<{ uploadId: string; reason: string }>;
}

// ─── Retry Helper ───────────────────────────────────────────────────────────
const withRetry = async <T>(
  fn: () => Promise<T>,
  maxRetries: number = MAX_PUBLISH_RETRIES,
  label: string = "publish operation",
): Promise<T> => {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      attempt++;
      if (attempt >= maxRetries) throw err;
      const delay = RETRY_DELAY_MS * Math.pow(2, attempt - 1);
      console.warn(
        `[publishWorker] ${label} failed (attempt ${attempt}/${maxRetries}), retrying in ${delay}ms:`,
        err instanceof Error ? err.message : String(err),
      );
      await new Promise((r) => setTimeout(r, delay));
    }
  }
};

// ─── Concurrency Limiter ────────────────────────────────────────────────────
class ConcurrencyLimiter {
  private running: number = 0;
  private queue: Array<() => void> = [];

  constructor(private maxConcurrency: number) {}

  async acquire(): Promise<void> {
    while (this.running >= this.maxConcurrency) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.running++;
  }

  release(): void {
    this.running--;
    const next = this.queue.shift();
    if (next) next();
  }

  get activeCount(): number {
    return this.running;
  }

  get pendingCount(): number {
    return this.queue.length;
  }
}

// ─── Validation Helpers ─────────────────────────────────────────────────────
const validateUploadForPublish = async (
  uploadId: string,
): Promise<ValidationResult> => {
  const upload = await withRetry(
    () =>
      db.query.uploads.findFirst({
        where: eq(uploads.id, uploadId),
      }),
    MAX_PUBLISH_RETRIES,
    `Fetch upload ${uploadId}`,
  );

  if (!upload) {
    return { valid: false, reason: "upload_not_found" };
  }

  if (upload.deletedFlg) {
    return { valid: false, reason: "upload_deleted", upload };
  }

  if (upload.status !== "APPROVED") {
    return {
      valid: false,
      reason: `wrong_status:${upload.status}`,
      upload,
    };
  }

  const requiredAssets = await withRetry(
    () =>
      db
        .select()
        .from(uploadAssets)
        .where(
          and(
            eq(uploadAssets.uploadId, uploadId),
            inArray(uploadAssets.assetRole, ["MAIN", "THUMBNAIL"]),
          ),
        ),
    MAX_PUBLISH_RETRIES,
    `Fetch upload assets for ${uploadId}`,
  );

  const mainAsset = requiredAssets.find((a) => a.assetRole === "MAIN");
  const thumbnailAsset = requiredAssets.find(
    (a) => a.assetRole === "THUMBNAIL",
  );

  if (!mainAsset || !mainAsset.masterPlaylistUrl) {
    return { valid: false, reason: "missing_main_video", upload };
  }

  if (!thumbnailAsset || !thumbnailAsset.masterPlaylistUrl) {
    return { valid: false, reason: "missing_thumbnail", upload };
  }

  const video = await withRetry(
    () =>
      db.query.videos.findFirst({
        where: eq(videos.uploadId, uploadId),
      }),
    MAX_PUBLISH_RETRIES,
    `Fetch video for upload ${uploadId}`,
  );

  if (!video) {
    return { valid: false, reason: "video_record_not_found", upload };
  }

  return { valid: true, upload, video };
};

// ─── Publish Operations ─────────────────────────────────────────────────────
const executePublish = async (
  uploadId: string,
  upload: typeof uploads.$inferSelect,
  video: typeof videos.$inferSelect,
): Promise<PublishExecuteResult> => {
  const now = new Date();

  return await withRetry(
    () =>
      db.transaction(async (tx) => {
        await tx
          .update(uploads)
          .set({
            status: "PUBLISHED" as UploadStatus,
            errorMessage: null,
            updatedAt: now,
          })
          .where(eq(uploads.id, uploadId));

        await tx
          .update(videos)
          .set({
            status: "PUBLISHED" as VideoStatus,
            publishedAt: now,
            updatedAt: now,
          })
          .where(eq(videos.id, video.id));

        await tx
          .update(processingJobs)
          .set({ updatedAt: now })
          .where(
            and(
              eq(processingJobs.uploadId, uploadId),
              eq(processingJobs.status, "COMPLETED"),
            ),
          );

        return { success: true, videoId: video.id, publishedAt: now };
      }),
    MAX_PUBLISH_RETRIES,
    `Publish transaction for ${uploadId}`,
  );
};

const rollbackPublish = async (
  uploadId: string,
  videoId: string,
  previousUploadStatus: string,
  previousVideoStatus: string,
): Promise<void> => {
  try {
    console.warn(
      `[publishWorker] Rolling back publish for uploadId: ${uploadId}`,
    );

    await db.transaction(async (tx) => {
      await tx
        .update(uploads)
        .set({ status: previousUploadStatus as UploadStatus, updatedAt: new Date() })
        .where(eq(uploads.id, uploadId));

      await tx
        .update(videos)
        .set({ status: previousVideoStatus as VideoStatus, updatedAt: new Date() })
        .where(eq(videos.id, videoId));
    });

    console.log(`[publishWorker] Rollback successful for uploadId: ${uploadId}`);
  } catch (rollbackErr) {
    console.error(
      `[publishWorker] CRITICAL: Rollback failed for uploadId: ${uploadId}`,
      rollbackErr,
    );
  }
};

// ─── Batch Publish ───────────────────────────────────────────────────────────
const batchPublish = async (
  uploadIds: string[],
): Promise<BatchPublishResult> => {
  const results: BatchPublishResult = { published: [], failed: [], skipped: [] };
  const limiter = new ConcurrencyLimiter(WORKER_CONCURRENCY);

  const tasks = uploadIds.map(async (uploadId) => {
    await limiter.acquire();
    try {
      const { valid, reason } = await validateUploadForPublish(uploadId);
      if (!valid) { results.skipped.push({ uploadId, reason: reason! }); return; }

      const upload = await db.query.uploads.findFirst({ where: eq(uploads.id, uploadId) });
      const video = await db.query.videos.findFirst({ where: eq(videos.uploadId, uploadId) });

      if (!upload || !video) { results.skipped.push({ uploadId, reason: "missing_records" }); return; }

      await executePublish(uploadId, upload, video);
      results.published.push(uploadId);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      results.failed.push({ uploadId, error: errMsg });
    } finally {
      limiter.release();
    }
  });

  await Promise.all(tasks);
  return results;
};

// ─── Main Worker ────────────────────────────────────────────────────────────
const worker = new Worker(
  "publish-queue",
  async (job): Promise<PublishResult> => {
    const startTime = Date.now();
    const { uploadId, scheduledAt, metadata } = job.data as PublishJobData;

    console.log(
      `[publishWorker] Processing publish job ${job.id} for uploadId: ${uploadId}`,
      scheduledAt ? `(scheduled for: ${scheduledAt})` : "",
    );

    try {
      console.log(`[publishWorker] Validating upload ${uploadId}...`);
      const { valid, reason, upload, video } = await validateUploadForPublish(uploadId);

      if (!valid) {
        console.warn(`[publishWorker] Upload ${uploadId} validation failed: ${reason}`);
        return {
          success: false,
          uploadId,
          skipped: true,
          reason,
          processingTime: Date.now() - startTime,
        };
      }

      const result = await executePublish(uploadId, upload!, video!);
      const processingTime = Date.now() - startTime;

      console.log(
        `[publishWorker] ✅ Successfully published upload ${uploadId}`,
        `\n  Video ID: ${result.videoId}`,
        `\n  Published at: ${result.publishedAt.toISOString()}`,
        `\n  Processing time: ${(processingTime / 1000).toFixed(2)}s`,
      );

      return {
        success: true,
        uploadId,
        publishedAt: result.publishedAt.toISOString(),
        videoId: result.videoId,
        processingTime,
      };
    } catch (error) {
      const processingTime = Date.now() - startTime;
      const errMsg = error instanceof Error ? error.message : String(error);

      console.error(
        `[publishWorker] ❌ Failed to publish upload ${uploadId}:`,
        `\n  Error: ${errMsg}`,
        `\n  Processing time: ${(processingTime / 1000).toFixed(2)}s`,
      );

      try {
        const upload = await db.query.uploads.findFirst({ where: eq(uploads.id, uploadId) });
        const video = await db.query.videos.findFirst({ where: eq(videos.uploadId, uploadId) });
        if (upload && video) {
          await rollbackPublish(uploadId, video.id, "APPROVED", "DRAFT");
        }
      } catch (rollbackErr) {
        console.error(`[publishWorker] Rollback attempt failed for upload ${uploadId}:`, rollbackErr);
      }

      throw error;
    }
  },
  {
    connection,
    concurrency: WORKER_CONCURRENCY,
    limiter: { max: 50, duration: 60000 },
  },
);

// ─── Event Handlers ─────────────────────────────────────────────────────────
worker.on("completed", (job, result: PublishResult) => {
  if (result.skipped) {
    console.log(`[publishWorker] Job ${job.id} skipped (uploadId: ${result.uploadId}, reason: ${result.reason})`);
  } else {
    console.log(
      `[publishWorker] Job ${job.id} completed successfully`,
      `\n  Upload: ${result.uploadId}`,
      `\n  Video: ${result.videoId}`,
      `\n  Published: ${result.publishedAt}`,
      `\n  Time: ${(result.processingTime! / 1000).toFixed(2)}s`,
    );
  }
});

worker.on("failed", (job, err, prev) => {
  const attemptsMade: number = job?.attemptsMade ?? 0;
  console.error(
    `[publishWorker] Job ${job?.id} failed`,
    `\n  Upload: ${job?.data?.uploadId}`,
    `\n  Attempt: ${attemptsMade}/${MAX_PUBLISH_RETRIES}`,
    `\n  Error: ${err.message}`,
  );
  if (attemptsMade >= MAX_PUBLISH_RETRIES) {
    console.error(`[publishWorker] ALERT: Publish permanently failed for upload ${job?.data?.uploadId}`);
  }
});

worker.on("active", (job) => {
  console.log(`[publishWorker] Job ${job.id} active — publishing upload ${job.data.uploadId}`);
});

worker.on("stalled", (jobId: string) => {
  console.warn(`[publishWorker] Job ${jobId} stalled — will be re-processed`);
});

worker.on("error", (err: Error) => {
  console.error(`[publishWorker] Worker error:`, err);
});

// ─── Graceful Shutdown ──────────────────────────────────────────────────────
const gracefulShutdown = async (signal: string): Promise<void> => {
  console.log(`[publishWorker] Received ${signal} — shutting down...`);
  await worker.close();
  console.log(`[publishWorker] Worker closed`);
  process.exit(0);
};

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

console.log(
  `[publishWorker] Started — listening for scheduled publish jobs...`,
  `\n  Concurrency: ${WORKER_CONCURRENCY}`,
  `\n  Retry delay: ${RETRY_DELAY_MS}ms`,
  `\n  Rate limit: 50 jobs/min`,
);

export default worker;

export {
  validateUploadForPublish,
  executePublish,
  rollbackPublish,
  batchPublish,
};

export const schedulePublish = async (
  uploadId: string,
  delayMs?: number,
  metadata?: Record<string, any>,
): Promise<string> => {
  const publishQueue = new Queue("publish-queue", { connection });

  const job = await publishQueue.add(
    "publish-upload",
    {
      uploadId,
      scheduledAt: new Date(Date.now() + (delayMs || 0)).toISOString(),
      metadata,
    },
    {
      delay: delayMs || 0,
      attempts: MAX_PUBLISH_RETRIES,
      backoff: { type: "exponential", delay: RETRY_DELAY_MS },
      removeOnComplete: 100,
      removeOnFail: 500,
    },
  );

  console.log(
    `[publishWorker] Scheduled publish for upload ${uploadId}`,
    delayMs ? `(delay: ${delayMs}ms)` : "(immediate)",
    `Job ID: ${job.id}`,
  );

  await publishQueue.close();
  return job.id!;
};



// // publish.worker.ts
// import { Worker, Queue } from "bullmq";
// import { eq, and, inArray } from "drizzle-orm";
// import { connection } from "../config/queue.js";
// import { db } from "../config/db.js";
// import {
//   uploads,
//   videos,
//   videoAssets,
//   processingJobs,
//   uploadAssets,
// } from "@digiiplex6112/db";

// // ─── Configuration ──────────────────────────────────────────────────────────
// const MAX_PUBLISH_RETRIES = 3;
// const RETRY_DELAY_MS = 1500;
// const WORKER_CONCURRENCY = 4; // Parallel publish jobs

// // ─── Types ─────────────────────────────────────────────────────────────────
// type VideoStatus = "PUBLISHED" | "DRAFT" | "ARCHIVED" | "DELETED" | "BLOCKED";
// type UploadStatus = "INITIATED" | "READY" | "IN_REVIEW" | "APPROVED" | "PUBLISHED" | "REJECTED" | "CANCELLED";

// interface PublishJobData {
//   uploadId: string;
//   scheduledAt?: string;
//   metadata?: {
//     title?: string;
//     isPremium?: boolean;
//     releaseDate?: string;
//     [key: string]: any;
//   };
// }

// interface PublishResult {
//   success: boolean;
//   uploadId: string;
//   publishedAt?: string;
//   skipped?: boolean;
//   reason?: string;
//   videoId?: string;
//   processingTime?: number;
// }

// interface ValidationResult {
//   valid: boolean;
//   reason?: string;
//   upload?: typeof uploads.$inferSelect;
//   video?: typeof videos.$inferSelect;
// }

// interface PublishExecuteResult {
//   success: boolean;
//   videoId: string;
//   publishedAt: Date;
// }

// interface BatchPublishResult {
//   published: string[];
//   failed: Array<{ uploadId: string; error: string }>;
//   skipped: Array<{ uploadId: string; reason: string }>;
// }

// // ─── Retry Helper ───────────────────────────────────────────────────────────
// const withRetry = async <T>(
//   fn: () => Promise<T>,
//   maxRetries: number = MAX_PUBLISH_RETRIES,
//   label: string = "publish operation",
// ): Promise<T> => {
//   let attempt = 0;
//   while (true) {
//     try {
//       return await fn();
//     } catch (err) {
//       attempt++;
//       if (attempt >= maxRetries) throw err;
//       const delay = RETRY_DELAY_MS * Math.pow(2, attempt - 1);
//       console.warn(
//         `[publishWorker] ${label} failed (attempt ${attempt}/${maxRetries}), retrying in ${delay}ms:`,
//         err instanceof Error ? err.message : String(err),
//       );
//       await new Promise((r) => setTimeout(r, delay));
//     }
//   }
// };

// // ─── Concurrency Limiter ────────────────────────────────────────────────────
// class ConcurrencyLimiter {
//   private running: number = 0;
//   private queue: Array<() => void> = [];

//   constructor(private maxConcurrency: number) {}

//   async acquire(): Promise<void> {
//     while (this.running >= this.maxConcurrency) {
//       await new Promise<void>((resolve) => this.queue.push(resolve));
//     }
//     this.running++;
//   }

//   release(): void {
//     this.running--;
//     const next = this.queue.shift();
//     if (next) next();
//   }

//   get activeCount(): number {
//     return this.running;
//   }

//   get pendingCount(): number {
//     return this.queue.length;
//   }
// }

// // ─── Validation Helpers ─────────────────────────────────────────────────────
// const validateUploadForPublish = async (
//   uploadId: string,
// ): Promise<ValidationResult> => {
//   // Get upload with related data
//   const upload = await withRetry(
//     () =>
//       db.query.uploads.findFirst({
//         where: eq(uploads.id, uploadId),
//       }),
//     MAX_PUBLISH_RETRIES,
//     `Fetch upload ${uploadId}`,
//   );

//   if (!upload) {
//     return { valid: false, reason: "upload_not_found" };
//   }

//   if (upload.deletedFlg) {
//     return { valid: false, reason: "upload_deleted", upload };
//   }

//   if (upload.status !== "APPROVED") {
//     return {
//       valid: false,
//       reason: `wrong_status:${upload.status}`,
//       upload,
//     };
//   }

//   // Check that required assets exist and are ready
//   const requiredAssets = await withRetry(
//     () =>
//       db
//         .select()
//         .from(uploadAssets)
//         .where(
//           and(
//             eq(uploadAssets.uploadId, uploadId),
//             inArray(uploadAssets.assetRole, ["MAIN", "THUMBNAIL"]),
//           ),
//         ),
//     MAX_PUBLISH_RETRIES,
//     `Fetch upload assets for ${uploadId}`,
//   );

//   const mainAsset = requiredAssets.find((a) => a.assetRole === "MAIN");
//   const thumbnailAsset = requiredAssets.find(
//     (a) => a.assetRole === "THUMBNAIL",
//   );

//   if (!mainAsset || !mainAsset.masterPlaylistUrl) {
//     return {
//       valid: false,
//       reason: "missing_main_video",
//       upload,
//     };
//   }

//   if (!thumbnailAsset || !thumbnailAsset.masterPlaylistUrl) {
//     return {
//       valid: false,
//       reason: "missing_thumbnail",
//       upload,
//     };
//   }

//   // Get video record
//   const video = await withRetry(
//     () =>
//       db.query.videos.findFirst({
//         where: eq(videos.uploadId, uploadId),
//       }),
//     MAX_PUBLISH_RETRIES,
//     `Fetch video for upload ${uploadId}`,
//   );

//   if (!video) {
//     return { valid: false, reason: "video_record_not_found", upload };
//   }

//   return { valid: true, upload, video };
// };

// // ─── Publish Operations ─────────────────────────────────────────────────────
// const executePublish = async (
//   uploadId: string,
//   upload: typeof uploads.$inferSelect,
//   video: typeof videos.$inferSelect,
// ): Promise<PublishExecuteResult> => {
//   const now = new Date();

//   // Use a transaction to ensure atomicity
//   return await withRetry(
//     () =>
//       db.transaction(async (tx) => {
//         // 1. Update upload status to PUBLISHED
//         await tx
//           .update(uploads)
//           .set({
//             status: "PUBLISHED" as UploadStatus,
//             errorMessage: null,
//             updatedAt: now,
//           })
//           .where(eq(uploads.id, uploadId));

//         // 2. Update video status to PUBLISHED
//         await tx
//           .update(videos)
//           .set({
//             status: "PUBLISHED" as VideoStatus,
//             publishedAt: now,
//             updatedAt: now,
//           })
//           .where(eq(videos.id, video.id));

//         // 3. Update processing jobs to mark as published
//         await tx
//           .update(processingJobs)
//           .set({
//             updatedAt: now,
//           })
//           .where(
//             and(
//               eq(processingJobs.uploadId, uploadId),
//               eq(processingJobs.status, "COMPLETED"),
//             ),
//           );

//         return {
//           success: true,
//           videoId: video.id,
//           publishedAt: now,
//         };
//       }),
//     MAX_PUBLISH_RETRIES,
//     `Publish transaction for ${uploadId}`,
//   );
// };

// const rollbackPublish = async (
//   uploadId: string,
//   videoId: string,
//   previousUploadStatus: string,
//   previousVideoStatus: string,
// ): Promise<void> => {
//   try {
//     console.warn(
//       `[publishWorker] Rolling back publish for uploadId: ${uploadId}`,
//     );

//     await db.transaction(async (tx) => {
//       await tx
//         .update(uploads)
//         .set({
//           status: previousUploadStatus as UploadStatus,
//           updatedAt: new Date(),
//         })
//         .where(eq(uploads.id, uploadId));

//       await tx
//         .update(videos)
//         .set({
//           status: previousVideoStatus as VideoStatus,
//           updatedAt: new Date(),
//         })
//         .where(eq(videos.id, videoId));
//     });

//     console.log(
//       `[publishWorker] Rollback successful for uploadId: ${uploadId}`,
//     );
//   } catch (rollbackErr) {
//     console.error(
//       `[publishWorker] CRITICAL: Rollback failed for uploadId: ${uploadId}`,
//       rollbackErr,
//     );
//   }
// };

// // ─── Batch Publish (for future use) ─────────────────────────────────────────
// const batchPublish = async (
//   uploadIds: string[],
// ): Promise<BatchPublishResult> => {
//   const results: BatchPublishResult = {
//     published: [],
//     failed: [],
//     skipped: [],
//   };

//   const limiter = new ConcurrencyLimiter(WORKER_CONCURRENCY);

//   const tasks = uploadIds.map(async (uploadId) => {
//     await limiter.acquire();
//     try {
//       const { valid, reason } = await validateUploadForPublish(uploadId);

//       if (!valid) {
//         results.skipped.push({ uploadId, reason: reason! });
//         return;
//       }

//       const upload = await db.query.uploads.findFirst({
//         where: eq(uploads.id, uploadId),
//       });
//       const video = await db.query.videos.findFirst({
//         where: eq(videos.uploadId, uploadId),
//       });

//       if (!upload || !video) {
//         results.skipped.push({ uploadId, reason: "missing_records" });
//         return;
//       }

//       await executePublish(uploadId, upload, video);
//       results.published.push(uploadId);
//     } catch (err) {
//       const errMsg = err instanceof Error ? err.message : String(err);
//       results.failed.push({ uploadId, error: errMsg });
//     } finally {
//       limiter.release();
//     }
//   });

//   await Promise.all(tasks);
//   return results;
// };

// // ─── Main Worker ────────────────────────────────────────────────────────────
// const worker = new Worker(
//   "publish-queue",
//   async (job): Promise<PublishResult> => {
//     const startTime = Date.now();
//     const { uploadId, scheduledAt, metadata } = job.data as PublishJobData;

//     console.log(
//       `[publishWorker] Processing publish job ${job.id} for uploadId: ${uploadId}`,
//       scheduledAt ? `(scheduled for: ${scheduledAt})` : "",
//     );

//     try {
//       // ── 1. Validate ──────────────────────────────────────────────────
//       console.log(`[publishWorker] Validating upload ${uploadId}...`);
//       const { valid, reason, upload, video } =
//         await validateUploadForPublish(uploadId);

//       if (!valid) {
//         console.warn(
//           `[publishWorker] Upload ${uploadId} validation failed: ${reason}`,
//         );
//         return {
//           success: false,
//           uploadId,
//           skipped: true,
//           reason,
//           processingTime: Date.now() - startTime,
//         };
//       }

//       console.log(
//         `[publishWorker] Upload ${uploadId} validated — proceeding to publish`,
//         `\n  Title: ${upload?.title}`,
//         `\n  Current status: ${upload?.status}`,
//         `\n  Video ID: ${video?.id}`,
//         `\n  Video status: ${video?.status}`,
//       );

//       // ── 2. Store previous states for potential rollback ───────────────
//       const previousUploadStatus = upload!.status;
//       const previousVideoStatus = video!.status;

//       // ── 3. Execute Publish ────────────────────────────────────────────
//       const result = await executePublish(uploadId, upload!, video!);

//       const processingTime = Date.now() - startTime;

//       console.log(
//         `[publishWorker] ✅ Successfully published upload ${uploadId}`,
//         `\n  Video ID: ${result.videoId}`,
//         `\n  Published at: ${result.publishedAt.toISOString()}`,
//         `\n  Processing time: ${(processingTime / 1000).toFixed(2)}s`,
//         `\n  Title: ${upload?.title}`,
//       );

//       return {
//         success: true,
//         uploadId,
//         publishedAt: result.publishedAt.toISOString(),
//         videoId: result.videoId,
//         processingTime,
//       };
//     } catch (error) {
//       const processingTime = Date.now() - startTime;
//       const errMsg = error instanceof Error ? error.message : String(error);

//       console.error(
//         `[publishWorker] ❌ Failed to publish upload ${uploadId}:`,
//         `\n  Error: ${errMsg}`,
//         `\n  Processing time: ${(processingTime / 1000).toFixed(2)}s`,
//       );

//       // Attempt to rollback if we have the necessary info
//       try {
//         const upload = await db.query.uploads.findFirst({
//           where: eq(uploads.id, uploadId),
//         });
//         const video = await db.query.videos.findFirst({
//           where: eq(videos.uploadId, uploadId),
//         });

//         if (upload && video) {
//           await rollbackPublish(
//             uploadId,
//             video.id,
//             "APPROVED",
//             "DRAFT",
//           );
//         }
//       } catch (rollbackErr) {
//         console.error(
//           `[publishWorker] Rollback attempt failed for upload ${uploadId}:`,
//           rollbackErr,
//         );
//       }

//       throw error; // Let BullMQ handle retries
//     }
//   },
//   {
//     connection,
//     concurrency: WORKER_CONCURRENCY,
//     limiter: {
//       max: 50, // Max jobs per duration
//       duration: 60000, // Per minute
//     },
//   },
// );

// // ─── Event Handlers ─────────────────────────────────────────────────────────
// worker.on("completed", (job, result: PublishResult) => {
//   if (result.skipped) {
//     console.log(
//       `[publishWorker] Job ${job.id} skipped (uploadId: ${result.uploadId}, reason: ${result.reason})`,
//     );
//   } else {
//     console.log(
//       `[publishWorker] Job ${job.id} completed successfully`,
//       `\n  Upload: ${result.uploadId}`,
//       `\n  Video: ${result.videoId}`,
//       `\n  Published: ${result.publishedAt}`,
//       `\n  Time: ${(result.processingTime! / 1000).toFixed(2)}s`,
//     );
//   }
// });

// worker.on("failed", (job, err, prev) => {
//   const attemptsMade: number = job?.attemptsMade ?? 0;
  
//   console.error(
//     `[publishWorker] Job ${job?.id} failed`,
//     `\n  Upload: ${job?.data?.uploadId}`,
//     `\n  Attempt: ${attemptsMade}/${MAX_PUBLISH_RETRIES}`,
//     `\n  Error: ${err.message}`,
//   );

//   if (attemptsMade >= MAX_PUBLISH_RETRIES) {
//     console.error(
//       `[publishWorker] ALERT: Publish permanently failed for upload ${job?.data?.uploadId} after ${MAX_PUBLISH_RETRIES} attempts`,
//     );
//   }
// });

// worker.on("active", (job) => {
//   console.log(
//     `[publishWorker] Job ${job.id} active — publishing upload ${job.data.uploadId}`,
//   );
// });

// worker.on("stalled", (jobId: string) => {
//   console.warn(`[publishWorker] Job ${jobId} stalled — will be re-processed`);
// });

// worker.on("error", (err: Error) => {
//   console.error(`[publishWorker] Worker error:`, err);
// });

// // ─── Graceful Shutdown ──────────────────────────────────────────────────────
// const gracefulShutdown = async (signal: string): Promise<void> => {
//   console.log(`[publishWorker] Received ${signal} — shutting down...`);
//   await worker.close();
//   console.log(`[publishWorker] Worker closed`);
//   process.exit(0);
// };

// process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
// process.on("SIGINT", () => gracefulShutdown("SIGINT"));

// console.log(
//   `[publishWorker] Started — listening for scheduled publish jobs...`,
//   `\n  Concurrency: ${WORKER_CONCURRENCY}`,
//   `\n  Retry delay: ${RETRY_DELAY_MS}ms`,
//   `\n  Rate limit: 50 jobs/min`,
// );

// export default worker;

// // ─── Export helpers for external use ────────────────────────────────────────
// export {
//   validateUploadForPublish,
//   executePublish,
//   rollbackPublish,
//   batchPublish,
// };

// // ─── Standalone Publish Queue Creator ───────────────────────────────────────
// export const schedulePublish = async (
//   uploadId: string,
//   delayMs?: number,
//   metadata?: Record<string, any>,
// ): Promise<string> => {
//   const publishQueue = new Queue("publish-queue", { connection });

//   const job = await publishQueue.add(
//     "publish-upload",
//     {
//       uploadId,
//       scheduledAt: new Date(Date.now() + (delayMs || 0)).toISOString(),
//       metadata,
//     },
//     {
//       delay: delayMs || 0,
//       attempts: MAX_PUBLISH_RETRIES,
//       backoff: {
//         type: "exponential",
//         delay: RETRY_DELAY_MS,
//       },
//       removeOnComplete: 100,
//       removeOnFail: 500,
//     },
//   );

//   console.log(
//     `[publishWorker] Scheduled publish for upload ${uploadId}`,
//     delayMs ? `(delay: ${delayMs}ms)` : "(immediate)",
//     `Job ID: ${job.id}`,
//   );

//   await publishQueue.close();
//   return job.id!;
// };