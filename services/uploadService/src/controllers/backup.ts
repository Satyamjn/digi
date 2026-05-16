
// import { Request, Response } from "express";
// import {
//   CompleteMultipartUploadCommand,
//   CreateMultipartUploadCommand,
//   DeleteObjectsCommand,
//   ListObjectsV2Command,
//   PutObjectCommand,
//   UploadPartCommand,
// } from "@aws-sdk/client-s3";
// import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
// import { and, desc, eq, inArray, sql } from "drizzle-orm";
// import { s3 } from "../config/s3.js";
// import { HTTP_STATUS, S3_CREDENTIAL } from "../constants/constant.js";
// import { videoQueue, publishQueue } from "../config/queue.js";
// import ApiError from "../utils/ApiError.js";
// import ApiResponse from "../utils/ApiResponse.js";
// import { asyncHandler } from "../utils/asyncHandler.js";
// import {
//   buildS3FileUrl,
//   buildCdnFileUrl,
//   buildOriginalVideoKey,
//   buildOriginalAudioKey,
//   buildOriginalThumbnailKey,
//   buildProcessingPrefix,
//   toSlug,
//   StoragePathContext,
// } from "../utils/storagePath.js";
// import {
//   db,
//   uploads,
//   uploadAssets,
//   uploadSessions,
//   genres,
//   Users,
//   shows,
//   videos,
// } from "@digiiplex6112/db";

// // ─── Types ──────────────────────────────────────────────────────────────────
// type UploadMeta = {
//   duration?: number;
//   rating?: number;
//   releaseYear?: number;
//   director?: string;
//   ageRating?: string;
// };

// type AssetDTO = {
//   id: string;
//   type: string;
//   role: string;
//   url: string | null;
// };

// type ContentKind =
//   | "MOVIE"
//   | "EPISODE"
//   | "SHORT"
//   | "STANDUP"
//   | "PODCAST_EP"
//   | "MUSIC_TRACK";

// // ─── Configuration Constants ────────────────────────────────────────────────
// const AUDIO_ONLY_KINDS: ContentKind[] = ["MUSIC_TRACK"];
// const HAS_TRAILER: ContentKind[] = ["MOVIE", "SHORT", "STANDUP", "PODCAST_EP"];
// const REQUIRES_SHOW: ContentKind[] = ["EPISODE", "MUSIC_TRACK"];

// const CHUNK_SIZE_BYTES = 16 * 1024 * 1024;
// const PARALLEL_CHUNKS = 6;
// const PRESIGNED_URL_EXPIRY = 7200;
// const UPLOAD_SESSION_EXPIRY_HOURS = 24;
// const MAX_PARTS_PER_REQUEST = 1000;

// const isAudioOnly = (kind: ContentKind) => AUDIO_ONLY_KINDS.includes(kind);

// // ─── Storage Context Resolver ────────────────────────────────────────────────
// // FIX: version parameter added — 3 jagah miss tha (createUpload, completeMultipartUpload, deleteUpload)
// const resolveStorageContext = async (
//   creatorId: string,
//   uploadId: string,
//   title: string,
//   type: string | null,
//   genreId: string | null,
//   showId?: string | null,
//   seasonNumber?: number | null,
//   episodeNumber?: number | null,
//   version?: number,
// ): Promise<StoragePathContext> => {
//   const user = await db.query.Users.findFirst({
//     where: eq(Users.id, creatorId),
//     columns: { email: true },
//   });
//   if (!user) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Creator not found");

//   let genreName = "general";
//   if (genreId) {
//     const genre = await db.query.genres.findFirst({
//       where: eq(genres.id, genreId),
//       columns: { name: true },
//     });
//     if (genre) genreName = genre.name;
//   }

//   let resolvedTitle = title;
//   if (showId) {
//     const show = await db.query.shows.findFirst({
//       where: eq(shows.id, showId),
//       columns: { title: true },
//     });
//     if (show) resolvedTitle = show.title;
//   }

//   return {
//     creatorId,
//     creatorEmail: user.email as string,
//     category: type ?? "uncategorized",
//     genreName,
//     movieTitle: resolvedTitle,
//     uploadId,
//     version: version ?? 1,
//     showId: showId ?? null,
//     seasonNumber: seasonNumber ?? null,
//     episodeNumber: episodeNumber ?? null,
//   };
// };

// // ─── S3 Multipart Upload Helpers ────────────────────────────────────────────
// const initiateVideoMultipart = async (
//   ctx: StoragePathContext,
//   assetRole: "MAIN" | "TRAILER",
// ) => {
//   const key = buildOriginalVideoKey(ctx, assetRole);
//   const command = new CreateMultipartUploadCommand({
//     Bucket: S3_CREDENTIAL.S3_BUCKET,
//     Key: key,
//     ContentType: "video/mp4",
//     ACL: "public-read",
//     Metadata: {
//       uploadId: ctx.uploadId,
//       assetRole,
//       creatorEmail: ctx.creatorEmail,
//       contentTitle: ctx.movieTitle,
//     },
//   });
//   const response = await s3.send(command);
//   return { s3UploadId: response.UploadId, key };
// };

// const initiateAudioMultipart = async (ctx: StoragePathContext) => {
//   const key = buildOriginalAudioKey(ctx);
//   const command = new CreateMultipartUploadCommand({
//     Bucket: S3_CREDENTIAL.S3_BUCKET,
//     Key: key,
//     ContentType: "audio/mpeg",
//     ACL: "public-read",
//     Metadata: {
//       uploadId: ctx.uploadId,
//       assetRole: "MAIN",
//       creatorEmail: ctx.creatorEmail,
//       contentTitle: ctx.movieTitle,
//     },
//   });
//   const response = await s3.send(command);
//   return { s3UploadId: response.UploadId, key };
// };

// const initiateThumbnailUpload = async (ctx: StoragePathContext) => {
//   const key = buildOriginalThumbnailKey(ctx);
//   const command = new PutObjectCommand({
//     Bucket: S3_CREDENTIAL.S3_BUCKET,
//     Key: key,
//     ContentType: "image/jpeg",
//     ACL: "public-read",
//     Metadata: { uploadId: ctx.uploadId, assetRole: "THUMBNAIL" },
//   });
//   const presignedUrl = await getSignedUrl(s3, command, {
//     expiresIn: PRESIGNED_URL_EXPIRY,
//   });
//   return { presignedUrl, fileUrl: buildCdnFileUrl(key), key };
// };

// // ─── S3 Cleanup Helper ───────────────────────────────────────────────────────
// const deleteFolderByPrefix = async (prefix: string) => {
//   let continuationToken: string | undefined;
//   let deletedCount = 0;

//   do {
//     const listed = await s3.send(
//       new ListObjectsV2Command({
//         Bucket: S3_CREDENTIAL.S3_BUCKET,
//         Prefix: prefix,
//         ContinuationToken: continuationToken,
//         MaxKeys: MAX_PARTS_PER_REQUEST,
//       }),
//     );

//     if (listed.Contents?.length) {
//       const objects = listed.Contents.map((item) => item.Key)
//         .filter((k): k is string => Boolean(k))
//         .map((k) => ({ Key: k }));

//       for (let i = 0; i < objects.length; i += 1000) {
//         const batch = objects.slice(i, i + 1000);
//         await s3.send(
//           new DeleteObjectsCommand({
//             Bucket: S3_CREDENTIAL.S3_BUCKET,
//             Delete: { Objects: batch },
//           }),
//         );
//         deletedCount += batch.length;
//       }
//     }

//     continuationToken = listed.IsTruncated
//       ? listed.NextContinuationToken
//       : undefined;
//   } while (continuationToken);

//   console.log(
//     `[cleanup] Deleted ${deletedCount} objects with prefix: ${prefix}`,
//   );
//   return deletedCount;
// };

// // ─── Types for Grouped Responses ─────────────────────────────────────────────
// type UploadWithAssets = typeof uploads.$inferSelect & {
//   assets: (typeof uploadAssets.$inferSelect)[];
// };

// type SeasonGroup = {
//   seasonNumber: number;
//   totalEpisodes: number;
//   episodes: UploadWithAssets[];
// };

// type ShowDetailGroup = typeof shows.$inferSelect & {
//   seasons: SeasonGroup[];
// };

// type EpisodeAssetStatus = typeof uploadAssets.$inferSelect & {
//   jobId: string | null;
//   state: string | null;
//   progress: Record<string, unknown> | null;
//   failedReason?: string;
// };

// type EpisodeProcessingUpload = typeof uploads.$inferSelect & {
//   assets: EpisodeAssetStatus[];
// };

// type ProcessingSeasonGroup = {
//   seasonNumber: number;
//   totalEpisodes: number;
//   episodes: EpisodeProcessingUpload[];
// };

// type ShowProcessingGroup = typeof shows.$inferSelect & {
//   seasons: ProcessingSeasonGroup[];
// };

// // ─── Show Helpers ────────────────────────────────────────────────────────────
// const buildShowDetailPayload = async (
//   showId: string,
// ): Promise<ShowDetailGroup> => {
//   const show = await db.query.shows.findFirst({
//     where: and(eq(shows.id, showId), eq(shows.deletedFlg, false)),
//   });
//   if (!show) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Show not found");

//   const episodeRows = await db
//     .select()
//     .from(uploads)
//     .where(
//       and(
//         eq(uploads.showId, showId),
//         eq(uploads.deletedFlg, false),
//         eq(uploads.contentKind, "EPISODE"),
//       ),
//     )
//     .orderBy(uploads.seasonNumber, uploads.episodeNumber);

//   const episodeIds = episodeRows.map((episode) => episode.id);

//   const episodeAssets = episodeIds.length
//     ? await db
//         .select()
//         .from(uploadAssets)
//         .where(
//           and(
//             inArray(uploadAssets.uploadId, episodeIds),
//             eq(uploadAssets.deletedFlg, false),
//           ),
//         )
//     : [];

//   const assetsByEpisodeId = episodeAssets.reduce<
//     Record<string, (typeof uploadAssets.$inferSelect)[]>
//   >((acc, asset) => {
//     (acc[asset.uploadId] ??= []).push(asset);
//     return acc;
//   }, {});

//   const episodesWithAssets: UploadWithAssets[] = episodeRows.map((episode) => ({
//     ...episode,
//     assets: assetsByEpisodeId[episode.id] ?? [],
//   }));

//   const seasons: SeasonGroup[] = Array.from(
//     episodesWithAssets
//       .reduce<Map<number, SeasonGroup>>((acc, episode) => {
//         if (episode.seasonNumber == null) return acc;
//         const seasonNumber = episode.seasonNumber;
//         let seasonGroup = acc.get(seasonNumber);
//         if (!seasonGroup) {
//           seasonGroup = { seasonNumber, totalEpisodes: 0, episodes: [] };
//           acc.set(seasonNumber, seasonGroup);
//         }
//         seasonGroup.episodes.push(episode);
//         seasonGroup.totalEpisodes++;
//         return acc;
//       }, new Map<number, SeasonGroup>())
//       .values(),
//   )
//     .map((sg) => ({
//       ...sg,
//       episodes: sg.episodes.sort(
//         (a, b) => (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0),
//       ),
//     }))
//     .sort((a, b) => a.seasonNumber - b.seasonNumber);

//   return {
//     ...show,
//     totalSeasons: show.totalSeasons ?? seasons.length,
//     seasons,
//   };
// };

// const buildShowProcessingStatusPayload = async (
//   showId: string,
// ): Promise<ShowProcessingGroup> => {
//   const show = await db.query.shows.findFirst({
//     where: and(eq(shows.id, showId), eq(shows.deletedFlg, false)),
//   });
//   if (!show) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Show not found");

//   const episodeRows = await db
//     .select()
//     .from(uploads)
//     .where(
//       and(
//         eq(uploads.showId, showId),
//         eq(uploads.deletedFlg, false),
//         eq(uploads.contentKind, "EPISODE"),
//       ),
//     )
//     .orderBy(uploads.seasonNumber, uploads.episodeNumber);

//   const episodeIds = episodeRows.map((episode) => episode.id);

//   const episodeAssets = episodeIds.length
//     ? await db
//         .select()
//         .from(uploadAssets)
//         .where(
//           and(
//             inArray(uploadAssets.uploadId, episodeIds),
//             eq(uploadAssets.deletedFlg, false),
//           ),
//         )
//     : [];

//   const queueJobs = await videoQueue.getJobs([
//     "active",
//     "waiting",
//     "delayed",
//     "prioritized",
//     "completed",
//     "failed",
//   ]);

//   const latestJobByKey = new Map<string, (typeof queueJobs)[number]>();
//   for (const job of queueJobs) {
//     const uploadId = job.data?.uploadId as string | undefined;
//     const assetRole = job.data?.assetRole as string | undefined;
//     if (!uploadId || !assetRole) continue;
//     const key = `${uploadId}_${assetRole}`;
//     const existingJob = latestJobByKey.get(key);
//     if (!existingJob || job.timestamp > existingJob.timestamp) {
//       latestJobByKey.set(key, job);
//     }
//   }

//   const assetsWithStatus = await Promise.all(
//     episodeAssets.map(async (asset) => {
//       const job = latestJobByKey.get(`${asset.uploadId}:${asset.assetRole}`);
//       if (!job) return { ...asset, jobId: null, state: null, progress: null };
//       const state = await job.getState();
//       const progress = job.progress as Record<string, unknown> | number;
//       return {
//         ...asset,
//         jobId: String(job.id),
//         state,
//         progress:
//           typeof progress === "object" && progress !== null
//             ? progress
//             : { stage: state, percent: progress ?? 0 },
//         failedReason: state === "failed" ? job.failedReason : undefined,
//       };
//     }),
//   );

//   const assetsByEpisodeId = assetsWithStatus.reduce<
//     Record<string, EpisodeAssetStatus[]>
//   >((acc, asset) => {
//     (acc[asset.uploadId] ??= []).push(asset);
//     return acc;
//   }, {});

//   const episodesWithAssets: EpisodeProcessingUpload[] = episodeRows.map(
//     (episode) => ({ ...episode, assets: assetsByEpisodeId[episode.id] ?? [] }),
//   );

//   const seasons: ProcessingSeasonGroup[] = Array.from(
//     episodesWithAssets
//       .reduce<Map<number, ProcessingSeasonGroup>>((acc, episode) => {
//         if (episode.seasonNumber == null) return acc;
//         const seasonNumber = episode.seasonNumber;
//         let sg = acc.get(seasonNumber);
//         if (!sg) {
//           sg = { seasonNumber, totalEpisodes: 0, episodes: [] };
//           acc.set(seasonNumber, sg);
//         }
//         sg.episodes.push(episode);
//         sg.totalEpisodes++;
//         return acc;
//       }, new Map<number, ProcessingSeasonGroup>())
//       .values(),
//   )
//     .map((sg) => ({
//       ...sg,
//       episodes: sg.episodes.sort(
//         (a, b) => (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0),
//       ),
//     }))
//     .sort((a, b) => a.seasonNumber - b.seasonNumber);

//   return {
//     ...show,
//     totalSeasons: show.totalSeasons ?? seasons.length,
//     seasons,
//   };
// };

// // ═══════════════════════════════════════════════════════════════════════════
// // CONTROLLERS
// // ═══════════════════════════════════════════════════════════════════════════

// // ─── Show Controllers ────────────────────────────────────────────────────────
// export const createShow = asyncHandler(async (req: Request, res: Response) => {
//   const {
//     title,
//     description,
//     type,
//     genreId,
//     languageId,
//     defaultLanguage,
//     totalSeasons,
//     metadata,
//   } = req.body;

//   const creatorId = (req as any).user?.id;
//   if (!creatorId) throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Unauthorized");
//   if (!title) throw new ApiError(HTTP_STATUS.BAD_REQUEST, "Title is required");
//   if (!type)
//     throw new ApiError(HTTP_STATUS.BAD_REQUEST, "Show type is required");

//   const [show] = await db
//     .insert(shows)
//     .values({
//       creatorId,
//       title,
//       description: description ?? null,
//       type,
//       genreId: genreId ?? null,
//       languageId: languageId ?? null,
//       defaultLanguage: defaultLanguage ?? null,
//       totalSeasons: totalSeasons ?? 1,
//       status: "DRAFT",
//       metadata: metadata ?? {},
//     })
//     .returning();

//   return res
//     .status(HTTP_STATUS.OK)
//     .json(new ApiResponse(HTTP_STATUS.OK, "Show created", { show }));
// });

