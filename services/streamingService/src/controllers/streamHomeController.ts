import { and, desc, eq, sql, inArray, count, gt, asc } from "drizzle-orm";
import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler.js";
import { HTTP_STATUS } from "../constants/constant.js";
import ApiResponse from "../utils/ApiResponse.js";
import ApiError from "../utils/ApiError.js";
import {
  db,
  uploads,
  videos,
  uploadAssets,
  videoAssets,
  watchHistory,
  profiles,
  genres,
} from "@digiiplex6112/db";


const ACTIVE_STATUSES = ["PUBLISHED"] as const;

interface ContentItem {
  id: string;
  videoId: string | null; // ← added
  title: string;
  description: string | null;
  type: string | null;
  contentKind: string | null;
  genreId: string | null;
  languageId: string | null;
  createdAt: Date | null;
  thumbnail: string | null;
  trailer: string | null;
}

interface GenreSection {
  genreId: string;
  genreName: string;
  totalCount: number;
  items: ContentItem[];
}


const attachAssets = async (uploadRows: any[]): Promise<ContentItem[]> => {
  if (!uploadRows.length) return [];

  const uploadIds = uploadRows.map((row) => row.id);

  const assets = await db
    .select()
    .from(uploadAssets)
    .where(
      and(
        inArray(uploadAssets.uploadId, uploadIds),
        eq(uploadAssets.isLatest, true),
        eq(uploadAssets.deletedFlg, false)
      )
    );

  // ── fetch videos linked to these uploads ──
  const videosData = await db
    .select()
    .from(videos)
    .where(inArray(videos.uploadId, uploadIds));

  const videoByUploadId = new Map(videosData.map((v) => [v.uploadId, v]));

  const assetsByUploadId: Record<string, any[]> = assets.reduce(
    (acc: Record<string, any[]>, asset) => {
      if (!acc[asset.uploadId]) acc[asset.uploadId] = [];
      acc[asset.uploadId].push(asset);
      return acc;
    },
    {}
  );

  return uploadRows.map((upload) => ({
    id: upload.id,
    videoId: videoByUploadId.get(upload.id)?.id ?? null, // ← added
    title: upload.title ?? "",
    description: upload.description ?? null,
    type: upload.type ?? null,
    contentKind: upload.contentKind ?? null,
    genreId: upload.genreId ?? null,
    languageId: upload.languageId ?? null,
    createdAt: upload.createdAt,
    thumbnail:
      assetsByUploadId[upload.id]?.find((a) => a.assetRole === "THUMBNAIL")
        ?.masterPlaylistUrl ?? null,
    trailer:
      assetsByUploadId[upload.id]?.find((a) => a.assetRole === "TRAILER")
        ?.masterPlaylistUrl ?? null,
  }));
};


const buildUploadFilters = (opts: {
  genreId?: string;
  languageId?: string | null;
  contentKind?: string | null;
}) => {
  const conditions: any[] = [
    inArray(uploads.status, ACTIVE_STATUSES),
    eq(uploads.deletedFlg, false),
  ];

  if (opts.genreId) {
    conditions.push(eq(uploads.genreId, opts.genreId));
  }
  if (opts.languageId) {
    conditions.push(eq(uploads.languageId, opts.languageId));
  }
  if (opts.contentKind) {
    conditions.push(eq(uploads.contentKind, opts.contentKind as any));
  }

  return and(...conditions);
};


