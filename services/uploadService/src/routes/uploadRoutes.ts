import express from "express";
import * as uploadController from "../controllers/uploadController.js";
import { authMiddleware } from "../middleware/authMiddleware.js";

const router = express.Router();

// ── Media: Static POST routes ─────────────────────────────
router.post("/media", authMiddleware, uploadController.createUpload);
router.post("/media/multipart/signed-url", authMiddleware, uploadController.getMultipartSignedUrl);
router.post("/media/multipart/batch-signed-urls", authMiddleware, uploadController.getBatchSignedUrls);
router.post("/media/multipart/complete", authMiddleware, uploadController.completeMultipartUpload);
router.post("/media/thumbnail", authMiddleware, uploadController.saveThumbnail);

// ── Media: Static GET routes (before dynamic /:id) ────────
router.get("/media", authMiddleware, uploadController.getAllUploads);
router.get("/media/ready", authMiddleware, uploadController.getReadyUploads);

// ── Media: Review / Admin PATCH routes ────────────────────
router.patch("/media/:id/submit-review", authMiddleware, uploadController.submitUploadForReview);
router.patch("/media/:id/approve", authMiddleware, uploadController.approveUpload);
router.patch("/media/:id/publish", authMiddleware, uploadController.publishUpload);
router.patch("/media/:id/schedule-publish", authMiddleware, uploadController.schedulePublish);
router.patch("/media/:id/cancel-scheduled-publish", authMiddleware, uploadController.cancelScheduledPublish);
router.patch("/media/:id/reject", authMiddleware, uploadController.rejectUpload);

// ── Media: Dynamic GET routes (after all static routes) ───
router.get("/media/:uploadId/status/:assetRole", authMiddleware, uploadController.getProcessingStatus);
router.get("/media/:id", authMiddleware, uploadController.getUploadById);

// ── Media: Delete ─────────────────────────────────────────
router.delete("/media", authMiddleware, uploadController.deleteUpload);

// ── Shows: Static routes (before dynamic /:id) ────────────
router.post("/shows", authMiddleware, uploadController.createShow);
router.get("/shows", authMiddleware, uploadController.getAllShows);

// ── Shows: Dynamic routes ─────────────────────────────────
router.get("/shows/:id/detail", authMiddleware, uploadController.getWebSeriesDetailById);
router.get("/shows/:id/status", authMiddleware, uploadController.getWebSeriesProcessingStatusById);
router.get("/shows/:id", authMiddleware, uploadController.getShowById);

export default router;



// import express from "express";
// import * as uploadController from "../controllers/uploadController.js";
// import { authMiddleware } from "../middleware/authMiddleware.js";

// const router = express.Router();

// // ── Upload Lifecycle ──────────────────────────────────────
// // ── Upload Lifecycle ──────────────────────────────────────
// router.post("/media", authMiddleware, uploadController.createUpload);
// router.post("/media/multipart/signed-url", authMiddleware, uploadController.getMultipartSignedUrl);
// router.post("/media/multipart/batch-signed-urls", authMiddleware, uploadController.getBatchSignedUrls); // ← move here
// router.post("/media/multipart/complete", authMiddleware, uploadController.completeMultipartUpload);
// router.post("/media/thumbnail", authMiddleware, uploadController.saveThumbnail);

// router.get("/media/ready", authMiddleware, uploadController.getReadyUploads);

// // ── Upload Lifecycle ──────────────────────────────────────

// router.patch("/media/:id/submit-review", authMiddleware, uploadController.submitUploadForReview);
// router.patch("/media/:id/approve", authMiddleware, uploadController.approveUpload);
// router.patch("/media/:id/publish", authMiddleware, uploadController.publishUpload);
// router.patch("/media/:id/schedule-publish", authMiddleware, uploadController.schedulePublish);
// router.patch("/media/:id/cancel-scheduled-publish", authMiddleware, uploadController.cancelScheduledPublish);
// router.patch("/media/:id/reject", authMiddleware, uploadController.rejectUpload);
// // Shows
// router.post("/shows", authMiddleware, uploadController.createShow);
// router.get("/shows", authMiddleware, uploadController.getAllShows);
// router.get("/shows/:id", authMiddleware, uploadController.getShowById);
// router.get("/shows/:id/detail", authMiddleware, uploadController.getWebSeriesDetailById);
// router.get("/shows/:id/status", authMiddleware, uploadController.getWebSeriesProcessingStatusById);

// // ── Fetch ─────────────────────────────────────────────────
// router.get("/media", authMiddleware, uploadController.getAllUploads);
// router.get("/media/:id", authMiddleware, uploadController.getUploadById);
// router.get("/media/:uploadId/status/:assetRole", authMiddleware, uploadController.getProcessingStatus);

// // ── Delete ────────────────────────────────────────────────
// router.delete("/media", authMiddleware, uploadController.deleteUpload);


// export default router;