// export const getShowById = asyncHandler(async (req: Request, res: Response) => {
//   const showId = req.params.id;
//   if (!showId)
//     throw new ApiError(HTTP_STATUS.BAD_REQUEST, "showId is required");

//   const show = await db.query.shows.findFirst({
//     where: and(eq(shows.id, showId as string), eq(shows.deletedFlg, false)),
//   });
//   if (!show) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Show not found");

//   const episodes = await db
//     .select()
//     .from(uploads)
//     .where(
//       and(eq(uploads.showId, showId as string), eq(uploads.deletedFlg, false)),
//     )
//     .orderBy(uploads.seasonNumber, uploads.episodeNumber);

//   return res
//     .status(HTTP_STATUS.OK)
//     .json(
//       new ApiResponse(HTTP_STATUS.OK, "Show fetched", {
//         show: { ...show, episodes },
//       }),
//     );
// });

// export const getAllShows = asyncHandler(async (req: Request, res: Response) => {
//   const creatorId = (req as any).user?.id;
//   if (!creatorId) throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Unauthorized");

//   const allShows = await db
//     .select()
//     .from(shows)
//     .where(and(eq(shows.creatorId, creatorId), eq(shows.deletedFlg, false)))
//     .orderBy(desc(shows.createdAt));

//   return res
//     .status(HTTP_STATUS.OK)
//     .json(
//       new ApiResponse(HTTP_STATUS.OK, "Shows fetched", { shows: allShows }),
//     );
// });

// export const getWebSeriesDetailById = asyncHandler(
//   async (req: Request, res: Response) => {
//     const showId = req.params.id;
//     if (!showId)
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "showId is required");
//     const show = await buildShowDetailPayload(showId as string);
//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Web series detail fetched", {
//         contentKind: "EPISODE",
//         show,
//       }),
//     );
//   },
// );

// export const getWebSeriesProcessingStatusById = asyncHandler(
//   async (req: Request, res: Response) => {
//     const showId = req.params.id;
//     if (!showId)
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "showId is required");
//     const show = await buildShowProcessingStatusPayload(showId as string);
//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Web series processing status fetched", {
//         contentKind: "EPISODE",
//         show,
//       }),
//     );
//   },
// );

// // ─── Batch Signed URLs ───────────────────────────────────────────────────────
// export const getBatchSignedUrls = asyncHandler(
//   async (req: Request, res: Response) => {
//     const { key, s3UploadId, partNumbers } = req.body;

//     if (
//       !key ||
//       !s3UploadId ||
//       !Array.isArray(partNumbers) ||
//       partNumbers.length === 0
//     ) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "key, s3UploadId, and partNumbers[] are required",
//       );
//     }

//     if (partNumbers.length > 500) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Maximum 500 parts per batch request",
//       );
//     }

//     for (const pn of partNumbers) {
//       const n = Number(pn);
//       if (!Number.isInteger(n) || n < 1 || n > 10000) {
//         throw new ApiError(
//           HTTP_STATUS.BAD_REQUEST,
//           `Invalid partNumber: ${pn}`,
//         );
//       }
//     }

//     console.log(
//       `[batchSignedUrls] Generating ${partNumbers.length} URLs for key: ${key}`,
//     );
//     const t0 = Date.now();

//     const urlEntries = await Promise.all(
//       partNumbers.map(async (partNumber: number) => {
//         const command = new UploadPartCommand({
//           Bucket: S3_CREDENTIAL.S3_BUCKET,
//           Key: key,
//           UploadId: s3UploadId,
//           PartNumber: Number(partNumber),
//         });
//         const url = await getSignedUrl(s3, command, {
//           expiresIn: PRESIGNED_URL_EXPIRY,
//         });
//         return [String(partNumber), url] as [string, string];
//       }),
//     );

//     const urls = Object.fromEntries(urlEntries);
//     console.log(
//       `[batchSignedUrls] Generated ${partNumbers.length} URLs in ${Date.now() - t0}ms`,
//     );

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Batch signed URLs generated", {
//         urls,
//         count: partNumbers.length,
//         expiresIn: PRESIGNED_URL_EXPIRY,
//       }),
//     );
//   },
// );

// // ─── Upload Controller ───────────────────────────────────────────────────────
// export const createUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const {
//       title,
//       description,
//       type,
//       genreId,
//       languageId,
//       defaultLanguage,
//       metadata,
//       contentKind,
//       showId,
//       seasonNumber,
//       episodeNumber,
//     } = req.body;

//     const creatorId = (req as any).user?.id;
//     if (!creatorId)
//       throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Unauthorized");
//     if (!title)
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "Title is required");
//     if (!contentKind)
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "contentKind is required");

//     const kind = contentKind as ContentKind;

//     if (REQUIRES_SHOW.includes(kind) && !showId) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         `showId is required for ${kind}`,
//       );
//     }

//     if (showId) {
//       const show = await db.query.shows.findFirst({
//         where: eq(shows.id, showId),
//       });
//       if (!show) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Show not found");
//     }

//     const [upload] = await db
//       .insert(uploads)
//       .values({
//         creatorId,
//         title,
//         description: description ?? null,
//         type: type ?? null,
//         genreId: genreId ?? null,
//         languageId: languageId ?? null,
//         defaultLanguage: defaultLanguage ?? null,
//         contentKind: kind,
//         showId: showId ?? null,
//         seasonNumber: seasonNumber ?? null,
//         episodeNumber: episodeNumber ?? null,
//         status: "INITIATED",
//         metadata: metadata ?? {},
//       })
//       .returning();

//     // FIX: version: 1 explicitly pass kiya — naye upload ka pehla version
//     const ctx = await resolveStorageContext(
//       creatorId,
//       upload.id,
//       title,
//       type ?? null,
//       genreId ?? null,
//       showId ?? null,
//       seasonNumber ?? null,
//       episodeNumber ?? null,
//       1, // ← version 1 for new upload
//     );

//     const sessionExpiresAt = new Date(
//       Date.now() + UPLOAD_SESSION_EXPIRY_HOURS * 60 * 60 * 1000,
//     );

//     // Audio-only (MUSIC_TRACK)
//     if (isAudioOnly(kind)) {
//       const audioUpload = await initiateAudioMultipart(ctx);
//       const coverArt = await initiateThumbnailUpload(ctx);

//       await db.insert(uploadAssets).values([
//         {
//           uploadId: upload.id,
//           assetType: "AUDIO",
//           assetRole: "MAIN",
//           fileKey: audioUpload.key,
//           status: "PENDING_UPLOAD",
//           version: 1,
//           isLatest: true,
//         },
//         {
//           uploadId: upload.id,
//           assetType: "IMAGE",
//           assetRole: "THUMBNAIL",
//           fileKey: coverArt.key,
//           status: "PENDING_UPLOAD",
//           version: 1,
//           isLatest: true,
//         },
//       ]);

//       await db.insert(uploadSessions).values([
//         {
//           uploadId: upload.id,
//           userId: creatorId,
//           fileKey: audioUpload.key,
//           expiresAt: sessionExpiresAt,
//         },
//       ]);

//       return res.status(HTTP_STATUS.OK).json(
//         new ApiResponse(HTTP_STATUS.OK, "Upload initialized", {
//           uploadId: upload.id,
//           contentKind: kind,
//           upload: {
//             audio: { s3UploadId: audioUpload.s3UploadId, key: audioUpload.key },
//             coverArt: {
//               presignedUrl: coverArt.presignedUrl,
//               fileUrl: coverArt.fileUrl,
//               key: coverArt.key,
//             },
//           },
//           chunkSize: CHUNK_SIZE_BYTES,
//           parallelChunks: PARALLEL_CHUNKS,
//           sessionExpiresAt: sessionExpiresAt.toISOString(),
//         }),
//       );
//     }

//     // Video content
//     const mainUpload = await initiateVideoMultipart(ctx, "MAIN");
//     const thumbnailUpload = await initiateThumbnailUpload(ctx);

//     const assetValues: any[] = [
//       {
//         uploadId: upload.id,
//         assetType: "VIDEO",
//         assetRole: "MAIN",
//         fileKey: mainUpload.key,
//         status: "PENDING_UPLOAD",
//         version: 1,
//         isLatest: true,
//       },
//       {
//         uploadId: upload.id,
//         assetType: "IMAGE",
//         assetRole: "THUMBNAIL",
//         fileKey: thumbnailUpload.key,
//         status: "PENDING_UPLOAD",
//         version: 1,
//         isLatest: true,
//       },
//     ];

//     const sessionValues: any[] = [
//       {
//         uploadId: upload.id,
//         userId: creatorId,
//         fileKey: mainUpload.key,
//         expiresAt: sessionExpiresAt,
//       },
//     ];

//     let trailerUpload: { s3UploadId: string | undefined; key: string } | null =
//       null;
//     if (HAS_TRAILER.includes(kind)) {
//       trailerUpload = await initiateVideoMultipart(ctx, "TRAILER");
//       assetValues.push({
//         uploadId: upload.id,
//         assetType: "VIDEO",
//         assetRole: "TRAILER",
//         fileKey: trailerUpload.key,
//         status: "PENDING_UPLOAD",
//         version: 1,
//         isLatest: true,
//       });
//       sessionValues.push({
//         uploadId: upload.id,
//         userId: creatorId,
//         fileKey: trailerUpload.key,
//         expiresAt: sessionExpiresAt,
//       });
//     }

//     await db.insert(uploadAssets).values(assetValues);
//     await db.insert(uploadSessions).values(sessionValues);

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Upload initialized", {
//         uploadId: upload.id,
//         contentKind: kind,
//         upload: {
//           video: { s3UploadId: mainUpload.s3UploadId, key: mainUpload.key },
//           ...(trailerUpload && {
//             trailer: {
//               s3UploadId: trailerUpload.s3UploadId,
//               key: trailerUpload.key,
//             },
//           }),
//           thumbnail: {
//             presignedUrl: thumbnailUpload.presignedUrl,
//             fileUrl: thumbnailUpload.fileUrl,
//             key: thumbnailUpload.key,
//           },
//         },
//         chunkSize: CHUNK_SIZE_BYTES,
//         parallelChunks: PARALLEL_CHUNKS,
//         sessionExpiresAt: sessionExpiresAt.toISOString(),
//       }),
//     );
//   },
// );

// // ─── Multipart Upload Controllers ─────────────────────────────────────────────
// export const getMultipartSignedUrl = asyncHandler(
//   async (req: Request, res: Response) => {
//     const { key, s3UploadId, partNumber } = req.body;

//     if (!key || !s3UploadId || !partNumber) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "key, s3UploadId and partNumber are required",
//       );
//     }

//     const partNum = Number(partNumber);
//     if (isNaN(partNum) || partNum < 1 || partNum > 10000) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "partNumber must be between 1 and 10000",
//       );
//     }

//     const command = new UploadPartCommand({
//       Bucket: S3_CREDENTIAL.S3_BUCKET,
//       Key: key,
//       UploadId: s3UploadId,
//       PartNumber: partNum,
//     });

//     const url = await getSignedUrl(s3, command, {
//       expiresIn: PRESIGNED_URL_EXPIRY,
//     });

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Signed URL generated", {
//         url,
//         partNumber: partNum,
//         expiresIn: PRESIGNED_URL_EXPIRY,
//       }),
//     );
//   },
// );

// export const completeMultipartUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const { key, s3UploadId, parts, uploadId, assetRole } = req.body;

//     if (!key || !s3UploadId || !parts || !uploadId || !assetRole) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "key, s3UploadId, parts, uploadId and assetRole are required",
//       );
//     }

//     if (!Array.isArray(parts) || parts.length === 0) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "parts must be a non-empty array",
//       );
//     }

//     const nullEtagParts = parts.filter(
//       (p: any) => !p.ETag || p.ETag === "null" || p.ETag === "",
//     );
//     if (nullEtagParts.length > 0) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         `${nullEtagParts.length} parts mein ETag null hai. ` +
//           `S3 CORS mein ExposeHeaders: ["ETag"] check karo. ` +
//           `Parts: ${nullEtagParts.map((p: any) => p.PartNumber).join(", ")}`,
//       );
//     }

//     const partsMap = new Map<number, { PartNumber: number; ETag: string }>();
//     for (const part of parts) {
//       const pn = Number(part.PartNumber);
//       if (!Number.isInteger(pn) || pn < 1 || pn > 10000) {
//         throw new ApiError(
//           HTTP_STATUS.BAD_REQUEST,
//           `Invalid PartNumber: ${part.PartNumber}`,
//         );
//       }
//       partsMap.set(pn, { PartNumber: pn, ETag: part.ETag });
//     }

//     const dedupedParts = Array.from(partsMap.values()).sort(
//       (a, b) => a.PartNumber - b.PartNumber,
//     );

//     for (let i = 0; i < dedupedParts.length; i++) {
//       if (dedupedParts[i].PartNumber !== i + 1) {
//         throw new ApiError(
//           HTTP_STATUS.BAD_REQUEST,
//           `Parts sequence mein gap hai. Expected part ${i + 1}, ` +
//             `got ${dedupedParts[i].PartNumber}. ` +
//             `Total unique parts: ${dedupedParts.length}`,
//         );
//       }
//     }

//     console.log(
//       `[completeMultipart] uploadId: ${uploadId} | assetRole: ${assetRole} | ` +
//         `original parts: ${parts.length} | deduped parts: ${dedupedParts.length}`,
//     );

//     const upload = await db.query.uploads.findFirst({
//       where: eq(uploads.id, uploadId),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     const kind = (upload.contentKind ?? "MOVIE") as ContentKind;

//     // FIX: asset ka current version pata karo taaki processingPrefix version-aware ho
//     const currentAsset = await db.query.uploadAssets.findFirst({
//       where: and(
//         eq(uploadAssets.uploadId, uploadId),
//         eq(uploadAssets.assetRole, assetRole),
//         eq(uploadAssets.isLatest, true),
//         eq(uploadAssets.deletedFlg, false),
//       ),
//     });

//     const currentVersion = currentAsset?.version ?? 1;

//     await s3.send(
//       new CompleteMultipartUploadCommand({
//         Bucket: S3_CREDENTIAL.S3_BUCKET,
//         Key: key,
//         UploadId: s3UploadId,
//         MultipartUpload: { Parts: dedupedParts },
//       }),
//     );

//     const fileUrl = buildS3FileUrl(key);

//     // FIX: version pass karo — transcoder sahi Processing/vN path pe output karega
//     const ctx = await resolveStorageContext(
//       upload.creatorId,
//       upload.id,
//       upload.title,
//       upload.type ?? null,
//       upload.genreId ?? null,
//       upload.showId ?? null,
//       upload.seasonNumber ?? null,
//       upload.episodeNumber ?? null,
//       currentVersion, // ← FIX: version-aware processing prefix
//     );

//     const processingPrefix = buildProcessingPrefix(
//       ctx,
//       assetRole as "MAIN" | "TRAILER",
//     );

//     const [updatedAsset] = await db
//       .update(uploadAssets)
//       .set({ status: "UPLOADED", updatedAt: new Date() })
//       .where(
//         and(
//           eq(uploadAssets.uploadId, uploadId),
//           eq(uploadAssets.assetRole, assetRole),
//           eq(uploadAssets.isLatest, true), // ← sirf latest asset update karo
//         ),
//       )
//       .returning();

//     if (!updatedAsset) {
//       throw new ApiError(
//         HTTP_STATUS.NOT_FOUND,
//         "Upload asset record not found",
//       );
//     }

//     await db
//       .update(uploads)
//       .set({ updatedAt: new Date() })
//       .where(eq(uploads.id, uploadId));

//     const jobPriority = assetRole === "MAIN" ? 1 : 5;
//     const jobName = isAudioOnly(kind) ? "convert-audio-hls" : "convert-to-hls";

//     // FIX: jobId mein version bhi daalo taaki reinitialize ke baad old job override na ho
//     const queueJob = await videoQueue.add(
//       jobName,
//       {
//         fileUrl,
//         uploadId,
//         uploadAssetId: updatedAsset.id,
//         sourceKey: key,
//         assetRole,
//         processingPrefix,
//         contentKind: kind,
//         version: currentVersion, // ← transcoder ko version pata rahe
//         showId: upload.showId ?? null,
//         seasonNumber: upload.seasonNumber ?? null,
//         episodeNumber: upload.episodeNumber ?? null,
//         processingConfig: {
//           parallelTranscodes: 4,
//           parallelUploads: 8,
//         },
//       },
//       {
//         jobId: `${uploadId}_${assetRole}_v${currentVersion}`, // ← FIX: version in jobId
//         priority: jobPriority,
//         removeOnComplete: 100,
//         removeOnFail: 500,
//         attempts: 3,
//         backoff: { type: "exponential", delay: 5000 },
//       },
//     );