export const getContinueWatching = asyncHandler(
  async (req: Request, res: Response) => {
    const userId = req.user.id;

    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.max(Number(req.query.limit) || 6, 1);
    const offset = (page - 1) * limit;

    const historyRows = await db
      .select({
        id: watchHistory.id,
        position: watchHistory.position,
        duration: watchHistory.duration,
        watchedAt: watchHistory.watchedAt,
        videoId: watchHistory.videoId,
        videoAssetId: watchHistory.videoAssetId,
      })
      .from(watchHistory)
      .where(
        and(
          eq(watchHistory.userId, userId),
          eq(watchHistory.completed, false),
          gt(watchHistory.position, 0)
        )
      )
      .orderBy(desc(watchHistory.watchedAt))
      .limit(limit)
      .offset(offset);

    if (!historyRows.length) {
      return res.status(200).json(
        new ApiResponse(200, "No continue watching data", {
          data: [],
          pagination: { currentPage: page, limit, total: 0, hasNextPage: false },
        })
      );
    }

    const videoIds = historyRows.map((h) => h.videoId);

    const videosData = await db
      .select()
      .from(videos)
      .where(inArray(videos.id, videoIds));

    const uploadIds = videosData.map((v) => v.uploadId).filter(Boolean);

    const uploadsData = uploadIds.length
      ? await db
          .select()
          .from(uploads)
          .where(inArray(uploads.id, uploadIds as string[]))
      : [];

    const assetsData = await db
      .select()
      .from(videoAssets)
      .where(inArray(videoAssets.videoId, videoIds));

    const videoMap = new Map(videosData.map((v) => [v.id, v]));
    const uploadMap = new Map(uploadsData.map((u) => [u.id, u]));

    const assetMap = new Map<string, any>();
    for (const a of assetsData) {
      if (!assetMap.has(a.videoId) || a.assetType === "MAIN") {
        assetMap.set(a.videoId, a);
      }
    }

    const result = historyRows.map((item) => {
      const video = videoMap.get(item.videoId);
      const upload = video ? uploadMap.get(video.uploadId) : undefined;
      const asset = assetMap.get(item.videoId);

      const position = item.position ?? 0;
      const duration = item.duration ?? 0;

      return {
        id: upload?.id ?? null,
        videoId: video?.id ?? null, // ← added
        title: video?.title ?? null,
        description: video?.description ?? null,
        type: upload?.type ?? null,
        contentKind: upload?.contentKind ?? null,
        genreId: upload?.genreId ?? null,
        languageId: upload?.languageId ?? null,
        thumbnail: asset?.thumbnailUrl ?? asset?.posterUrl ?? null,
        trailer: asset?.masterPlaylistUrl ?? null,
        position,
        duration,
        progress: duration ? Math.round((position / duration) * 100) : 0,
        watchedAt: item.watchedAt,
      };
    });

    const [{ total }] = await db
      .select({ total: count() })
      .from(watchHistory)
      .where(
        and(
          eq(watchHistory.userId, userId),
          eq(watchHistory.completed, false),
          gt(watchHistory.position, 0)
        )
      );

    return res.status(200).json(
      new ApiResponse(200, "Continue watching fetched successfully", {
        data: result,
        pagination: {
          currentPage: page,
          limit,
          total: Number(total),
          hasNextPage: offset + limit < Number(total),
        },
      })
    );
  }
);


