// contentController.ts - COMPLETE FIXED VERSION
import { and, desc, eq, sql, inArray, count, gt } from "drizzle-orm";
import { asyncHandler } from "../utils/asyncHandler.js";
import { HTTP_STATUS } from "../constants/constant.js";
import ApiResponse from "../utils/ApiResponse.js";
import ApiError from "../utils/ApiError.js";
import { db, uploads, videos, uploadAssets, videoAssets, watchHistory, profiles, genres, } from "@digiiplex6112/db";
// Active statuses
const ACTIVE_STATUSES = ["READY", "APPROVED", "PUBLISHED"];
const attachAssets = async (uploadRows) => {
    if (!uploadRows.length)
        return [];
    const uploadIds = uploadRows.map((row) => row.id);
    const assets = await db
        .select()
        .from(uploadAssets)
        .where(and(inArray(uploadAssets.uploadId, uploadIds), eq(uploadAssets.isLatest, true), eq(uploadAssets.deletedFlg, false)));
    const assetsByUploadId = assets.reduce((acc, asset) => {
        if (!acc[asset.uploadId])
            acc[asset.uploadId] = [];
        acc[asset.uploadId].push(asset);
        return acc;
    }, {});
    return uploadRows.map((upload) => ({
        id: upload.id,
        title: upload.title,
        description: upload.description,
        type: upload.type,
        contentKind: upload.contentKind,
        genreId: upload.genreId,
        languageId: upload.languageId,
        createdAt: upload.createdAt,
        thumbnail: assetsByUploadId[upload.id]?.find((a) => a.assetRole === "THUMBNAIL")?.masterPlaylistUrl || null,
        trailer: assetsByUploadId[upload.id]?.find((a) => a.assetRole === "TRAILER")?.masterPlaylistUrl || null,
    }));
};
export const getContinueWatching = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.max(Number(req.query.limit) || 6, 1);
    const offset = (page - 1) * limit;
    // ---------------- WATCH HISTORY ----------------
    const historyData = await db
        .select({
        id: watchHistory.id,
        position: watchHistory.position,
        duration: watchHistory.duration,
        watchedAt: watchHistory.watchedAt,
        videoId: watchHistory.videoId,
        videoAssetId: watchHistory.videoAssetId,
    })
        .from(watchHistory)
        .where(and(eq(watchHistory.userId, userId), eq(watchHistory.completed, false), gt(watchHistory.position, 0)))
        .orderBy(desc(watchHistory.watchedAt))
        .limit(limit)
        .offset(offset);
    // ---------------- EMPTY ----------------
    if (!historyData.length) {
        return res.status(200).json(new ApiResponse(200, "No continue watching data", {
            data: [],
            pagination: {
                page,
                limit,
                total: 0,
                hasNextPage: false,
            },
        }));
    }
    // ---------------- VIDEO IDS ----------------
    const videoIds = historyData.map((h) => h.videoId);
    // ---------------- VIDEOS ----------------
    const videosData = await db
        .select()
        .from(videos)
        .where(inArray(videos.id, videoIds));
    // ---------------- ASSETS ----------------
    const assetsData = await db
        .select()
        .from(videoAssets)
        .where(inArray(videoAssets.videoId, videoIds));
    const videoMap = new Map(videosData.map((v) => [v.id, v]));
    const assetMap = new Map(assetsData.map((a) => [a.videoId, a]));
    // ---------------- FORMAT ----------------
    const result = historyData.map((item) => {
        const video = videoMap.get(item.videoId);
        const asset = assetMap.get(item.videoId);
        const position = item.position ?? 0;
        const duration = item.duration ?? 0;
        return {
            id: video?.id ?? null,
            title: video?.title ?? null,
            description: video?.description ?? null,
            thumbnail: asset?.thumbnailUrl ?? asset?.posterUrl ?? null,
            position,
            duration,
            progress: duration ? Math.round((position / duration) * 100) : 0,
            watchedAt: item.watchedAt,
        };
    });
    // ---------------- RESPONSE ----------------
    return res.status(200).json(new ApiResponse(200, "Continue watching fetched successfully", {
        data: result,
        pagination: {
            page,
            limit,
            total: historyData.length,
            hasNextPage: historyData.length === limit,
        },
    }));
});
export const getTop10 = asyncHandler(async (req, res) => {
    const profileId = Array.isArray(req.params.profileId)
        ? req.params.profileId[0]
        : req.params.profileId;
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 10;
    const offset = (page - 1) * limit;
    const profileData = await db
        .select()
        .from(profiles)
        .where(eq(profiles.id, profileId))
        .limit(1);
    const profile = profileData[0];
    if (!profile) {
        throw new ApiError(HTTP_STATUS.NOT_FOUND, "Profile not found");
    }
    const userId = profile.userId;
    const topContent = await db
        .select({
        videoId: watchHistory.videoId,
        viewCount: count(watchHistory.id).as("viewCount"),
    })
        .from(watchHistory)
        .where(eq(watchHistory.userId, userId))
        .groupBy(watchHistory.videoId)
        .orderBy(sql `COUNT(${watchHistory.id}) DESC`)
        .limit(limit)
        .offset(offset);
    if (!topContent.length) {
        return res.status(200).json(new ApiResponse(200, "No top content", {
            data: [],
            pagination: {
                currentPage: page,
                totalPages: 0,
                totalItems: 0,
                hasNextPage: false,
                limit,
            },
        }));
    }
    const videoIds = topContent.map((t) => t.videoId);
    const videosData = await db
        .select()
        .from(videos)
        .where(inArray(videos.id, videoIds));
    const assetsData = await db
        .select()
        .from(videoAssets)
        .where(inArray(videoAssets.videoId, videoIds));
    const assetMap = new Map(assetsData.map((a) => [a.videoId, a]));
    const videoMap = new Map(videosData.map((v) => [v.id, v]));
    const formatted = topContent.map((item, index) => {
        const video = videoMap.get(item.videoId);
        const asset = assetMap.get(item.videoId);
        return {
            id: video?.id || null,
            title: video?.title || null,
            description: video?.description || null,
            contentKind: "VIDEO",
            genreId: video?.genres?.[0] || null,
            languageId: null,
            createdAt: video?.createdAt || null,
            thumbnail: asset?.thumbnailUrl ||
                asset?.posterUrl ||
                null,
            trailer: asset?.masterPlaylistUrl || null,
            rank: offset + index + 1,
            views: Number(item.viewCount || 0),
        };
    });
    const totalResult = await db
        .select({ total: count(sql `DISTINCT ${watchHistory.videoId}`) })
        .from(watchHistory)
        .where(eq(watchHistory.userId, userId));
    const total = Number(totalResult[0]?.total || 0);
    return res.status(200).json(new ApiResponse(200, "Top 10 fetched successfully", {
        data: formatted,
        pagination: {
            currentPage: page,
            totalPages: Math.ceil(total / limit),
            totalItems: total,
            hasNextPage: offset + limit < total,
            limit,
        },
    }));
});
export const getNewlyAdded = asyncHandler(async (req, res) => {
    const profileId = Array.isArray(req.params.profileId)
        ? req.params.profileId[0]
        : req.params.profileId;
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.max(Number(req.query.limit) || 6, 1);
    const viewAll = req.query.viewAll === "true";
    const finalLimit = viewAll ? limit : 6;
    const offset = (page - 1) * finalLimit;
    // PROFILE CHECK
    const profile = await db.query.profiles.findFirst({
        where: eq(profiles.id, profileId),
    });
    if (!profile) {
        throw new ApiError(HTTP_STATUS.NOT_FOUND, "Profile not found");
    }
    // FETCH DATA
    const recentUploads = await db
        .select()
        .from(uploads)
        .where(and(inArray(uploads.status, ACTIVE_STATUSES), eq(uploads.deletedFlg, false)))
        .orderBy(desc(uploads.createdAt))
        .limit(finalLimit)
        .offset(offset);
    if (!recentUploads.length) {
        return res.status(200).json(new ApiResponse(200, "No newly added content", {
            data: [],
            pagination: {
                currentPage: page,
                totalPages: 0,
                totalItems: 0,
                hasNextPage: false,
                limit: finalLimit,
            },
        }));
    }
    const uploadsWithAssets = await attachAssets(recentUploads);
    const formattedData = uploadsWithAssets.map((upload) => ({
        id: upload.id,
        title: upload.title ?? "",
        description: upload.description ?? null,
        type: upload.type ?? null,
        contentKind: upload.contentKind ?? "VIDEO",
        genreId: upload.genreId ?? null,
        languageId: upload.languageId ?? null,
        createdAt: upload.createdAt,
        thumbnail: upload.thumbnail ?? null,
        trailer: upload.trailer ?? null,
    }));
    const totalResult = await db
        .select({ total: count() })
        .from(uploads)
        .where(and(inArray(uploads.status, ACTIVE_STATUSES), eq(uploads.deletedFlg, false)));
    const total = Number(totalResult[0]?.total || 0);
    return res.status(200).json(new ApiResponse(200, "Newly added fetched successfully", {
        data: formattedData,
        pagination: {
            currentPage: page,
            totalPages: Math.ceil(total / finalLimit),
            totalItems: total,
            hasNextPage: offset + finalLimit < total,
            limit: finalLimit,
        },
    }));
});
export const getSelectedGenres = asyncHandler(async (req, res) => {
    const profileId = Array.isArray(req.params.profileId)
        ? req.params.profileId[0]
        : req.params.profileId;
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.max(Number(req.query.limit) || 6, 1);
    const viewAll = req.query.viewAll === "true";
    const specificGenreId = req.query.genreId
        ? String(req.query.genreId)
        : null;
    const finalLimit = viewAll ? limit : 6;
    const offset = (page - 1) * finalLimit;
    const profile = await db.query.profiles.findFirst({
        where: eq(profiles.id, profileId),
    });
    if (!profile) {
        throw new ApiError(HTTP_STATUS.NOT_FOUND, "Profile not found");
    }
    const selectedGenreIds = profile.genresIds || [];
    if (!selectedGenreIds.length) {
        return res.status(200).json(new ApiResponse(200, "No genres selected for this profile", {
            data: [],
            pagination: { currentPage: page, limit: finalLimit },
        }));
    }
    let targetGenreIds = selectedGenreIds;
    if (specificGenreId) {
        targetGenreIds = selectedGenreIds.includes(specificGenreId)
            ? [specificGenreId]
            : [];
    }
    if (!targetGenreIds.length) {
        return res.status(200).json(new ApiResponse(200, "No matching genre found", {
            data: [],
            pagination: { currentPage: page, limit: finalLimit },
        }));
    }
    const genreList = await db
        .select({ id: genres.id, name: genres.name })
        .from(genres)
        .where(inArray(genres.id, targetGenreIds));
    const result = [];
    for (const genre of genreList) {
        const content = await db
            .select()
            .from(uploads)
            .where(and(eq(uploads.genreId, genre.id), inArray(uploads.status, ACTIVE_STATUSES), eq(uploads.deletedFlg, false)))
            .orderBy(desc(uploads.createdAt))
            .limit(finalLimit)
            .offset(offset);
        const contentWithAssets = await attachAssets(content);
        const items = contentWithAssets.map((item) => ({
            id: item.id,
            title: item.title ?? "",
            description: item.description ?? null,
            type: item.type ?? null,
            contentKind: item.contentKind ?? "VIDEO",
            genreId: item.genreId ?? null,
            languageId: item.languageId ?? null,
            createdAt: item.createdAt,
            thumbnail: item.thumbnail ?? null,
            trailer: item.trailer ?? null,
        }));
        result.push({
            genreId: genre.id,
            genreName: genre.name,
            totalCount: content.length,
            items,
        });
    }
    return res.status(200).json(new ApiResponse(200, "Selected genres fetched successfully", {
        data: result,
        pagination: {
            currentPage: page,
            limit: finalLimit,
        },
    }));
});
//# sourceMappingURL=streamHomeController.js.map