//     console.log(
//       `[completeMultipart] Job queued: ${queueJob.id} | parts: ${dedupedParts.length} | version: v${currentVersion}`,
//     );

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Upload complete, transcoding queued", {
//         fileUrl,
//         jobId: queueJob.id,
//         uploadAssetId: updatedAsset.id,
//         processingPrefix,
//         contentKind: kind,
//         assetRole,
//         version: currentVersion,
//         partsCount: dedupedParts.length,
//       }),
//     );
//   },
// );

// // ─── Thumbnail Controller ────────────────────────────────────────────────────
// export const saveThumbnail = asyncHandler(
//   async (req: Request, res: Response) => {
//     const { uploadId, thumbnailUrl } = req.body;

//     if (!uploadId || !thumbnailUrl) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "uploadId and thumbnailUrl are required",
//       );
//     }

//     const [updatedAsset] = await db
//       .update(uploadAssets)
//       .set({
//         status: "UPLOADED",
//         masterPlaylistUrl: thumbnailUrl,
//         updatedAt: new Date(),
//       })
//       .where(
//         and(
//           eq(uploadAssets.uploadId, uploadId),
//           eq(uploadAssets.assetRole, "THUMBNAIL"),
//           eq(uploadAssets.isLatest, true), // ← sirf latest thumbnail update karo
//         ),
//       )
//       .returning();

//     if (!updatedAsset) {
//       throw new ApiError(HTTP_STATUS.NOT_FOUND, "Thumbnail asset not found");
//     }

//     return res
//       .status(HTTP_STATUS.OK)
//       .json(
//         new ApiResponse(HTTP_STATUS.OK, "Thumbnail saved", {
//           asset: updatedAsset,
//         }),
//       );
//   },
// );

// // ─── Status Controller ───────────────────────────────────────────────────────
// export const getProcessingStatus = asyncHandler(
//   async (req: Request, res: Response) => {
//     const { uploadId, assetRole } = req.params;
//     const requestedJobId =
//       typeof req.query.jobId === "string" ? req.query.jobId : undefined;

//     const job =
//       (requestedJobId ? await videoQueue.getJob(requestedJobId) : null) ??
//       (
//         await videoQueue.getJobs([
//           "active",
//           "waiting",
//           "delayed",
//           "prioritized",
//           "completed",
//           "failed",
//         ])
//       )
//         .filter(
//           (j) => j.data.uploadId === uploadId && j.data.assetRole === assetRole,
//         )
//         .sort((a, b) => b.timestamp - a.timestamp)[0];

//     if (!job) {
//       const asset = await db.query.uploadAssets.findFirst({
//         where: and(
//           eq(uploadAssets.uploadId, uploadId as string),
//           eq(uploadAssets.assetRole, assetRole as any),
//           eq(uploadAssets.isLatest, true),
//         ),
//       });

//       return res.status(HTTP_STATUS.OK).json(
//         new ApiResponse(HTTP_STATUS.OK, "Status fetched", {
//           jobId: null,
//           state: asset?.status === "PENDING_APPROVAL" ? "completed" : "unknown",
//           progress: { stage: "unknown", percent: 0 },
//           failedReason: null,
//           assetStatus: asset?.status ?? null,
//           masterPlaylistUrl: asset?.masterPlaylistUrl ?? null,
//         }),
//       );
//     }

//     const state = await job.getState();
//     const progress = job.progress as Record<string, unknown> | number;
//     const progressData =
//       typeof progress === "object" && progress !== null
//         ? progress
//         : { stage: state, percent: progress ?? 0 };

//     const asset = await db.query.uploadAssets.findFirst({
//       where: and(
//         eq(uploadAssets.uploadId, uploadId as string),
//         eq(uploadAssets.assetRole, assetRole as any),
//         eq(uploadAssets.isLatest, true),
//       ),
//     });

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Status fetched", {
//         jobId: job.id,
//         state,
//         progress: progressData,
//         failedReason: state === "failed" ? job.failedReason : undefined,
//         assetStatus: asset?.status ?? null,
//         masterPlaylistUrl: asset?.masterPlaylistUrl ?? null,
//         attemptsMade: job.attemptsMade,
//       }),
//     );
//   },
// );

// // ─── Delete Controller ───────────────────────────────────────────────────────
// export const deleteUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId =
//       typeof req.query.uploadId === "string" ? req.query.uploadId : undefined;
//     if (!uploadId)
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "uploadId is required");

//     const upload = await db.query.uploads.findFirst({
//       where: eq(uploads.id, uploadId),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     // FIX: saare versions ke assets fetch karo taaki pura folder delete ho
//     // Prefix structure: {category}/{genre}/{title}/ — sab versions cover ho jaate hain
//     const allAssets = await db.query.uploadAssets.findMany({
//       where: and(
//         eq(uploadAssets.uploadId, uploadId),
//         eq(uploadAssets.deletedFlg, false),
//       ),
//     });

//     // Remove all queued jobs for all versions of this upload
//     const jobsToRemove = await videoQueue.getJobs([
//       "active",
//       "waiting",
//       "delayed",
//       "prioritized",
//     ]);
//     for (const job of jobsToRemove) {
//       if (job.data?.uploadId === uploadId) {
//         await job.remove();
//         console.log(`[deleteUpload] Removed queue job: ${job.id}`);
//       }
//     }

//     // FIX: ctx se sahi base prefix banao — top-level folder delete karo (all versions)
//     // resolveStorageContext sirf genreName ke liye chahiye; version irrelevant for delete
//     const ctx = await resolveStorageContext(
//       upload.creatorId,
//       upload.id,
//       upload.title,
//       upload.type ?? null,
//       upload.genreId ?? null,
//       upload.showId ?? null,
//       upload.seasonNumber ?? null,
//       upload.episodeNumber ?? null,
//       1, // version doesn't matter — we delete the entire title folder below
//     );

//     // FIX: pura {category}/{genre}/{title}/ folder delete karo — sab versions ek saath
//     const topLevelPrefix = `${toSlug(ctx.category)}/${toSlug(ctx.genreName)}/${toSlug(ctx.movieTitle)}/`;

//     const deletedCount = await deleteFolderByPrefix(topLevelPrefix);

//     console.log(
//       `[deleteUpload] Cleaned S3: ${deletedCount} files under prefix: ${topLevelPrefix}`,
//     );

//     await db
//       .update(uploads)
//       .set({ deletedFlg: true, status: "CANCELLED", updatedAt: new Date() })
//       .where(eq(uploads.id, uploadId));
//     await db
//       .update(uploadAssets)
//       .set({ deletedFlg: true, updatedAt: new Date() })
//       .where(eq(uploadAssets.uploadId, uploadId));

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Upload and files deleted successfully", {
//         uploadId,
//         filesDeleted: deletedCount,
//         deletedPrefix: topLevelPrefix,
//       }),
//     );
//   },
// );

// // ─── Get Upload Controllers ───────────────────────────────────────────────────
// export const getUploadById = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;
//     if (!uploadId)
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "uploadId is required");

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     const assets = await db
//       .select()
//       .from(uploadAssets)
//       .where(
//         and(
//           eq(uploadAssets.uploadId, uploadId as string),
//           eq(uploadAssets.deletedFlg, false),
//         ),
//       );

//     return res
//       .status(HTTP_STATUS.OK)
//       .json(
//         new ApiResponse(HTTP_STATUS.OK, "Upload fetched", {
//           upload: { ...upload, assets },
//         }),
//       );
//   },
// );

// export const getAllUploads = asyncHandler(
//   async (req: Request, res: Response) => {
//     const creatorId = (req as any).user?.id;
//     const { contentKind, status } = req.query;

//     const validKinds = [
//       "MOVIE",
//       "EPISODE",
//       "SHORT",
//       "STANDUP",
//       "PODCAST_EP",
//       "MUSIC_TRACK",
//     ] as const;

//     type ContentKind = (typeof validKinds)[number];

//     type ShowGroup = typeof shows.$inferSelect & { seasons: SeasonGroup[] };

//     const filters = [
//       eq(uploads.deletedFlg, false),
//       eq(uploads.creatorId, creatorId),
//     ];

//     if (contentKind) {
//       if (!validKinds.includes(contentKind as ContentKind)) {
//         throw new ApiError(
//           HTTP_STATUS.BAD_REQUEST,
//           `Invalid contentKind. Must be one of: ${validKinds.join(", ")}`,
//         );
//       }
//       filters.push(eq(uploads.contentKind, contentKind as ContentKind));
//     }

//     if (typeof status === "string") {
//       if (status === "READY") {
//         filters.push(inArray(uploads.status, ["READY", "INITIATED"]));
//       } else {
//         filters.push(eq(uploads.status, status as any));
//       }
//     }

//     const uploadRows = await db
//       .select()
//       .from(uploads)
//       .where(and(...filters))
//       .orderBy(desc(uploads.createdAt));

//     if (uploadRows.length === 0) {
//       return res
//         .status(HTTP_STATUS.OK)
//         .json(
//           new ApiResponse(HTTP_STATUS.OK, "Uploads fetched", { uploads: [] }),
//         );
//     }

//     const uploadIds = uploadRows.map((u) => u.id);

//     const allAssets = await db
//       .select()
//       .from(uploadAssets)
//       .where(
//         and(
//           inArray(uploadAssets.uploadId, uploadIds),
//           eq(uploadAssets.deletedFlg, false),
//         ),
//       );

//     const assetsByUploadId = allAssets.reduce<
//       Record<string, (typeof uploadAssets.$inferSelect)[]>
//     >((acc, asset) => {
//       (acc[asset.uploadId] ??= []).push(asset);
//       return acc;
//     }, {});

//     const result: UploadWithAssets[] = uploadRows.map((upload) => ({
//       ...upload,
//       assets: assetsByUploadId[upload.id] ?? [],
//     }));

//     if (contentKind === "EPISODE") {
//       const showIds = [
//         ...new Set(
//           result
//             .filter((u) => u.contentKind === "EPISODE")
//             .map((u) => u.showId)
//             .filter((id): id is string => Boolean(id)),
//         ),
//       ];

//       const showRows = showIds.length
//         ? await db
//             .select()
//             .from(shows)
//             .where(and(inArray(shows.id, showIds), eq(shows.deletedFlg, false)))
//         : [];

//       const showMap = new Map<string, typeof shows.$inferSelect>(
//         showRows.map((s) => [s.id, s]),
//       );

//       const groupedShows: ShowGroup[] = Array.from(
//         result
//           .reduce<Map<string, ShowGroup>>((acc, upload) => {
//             if (upload.contentKind !== "EPISODE" || !upload.showId) return acc;
//             if (upload.seasonNumber == null) return acc;
//             const show = showMap.get(upload.showId);
//             if (!show) return acc;
//             const seasonNumber = upload.seasonNumber;
//             let showGroup = acc.get(upload.showId);
//             if (!showGroup) {
//               showGroup = { ...show, seasons: [] };
//               acc.set(upload.showId, showGroup);
//             }
//             let seasonGroup = showGroup.seasons.find(
//               (s) => s.seasonNumber === seasonNumber,
//             );
//             if (!seasonGroup) {
//               seasonGroup = { seasonNumber, totalEpisodes: 0, episodes: [] };
//               showGroup.seasons.push(seasonGroup);
//             }
//             seasonGroup.episodes.push(upload);
//             seasonGroup.totalEpisodes++;
//             return acc;
//           }, new Map<string, ShowGroup>())
//           .values(),
//       ).map((sg) => ({
//         ...sg,
//         seasons: sg.seasons
//           .map((s) => ({
//             ...s,
//             episodes: s.episodes.sort(
//               (a, b) => (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0),
//             ),
//           }))
//           .sort((a, b) => a.seasonNumber - b.seasonNumber),
//       }));

//       return res.status(HTTP_STATUS.OK).json(
//         new ApiResponse(HTTP_STATUS.OK, "Uploads fetched", {
//           shows: groupedShows,
//           appliedFilters: {
//             status: status ?? null,
//             contentKind: contentKind ?? null,
//           },
//         }),
//       );
//     }

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Uploads fetched", {
//         uploads: result,
//         appliedFilters: {
//           status: status ?? null,
//           contentKind: contentKind ?? null,
//         },
//       }),
//     );
//   },
// );

// // ─── Review Flow Controllers ──────────────────────────────────────────────────
// export const submitUploadForReview = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     if (upload.status !== "READY") {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Only READY uploads can be submitted for review",
//       );
//     }

//     const assets = await db
//       .select()
//       .from(uploadAssets)
//       .where(
//         and(
//           eq(uploadAssets.uploadId, uploadId as string),
//           eq(uploadAssets.deletedFlg, false),
//           eq(uploadAssets.isLatest, true),
//         ),
//       );

//     const mainAsset = assets.find((a) => a.assetRole === "MAIN");
//     const thumbnailAsset = assets.find((a) => a.assetRole === "THUMBNAIL");

//     if (!mainAsset?.masterPlaylistUrl) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Main asset processing is not completed yet",
//       );
//     }
//     if (!thumbnailAsset?.masterPlaylistUrl) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Thumbnail is required before sending for review",
//       );
//     }

//     await db
//       .update(uploads)
//       .set({ status: "IN_REVIEW", errorMessage: null, updatedAt: new Date() })
//       .where(eq(uploads.id, uploadId as string));

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Upload submitted for review", {
//         uploadId,
//         status: "IN_REVIEW",
//       }),
//     );
//   },
// );

// export const updateCreatorUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const creatorId = (req as any).user?.id;
//     if (!creatorId)
//       throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Unauthorized");

//     const uploadId = req.params.id;
//     const {
//       title,
//       description,
//       metadata,
//       genreId,
//       languageId,
//       defaultLanguage,
//     } = req.body;

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.creatorId, creatorId),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     const editableStatuses = ["INITIATED", "READY", "REJECTED"];
//     if (!editableStatuses.includes(upload.status)) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         `Cannot edit upload in status: ${upload.status}. Editable statuses: ${editableStatuses.join(", ")}`,
//       );
//     }

//     const currentMeta = (upload.metadata as Record<string, unknown>) ?? {};

//     const [updated] = await db
//       .update(uploads)
//       .set({
//         ...(title && { title }),
//         ...(description !== undefined && { description }),
//         ...(genreId !== undefined && { genreId }),
//         ...(languageId !== undefined && { languageId }),
//         ...(defaultLanguage !== undefined && { defaultLanguage }),
//         ...(metadata && { metadata: { ...currentMeta, ...metadata } }),
//         updatedAt: new Date(),
//       })
//       .where(eq(uploads.id, uploadId as string))
//       .returning();

//     return res
//       .status(HTTP_STATUS.OK)
//       .json(
//         new ApiResponse(HTTP_STATUS.OK, "Upload updated", { upload: updated }),
//       );
//   },
// );

// export const getReadyUploads = asyncHandler(
//   async (req: Request, res: Response) => {
//     const creatorId = (req as any).user?.id;
//     const { contentKind, page = "1", limit = "10" } = req.query;

//     const validKinds = [
//       "MOVIE",
//       "EPISODE",
//       "SHORT",
//       "STANDUP",
//       "PODCAST_EP",
//       "MUSIC_TRACK",
//     ] as const;
//     type ContentKind = (typeof validKinds)[number];

//     const pageNumber = Math.max(parseInt(page as string, 10), 1);
//     const limitNumber = Math.min(
//       Math.max(parseInt(limit as string, 10), 1),
//       50,
//     );
//     const offset = (pageNumber - 1) * limitNumber;

//     const filters = [
//       eq(uploads.deletedFlg, false),
//       eq(uploads.creatorId, creatorId),
//       eq(uploads.status, "READY"),
//     ];

//     if (contentKind) {
//       if (!validKinds.includes(contentKind as ContentKind)) {
//         throw new ApiError(400, "Invalid contentKind");
//       }
//       filters.push(eq(uploads.contentKind, contentKind as ContentKind));
//     }

//     const totalResult = await db
//       .select({ count: sql<number>`count(*)` })
//       .from(uploads)
//       .where(and(...filters));

//     const totalCount = totalResult[0]?.count ?? 0;