export const getTop10 = asyncHandler(async (req: Request, res: Response) => {
  const profileId = Array.isArray(req.params.profileId)
    ? req.params.profileId[0]
    : req.params.profileId;

  const page = Math.max(Number(req.query.page) || 1, 1);
  const limit = Math.max(Number(req.query.limit) || 10, 1);
  const offset = (page - 1) * limit;

  const languageId = req.query.languageId ? String(req.query.languageId) : null;
  const contentKind = req.query.contentKind ? String(req.query.contentKind) : null;

  const profileData = await db
    .select()
    .from(profiles)
    .where(eq(profiles.id, profileId))
    .limit(1);

  const profile = profileData[0];
  if (!profile) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Profile not found");

  const userId = profile.userId;

  const topContent = await db
    .select({
      videoId: watchHistory.videoId,
      viewCount: count(watchHistory.id).as("viewCount"),
    })
    .from(watchHistory)
    .where(eq(watchHistory.userId, userId))
    .groupBy(watchHistory.videoId)
    .orderBy(sql`COUNT(${watchHistory.id}) DESC`)
    .limit(limit)
    .offset(offset);

  if (!topContent.length) {
    return res.status(200).json(
      new ApiResponse(200, "No top content", {
        data: [],
        pagination: {
          currentPage: page,
          totalPages: 0,
          totalItems: 0,
          hasNextPage: false,
          limit,
        },
      })
    );
  }

  const videoIds = topContent.map((t) => t.videoId);

  const videosData = await db
    .select()
    .from(videos)
    .where(inArray(videos.id, videoIds));

  const uploadIds = videosData.map((v) => v.uploadId).filter(Boolean);

  let uploadsData: any[] = [];
  if (uploadIds.length) {
    uploadsData = await db
      .select()
      .from(uploads)
      .where(inArray(uploads.id, uploadIds as string[]));
  }

  const filteredUploadIds = new Set(
    uploadsData
      .filter((u) => {
        if (languageId && u.languageId !== languageId) return false;
        if (contentKind && u.contentKind !== contentKind) return false;
        return true;
      })
      .map((u) => u.id)
  );

  const assetsData = await db
    .select()
    .from(videoAssets)
    .where(inArray(videoAssets.videoId, videoIds));

  const assetMap = new Map<string, any>();
  for (const a of assetsData) {
    if (!assetMap.has(a.videoId) || a.assetType === "MAIN") {
      assetMap.set(a.videoId, a);
    }
  }

  const videoMap = new Map(videosData.map((v) => [v.id, v]));
  const uploadMap = new Map(uploadsData.map((u) => [u.id, u]));

  const formatted = topContent
    .map((item, index) => {
      const video = videoMap.get(item.videoId);
      if (!video) return null;
      const upload = uploadMap.get(video.uploadId);
      if (upload && !filteredUploadIds.has(upload.id)) return null;
      const asset = assetMap.get(item.videoId);

      return {
        id: upload?.id ?? null,
        videoId: video.id, // ← added
        title: video.title,
        description: video.description ?? null,
        type: upload?.type ?? null,
        contentKind: upload?.contentKind ?? null,
        genreId: upload?.genreId ?? null,
        languageId: upload?.languageId ?? null,
        createdAt: video.createdAt,
        thumbnail: asset?.thumbnailUrl ?? asset?.posterUrl ?? null,
        trailer: asset?.masterPlaylistUrl ?? null,
        rank: offset + index + 1,
        views: Number(item.viewCount || 0),
      };
    })
    .filter(Boolean);

  const [{ total }] = await db
    .select({ total: count(sql`DISTINCT ${watchHistory.videoId}`) })
    .from(watchHistory)
    .where(eq(watchHistory.userId, userId));

  const totalNum = Number(total || 0);

  return res.status(200).json(
    new ApiResponse(200, "Top 10 fetched successfully", {
      data: formatted,
      pagination: {
        currentPage: page,
        totalPages: Math.ceil(totalNum / limit),
        totalItems: totalNum,
        hasNextPage: offset + limit < totalNum,
        limit,
      },
    })
  );
});


export const getNewlyAdded = asyncHandler(
  async (req: Request, res: Response): Promise<Response> => {
    const profileId = Array.isArray(req.params.profileId)
      ? req.params.profileId[0]
      : req.params.profileId;

    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.max(Number(req.query.limit) || 6, 1);
    const viewAll = req.query.viewAll === "true";

    const languageId = req.query.languageId ? String(req.query.languageId) : null;
    const contentKind = req.query.contentKind ? String(req.query.contentKind) : null;

    const finalLimit = viewAll ? limit : 6;
    const offset = (page - 1) * finalLimit;

    const profile = await db.query.profiles.findFirst({
      where: eq(profiles.id, profileId),
    });
    if (!profile) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Profile not found");

    const whereClause = buildUploadFilters({ languageId, contentKind });

    const recentUploads = await db
      .select()
      .from(uploads)
      .where(whereClause)
      .orderBy(desc(uploads.createdAt))
      .limit(finalLimit)
      .offset(offset);

    if (!recentUploads.length) {
      return res.status(200).json(
        new ApiResponse(200, "No newly added content", {
          data: [],
          pagination: {
            currentPage: page,
            totalPages: 0,
            totalItems: 0,
            hasNextPage: false,
            limit: finalLimit,
          },
        })
      );
    }

    // attachAssets ab videoId bhi return karta hai
    const uploadsWithAssets = await attachAssets(recentUploads);

    const [{ total }] = await db
      .select({ total: count() })
      .from(uploads)
      .where(whereClause);

    const totalNum = Number(total || 0);

    return res.status(200).json(
      new ApiResponse(200, "Newly added fetched successfully", {
        data: uploadsWithAssets,
        pagination: {
          currentPage: page,
          totalPages: Math.ceil(totalNum / finalLimit),
          totalItems: totalNum,
          hasNextPage: offset + finalLimit < totalNum,
          limit: finalLimit,
        },
      })
    );
  }
);


