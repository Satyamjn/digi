// import { Worker } from "bullmq";
// import { eq } from "drizzle-orm";
// import { connection } from "../config/queue.js";
// import { db } from "../config/db.js";
// import { uploads, videos } from "@digiiplex6112/db";

// const worker = new Worker(
//   "publish-queue",
//   async (job) => {
//     const { uploadId } = job.data as { uploadId: string };

//     console.log(`[publishWorker] Firing scheduled publish for uploadId: ${uploadId}`);

//     const upload = await db.query.uploads.findFirst({
//       where: eq(uploads.id, uploadId),
//     });

//     if (!upload) {
//       console.warn(`[publishWorker] Upload ${uploadId} not found — skipping`);
//       return { skipped: true, reason: "upload_not_found" };
//     }

//     if (upload.deletedFlg) {
//       console.warn(`[publishWorker] Upload ${uploadId} is deleted — skipping`);
//       return { skipped: true, reason: "upload_deleted" };
//     }

//     if (upload.status !== "APPROVED") {
//       console.warn(
//         `[publishWorker] Upload ${uploadId} is no longer APPROVED (status: ${upload.status}) — skipping`,
//       );
//       return { skipped: true, reason: `wrong_status:${upload.status}` };
//     }

//     const now = new Date();

//     await db
//       .update(uploads)
//       .set({ status: "PUBLISHED" as any, errorMessage: null, updatedAt: now })
//       .where(eq(uploads.id, uploadId));

//     await db
//       .update(videos)
//       .set({ status: "PUBLISHED", publishedAt: now, updatedAt: now })
//       .where(eq(videos.uploadId, uploadId));

//     console.log(`[publishWorker] Upload ${uploadId} published at ${now.toISOString()}`);
//     return { success: true, publishedAt: now.toISOString() };
//   },
//   { connection },
// );

// worker.on("completed", (job, result) => {
//   console.log(`[publishWorker] Job ${job.id} completed`, result);
// });

// worker.on("failed", (job, err) => {
//   console.error(`[publishWorker] Job ${job?.id} failed`, err);
// });

// console.log("[publishWorker] Started — listening for scheduled publish jobs...");

// export default worker;