//     const uploadRows = await db
//       .select({
//         id: uploads.id,
//         title: uploads.title,
//         description: uploads.description,
//         contentKind: uploads.contentKind,
//         createdAt: uploads.createdAt,
//         metadata: uploads.metadata,
//         showId: uploads.showId,
//         seasonNumber: uploads.seasonNumber,
//         episodeNumber: uploads.episodeNumber,
//       })
//       .from(uploads)
//       .where(and(...filters))
//       .orderBy(desc(uploads.createdAt))
//       .limit(limitNumber)
//       .offset(offset);

//     if (!uploadRows.length) {
//       return res.status(200).json(
//         new ApiResponse(200, "Ready uploads fetched", {
//           uploads: [],
//           pagination: {
//             total: totalCount,
//             page: pageNumber,
//             limit: limitNumber,
//             totalPages: Math.ceil(totalCount / limitNumber),
//           },
//         }),
//       );
//     }

//     const uploadIds = uploadRows.map((u) => u.id);

//     const allAssets = await db
//       .select({
//         id: uploadAssets.id,
//         uploadId: uploadAssets.uploadId,
//         type: uploadAssets.assetType,
//         role: uploadAssets.assetRole,
//         url: uploadAssets.masterPlaylistUrl,
//       })
//       .from(uploadAssets)
//       .where(
//         and(
//           inArray(uploadAssets.uploadId, uploadIds),
//           eq(uploadAssets.deletedFlg, false),
//           eq(uploadAssets.isLatest, true),
//         ),
//       );

//     const assetsMap = allAssets.reduce<Record<string, typeof allAssets>>(
//       (acc, asset) => {
//         (acc[asset.uploadId] ??= []).push(asset);
//         return acc;
//       },
//       {},
//     );

//     const result = uploadRows.map((u) => {
//       const meta = (u.metadata || {}) as UploadMeta;
//       return {
//         id: u.id,
//         title: u.title,
//         description: u.description,
//         type: u.contentKind,
//         createdAt: u.createdAt,
//         meta: {
//           duration: meta.duration,
//           rating: meta.rating,
//           releaseYear: meta.releaseYear,
//           director: meta.director,
//           ageRating: meta.ageRating,
//         },
//         assets: (assetsMap[u.id] ?? []).map<AssetDTO>((a) => ({
//           id: a.id,
//           type: a.type,
//           role: a.role,
//           url: a.url,
//         })),
//         ...(u.contentKind === "EPISODE" && {
//           showId: u.showId,
//           seasonNumber: u.seasonNumber,
//           episodeNumber: u.episodeNumber,
//         }),
//       };
//     });

//     return res.status(200).json(
//       new ApiResponse(200, "Ready uploads fetched", {
//         uploads: result,
//         pagination: {
//           total: totalCount,
//           page: pageNumber,
//           limit: limitNumber,
//           totalPages: Math.ceil(totalCount / limitNumber),
//         },
//       }),
//     );
//   },
// );

// // ─── Admin Actions ────────────────────────────────────────────────────────────
// export const approveUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     if (upload.status !== "IN_REVIEW") {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Only uploads in review can be approved",
//       );
//     }

//     await db
//       .update(uploads)
//       .set({
//         status: "APPROVED" as any,
//         errorMessage: null,
//         updatedAt: new Date(),
//       })
//       .where(eq(uploads.id, uploadId as string));

//     return res
//       .status(HTTP_STATUS.OK)
//       .json(
//         new ApiResponse(HTTP_STATUS.OK, "Upload approved", {
//           uploadId,
//           status: "APPROVED",
//         }),
//       );
//   },
// );

// export const publishUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     if (upload.status !== "APPROVED") {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Only approved uploads can be published",
//       );
//     }

//     const now = new Date();

//     await db.transaction(async (tx) => {
//       await tx
//         .update(uploads)
//         .set({ status: "PUBLISHED" as any, errorMessage: null, updatedAt: now })
//         .where(eq(uploads.id, uploadId as string));

//       await tx
//         .update(videos)
//         .set({ status: "PUBLISHED", publishedAt: now, updatedAt: now })
//         .where(eq(videos.uploadId, uploadId as string));
//     });

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Upload published", {
//         uploadId,
//         status: "PUBLISHED",
//         publishedAt: now.toISOString(),
//       }),
//     );
//   },
// );