export const getSelectedGenres = asyncHandler(
  async (req: Request, res: Response): Promise<Response> => {
    const profileId = Array.isArray(req.params.profileId)
      ? req.params.profileId[0]
      : req.params.profileId;

    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.max(Number(req.query.limit) || 6, 1);
    const viewAll = req.query.viewAll === "true";
    const specificGenreId = req.query.genreId ? String(req.query.genreId) : null;

    const languageId = req.query.languageId ? String(req.query.languageId) : null;
    const contentKind = req.query.contentKind ? String(req.query.contentKind) : null;

    const finalLimit = viewAll ? limit : 6;
    const offset = (page - 1) * finalLimit;

    const profile = await db.query.profiles.findFirst({
      where: eq(profiles.id, profileId),
    });
    if (!profile) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Profile not found");

    const selectedGenreIds: string[] = profile.genresIds || [];

    if (!selectedGenreIds.length) {
      return res.status(200).json(
        new ApiResponse(200, "No genres selected for this profile", {
          data: [],
          pagination: { currentPage: page, limit: finalLimit },
        })
      );
    }

    let targetGenreIds = selectedGenreIds;
    if (specificGenreId) {
      targetGenreIds = selectedGenreIds.includes(specificGenreId)
        ? [specificGenreId]
        : [];
    }

    if (!targetGenreIds.length) {
      return res.status(200).json(
        new ApiResponse(200, "No matching genre found", {
          data: [],
          pagination: { currentPage: page, limit: finalLimit },
        })
      );
    }

    const genreList = await db
      .select({ id: genres.id, name: genres.name })
      .from(genres)
      .where(inArray(genres.id, targetGenreIds));

    const result: GenreSection[] = [];

    for (const genre of genreList) {
      const whereClause = buildUploadFilters({
        genreId: genre.id,
        languageId,
        contentKind,
      });

      const [{ total }] = await db
        .select({ total: count() })
        .from(uploads)
        .where(whereClause);

      const totalCount = Number(total || 0);

      const content = await db
        .select()
        .from(uploads)
        .where(whereClause)
        .orderBy(desc(uploads.createdAt))
        .limit(finalLimit)
        .offset(offset);

      // attachAssets ab videoId bhi return karta hai
      const contentWithAssets = await attachAssets(content);

      result.push({
        genreId: genre.id,
        genreName: genre.name,
        totalCount,
        items: contentWithAssets,
      });
    }

    return res.status(200).json(
      new ApiResponse(200, "Selected genres fetched successfully", {
        data: result,
        pagination: {
          currentPage: page,
          limit: finalLimit,
        },
      })
    );
  }
);


// import { and, desc, eq, sql, inArray, count, gt, asc } from "drizzle-orm";
// import { Request, Response } from "express";
// import { asyncHandler } from "../utils/asyncHandler.js";
// import { HTTP_STATUS } from "../constants/constant.js";
// import ApiResponse from "../utils/ApiResponse.js";
// import ApiError from "../utils/ApiError.js";
// import {
//   db,
//   uploads,
//   videos,
//   uploadAssets,
//   videoAssets,
//   watchHistory,
//   profiles,
//   genres,
// } from "@digiiplex6112/db";


// const ACTIVE_STATUSES = ["PUBLISHED"] as const;
// // const ACTIVE_STATUSES = ["READY", "APPROVED", "PUBLISHED"] as const;


