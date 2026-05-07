import express from "express";
const router = express.Router();
import * as streController from "../controllers/streamController.js";
import * as stremHomeController from "../controllers/streamHomeController.js";
import { authMiddleware } from "../middleware/authMiddleware.js";
router.get("/videos", authMiddleware, streController.getPublishedVideos);
router.get("/videos/genre/:profileId", authMiddleware, streController.getHomeContentByProfile);
router.get("/videos/:videoId", authMiddleware, streController.getVideoDetail);
// router.get("/videos/:videoId", authMiddleware, streController.getVideoDetail);
router.post("/videos/:id/play", authMiddleware, streController.getPlayUrl);
router.post("/videos/:id/progress", authMiddleware, streController.saveWatchProgress);
router.post("/session/end", authMiddleware, streController.endStreamingSession);
router.post("/history", authMiddleware, streController.getWatchHistory);
router.get("/content/continue-watching", authMiddleware, stremHomeController.getContinueWatching);
router.get("/content/:profileId/top10", authMiddleware, stremHomeController.getTop10);
router.get("/content/:profileId/newly-added", authMiddleware, stremHomeController.getNewlyAdded);
router.get("/content/:profileId/genres", authMiddleware, stremHomeController.getSelectedGenres);
export default router;
//# sourceMappingURL=streamRoutes.js.map