// export const rejectUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;
//     const reason =
//       typeof req.body?.reason === "string" && req.body.reason.trim()
//         ? req.body.reason.trim()
//         : "Rejected by admin";

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     if (upload.status !== "IN_REVIEW") {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Only uploads in review can be rejected",
//       );
//     }

//     await db.transaction(async (tx) => {
//       await tx
//         .update(uploads)
//         .set({
//           status: "REJECTED",
//           errorMessage: reason,
//           updatedAt: new Date(),
//         })
//         .where(eq(uploads.id, uploadId as string));

//       await tx
//         .update(videos)
//         .set({ status: "DRAFT", publishedAt: null, updatedAt: new Date() })
//         .where(eq(videos.uploadId, uploadId as string));
//     });

//     return res
//       .status(HTTP_STATUS.OK)
//       .json(
//         new ApiResponse(HTTP_STATUS.OK, "Upload rejected", {
//           uploadId,
//           status: "REJECTED",
//           reason,
//         }),
//       );
//   },
// );

// // ─── Scheduling Controllers ───────────────────────────────────────────────────
// export const schedulePublish = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;
//     const { publishAt } = req.body;

//     if (!publishAt) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "publishAt (ISO date string) is required",
//       );
//     }

//     const publishDate = new Date(publishAt);
//     if (isNaN(publishDate.getTime())) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "publishAt must be a valid ISO date string",
//       );
//     }

//     const delayMs = publishDate.getTime() - Date.now();
//     if (delayMs <= 0) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "publishAt must be a future date/time. Use instant publish for immediate publishing.",
//       );
//     }

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     if (upload.status !== "APPROVED") {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Only approved uploads can be scheduled",
//       );
//     }

//     const existingJobId = `scheduled-publish:${uploadId}`;
//     const existingJob = await publishQueue.getJob(existingJobId);
//     if (existingJob) {
//       await existingJob.remove();
//       console.log(
//         `[schedulePublish] Removed existing scheduled job: ${existingJobId}`,
//       );
//     }

//     const job = await publishQueue.add(
//       "publish-upload",
//       { uploadId, scheduledAt: publishDate.toISOString() },
//       {
//         jobId: existingJobId,
//         delay: delayMs,
//         attempts: 3,
//         backoff: { type: "exponential", delay: 1500 },
//         removeOnComplete: true,
//         removeOnFail: 100,
//       },
//     );

//     const currentMeta = (upload.metadata as Record<string, unknown>) ?? {};
//     await db
//       .update(uploads)
//       .set({
//         metadata: {
//           ...currentMeta,
//           scheduledPublishAt: publishDate.toISOString(),
//           scheduledJobId: job.id,
//         },
//         updatedAt: new Date(),
//       })
//       .where(eq(uploads.id, uploadId as string));

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Publish scheduled", {
//         uploadId,
//         scheduledPublishAt: publishDate.toISOString(),
//         jobId: job.id,
//         delayMs,
//         delayMinutes: (delayMs / 1000 / 60).toFixed(1),
//       }),
//     );
//   },
// );

// export const cancelScheduledPublish = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     const jobId = `scheduled-publish:${uploadId}`;
//     const job = await publishQueue.getJob(jobId);

//     if (!job) {
//       throw new ApiError(
//         HTTP_STATUS.NOT_FOUND,
//         "No scheduled publish job found for this upload",
//       );
//     }

//     await job.remove();

//     const currentMeta = (upload.metadata as Record<string, unknown>) ?? {};
//     delete currentMeta.scheduledPublishAt;
//     delete currentMeta.scheduledJobId;

//     await db
//       .update(uploads)
//       .set({ metadata: currentMeta, updatedAt: new Date() })
//       .where(eq(uploads.id, uploadId as string));

//     return res
//       .status(HTTP_STATUS.OK)
//       .json(
//         new ApiResponse(HTTP_STATUS.OK, "Scheduled publish cancelled", {
//           uploadId,
//         }),
//       );
//   },
// );

// // ─── Reinitialize Upload ──────────────────────────────────────────────────────
// export const reinitializeUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;

//     if (!uploadId || Array.isArray(uploadId)) {
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "Invalid upload id");
//     }
//     const creatorId = (req as any).user?.id;

//     if (!creatorId)
//       throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Unauthorized");

//     const upload = await db.query.uploads.findFirst({
//       where: and(eq(uploads.id, uploadId), sql`${uploads.deletedFlg} = false`),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     if (upload.creatorId !== creatorId) {
//       throw new ApiError(HTTP_STATUS.FORBIDDEN, "Access denied");
//     }

//     const requestedRoles: string[] = req.body?.assetRoles ?? [];

//     // Saare non-deleted assets fetch karo
//     const allVersionAssets = await db.query.uploadAssets.findMany({
//       where: and(
//         eq(uploadAssets.uploadId, uploadId),
//         sql`${uploadAssets.deletedFlg} = false`,
//       ),
//     });

//     const latestVersion = allVersionAssets.reduce(
//       (max, a) => Math.max(max, a.version ?? 1),
//       0,
//     );

//     const currentAssets = allVersionAssets.filter(
//       (a) => (a.version ?? 1) === latestVersion,
//     );

//     const mediaAssets = currentAssets.filter(
//       (a) =>
//         a.assetType === "VIDEO" ||
//         a.assetType === "AUDIO" ||
//         a.assetType === "IMAGE",
//     );

//     const assetsToReinit =
//       requestedRoles.length > 0
//         ? mediaAssets.filter((a) => requestedRoles.includes(a.assetRole))
//         : mediaAssets;

//     if (assetsToReinit.length === 0) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "No media assets found to reinitialize",
//       );
//     }

//     const newVersion = latestVersion + 1;

//     const kind = (upload.contentKind ?? "MOVIE") as ContentKind;
//     const ctx = await resolveStorageContext(
//       creatorId,
//       upload.id,
//       upload.title,
//       upload.type ?? null,
//       upload.genreId ?? null,
//       upload.showId ?? null,
//       upload.seasonNumber ?? null,
//       upload.episodeNumber ?? null,
//       newVersion,
//     );

//     // Mark old assets as not latest
//     const assetIds = assetsToReinit.map((a) => a.id);

//     await db
//       .update(uploadAssets)
//       .set({ isLatest: false, updatedAt: new Date() })
//       .where(
//         and(
//           eq(uploadAssets.uploadId, uploadId),
//           inArray(uploadAssets.id, assetIds),
//         ),
//       );

//     const sessionExpiresAt = new Date(
//       Date.now() + UPLOAD_SESSION_EXPIRY_HOURS * 60 * 60 * 1000,
//     );

//     const newAssetValues: any[] = [];
//     const newSessionValues: any[] = [];
//     const uploadSlots: Record<string, any> = {};

//     for (const asset of assetsToReinit) {
//       const assetRole = asset.assetRole as "MAIN" | "TRAILER";

//       if (asset.assetType === "AUDIO") {
//         const result = await initiateAudioMultipart(ctx);
//         newAssetValues.push({
//           uploadId,
//           assetType: asset.assetType,
//           assetRole: asset.assetRole,
//           fileKey: result.key,
//           status: "PENDING_UPLOAD",
//           version: newVersion,
//           isLatest: true,
//         });
//         newSessionValues.push({
//           uploadId,
//           userId: creatorId,
//           fileKey: result.key,
//           expiresAt: sessionExpiresAt,
//         });
//         uploadSlots[asset.assetRole.toLowerCase()] = {
//           s3UploadId: result.s3UploadId,
//           key: result.key,
//         };
//       } else if (asset.assetType === "IMAGE") {
//         const result = await initiateThumbnailUpload(ctx);
//         newAssetValues.push({
//           uploadId,
//           assetType: asset.assetType,
//           assetRole: asset.assetRole,
//           fileKey: result.key,
//           status: "PENDING_UPLOAD",
//           version: newVersion,
//           isLatest: true,
//         });
//         // Thumbnail session nahi hota — direct presigned URL se PUT hota hai
//         uploadSlots["thumbnail"] = {
//           presignedUrl: result.presignedUrl,
//           fileUrl: result.fileUrl,
//           key: result.key,
//         };
//       } else {
//         // VIDEO
//         const result = await initiateVideoMultipart(ctx, assetRole);
//         newAssetValues.push({
//           uploadId,
//           assetType: asset.assetType,
//           assetRole: asset.assetRole,
//           fileKey: result.key,
//           status: "PENDING_UPLOAD",
//           version: newVersion,
//           isLatest: true,
//         });
//         newSessionValues.push({
//           uploadId,
//           userId: creatorId,
//           fileKey: result.key,
//           expiresAt: sessionExpiresAt,
//         });
//         uploadSlots[asset.assetRole.toLowerCase()] = {
//           s3UploadId: result.s3UploadId,
//           key: result.key,
//         };
//       }
//     }

//     if (newAssetValues.length > 0) {
//       await db.insert(uploadAssets).values(newAssetValues).returning();
//     }
//     if (newSessionValues.length > 0) {
//       await db.insert(uploadSessions).values(newSessionValues);
//     }

//     await db
//       .update(uploads)
//       .set({ status: "INITIATED", updatedAt: new Date() })
//       .where(eq(uploads.id, uploadId));

//     console.log(
//       `[reinitializeUpload] uploadId: ${uploadId} | newVersion: ${newVersion} | assets: ${newAssetValues.length}`,
//     );

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(
//         HTTP_STATUS.OK,
//         `Upload reinitialized at v${newVersion}`,
//         {
//           uploadId,
//           version: newVersion,
//           contentKind: kind,
//           upload: uploadSlots,
//           chunkSize: CHUNK_SIZE_BYTES,
//           parallelChunks: PARALLEL_CHUNKS,
//           sessionExpiresAt: sessionExpiresAt.toISOString(),
//         },
//       ),
//     );
//   },
// );

// // ─── Update Upload ────────────────────────────────────────────────────────────
// export const updateUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const id = req.params.id as string;
//     const creatorId = (req as any).user?.id;

//     if (!creatorId) {
//       throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Unauthorized");
//     }

//     const upload = await db.query.uploads.findFirst({
//       where: and(eq(uploads.id, id), sql`${uploads.deletedFlg} = false`),
//     });

//     if (!upload) {
//       throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");
//     }

//     if (upload.creatorId !== creatorId) {
//       throw new ApiError(HTTP_STATUS.FORBIDDEN, "Access denied");
//     }

//     const {
//       title,
//       description,
//       type,
//       genreId,
//       languageId,
//       defaultLanguage,
//       metadata,
//     } = req.body;

//     const [updated] = await db
//       .update(uploads)
//       .set({
//         ...(title && { title }),
//         ...(description !== undefined && { description }),
//         ...(type && { type }),
//         ...(genreId !== undefined && { genreId }),
//         ...(languageId !== undefined && { languageId }),
//         ...(defaultLanguage !== undefined && { defaultLanguage }),
//         ...(metadata && { metadata }),
//         updatedAt: new Date(),
//       })
//       .where(eq(uploads.id, id))
//       .returning();

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Upload updated", { upload: updated }),
//     );
//   },
// );

// import { Request, Response } from "express";
// import {
//   CompleteMultipartUploadCommand,
//   CreateMultipartUploadCommand,
//   DeleteObjectsCommand,
//   ListObjectsV2Command,
//   PutObjectCommand,
//   UploadPartCommand,
// } from "@aws-sdk/client-s3";
// import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
// import { and, desc, eq, inArray, sql } from "drizzle-orm";
// import { s3 } from "../config/s3.js";
// import { HTTP_STATUS, S3_CREDENTIAL } from "../constants/constant.js";
// import { videoQueue, publishQueue } from "../config/queue.js";
// import ApiError from "../utils/ApiError.js";
// import ApiResponse from "../utils/ApiResponse.js";
// import { asyncHandler } from "../utils/asyncHandler.js";
// import {
//   buildS3FileUrl,
//   buildCdnFileUrl,
//   buildOriginalVideoKey,
//   buildOriginalAudioKey,
//   buildOriginalThumbnailKey,
//   buildProcessingPrefix,
//   StoragePathContext,
// } from "../utils/storagePath.js";
// import {
//   db,
//   uploads,
//   uploadAssets,
//   uploadSessions,
//   genres,
//   Users,
//   shows,
//   videos,
// } from "@digiiplex6112/db";

// // ─── Types ──────────────────────────────────────────────────────────────────
// type UploadMeta = {
//   duration?: number;
//   rating?: number;
//   releaseYear?: number;
//   director?: string;
//   ageRating?: string;
// };

// type AssetDTO = {
//   id: string;
//   type: string;
//   role: string;
//   url: string | null;
// };

// type ContentKind =
//   | "MOVIE"
//   | "EPISODE"
//   | "SHORT"
//   | "STANDUP"
//   | "PODCAST_EP"
//   | "MUSIC_TRACK";

// // ─── Configuration Constants ────────────────────────────────────────────────
// const AUDIO_ONLY_KINDS: ContentKind[] = ["MUSIC_TRACK"];
// const HAS_TRAILER: ContentKind[] = ["MOVIE", "SHORT", "STANDUP", "PODCAST_EP"];
// const REQUIRES_SHOW: ContentKind[] = ["EPISODE", "MUSIC_TRACK"];

// // ---------------------------------------->old true --------------------->
// const CHUNK_SIZE_BYTES = 16 * 1024 * 1024;
// const PARALLEL_CHUNKS = 6;
// const PRESIGNED_URL_EXPIRY = 7200;
// const UPLOAD_SESSION_EXPIRY_HOURS = 24;
// const MAX_PARTS_PER_REQUEST = 1000;

// const isAudioOnly = (kind: ContentKind) => AUDIO_ONLY_KINDS.includes(kind);

// // -------------------------------------------------old true end ---------------->
// // const CHUNK_SIZE_BYTES         = 16 * 1024 * 1024;  // 16 MB (was 8 MB)
// // const PARALLEL_CHUNKS          = 8;                  // same as frontend
// // const PRESIGNED_URL_EXPIRY     = 7200;               // 2 hours
// // const UPLOAD_SESSION_EXPIRY_HOURS = 24;
// // const MAX_PARTS_PER_REQUEST    = 1000;
// // const MAX_BATCH_URL_SIZE       = 500;               // max parts per batch request

// // const isAudioOnly = (kind: ContentKind) => AUDIO_ONLY_KINDS.includes(kind);

// // ─── Storage Context Resolver ───────────────────────────────────────────────

// // const resolveStorageContext = async (
// //   creatorId: string,
// //   uploadId: string,
// //   title: string,
// //   type: string | null,
// //   genreId: string | null,
// //   showId?: string | null,
// //   seasonNumber?: number | null,
// //   episodeNumber?: number | null,
// // ): Promise<StoragePathContext> => {
// //   const user = await db.query.Users.findFirst({
// //     where: eq(Users.id, creatorId),
// //     columns: { email: true },
// //   });
// //   if (!user) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Creator not found");

// //   let genreName = "general";
// //   if (genreId) {
// //     const genre = await db.query.genres.findFirst({
// //       where: eq(genres.id, genreId),
// //       columns: { name: true },
// //     });
// //     if (genre) genreName = genre.name;
// //   }

// //   let resolvedTitle = title;
// //   if (showId) {
// //     const show = await db.query.shows.findFirst({
// //       where: eq(shows.id, showId),
// //       columns: { title: true },
// //     });
// //     if (show) resolvedTitle = show.title;
// //   }

// //   return {
// //     creatorEmail: user.email as string,
// //     category: type ?? "uncategorized",
// //     genreName,
// //     movieTitle: resolvedTitle,
// //     uploadId,
// //     showId: showId ?? null,
// //     seasonNumber: seasonNumber ?? null,
// //     episodeNumber: episodeNumber ?? null,
// //   };
// // };

// const resolveStorageContext = async (
//   creatorId: string,
//   uploadId: string,
//   title: string,
//   type: string | null,
//   genreId: string | null,
//   showId?: string | null,
//   seasonNumber?: number | null,
//   episodeNumber?: number | null,
//   version?: number,
// ): Promise<StoragePathContext> => {
//   const user = await db.query.Users.findFirst({
//     where: eq(Users.id, creatorId),
//     columns: { email: true },
//   });
//   if (!user) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Creator not found");

//   let genreName = "general";
//   if (genreId) {
//     const genre = await db.query.genres.findFirst({
//       where: eq(genres.id, genreId),
//       columns: { name: true },
//     });
//     if (genre) genreName = genre.name;
//   }

//   let resolvedTitle = title;
//   if (showId) {
//     const show = await db.query.shows.findFirst({
//       where: eq(shows.id, showId),
//       columns: { title: true },
//     });
//     if (show) resolvedTitle = show.title;
//   }

//   return {
//     creatorId,
//     creatorEmail: user.email as string,
//     category: type ?? "uncategorized",
//     genreName,
//     movieTitle: resolvedTitle,
//     uploadId,
//     version: version ?? 1,
//     showId: showId ?? null,
//     seasonNumber: seasonNumber ?? null,
//     episodeNumber: episodeNumber ?? null,
//   };
// };

// // ─── S3 Multipart Upload Helpers ───────────────────────────────────────────
// const initiateVideoMultipart = async (
//   ctx: StoragePathContext,
//   assetRole: "MAIN" | "TRAILER",
// ) => {
//   const key = buildOriginalVideoKey(ctx, assetRole);
//   const command = new CreateMultipartUploadCommand({
//     Bucket: S3_CREDENTIAL.S3_BUCKET,
//     Key: key,
//     ContentType: "video/mp4",
//     ACL: "public-read",
//     Metadata: {
//       uploadId: ctx.uploadId,
//       assetRole,
//       creatorEmail: ctx.creatorEmail,
//       contentTitle: ctx.movieTitle,
//     },
//   });
//   const response = await s3.send(command);
//   return { s3UploadId: response.UploadId, key };
// };

// const initiateAudioMultipart = async (ctx: StoragePathContext) => {
//   const key = buildOriginalAudioKey(ctx);
//   const command = new CreateMultipartUploadCommand({
//     Bucket: S3_CREDENTIAL.S3_BUCKET,
//     Key: key,
//     ContentType: "audio/mpeg",
//     ACL: "public-read",
//     Metadata: {
//       uploadId: ctx.uploadId,
//       assetRole: "MAIN",
//       creatorEmail: ctx.creatorEmail,
//       contentTitle: ctx.movieTitle,
//     },
//   });
//   const response = await s3.send(command);
//   return { s3UploadId: response.UploadId, key };
// };

// const initiateThumbnailUpload = async (ctx: StoragePathContext) => {
//   const key = buildOriginalThumbnailKey(ctx);
//   const command = new PutObjectCommand({
//     Bucket: S3_CREDENTIAL.S3_BUCKET,
//     Key: key,
//     ContentType: "image/jpeg",
//     ACL: "public-read",
//     Metadata: { uploadId: ctx.uploadId, assetRole: "THUMBNAIL" },
//   });
//   const presignedUrl = await getSignedUrl(s3, command, {
//     expiresIn: PRESIGNED_URL_EXPIRY,
//   });
//   return { presignedUrl, fileUrl: buildCdnFileUrl(key), key };
// };

// // ─── S3 Cleanup Helper ──────────────────────────────────────────────────────

// const deleteFolderByPrefix = async (prefix: string) => {
//   let continuationToken: string | undefined;
//   let deletedCount = 0;

//   do {
//     const listed = await s3.send(
//       new ListObjectsV2Command({
//         Bucket: S3_CREDENTIAL.S3_BUCKET,
//         Prefix: prefix,
//         ContinuationToken: continuationToken,
//         MaxKeys: MAX_PARTS_PER_REQUEST,
//       }),
//     );

//     if (listed.Contents?.length) {
//       const objects = listed.Contents.map((item) => item.Key)
//         .filter((k): k is string => Boolean(k))
//         .map((k) => ({ Key: k }));

//       for (let i = 0; i < objects.length; i += 1000) {
//         const batch = objects.slice(i, i + 1000);
//         await s3.send(
//           new DeleteObjectsCommand({
//             Bucket: S3_CREDENTIAL.S3_BUCKET,
//             Delete: { Objects: batch },
//           }),
//         );
//         deletedCount += batch.length;
//       }
//     }

//     continuationToken = listed.IsTruncated
//       ? listed.NextContinuationToken
//       : undefined;
//   } while (continuationToken);

//   console.log(
//     `[cleanup] Deleted ${deletedCount} objects with prefix: ${prefix}`,
//   );
//   return deletedCount;
// };

// // ─── Types for Grouped Responses ────────────────────────────────────────────
// type UploadWithAssets = typeof uploads.$inferSelect & {
//   assets: (typeof uploadAssets.$inferSelect)[];
// };

// type SeasonGroup = {
//   seasonNumber: number;
//   totalEpisodes: number;
//   episodes: UploadWithAssets[];
// };

// type ShowDetailGroup = typeof shows.$inferSelect & {
//   seasons: SeasonGroup[];
// };

// type EpisodeAssetStatus = typeof uploadAssets.$inferSelect & {
//   jobId: string | null;
//   state: string | null;
//   progress: Record<string, unknown> | null;
//   failedReason?: string;
// };

// type EpisodeProcessingUpload = typeof uploads.$inferSelect & {
//   assets: EpisodeAssetStatus[];
// };

// type ProcessingSeasonGroup = {
//   seasonNumber: number;
//   totalEpisodes: number;
//   episodes: EpisodeProcessingUpload[];
// };

// type ShowProcessingGroup = typeof shows.$inferSelect & {
//   seasons: ProcessingSeasonGroup[];
// };

// // ─── Show Helpers ───────────────────────────────────────────────────────────
// const buildShowDetailPayload = async (
//   showId: string,
// ): Promise<ShowDetailGroup> => {
//   const show = await db.query.shows.findFirst({
//     where: and(eq(shows.id, showId), eq(shows.deletedFlg, false)),
//   });
//   if (!show) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Show not found");

//   const episodeRows = await db
//     .select()
//     .from(uploads)
//     .where(
//       and(
//         eq(uploads.showId, showId),
//         eq(uploads.deletedFlg, false),
//         eq(uploads.contentKind, "EPISODE"),
//       ),
//     )
//     .orderBy(uploads.seasonNumber, uploads.episodeNumber);

//   const episodeIds = episodeRows.map((episode) => episode.id);

//   const episodeAssets = episodeIds.length
//     ? await db
//         .select()
//         .from(uploadAssets)
//         .where(
//           and(
//             inArray(uploadAssets.uploadId, episodeIds),
//             eq(uploadAssets.deletedFlg, false),
//           ),
//         )
//     : [];

//   const assetsByEpisodeId = episodeAssets.reduce<
//     Record<string, (typeof uploadAssets.$inferSelect)[]>
//   >((acc, asset) => {
//     (acc[asset.uploadId] ??= []).push(asset);
//     return acc;
//   }, {});

//   const episodesWithAssets: UploadWithAssets[] = episodeRows.map((episode) => ({
//     ...episode,
//     assets: assetsByEpisodeId[episode.id] ?? [],
//   }));

//   const seasons: SeasonGroup[] = Array.from(
//     episodesWithAssets
//       .reduce<Map<number, SeasonGroup>>((acc, episode) => {
//         if (episode.seasonNumber == null) return acc;
//         const seasonNumber = episode.seasonNumber;
//         let seasonGroup = acc.get(seasonNumber);
//         if (!seasonGroup) {
//           seasonGroup = { seasonNumber, totalEpisodes: 0, episodes: [] };
//           acc.set(seasonNumber, seasonGroup);
//         }
//         seasonGroup.episodes.push(episode);
//         seasonGroup.totalEpisodes++;
//         return acc;
//       }, new Map<number, SeasonGroup>())
//       .values(),
//   )
//     .map((sg) => ({
//       ...sg,
//       episodes: sg.episodes.sort(
//         (a, b) => (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0),
//       ),
//     }))
//     .sort((a, b) => a.seasonNumber - b.seasonNumber);

//   return {
//     ...show,
//     totalSeasons: show.totalSeasons ?? seasons.length,
//     seasons,
//   };
// };

// const buildShowProcessingStatusPayload = async (
//   showId: string,
// ): Promise<ShowProcessingGroup> => {
//   const show = await db.query.shows.findFirst({
//     where: and(eq(shows.id, showId), eq(shows.deletedFlg, false)),
//   });
//   if (!show) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Show not found");

//   const episodeRows = await db
//     .select()
//     .from(uploads)
//     .where(
//       and(
//         eq(uploads.showId, showId),
//         eq(uploads.deletedFlg, false),
//         eq(uploads.contentKind, "EPISODE"),
//       ),
//     )
//     .orderBy(uploads.seasonNumber, uploads.episodeNumber);

//   const episodeIds = episodeRows.map((episode) => episode.id);

//   const episodeAssets = episodeIds.length
//     ? await db
//         .select()
//         .from(uploadAssets)
//         .where(
//           and(
//             inArray(uploadAssets.uploadId, episodeIds),
//             eq(uploadAssets.deletedFlg, false),
//           ),
//         )
//     : [];

//   const queueJobs = await videoQueue.getJobs([
//     "active",
//     "waiting",
//     "delayed",
//     "prioritized",
//     "completed",
//     "failed",
//   ]);

//   const latestJobByKey = new Map<string, (typeof queueJobs)[number]>();
//   for (const job of queueJobs) {
//     const uploadId = job.data?.uploadId as string | undefined;
//     const assetRole = job.data?.assetRole as string | undefined;
//     if (!uploadId || !assetRole) continue;
//     const key = `${uploadId}_${assetRole}`;
//     const existingJob = latestJobByKey.get(key);
//     if (!existingJob || job.timestamp > existingJob.timestamp) {
//       latestJobByKey.set(key, job);
//     }
//   }

//   const assetsWithStatus = await Promise.all(
//     episodeAssets.map(async (asset) => {
//       const job = latestJobByKey.get(`${asset.uploadId}:${asset.assetRole}`);
//       if (!job) return { ...asset, jobId: null, state: null, progress: null };
//       const state = await job.getState();
//       const progress = job.progress as Record<string, unknown> | number;
//       return {
//         ...asset,
//         jobId: String(job.id),
//         state,
//         progress:
//           typeof progress === "object" && progress !== null
//             ? progress
//             : { stage: state, percent: progress ?? 0 },
//         failedReason: state === "failed" ? job.failedReason : undefined,
//       };
//     }),
//   );

//   const assetsByEpisodeId = assetsWithStatus.reduce<
//     Record<string, EpisodeAssetStatus[]>
//   >((acc, asset) => {
//     (acc[asset.uploadId] ??= []).push(asset);
//     return acc;
//   }, {});

//   const episodesWithAssets: EpisodeProcessingUpload[] = episodeRows.map(
//     (episode) => ({ ...episode, assets: assetsByEpisodeId[episode.id] ?? [] }),
//   );

//   const seasons: ProcessingSeasonGroup[] = Array.from(
//     episodesWithAssets
//       .reduce<Map<number, ProcessingSeasonGroup>>((acc, episode) => {
//         if (episode.seasonNumber == null) return acc;
//         const seasonNumber = episode.seasonNumber;
//         let sg = acc.get(seasonNumber);
//         if (!sg) {
//           sg = { seasonNumber, totalEpisodes: 0, episodes: [] };
//           acc.set(seasonNumber, sg);
//         }
//         sg.episodes.push(episode);
//         sg.totalEpisodes++;
//         return acc;
//       }, new Map<number, ProcessingSeasonGroup>())
//       .values(),
//   )
//     .map((sg) => ({
//       ...sg,
//       episodes: sg.episodes.sort(
//         (a, b) => (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0),
//       ),
//     }))
//     .sort((a, b) => a.seasonNumber - b.seasonNumber);

//   return {
//     ...show,
//     totalSeasons: show.totalSeasons ?? seasons.length,
//     seasons,
//   };
// };

// // ═══════════════════════════════════════════════════════════════════════════
// // CONTROLLERS
// // ═══════════════════════════════════════════════════════════════════════════

// // ─── Show Controllers ───────────────────────────────────────────────────────
// export const createShow = asyncHandler(async (req: Request, res: Response) => {
//   const {
//     title,
//     description,
//     type,
//     genreId,
//     languageId,
//     defaultLanguage,
//     totalSeasons,
//     metadata,
//   } = req.body;

//   const creatorId = (req as any).user?.id;
//   if (!creatorId) throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Unauthorized");
//   if (!title) throw new ApiError(HTTP_STATUS.BAD_REQUEST, "Title is required");
//   if (!type)
//     throw new ApiError(HTTP_STATUS.BAD_REQUEST, "Show type is required");

//   const [show] = await db
//     .insert(shows)
//     .values({
//       creatorId,
//       title,
//       description: description ?? null,
//       type,
//       genreId: genreId ?? null,
//       languageId: languageId ?? null,
//       defaultLanguage: defaultLanguage ?? null,
//       totalSeasons: totalSeasons ?? 1,
//       status: "DRAFT",
//       metadata: metadata ?? {},
//     })
//     .returning();

//   return res
//     .status(HTTP_STATUS.OK)
//     .json(new ApiResponse(HTTP_STATUS.OK, "Show created", { show }));
// });

// export const getShowById = asyncHandler(async (req: Request, res: Response) => {
//   const showId = req.params.id;
//   if (!showId)
//     throw new ApiError(HTTP_STATUS.BAD_REQUEST, "showId is required");

//   const show = await db.query.shows.findFirst({
//     where: and(eq(shows.id, showId as string), eq(shows.deletedFlg, false)),
//   });
//   if (!show) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Show not found");

//   const episodes = await db
//     .select()
//     .from(uploads)
//     .where(
//       and(eq(uploads.showId, showId as string), eq(uploads.deletedFlg, false)),
//     )
//     .orderBy(uploads.seasonNumber, uploads.episodeNumber);

//   return res
//     .status(HTTP_STATUS.OK)
//     .json(
//       new ApiResponse(HTTP_STATUS.OK, "Show fetched", {
//         show: { ...show, episodes },
//       }),
//     );
// });

// export const getAllShows = asyncHandler(async (req: Request, res: Response) => {
//   const creatorId = (req as any).user?.id;
//   if (!creatorId) throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Unauthorized");

//   const allShows = await db
//     .select()
//     .from(shows)
//     .where(and(eq(shows.creatorId, creatorId), eq(shows.deletedFlg, false)))
//     .orderBy(desc(shows.createdAt));

//   return res
//     .status(HTTP_STATUS.OK)
//     .json(
//       new ApiResponse(HTTP_STATUS.OK, "Shows fetched", { shows: allShows }),
//     );
// });

// export const getWebSeriesDetailById = asyncHandler(
//   async (req: Request, res: Response) => {
//     const showId = req.params.id;
//     if (!showId)
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "showId is required");
//     const show = await buildShowDetailPayload(showId as string);
//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Web series detail fetched", {
//         contentKind: "EPISODE",
//         show,
//       }),
//     );
//   },
// );

// export const getWebSeriesProcessingStatusById = asyncHandler(
//   async (req: Request, res: Response) => {
//     const showId = req.params.id;
//     if (!showId)
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "showId is required");
//     const show = await buildShowProcessingStatusPayload(showId as string);
//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Web series processing status fetched", {
//         contentKind: "EPISODE",
//         show,
//       }),
//     );
//   },
// );