// interface ContentItem {
//   id: string;
//   title: string;
//   description: string | null;
//   type: string | null;
//   contentKind: string | null;
//   genreId: string | null;
//   languageId: string | null;
//   createdAt: Date | null;
//   thumbnail: string | null;
//   trailer: string | null;
// }

// interface GenreSection {
//   genreId: string;
//   genreName: string;
//   totalCount: number;
//   items: ContentItem[];
// }


// const attachAssets = async (uploadRows: any[]): Promise<ContentItem[]> => {
//   if (!uploadRows.length) return [];

//   const uploadIds = uploadRows.map((row) => row.id);

//   const assets = await db
//     .select()
//     .from(uploadAssets)
//     .where(
//       and(
//         inArray(uploadAssets.uploadId, uploadIds),
//         eq(uploadAssets.isLatest, true),
//         eq(uploadAssets.deletedFlg, false)
//       )
//     );

//   const assetsByUploadId: Record<string, any[]> = assets.reduce(
//     (acc: Record<string, any[]>, asset) => {
//       if (!acc[asset.uploadId]) acc[asset.uploadId] = [];
//       acc[asset.uploadId].push(asset);
//       return acc;
//     },
//     {}
//   );

//   return uploadRows.map((upload) => ({
//     id: upload.id,
//     title: upload.title ?? "",
//     description: upload.description ?? null,
//     type: upload.type ?? null,
//     contentKind: upload.contentKind ?? null,
//     genreId: upload.genreId ?? null,
//     languageId: upload.languageId ?? null,
//     createdAt: upload.createdAt,
//     thumbnail:
//       assetsByUploadId[upload.id]?.find((a) => a.assetRole === "THUMBNAIL")
//         ?.masterPlaylistUrl ?? null,
//     trailer:
//       assetsByUploadId[upload.id]?.find((a) => a.assetRole === "TRAILER")
//         ?.masterPlaylistUrl ?? null,
//   }));
// };


// const buildUploadFilters = (opts: {
//   genreId?: string;
//   languageId?: string | null;
//   contentKind?: string | null;
// }) => {
//   const conditions: any[] = [
//     inArray(uploads.status, ACTIVE_STATUSES),
//     eq(uploads.deletedFlg, false),
//   ];

//   if (opts.genreId) {
//     conditions.push(eq(uploads.genreId, opts.genreId));
//   }
//   if (opts.languageId) {
//     conditions.push(eq(uploads.languageId, opts.languageId));
//   }
//   if (opts.contentKind) {
//     conditions.push(eq(uploads.contentKind, opts.contentKind as any));
//   }

//   return and(...conditions);
// };


// export const getContinueWatching = asyncHandler(
//   async (req: Request, res: Response) => {
//     const userId = req.user.id;

//     const page = Math.max(Number(req.query.page) || 1, 1);
//     const limit = Math.max(Number(req.query.limit) || 6, 1);
//     const offset = (page - 1) * limit;

//     // ── watch history rows ──
//     const historyRows = await db
//       .select({
//         id: watchHistory.id,
//         position: watchHistory.position,
//         duration: watchHistory.duration,
//         watchedAt: watchHistory.watchedAt,
//         videoId: watchHistory.videoId,
//         videoAssetId: watchHistory.videoAssetId,
//       })
//       .from(watchHistory)
//       .where(
//         and(
//           eq(watchHistory.userId, userId),
//           eq(watchHistory.completed, false),
//           gt(watchHistory.position, 0)
//         )
//       )
//       .orderBy(desc(watchHistory.watchedAt))
//       .limit(limit)
//       .offset(offset);

//     if (!historyRows.length) {
//       return res.status(200).json(
//         new ApiResponse(200, "No continue watching data", {
//           data: [],
//           pagination: { currentPage: page, limit, total: 0, hasNextPage: false },
//         })
//       );
//     }

//     // ── video ids from streaming_service.videos ──
//     const videoIds = historyRows.map((h) => h.videoId);

//     const videosData = await db
//       .select()
//       .from(videos)
//       .where(inArray(videos.id, videoIds));

//     // videos.uploadId  →  uploads.id
//     const uploadIds = videosData.map((v) => v.uploadId).filter(Boolean);