// // new start
// export const getBatchSignedUrls = asyncHandler(
//   async (req: Request, res: Response) => {
//     const { key, s3UploadId, partNumbers } = req.body;

//     if (
//       !key ||
//       !s3UploadId ||
//       !Array.isArray(partNumbers) ||
//       partNumbers.length === 0
//     ) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "key, s3UploadId, and partNumbers[] are required",
//       );
//     }

//     if (partNumbers.length > 500) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Maximum 500 parts per batch request",
//       );
//     }

//     for (const pn of partNumbers) {
//       const n = Number(pn);
//       if (!Number.isInteger(n) || n < 1 || n > 10000) {
//         throw new ApiError(
//           HTTP_STATUS.BAD_REQUEST,
//           `Invalid partNumber: ${pn}`,
//         );
//       }
//     }

//     console.log(
//       `[batchSignedUrls] Generating ${partNumbers.length} URLs for key: ${key}`,
//     );
//     const t0 = Date.now();

//     // Saare URLs ek saath parallel generate karo
//     const urlEntries = await Promise.all(
//       partNumbers.map(async (partNumber: number) => {
//         const command = new UploadPartCommand({
//           Bucket: S3_CREDENTIAL.S3_BUCKET,
//           Key: key,
//           UploadId: s3UploadId,
//           PartNumber: Number(partNumber),
//         });
//         const url = await getSignedUrl(s3, command, {
//           expiresIn: PRESIGNED_URL_EXPIRY,
//         });
//         return [String(partNumber), url] as [string, string];
//       }),
//     );

//     const urls = Object.fromEntries(urlEntries);
//     console.log(
//       `[batchSignedUrls] Generated ${partNumbers.length} URLs in ${Date.now() - t0}ms`,
//     );

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Batch signed URLs generated", {
//         urls,
//         count: partNumbers.length,
//         expiresIn: PRESIGNED_URL_EXPIRY,
//       }),
//     );
//   },
// );

// // end

// // ─── Upload Controller ──────────────────────────────────────────────────────
// export const createUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const {
//       title,
//       description,
//       type,
//       genreId,
//       languageId,
//       defaultLanguage,
//       metadata,
//       contentKind,
//       showId,
//       seasonNumber,
//       episodeNumber,
//     } = req.body;

//     const creatorId = (req as any).user?.id;
//     if (!creatorId)
//       throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Unauthorized");
//     if (!title)
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "Title is required");
//     if (!contentKind)
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "contentKind is required");

//     const kind = contentKind as ContentKind;

//     if (REQUIRES_SHOW.includes(kind) && !showId) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         `showId is required for ${kind}`,
//       );
//     }

//     if (showId) {
//       const show = await db.query.shows.findFirst({
//         where: eq(shows.id, showId),
//       });
//       if (!show) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Show not found");
//     }

//     const [upload] = await db
//       .insert(uploads)
//       .values({
//         creatorId,
//         title,
//         description: description ?? null,
//         type: type ?? null,
//         genreId: genreId ?? null,
//         languageId: languageId ?? null,
//         defaultLanguage: defaultLanguage ?? null,
//         contentKind: kind,
//         showId: showId ?? null,
//         seasonNumber: seasonNumber ?? null,
//         episodeNumber: episodeNumber ?? null,
//         status: "INITIATED",
//         metadata: metadata ?? {},
//       })
//       .returning();

//     const ctx = await resolveStorageContext(
//       creatorId,
//       upload.id,
//       title,
//       type ?? null,
//       genreId ?? null,
//       showId ?? null,
//       seasonNumber ?? null,
//       episodeNumber ?? null,
//     );

//     const sessionExpiresAt = new Date(
//       Date.now() + UPLOAD_SESSION_EXPIRY_HOURS * 60 * 60 * 1000,
//     );

//     // Audio-only (MUSIC_TRACK)
//     if (isAudioOnly(kind)) {
//       const audioUpload = await initiateAudioMultipart(ctx);
//       const coverArt = await initiateThumbnailUpload(ctx);

//       await db.insert(uploadAssets).values([
//         {
//           uploadId: upload.id,
//           assetType: "AUDIO",
//           assetRole: "MAIN",
//           fileKey: audioUpload.key,
//           status: "PENDING_UPLOAD",
//            isLatest: true,  // ← ADD
//         },
//         {
//           uploadId: upload.id,
//           assetType: "IMAGE",
//           assetRole: "THUMBNAIL",
//           fileKey: coverArt.key,
//           status: "PENDING_UPLOAD",
//            isLatest: true,  // ← ADD
//         },
//       ]);

//       await db.insert(uploadSessions).values([
//         {
//           uploadId: upload.id,
//           userId: creatorId,
//           fileKey: audioUpload.key,
//           expiresAt: sessionExpiresAt,
//         },
//       ]);

//       return res.status(HTTP_STATUS.OK).json(
//         new ApiResponse(HTTP_STATUS.OK, "Upload initialized", {
//           uploadId: upload.id,
//           contentKind: kind,
//           upload: {
//             audio: { s3UploadId: audioUpload.s3UploadId, key: audioUpload.key },
//             coverArt: {
//               presignedUrl: coverArt.presignedUrl,
//               fileUrl: coverArt.fileUrl,
//               key: coverArt.key,
//             },
//           },
//           // Optimized upload config sent to frontend
//           chunkSize: CHUNK_SIZE_BYTES, // 8 MB
//           parallelChunks: PARALLEL_CHUNKS, // 6 concurrent
//           sessionExpiresAt: sessionExpiresAt.toISOString(),
//         }),
//       );
//     }

//     // Video content
//     const mainUpload = await initiateVideoMultipart(ctx, "MAIN");
//     const thumbnailUpload = await initiateThumbnailUpload(ctx);

//     const assetValues: any[] = [
//       {
//         uploadId: upload.id,
//         assetType: "VIDEO",
//         assetRole: "MAIN",
//         fileKey: mainUpload.key,
//         status: "PENDING_UPLOAD",
//          isLatest: true,  // ← ADD
//       },
//       {
//         uploadId: upload.id,
//         assetType: "IMAGE",
//         assetRole: "THUMBNAIL",
//         fileKey: thumbnailUpload.key,
//         status: "PENDING_UPLOAD",
//          isLatest: true,  // ← ADD
//       },
//     ];

//     const sessionValues: any[] = [
//       {
//         uploadId: upload.id,
//         userId: creatorId,
//         fileKey: mainUpload.key,
//         expiresAt: sessionExpiresAt,
//       },
//     ];

//     let trailerUpload: { s3UploadId: string | undefined; key: string } | null =
//       null;
//     if (HAS_TRAILER.includes(kind)) {
//       trailerUpload = await initiateVideoMultipart(ctx, "TRAILER");
//       assetValues.push({
//         uploadId: upload.id,
//         assetType: "VIDEO",
//         assetRole: "TRAILER",
//         fileKey: trailerUpload.key,
//         status: "PENDING_UPLOAD",
//          isLatest: true,  // ← ADD
//       });
//       sessionValues.push({
//         uploadId: upload.id,
//         userId: creatorId,
//         fileKey: trailerUpload.key,
//         expiresAt: sessionExpiresAt,
//       });
//     }

//     await db.insert(uploadAssets).values(assetValues);
//     await db.insert(uploadSessions).values(sessionValues);

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Upload initialized", {
//         uploadId: upload.id,
//         contentKind: kind,
//         upload: {
//           video: { s3UploadId: mainUpload.s3UploadId, key: mainUpload.key },
//           ...(trailerUpload && {
//             trailer: {
//               s3UploadId: trailerUpload.s3UploadId,
//               key: trailerUpload.key,
//             },
//           }),
//           thumbnail: {
//             presignedUrl: thumbnailUpload.presignedUrl,
//             fileUrl: thumbnailUpload.fileUrl,
//             key: thumbnailUpload.key,
//           },
//         },
//         // Optimized upload config sent to frontend
//         chunkSize: CHUNK_SIZE_BYTES, // 8 MB
//         parallelChunks: PARALLEL_CHUNKS, // 6 concurrent
//         sessionExpiresAt: sessionExpiresAt.toISOString(),
//       }),
//     );
//   },
// );

// // ─── Multipart Upload Controllers ───────────────────────────────────────────
// export const getMultipartSignedUrl = asyncHandler(
//   async (req: Request, res: Response) => {
//     const { key, s3UploadId, partNumber } = req.body;

//     if (!key || !s3UploadId || !partNumber) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "key, s3UploadId and partNumber are required",
//       );
//     }

//     const partNum = Number(partNumber);
//     if (isNaN(partNum) || partNum < 1 || partNum > 10000) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "partNumber must be between 1 and 10000",
//       );
//     }

//     const command = new UploadPartCommand({
//       Bucket: S3_CREDENTIAL.S3_BUCKET,
//       Key: key,
//       UploadId: s3UploadId,
//       PartNumber: partNum,
//     });

//     const url = await getSignedUrl(s3, command, {
//       expiresIn: PRESIGNED_URL_EXPIRY,
//     });

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Signed URL generated", {
//         url,
//         partNumber: partNum,
//         expiresIn: PRESIGNED_URL_EXPIRY,
//       }),
//     );
//   },
// );

// export const completeMultipartUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const { key, s3UploadId, parts, uploadId, assetRole } = req.body;

//     if (!key || !s3UploadId || !parts || !uploadId || !assetRole) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "key, s3UploadId, parts, uploadId and assetRole are required",
//       );
//     }

//     // ── FIX 1: Validate parts array ─────────────────────────────────────
//     if (!Array.isArray(parts) || parts.length === 0) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "parts must be a non-empty array",
//       );
//     }

//     // ── FIX 2: Null ETag check (CORS issue se aata hai) ──────────────────
//     const nullEtagParts = parts.filter(
//       (p: any) => !p.ETag || p.ETag === "null" || p.ETag === "",
//     );
//     if (nullEtagParts.length > 0) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         `${nullEtagParts.length} parts mein ETag null hai. ` +
//           `S3 CORS mein ExposeHeaders: ["ETag"] check karo. ` +
//           `Parts: ${nullEtagParts.map((p: any) => p.PartNumber).join(", ")}`,
//       );
//     }

//     // ── FIX 3: Duplicate PartNumber deduplication (resume bug) ───────────
//     // Agar same PartNumber multiple times aaye (pause/resume), latest rakhte hain
//     const partsMap = new Map<number, { PartNumber: number; ETag: string }>();
//     for (const part of parts) {
//       const pn = Number(part.PartNumber);
//       if (!Number.isInteger(pn) || pn < 1 || pn > 10000) {
//         throw new ApiError(
//           HTTP_STATUS.BAD_REQUEST,
//           `Invalid PartNumber: ${part.PartNumber}`,
//         );
//       }
//       partsMap.set(pn, { PartNumber: pn, ETag: part.ETag });
//     }

//     const dedupedParts = Array.from(partsMap.values()).sort(
//       (a, b) => a.PartNumber - b.PartNumber,
//     );

//     // ── FIX 4: Sequential PartNumbers check ──────────────────────────────
//     // S3 requires parts to be sequential (1, 2, 3...) with no gaps
//     for (let i = 0; i < dedupedParts.length; i++) {
//       if (dedupedParts[i].PartNumber !== i + 1) {
//         throw new ApiError(
//           HTTP_STATUS.BAD_REQUEST,
//           `Parts sequence mein gap hai. Expected part ${i + 1}, ` +
//             `got ${dedupedParts[i].PartNumber}. ` +
//             `Total unique parts: ${dedupedParts.length}`,
//         );
//       }
//     }

//     console.log(
//       `[completeMultipart] uploadId: ${uploadId} | assetRole: ${assetRole} | ` +
//         `original parts: ${parts.length} | deduped parts: ${dedupedParts.length}`,
//     );

//     const upload = await db.query.uploads.findFirst({
//       where: eq(uploads.id, uploadId),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     const kind = (upload.contentKind ?? "MOVIE") as ContentKind;

//     await s3.send(
//       new CompleteMultipartUploadCommand({
//         Bucket: S3_CREDENTIAL.S3_BUCKET,
//         Key: key,
//         UploadId: s3UploadId,
//         MultipartUpload: { Parts: dedupedParts },
//       }),
//     );

//     const fileUrl = buildS3FileUrl(key);

//     const ctx = await resolveStorageContext(
//       upload.creatorId,
//       upload.id,
//       upload.title,
//       upload.type ?? null,
//       upload.genreId ?? null,
//       upload.showId ?? null,
//       upload.seasonNumber ?? null,
//       upload.episodeNumber ?? null,
//     );
//     const processingPrefix = buildProcessingPrefix(
//       ctx,
//       assetRole as "MAIN" | "TRAILER",
//     );

//     const [updatedAsset] = await db
//       .update(uploadAssets)
//       .set({ status: "UPLOADED", updatedAt: new Date() })
//       .where(
//         and(
//           eq(uploadAssets.uploadId, uploadId),
//           eq(uploadAssets.assetRole, assetRole),
//         ),
//       )
//       .returning();

//     if (!updatedAsset) {
//       throw new ApiError(
//         HTTP_STATUS.NOT_FOUND,
//         "Upload asset record not found",
//       );
//     }

//     await db
//       .update(uploads)
//       .set({ updatedAt: new Date() })
//       .where(eq(uploads.id, uploadId));

//     const jobPriority = assetRole === "MAIN" ? 1 : 5;
//     const jobName = isAudioOnly(kind) ? "convert-audio-hls" : "convert-to-hls";

//     const queueJob = await videoQueue.add(
//       jobName,
//       {
//         fileUrl,
//         uploadId,
//         uploadAssetId: updatedAsset.id,
//         sourceKey: key,
//         assetRole,
//         processingPrefix,
//         contentKind: kind,
//         showId: upload.showId ?? null,
//         seasonNumber: upload.seasonNumber ?? null,
//         episodeNumber: upload.episodeNumber ?? null,
//         processingConfig: {
//           parallelTranscodes: 4,
//           parallelUploads: 8,
//         },
//       },
//       {
//         jobId: `${uploadId}_${assetRole}`,
//         priority: jobPriority,
//         removeOnComplete: 100,
//         removeOnFail: 500,
//         attempts: 3,
//         backoff: { type: "exponential", delay: 5000 },
//       },
//     );

//     console.log(
//       `[completeMultipart] Job queued: ${queueJob.id} | parts: ${dedupedParts.length}`,
//     );

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Upload complete, transcoding queued", {
//         fileUrl,
//         jobId: queueJob.id,
//         uploadAssetId: updatedAsset.id,
//         processingPrefix,
//         contentKind: kind,
//         assetRole,
//         partsCount: dedupedParts.length,
//       }),
//     );
//   },
// );

// // ─── Thumbnail Controller ───────────────────────────────────────────────────
// export const saveThumbnail = asyncHandler(
//   async (req: Request, res: Response) => {
//     const { uploadId, thumbnailUrl } = req.body;

//     if (!uploadId || !thumbnailUrl) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "uploadId and thumbnailUrl are required",
//       );
//     }

//     const [updatedAsset] = await db
//       .update(uploadAssets)
//       .set({
//         status: "UPLOADED",
//         masterPlaylistUrl: thumbnailUrl,
//         updatedAt: new Date(),
//       })
//       .where(
//         and(
//           eq(uploadAssets.uploadId, uploadId),
//           eq(uploadAssets.assetRole, "THUMBNAIL"),
//         ),
//       )
//       .returning();

//     if (!updatedAsset) {
//       throw new ApiError(HTTP_STATUS.NOT_FOUND, "Thumbnail asset not found");
//     }

//     return res
//       .status(HTTP_STATUS.OK)
//       .json(
//         new ApiResponse(HTTP_STATUS.OK, "Thumbnail saved", {
//           asset: updatedAsset,
//         }),
//       );
//   },
// );

// // ─── Status Controller ──────────────────────────────────────────────────────
// export const getProcessingStatus = asyncHandler(
//   async (req: Request, res: Response) => {
//     const { uploadId, assetRole } = req.params;
//     const requestedJobId =
//       typeof req.query.jobId === "string" ? req.query.jobId : undefined;

//     const job =
//       (requestedJobId ? await videoQueue.getJob(requestedJobId) : null) ??
//       (
//         await videoQueue.getJobs([
//           "active",
//           "waiting",
//           "delayed",
//           "prioritized",
//           "completed",
//           "failed",
//         ])
//       )
//         .filter(
//           (j) => j.data.uploadId === uploadId && j.data.assetRole === assetRole,
//         )
//         .sort((a, b) => b.timestamp - a.timestamp)[0];

//     if (!job) {
//       const asset = await db.query.uploadAssets.findFirst({
//         where: and(
//           eq(uploadAssets.uploadId, uploadId as string),
//           eq(uploadAssets.assetRole, assetRole as any),
//         ),
//       });

//       return res.status(HTTP_STATUS.OK).json(
//         new ApiResponse(HTTP_STATUS.OK, "Status fetched", {
//           jobId: null,
//           state: asset?.status === "PENDING_APPROVAL" ? "completed" : "unknown",
//           progress: { stage: "unknown", percent: 0 },
//           failedReason: null,
//           assetStatus: asset?.status ?? null,
//           masterPlaylistUrl: asset?.masterPlaylistUrl ?? null,
//         }),
//       );
//     }

//     const state = await job.getState();
//     const progress = job.progress as Record<string, unknown> | number;
//     const progressData =
//       typeof progress === "object" && progress !== null
//         ? progress
//         : { stage: state, percent: progress ?? 0 };

//     const asset = await db.query.uploadAssets.findFirst({
//       where: and(
//         eq(uploadAssets.uploadId, uploadId as string),
//         eq(uploadAssets.assetRole, assetRole as any),
//       ),
//     });

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Status fetched", {
//         jobId: job.id,
//         state,
//         progress: progressData,
//         failedReason: state === "failed" ? job.failedReason : undefined,
//         assetStatus: asset?.status ?? null,
//         masterPlaylistUrl: asset?.masterPlaylistUrl ?? null,
//         attemptsMade: job.attemptsMade,
//       }),
//     );
//   },
// );

// // ─── Delete Controller ──────────────────────────────────────────────────────
// export const deleteUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId =
//       typeof req.query.uploadId === "string" ? req.query.uploadId : undefined;
//     if (!uploadId)
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "uploadId is required");

//     const upload = await db.query.uploads.findFirst({
//       where: eq(uploads.id, uploadId),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     const ctx = await resolveStorageContext(
//       upload.creatorId,
//       upload.id,
//       upload.title,
//       upload.type ?? null,
//       upload.genreId ?? null,
//       upload.showId ?? null,
//       upload.seasonNumber ?? null,
//       upload.episodeNumber ?? null,
//     );

//     const jobId = `${uploadId}_MAIN`;
//     const job = await videoQueue.getJob(jobId);
//     if (job) {
//       await job.remove();
//       console.log(`[deleteUpload] Removed queue job: ${jobId}`);
//     }

//     const [processingDeleted, originalDeleted] = await Promise.all([
//       deleteFolderByPrefix(
//         buildProcessingPrefix(ctx, "MAIN").replace("/MAIN", "/"),
//       ),
//       deleteFolderByPrefix(
//         buildOriginalVideoKey(ctx, "MAIN").replace(/MAIN\/.*$/, ""),
//       ),
//     ]);

//     console.log(
//       `[deleteUpload] Cleaned S3: ${processingDeleted} processed + ${originalDeleted} original files`,
//     );

//     await db
//       .update(uploads)
//       .set({ deletedFlg: true, status: "CANCELLED", updatedAt: new Date() })
//       .where(eq(uploads.id, uploadId));
//     await db
//       .update(uploadAssets)
//       .set({ deletedFlg: true, updatedAt: new Date() })
//       .where(eq(uploadAssets.uploadId, uploadId));

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Upload and files deleted successfully", {
//         uploadId,
//         filesDeleted: processingDeleted + originalDeleted,
//       }),
//     );
//   },
// );

// // ─── Get Upload Controllers ─────────────────────────────────────────────────
// export const getUploadById = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;
//     if (!uploadId)
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "uploadId is required");

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     const assets = await db
//       .select()
//       .from(uploadAssets)
//       .where(
//         and(
//           eq(uploadAssets.uploadId, uploadId as string),
//           eq(uploadAssets.deletedFlg, false),
//         ),
//       );

//     return res
//       .status(HTTP_STATUS.OK)
//       .json(
//         new ApiResponse(HTTP_STATUS.OK, "Upload fetched", {
//           upload: { ...upload, assets },
//         }),
//       );
//   },
// );

// export const getAllUploads = asyncHandler(
//   async (req: Request, res: Response) => {
//     const creatorId = (req as any).user?.id;
//     const { contentKind, status } = req.query;

//     const validKinds = [
//       "MOVIE",
//       "EPISODE",
//       "SHORT",
//       "STANDUP",
//       "PODCAST_EP",
//       "MUSIC_TRACK",
//     ] as const;

//     type ContentKind = (typeof validKinds)[number];

//     type ShowGroup = typeof shows.$inferSelect & { seasons: SeasonGroup[] };

//     const filters = [
//       eq(uploads.deletedFlg, false),
//       eq(uploads.creatorId, creatorId),
//     ];

//     if (contentKind) {
//       if (!validKinds.includes(contentKind as ContentKind)) {
//         throw new ApiError(
//           HTTP_STATUS.BAD_REQUEST,
//           `Invalid contentKind. Must be one of: ${validKinds.join(", ")}`,
//         );
//       }
//       filters.push(eq(uploads.contentKind, contentKind as ContentKind));
//     }

//     if (typeof status === "string") {
//       if (status === "READY") {
//         filters.push(inArray(uploads.status, ["READY", "INITIATED"]));
//       } else {
//         filters.push(eq(uploads.status, status as any));
//       }
//     }

//     const uploadRows = await db
//       .select()
//       .from(uploads)
//       .where(and(...filters))
//       .orderBy(desc(uploads.createdAt));

//     if (uploadRows.length === 0) {
//       return res
//         .status(HTTP_STATUS.OK)
//         .json(
//           new ApiResponse(HTTP_STATUS.OK, "Uploads fetched", { uploads: [] }),
//         );
//     }

//     const uploadIds = uploadRows.map((u) => u.id);

//     const allAssets = await db
//       .select()
//       .from(uploadAssets)
//       .where(
//         and(
//           inArray(uploadAssets.uploadId, uploadIds),
//           eq(uploadAssets.deletedFlg, false),
//         ),
//       );

//     const assetsByUploadId = allAssets.reduce<
//       Record<string, (typeof uploadAssets.$inferSelect)[]>
//     >((acc, asset) => {
//       (acc[asset.uploadId] ??= []).push(asset);
//       return acc;
//     }, {});

//     const result: UploadWithAssets[] = uploadRows.map((upload) => ({
//       ...upload,
//       assets: assetsByUploadId[upload.id] ?? [],
//     }));

//     if (contentKind === "EPISODE") {
//       const showIds = [
//         ...new Set(
//           result
//             .filter((u) => u.contentKind === "EPISODE")
//             .map((u) => u.showId)
//             .filter((id): id is string => Boolean(id)),
//         ),
//       ];

//       const showRows = showIds.length
//         ? await db
//             .select()
//             .from(shows)
//             .where(and(inArray(shows.id, showIds), eq(shows.deletedFlg, false)))
//         : [];

//       const showMap = new Map<string, typeof shows.$inferSelect>(
//         showRows.map((s) => [s.id, s]),
//       );

//       const groupedShows: ShowGroup[] = Array.from(
//         result
//           .reduce<Map<string, ShowGroup>>((acc, upload) => {
//             if (upload.contentKind !== "EPISODE" || !upload.showId) return acc;
//             if (upload.seasonNumber == null) return acc;
//             const show = showMap.get(upload.showId);
//             if (!show) return acc;
//             const seasonNumber = upload.seasonNumber;
//             let showGroup = acc.get(upload.showId);
//             if (!showGroup) {
//               showGroup = { ...show, seasons: [] };
//               acc.set(upload.showId, showGroup);
//             }
//             let seasonGroup = showGroup.seasons.find(
//               (s) => s.seasonNumber === seasonNumber,
//             );
//             if (!seasonGroup) {
//               seasonGroup = { seasonNumber, totalEpisodes: 0, episodes: [] };
//               showGroup.seasons.push(seasonGroup);
//             }
//             seasonGroup.episodes.push(upload);
//             seasonGroup.totalEpisodes++;
//             return acc;
//           }, new Map<string, ShowGroup>())
//           .values(),
//       ).map((sg) => ({
//         ...sg,
//         seasons: sg.seasons
//           .map((s) => ({
//             ...s,
//             episodes: s.episodes.sort(
//               (a, b) => (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0),
//             ),
//           }))
//           .sort((a, b) => a.seasonNumber - b.seasonNumber),
//       }));

//       return res.status(HTTP_STATUS.OK).json(
//         new ApiResponse(HTTP_STATUS.OK, "Uploads fetched", {
//           shows: groupedShows,
//           appliedFilters: {
//             status: status ?? null,
//             contentKind: contentKind ?? null,
//           },
//         }),
//       );
//     }

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Uploads fetched", {
//         uploads: result,
//         appliedFilters: {
//           status: status ?? null,
//           contentKind: contentKind ?? null,
//         },
//       }),
//     );
//   },
// );

// // ─── Review Flow Controllers ────────────────────────────────────────────────
// export const submitUploadForReview = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     if (upload.status !== "READY") {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Only READY uploads can be submitted for review",
//       );
//     }

//     const assets = await db
//       .select()
//       .from(uploadAssets)
//       .where(
//         and(
//           eq(uploadAssets.uploadId, uploadId as string),
//           eq(uploadAssets.deletedFlg, false),
//         ),
//       );

//     const mainAsset = assets.find((a) => a.assetRole === "MAIN");
//     const thumbnailAsset = assets.find((a) => a.assetRole === "THUMBNAIL");

//     if (!mainAsset?.masterPlaylistUrl) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Main asset processing is not completed yet",
//       );
//     }
//     if (!thumbnailAsset?.masterPlaylistUrl) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Thumbnail is required before sending for review",
//       );
//     }

//     await db
//       .update(uploads)
//       .set({ status: "IN_REVIEW", errorMessage: null, updatedAt: new Date() })
//       .where(eq(uploads.id, uploadId as string));

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Upload submitted for review", {
//         uploadId,
//         status: "IN_REVIEW",
//       }),
//     );
//   },
// );

// export const updateCreatorUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const creatorId = (req as any).user?.id;
//     if (!creatorId)
//       throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Unauthorized");

//     const uploadId = req.params.id;
//     const {
//       title,
//       description,
//       metadata,
//       genreId,
//       languageId,
//       defaultLanguage,
//     } = req.body;

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.creatorId, creatorId),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     const editableStatuses = ["INITIATED", "READY", "REJECTED"];
//     if (!editableStatuses.includes(upload.status)) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         `Cannot edit upload in status: ${upload.status}. Editable statuses: ${editableStatuses.join(", ")}`,
//       );
//     }

//     const currentMeta = (upload.metadata as Record<string, unknown>) ?? {};

//     const [updated] = await db
//       .update(uploads)
//       .set({
//         ...(title && { title }),
//         ...(description !== undefined && { description }),
//         ...(genreId !== undefined && { genreId }),
//         ...(languageId !== undefined && { languageId }),
//         ...(defaultLanguage !== undefined && { defaultLanguage }),
//         ...(metadata && { metadata: { ...currentMeta, ...metadata } }),
//         updatedAt: new Date(),
//       })
//       .where(eq(uploads.id, uploadId as string))
//       .returning();

//     return res
//       .status(HTTP_STATUS.OK)
//       .json(
//         new ApiResponse(HTTP_STATUS.OK, "Upload updated", { upload: updated }),
//       );
//   },
// );

// export const getReadyUploads = asyncHandler(
//   async (req: Request, res: Response) => {
//     const creatorId = (req as any).user?.id;
//     const { contentKind, page = "1", limit = "10" } = req.query;

//     const validKinds = [
//       "MOVIE",
//       "EPISODE",
//       "SHORT",
//       "STANDUP",
//       "PODCAST_EP",
//       "MUSIC_TRACK",
//     ] as const;
//     type ContentKind = (typeof validKinds)[number];

//     const pageNumber = Math.max(parseInt(page as string, 10), 1);
//     const limitNumber = Math.min(
//       Math.max(parseInt(limit as string, 10), 1),
//       50,
//     );
//     const offset = (pageNumber - 1) * limitNumber;

//     const filters = [
//       eq(uploads.deletedFlg, false),
//       eq(uploads.creatorId, creatorId),
//       eq(uploads.status, "READY"),
//     ];

//     if (contentKind) {
//       if (!validKinds.includes(contentKind as ContentKind)) {
//         throw new ApiError(400, "Invalid contentKind");
//       }
//       filters.push(eq(uploads.contentKind, contentKind as ContentKind));
//     }

//     const totalResult = await db
//       .select({ count: sql<number>`count(*)` })
//       .from(uploads)
//       .where(and(...filters));

//     const totalCount = totalResult[0]?.count ?? 0;

//     const uploadRows = await db
//       .select({
//         id: uploads.id,
//         title: uploads.title,
//         description: uploads.description,
//         contentKind: uploads.contentKind,
//         createdAt: uploads.createdAt,
//         metadata: uploads.metadata,
//         showId: uploads.showId,
//         seasonNumber: uploads.seasonNumber,
//         episodeNumber: uploads.episodeNumber,
//       })
//       .from(uploads)
//       .where(and(...filters))
//       .orderBy(desc(uploads.createdAt))
//       .limit(limitNumber)
//       .offset(offset);

//     if (!uploadRows.length) {
//       return res.status(200).json(
//         new ApiResponse(200, "Ready uploads fetched", {
//           uploads: [],
//           pagination: {
//             total: totalCount,
//             page: pageNumber,
//             limit: limitNumber,
//             totalPages: Math.ceil(totalCount / limitNumber),
//           },
//         }),
//       );
//     }

//     const uploadIds = uploadRows.map((u) => u.id);

//     const allAssets = await db
//       .select({
//         id: uploadAssets.id,
//         uploadId: uploadAssets.uploadId,
//         type: uploadAssets.assetType,
//         role: uploadAssets.assetRole,
//         url: uploadAssets.masterPlaylistUrl,
//       })
//       .from(uploadAssets)
//       .where(
//         and(
//           inArray(uploadAssets.uploadId, uploadIds),
//           eq(uploadAssets.deletedFlg, false),
//           eq(uploadAssets.isLatest, true),
//         ),
//       );