//     // ── fetch uploads to get languageId, contentKind, genreId ──
//     const uploadsData = uploadIds.length
//       ? await db
//           .select()
//           .from(uploads)
//           .where(inArray(uploads.id, uploadIds as string[]))
//       : [];

//     // ── video assets (thumbnail / trailer) ──
//     const assetsData = await db
//       .select()
//       .from(videoAssets)
//       .where(inArray(videoAssets.videoId, videoIds));

//     const videoMap = new Map(videosData.map((v) => [v.id, v]));
//     const uploadMap = new Map(uploadsData.map((u) => [u.id, u]));
//     // one asset per videoId (prefer MAIN, fallback first)
//     const assetMap = new Map<string, any>();
//     for (const a of assetsData) {
//       if (!assetMap.has(a.videoId) || a.assetType === "MAIN") {
//         assetMap.set(a.videoId, a);
//       }
//     }

//     const result = historyRows.map((item) => {
//       const video = videoMap.get(item.videoId);
//       const upload = video ? uploadMap.get(video.uploadId) : undefined;
//       const asset = assetMap.get(item.videoId);

//       const position = item.position ?? 0;
//       const duration = item.duration ?? 0;

//       return {
//         id: video?.id ?? null,
//         title: video?.title ?? null,
//         description: video?.description ?? null,
//         type: upload?.type ?? null,
//         contentKind: upload?.contentKind ?? null,
//         genreId: upload?.genreId ?? null,
//         languageId: upload?.languageId ?? null,
//         thumbnail: asset?.thumbnailUrl ?? asset?.posterUrl ?? null,
//         trailer: asset?.masterPlaylistUrl ?? null,
//         position,
//         duration,
//         progress: duration ? Math.round((position / duration) * 100) : 0,
//         watchedAt: item.watchedAt,
//       };
//     });

//     // total count
//     const [{ total }] = await db
//       .select({ total: count() })
//       .from(watchHistory)
//       .where(
//         and(
//           eq(watchHistory.userId, userId),
//           eq(watchHistory.completed, false),
//           gt(watchHistory.position, 0)
//         )
//       );

//     return res.status(200).json(
//       new ApiResponse(200, "Continue watching fetched successfully", {
//         data: result,
//         pagination: {
//           currentPage: page,
//           limit,
//           total: Number(total),
//           hasNextPage: offset + limit < Number(total),
//         },
//       })
//     );
//   }
// );


// export const getTop10 = asyncHandler(async (req: Request, res: Response) => {
//   const profileId = Array.isArray(req.params.profileId)
//     ? req.params.profileId[0]
//     : req.params.profileId;

//   const page = Math.max(Number(req.query.page) || 1, 1);
//   const limit = Math.max(Number(req.query.limit) || 10, 1);
//   const offset = (page - 1) * limit;

//   // optional filters
//   const languageId = req.query.languageId ? String(req.query.languageId) : null;
//   const contentKind = req.query.contentKind ? String(req.query.contentKind) : null;

//   const profileData = await db
//     .select()
//     .from(profiles)
//     .where(eq(profiles.id, profileId))
//     .limit(1);

//   const profile = profileData[0];
//   if (!profile) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Profile not found");

//   const userId = profile.userId;

//   // top watched videos
//   const topContent = await db
//     .select({
//       videoId: watchHistory.videoId,
//       viewCount: count(watchHistory.id).as("viewCount"),
//     })
//     .from(watchHistory)
//     .where(eq(watchHistory.userId, userId))
//     .groupBy(watchHistory.videoId)
//     .orderBy(sql`COUNT(${watchHistory.id}) DESC`)
//     .limit(limit)
//     .offset(offset);

//   if (!topContent.length) {
//     return res.status(200).json(
//       new ApiResponse(200, "No top content", {
//         data: [],
//         pagination: {
//           currentPage: page,
//           totalPages: 0,
//           totalItems: 0,
//           hasNextPage: false,
//           limit,
//         },
//       })
//     );
//   }

//   const videoIds = topContent.map((t) => t.videoId);