//     const assetsMap = allAssets.reduce<Record<string, typeof allAssets>>(
//       (acc, asset) => {
//         (acc[asset.uploadId] ??= []).push(asset);
//         return acc;
//       },
//       {},
//     );

//     const result = uploadRows.map((u) => {
//       const meta = (u.metadata || {}) as UploadMeta;
//       return {
//         id: u.id,
//         title: u.title,
//         description: u.description,
//         type: u.contentKind,
//         createdAt: u.createdAt,
//         meta: {
//           duration: meta.duration,
//           rating: meta.rating,
//           releaseYear: meta.releaseYear,
//           director: meta.director,
//           ageRating: meta.ageRating,
//         },
//         assets: (assetsMap[u.id] ?? []).map<AssetDTO>((a) => ({
//           id: a.id,
//           type: a.type,
//           role: a.role,
//           url: a.url,
//         })),
//         ...(u.contentKind === "EPISODE" && {
//           showId: u.showId,
//           seasonNumber: u.seasonNumber,
//           episodeNumber: u.episodeNumber,
//         }),
//       };
//     });

//     return res.status(200).json(
//       new ApiResponse(200, "Ready uploads fetched", {
//         uploads: result,
//         pagination: {
//           total: totalCount,
//           page: pageNumber,
//           limit: limitNumber,
//           totalPages: Math.ceil(totalCount / limitNumber),
//         },
//       }),
//     );
//   },
// );

// // ─── Admin Actions ──────────────────────────────────────────────────────────
// export const approveUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     if (upload.status !== "IN_REVIEW") {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Only uploads in review can be approved",
//       );
//     }

//     await db
//       .update(uploads)
//       .set({
//         status: "APPROVED" as any,
//         errorMessage: null,
//         updatedAt: new Date(),
//       })
//       .where(eq(uploads.id, uploadId as string));

//     return res
//       .status(HTTP_STATUS.OK)
//       .json(
//         new ApiResponse(HTTP_STATUS.OK, "Upload approved", {
//           uploadId,
//           status: "APPROVED",
//         }),
//       );
//   },
// );

// export const publishUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     if (upload.status !== "APPROVED") {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Only approved uploads can be published",
//       );
//     }

//     const now = new Date();

//     await db.transaction(async (tx) => {
//       await tx
//         .update(uploads)
//         .set({ status: "PUBLISHED" as any, errorMessage: null, updatedAt: now })
//         .where(eq(uploads.id, uploadId as string));

//       await tx
//         .update(videos)
//         .set({ status: "PUBLISHED", publishedAt: now, updatedAt: now })
//         .where(eq(videos.uploadId, uploadId as string));
//     });

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Upload published", {
//         uploadId,
//         status: "PUBLISHED",
//         publishedAt: now.toISOString(),
//       }),
//     );
//   },
// );

// export const rejectUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;
//     const reason =
//       typeof req.body?.reason === "string" && req.body.reason.trim()
//         ? req.body.reason.trim()
//         : "Rejected by admin";

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     if (upload.status !== "IN_REVIEW") {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Only uploads in review can be rejected",
//       );
//     }

//     await db.transaction(async (tx) => {
//       await tx
//         .update(uploads)
//         .set({
//           status: "REJECTED",
//           errorMessage: reason,
//           updatedAt: new Date(),
//         })
//         .where(eq(uploads.id, uploadId as string));

//       await tx
//         .update(videos)
//         .set({ status: "DRAFT", publishedAt: null, updatedAt: new Date() })
//         .where(eq(videos.uploadId, uploadId as string));
//     });

//     return res
//       .status(HTTP_STATUS.OK)
//       .json(
//         new ApiResponse(HTTP_STATUS.OK, "Upload rejected", {
//           uploadId,
//           status: "REJECTED",
//           reason,
//         }),
//       );
//   },
// );

// // ─── Scheduling Controllers ─────────────────────────────────────────────────
// export const schedulePublish = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;
//     const { publishAt } = req.body;

//     if (!publishAt) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "publishAt (ISO date string) is required",
//       );
//     }

//     const publishDate = new Date(publishAt);
//     if (isNaN(publishDate.getTime())) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "publishAt must be a valid ISO date string",
//       );
//     }

//     const delayMs = publishDate.getTime() - Date.now();
//     if (delayMs <= 0) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "publishAt must be a future date/time. Use instant publish for immediate publishing.",
//       );
//     }

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     if (upload.status !== "APPROVED") {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "Only approved uploads can be scheduled",
//       );
//     }

//     const existingJobId = `scheduled-publish:${uploadId}`;
//     const existingJob = await publishQueue.getJob(existingJobId);
//     if (existingJob) {
//       await existingJob.remove();
//       console.log(
//         `[schedulePublish] Removed existing scheduled job: ${existingJobId}`,
//       );
//     }

//     const job = await publishQueue.add(
//       "publish-upload",
//       { uploadId, scheduledAt: publishDate.toISOString() },
//       {
//         jobId: existingJobId,
//         delay: delayMs,
//         attempts: 3,
//         backoff: { type: "exponential", delay: 1500 },
//         removeOnComplete: true,
//         removeOnFail: 100,
//       },
//     );

//     const currentMeta = (upload.metadata as Record<string, unknown>) ?? {};
//     await db
//       .update(uploads)
//       .set({
//         metadata: {
//           ...currentMeta,
//           scheduledPublishAt: publishDate.toISOString(),
//           scheduledJobId: job.id,
//         },
//         updatedAt: new Date(),
//       })
//       .where(eq(uploads.id, uploadId as string));

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(HTTP_STATUS.OK, "Publish scheduled", {
//         uploadId,
//         scheduledPublishAt: publishDate.toISOString(),
//         jobId: job.id,
//         delayMs,
//         delayMinutes: (delayMs / 1000 / 60).toFixed(1),
//       }),
//     );
//   },
// );

// export const cancelScheduledPublish = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, uploadId as string),
//         eq(uploads.deletedFlg, false),
//       ),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     const jobId = `scheduled-publish:${uploadId}`;
//     const job = await publishQueue.getJob(jobId);

//     if (!job) {
//       throw new ApiError(
//         HTTP_STATUS.NOT_FOUND,
//         "No scheduled publish job found for this upload",
//       );
//     }

//     await job.remove();

//     const currentMeta = (upload.metadata as Record<string, unknown>) ?? {};
//     delete currentMeta.scheduledPublishAt;
//     delete currentMeta.scheduledJobId;

//     await db
//       .update(uploads)
//       .set({ metadata: currentMeta, updatedAt: new Date() })
//       .where(eq(uploads.id, uploadId as string));

//     return res
//       .status(HTTP_STATUS.OK)
//       .json(
//         new ApiResponse(HTTP_STATUS.OK, "Scheduled publish cancelled", {
//           uploadId,
//         }),
//       );
//   },
// );

// // reinitializeUpload
// export const reinitializeUpload = asyncHandler(
//   async (req: Request, res: Response) => {
//     const uploadId = req.params.id;

//     if (!uploadId || Array.isArray(uploadId)) {
//       throw new ApiError(HTTP_STATUS.BAD_REQUEST, "Invalid upload id");
//     }
//     const creatorId = (req as any).user?.id;

//     if (!creatorId)
//       throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Unauthorized");

//     // ── Fetch upload ──────────────────────────────────────────────────────
//     const upload = await db.query.uploads.findFirst({
//       where: and(eq(uploads.id, uploadId), sql`${uploads.deletedFlg} = false`),
//     });
//     if (!upload) throw new ApiError(HTTP_STATUS.NOT_FOUND, "Upload not found");

//     if (upload.creatorId !== creatorId) {
//       throw new ApiError(HTTP_STATUS.FORBIDDEN, "Access denied");
//     }

//     const requestedRoles: string[] = req.body?.assetRoles ?? [];

//     // ── Fetch current latest assets ───────────────────────────────────────
//     // const currentAssets = await db.query.uploadAssets.findMany({
//     //   where: and(
//     //     eq(uploadAssets.uploadId, uploadId),
//     //     sql`${uploadAssets.isLatest} = true`,
//     //     sql`${uploadAssets.deletedFlg} = false`,
//     //   ),
//     // });

//     const allVersionAssets = await db.query.uploadAssets.findMany({
//   where: and(
//     eq(uploadAssets.uploadId, uploadId),
//     sql`${uploadAssets.deletedFlg} = false`,
//   ),
// });

// const latestVersion = allVersionAssets.reduce(  // ← maxVersion → latestVersion
//   (max, a) => Math.max(max, a.version ?? 1),
//   0,
// );

// const currentAssets = allVersionAssets.filter(
//   (a) => (a.version ?? 1) === latestVersion,  // ← maxVersion → latestVersion
// );

//     // const mediaAssets = currentAssets.filter(
//     //   (a) => a.assetType === "VIDEO" || a.assetType === "AUDIO",
//     // );

//     const mediaAssets = currentAssets.filter(
//   (a) => a.assetType === "VIDEO" || a.assetType === "AUDIO" || a.assetType === "IMAGE",
// );

//     const assetsToReinit =
//       requestedRoles.length > 0
//         ? mediaAssets.filter((a) => requestedRoles.includes(a.assetRole))
//         : mediaAssets;

//     if (assetsToReinit.length === 0) {
//       throw new ApiError(
//         HTTP_STATUS.BAD_REQUEST,
//         "No media assets found to reinitialize",
//       );
//     }

//     // ── Calculate next version ────────────────────────────────────────────
//     const allAssets = await db.query.uploadAssets.findMany({
//       where: eq(uploadAssets.uploadId, uploadId),
//     });

//     const maxVersion = allAssets.reduce(
//       (max, a) => Math.max(max, a.version ?? 1),
//       0,
//     );
//     const newVersion = maxVersion + 1;

//     // ── Build storage context with new version ────────────────────────────
//     const kind = (upload.contentKind ?? "MOVIE") as ContentKind;
//     const ctx = await resolveStorageContext(
//       creatorId,
//       upload.id,
//       upload.title,
//       upload.type ?? null,
//       upload.genreId ?? null,
//       upload.showId ?? null,
//       upload.seasonNumber ?? null,
//       upload.episodeNumber ?? null,
//       newVersion,
//     );

//     // ── Mark old assets as not latest ─────────────────────────────────────
//     const assetIds = assetsToReinit.map((a) => a.id);

//     await db
//       .update(uploadAssets)
//       .set({ isLatest: false, updatedAt: new Date() })
//       .where(
//         and(
//           eq(uploadAssets.uploadId, uploadId),
//           inArray(uploadAssets.id, assetIds),
//         ),
//       );

//     // ── Create new S3 sessions ────────────────────────────────────────────
//     const sessionExpiresAt = new Date(
//       Date.now() + UPLOAD_SESSION_EXPIRY_HOURS * 60 * 60 * 1000,
//     );

//     const newAssetValues: any[] = [];
//     const newSessionValues: any[] = [];
//     const uploadSlots: Record<
//       string,
//       { s3UploadId: string | undefined; key: string }
//     > = {};

//     // for (const asset of assetsToReinit) {
//     //   const assetRole = asset.assetRole as "MAIN" | "TRAILER";
//     //   let s3UploadId: string | undefined;
//     //   let key: string;

//     //   if (asset.assetType === "AUDIO") {
//     //     const result = await initiateAudioMultipart(ctx);
//     //     s3UploadId = result.s3UploadId;
//     //     key = result.key;
//     //   } else {
//     //     const result = await initiateVideoMultipart(ctx, assetRole);
//     //     s3UploadId = result.s3UploadId;
//     //     key = result.key;
//     //   }

//     //   newAssetValues.push({
//     //     uploadId,
//     //     assetType: asset.assetType,
//     //     assetRole: asset.assetRole,
//     //     fileKey: key,
//     //     status: "PENDING_UPLOAD",
//     //     version: newVersion,
//     //     isLatest: true,
//     //   });

//     //   newSessionValues.push({
//     //     uploadId,
//     //     userId: creatorId,
//     //     fileKey: key,
//     //     expiresAt: sessionExpiresAt,
//     //   });

//     //   uploadSlots[asset.assetRole.toLowerCase()] = { s3UploadId, key };
//     // }

//     for (const asset of assetsToReinit) {
//   const assetRole = asset.assetRole as "MAIN" | "TRAILER";
//   let s3UploadId: string | undefined;
//   let key: string;

//   if (asset.assetType === "AUDIO") {
//     const result = await initiateAudioMultipart(ctx);
//     s3UploadId = result.s3UploadId;
//     key = result.key;
//   } else if (asset.assetType === "IMAGE") {
//     // ← Thumbnail ke liye presigned URL
//     const result = await initiateThumbnailUpload(ctx);
//     s3UploadId = undefined;
//     key = result.key;
//     // Thumbnail slot mein presignedUrl bhi chahiye frontend ko
//     uploadSlots["thumbnail"] = {
//       s3UploadId: undefined,
//       key: result.key,
//       presignedUrl: result.presignedUrl,
//       fileUrl: result.fileUrl,
//     } as any;
//     continue; // loop mein aage badhao — neeche push mat karo
//   } else {
//     const result = await initiateVideoMultipart(ctx, assetRole);
//     s3UploadId = result.s3UploadId;
//     key = result.key;
//   }

//   newAssetValues.push({
//     uploadId,
//     assetType: asset.assetType,
//     assetRole: asset.assetRole,
//     fileKey: key,
//     status: "PENDING_UPLOAD",
//     version: newVersion,
//     isLatest: true,
//   });

//   newSessionValues.push({
//     uploadId,
//     userId: creatorId,
//     fileKey: key,
//     expiresAt: sessionExpiresAt,
//   });

//   uploadSlots[asset.assetRole.toLowerCase()] = { s3UploadId, key };
// }

//     await db.insert(uploadAssets).values(newAssetValues).returning();
//     await db.insert(uploadSessions).values(newSessionValues);

//     // ── Reset upload status ───────────────────────────────────────────────
//     await db
//       .update(uploads)
//       .set({ status: "INITIATED", updatedAt: new Date() })
//       .where(eq(uploads.id, uploadId));

//     console.log(
//       `[reinitializeUpload] uploadId: ${uploadId} | newVersion: ${newVersion} | assets: ${newAssetValues.length}`,
//     );

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(
//         HTTP_STATUS.OK,
//         `Upload reinitialized at v${newVersion}`,
//         {
//           uploadId,
//           version: newVersion,
//           contentKind: kind,
//           upload: uploadSlots,
//           chunkSize: CHUNK_SIZE_BYTES,
//           parallelChunks: PARALLEL_CHUNKS,
//           sessionExpiresAt: sessionExpiresAt.toISOString(),
//         },
//       ),
//     );
//   },
// );

// export const updateUpload = asyncHandler(
//   async (req: Request, res: Response) => {

//     const id = req.params.id as string;
//     const creatorId = (req as any).user?.id;

//     if (!creatorId) {
//       throw new ApiError(
//         HTTP_STATUS.UNAUTHORIZED,
//         "Unauthorized",
//       );
//     }

//     const upload = await db.query.uploads.findFirst({
//       where: and(
//         eq(uploads.id, id),
//         sql`${uploads.deletedFlg} = false`,
//       ),
//     });

//     if (!upload) {
//       throw new ApiError(
//         HTTP_STATUS.NOT_FOUND,
//         "Upload not found",
//       );
//     }

//     if (upload.creatorId !== creatorId) {
//       throw new ApiError(
//         HTTP_STATUS.FORBIDDEN,
//         "Access denied",
//       );
//     }

//     const {
//       title,
//       description,
//       type,
//       genreId,
//       languageId,
//       defaultLanguage,
//       metadata,
//     } = req.body;

//     const [updated] = await db
//       .update(uploads)
//       .set({
//         ...(title && { title }),

//         ...(description !== undefined && {
//           description,
//         }),

//         ...(type && { type }),

//         ...(genreId !== undefined && {
//           genreId,
//         }),

//         ...(languageId !== undefined && {
//           languageId,
//         }),

//         ...(defaultLanguage !== undefined && {
//           defaultLanguage,
//         }),

//         ...(metadata && {
//           metadata,
//         }),

//         updatedAt: new Date(),
//       })
//       .where(
//         eq(uploads.id, id),
//       )
//       .returning();

//     return res.status(HTTP_STATUS.OK).json(
//       new ApiResponse(
//         HTTP_STATUS.OK,
//         "Upload updated",
//         {
//           upload: updated,
//         },
//       ),
//     );
//   },
// )