//   const videosData = await db
//     .select()
//     .from(videos)
//     .where(inArray(videos.id, videoIds));

//   // get uploadIds to fetch language / contentKind
//   const uploadIds = videosData.map((v) => v.uploadId).filter(Boolean);

//   let uploadsData: any[] = [];
//   if (uploadIds.length) {
//     let uploadsQuery = db
//       .select()
//       .from(uploads)
//       .where(inArray(uploads.id, uploadIds as string[]));

//     uploadsData = await uploadsQuery;
//   }

//   // apply language / contentKind filter on uploads
//   const filteredUploadIds = new Set(
//     uploadsData
//       .filter((u) => {
//         if (languageId && u.languageId !== languageId) return false;
//         if (contentKind && u.contentKind !== contentKind) return false;
//         return true;
//       })
//       .map((u) => u.id)
//   );

//   const assetsData = await db
//     .select()
//     .from(videoAssets)
//     .where(inArray(videoAssets.videoId, videoIds));

//   const assetMap = new Map<string, any>();
//   for (const a of assetsData) {
//     if (!assetMap.has(a.videoId) || a.assetType === "MAIN") {
//       assetMap.set(a.videoId, a);
//     }
//   }
//   const videoMap = new Map(videosData.map((v) => [v.id, v]));
//   const uploadMap = new Map(uploadsData.map((u) => [u.id, u]));

//   const formatted = topContent
//     .map((item, index) => {
//       const video = videoMap.get(item.videoId);
//       if (!video) return null;
//       const upload = uploadMap.get(video.uploadId);
//       // skip if doesn't match filters
//       if (upload && !filteredUploadIds.has(upload.id)) return null;
//       const asset = assetMap.get(item.videoId);

//       return {
//         id: video.id,
//         title: video.title,
//         description: video.description ?? null,
//         type: upload?.type ?? null,
//         contentKind: upload?.contentKind ?? null,
//         genreId: upload?.genreId ?? null,
//         languageId: upload?.languageId ?? null,
//         createdAt: video.createdAt,
//         thumbnail: asset?.thumbnailUrl ?? asset?.posterUrl ?? null,
//         trailer: asset?.masterPlaylistUrl ?? null,
//         rank: offset + index + 1,
//         views: Number(item.viewCount || 0),
//       };
//     })
//     .filter(Boolean);

//   const [{ total }] = await db
//     .select({ total: count(sql`DISTINCT ${watchHistory.videoId}`) })
//     .from(watchHistory)
//     .where(eq(watchHistory.userId, userId));

//   const totalNum = Number(total || 0);

//   return res.status(200).json(
//     new ApiResponse(200, "Top 10 fetched successfully", {
//       data: formatted,
//       pagination: {
//         currentPage: page,
//         totalPages: Math.ceil(totalNum / limit),
//         totalItems: totalNum,
//         hasNextPage: offset + limit < totalNum,
//         limit,
//       },
//     })
//   );
// });


// export const getNewlyAdded = asyncHandler(
//   async (req: Request, res: Response): Promise<Response> => {
//     const profileId = Array.isArray(req.params.profileId)
//       ? req.params.profileId[0]
//       : req.params.profileId;

//     const page = Math.max(Number(req.query.page) || 1, 1);
//     const limit = Math.max(Number(req.query.limit) || 6, 1);
//     const viewAll = req.query.viewAll === "true";

//     // optional filters
//     const languageId = req.query.languageId
//       ? String(req.query.languageId)
//       : null;
//     const contentKind = req.query.contentKind
//       ? String(req.query.contentKind)
//       : null;

//     const finalLimit = viewAll ? limit : 6;
//     const offset = (page - 1) * finalLimit;

//     const profile = await db.query.profiles.findFirst({
//       where: eq(profiles.id, profileId),
//     });
//     if (!profile) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Profile not found");

//     const whereClause = buildUploadFilters({ languageId, contentKind });

//     const recentUploads = await db
//       .select()
//       .from(uploads)
//       .where(whereClause)
//       .orderBy(desc(uploads.createdAt))
//       .limit(finalLimit)
//       .offset(offset);

//     if (!recentUploads.length) {
//       return res.status(200).json(
//         new ApiResponse(200, "No newly added content", {
//           data: [],
//           pagination: {
//             currentPage: page,
//             totalPages: 0,
//             totalItems: 0,
//             hasNextPage: false,
//             limit: finalLimit,
//           },
//         })
//       );
//     }

//     const uploadsWithAssets = await attachAssets(recentUploads);

//     const [{ total }] = await db
//       .select({ total: count() })
//       .from(uploads)
//       .where(whereClause);

//     const totalNum = Number(total || 0);

//     return res.status(200).json(
//       new ApiResponse(200, "Newly added fetched successfully", {
//         data: uploadsWithAssets,
//         pagination: {
//           currentPage: page,
//           totalPages: Math.ceil(totalNum / finalLimit),
//           totalItems: totalNum,
//           hasNextPage: offset + finalLimit < totalNum,
//           limit: finalLimit,
//         },
//       })
//     );
//   }
// );


// export const getSelectedGenres = asyncHandler(
//   async (req: Request, res: Response): Promise<Response> => {
//     const profileId = Array.isArray(req.params.profileId)
//       ? req.params.profileId[0]
//       : req.params.profileId;

//     const page = Math.max(Number(req.query.page) || 1, 1);
//     const limit = Math.max(Number(req.query.limit) || 6, 1);
//     const viewAll = req.query.viewAll === "true";
//     const specificGenreId = req.query.genreId
//       ? String(req.query.genreId)
//       : null;

//     // optional filters
//     const languageId = req.query.languageId
//       ? String(req.query.languageId)
//       : null;
//     const contentKind = req.query.contentKind
//       ? String(req.query.contentKind)
//       : null;

//     const finalLimit = viewAll ? limit : 6;
//     const offset = (page - 1) * finalLimit;

//     // ── profile check ──
//     const profile = await db.query.profiles.findFirst({
//       where: eq(profiles.id, profileId),
//     });
//     if (!profile) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Profile not found");

//     const selectedGenreIds: string[] = profile.genresIds || [];

//     if (!selectedGenreIds.length) {
//       return res.status(200).json(
//         new ApiResponse(200, "No genres selected for this profile", {
//           data: [],
//           pagination: { currentPage: page, limit: finalLimit },
//         })
//       );
//     }

//     // filter to specific genre if requested
//     let targetGenreIds = selectedGenreIds;
//     if (specificGenreId) {
//       targetGenreIds = selectedGenreIds.includes(specificGenreId)
//         ? [specificGenreId]
//         : [];
//     }

//     if (!targetGenreIds.length) {
//       return res.status(200).json(
//         new ApiResponse(200, "No matching genre found", {
//           data: [],
//           pagination: { currentPage: page, limit: finalLimit },
//         })
//       );
//     }

//     // ── fetch genre names ──
//     const genreList = await db
//       .select({ id: genres.id, name: genres.name })
//       .from(genres)
//       .where(inArray(genres.id, targetGenreIds));

//     const result: GenreSection[] = [];

//     for (const genre of genreList) {
//       const whereClause = buildUploadFilters({
//         genreId: genre.id,
//         languageId,
//         contentKind,
//       });

//       // get actual total count for this genre (with filters)
//       const [{ total }] = await db
//         .select({ total: count() })
//         .from(uploads)
//         .where(whereClause);

//       const totalCount = Number(total || 0);

//       // paginated items
//       const content = await db
//         .select()
//         .from(uploads)
//         .where(whereClause)
//         .orderBy(desc(uploads.createdAt))
//         .limit(finalLimit)
//         .offset(offset);

//       const contentWithAssets = await attachAssets(content);

//       result.push({
//         genreId: genre.id,
//         genreName: genre.name,
//         totalCount,           // ← real total from DB, not page count
//         items: contentWithAssets,
//       });
//     }

//     return res.status(200).json(
//       new ApiResponse(200, "Selected genres fetched successfully", {
//         data: result,
//         pagination: {
//           currentPage: page,
//           limit: finalLimit,
//         },
//       })
//     );
//   }
// );