import { S3_CREDENTIAL } from "../constants/constant.js";
import { BUNNY } from "../config/bunny.js";

// ─── URL Builders ─────────────────────────────────────────────────────────────

export const buildS3FileUrl = (key: string) =>
  `${S3_CREDENTIAL.S3_ENDPOINT}/${S3_CREDENTIAL.S3_BUCKET}/${key}`;

export const buildCdnFileUrl = (key: string) =>
  `https://${BUNNY.VIDEO_CDN_URL}/${key}`;

export const extractKeyFromUrl = (url: string | null | undefined) => {
  if (!url) return null;
  const bunnyBase = `https://${BUNNY.VIDEO_CDN_URL}/`;
  if (url.startsWith(bunnyBase)) return url.slice(bunnyBase.length);
  const hetznerBase = `${S3_CREDENTIAL.S3_ENDPOINT}/${S3_CREDENTIAL.S3_BUCKET}/`;
  if (url.startsWith(hetznerBase)) return url.slice(hetznerBase.length);
  return url;
};

// ─── Slug Helper ──────────────────────────────────────────────────────────────

export const toSlug = (value: string) =>
  value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");



// ─── Context Interface ────────────────────────────────────────────────────────

export interface StoragePathContext {
  creatorEmail: string;          // e.g. john@gmail.com → folder: john
  creatorId: string;             // UUID — DB reference only, path mein nahi
  contentType: string;           // movies | music | short | standup | webseries | podcastep
  genreName: string;             // action | drama | horror | comedy | thriller | pop | tech ...
  contentTitle: string;          // e.g. "Rowdy Rathor" → folder: rowdy-rathor
  uploadId: string;              // UUID — DB reference only, path mein nahi
  version?: number;              // v1, v2, v3 … (default: 1)
  seasonNumber?: number | null;  // webseries ke liye
  episodeNumber?: number | null; // webseries ke liye
}

// ─── Internal Helpers ─────────────────────────────────────────────────────────

const versionSegment = (version: number) => `v${version}`;

const buildBaseSegments = (ctx: StoragePathContext) => ({
  creator     : toSlug(ctx.creatorEmail.split("@")[0]), // john@gmail.com → john
  contentType : toSlug(ctx.contentType),                // Movies → movies
  genre       : toSlug(ctx.genreName),                  // Action → action
  title       : toSlug(ctx.contentTitle),               // Rowdy Rathor → rowdy-rathor
  v           : versionSegment(ctx.version ?? 1),       // 1 → v1
});



export const buildOriginalVideoKey = (
  ctx: StoragePathContext,
  assetRole: "MAIN" | "TRAILER" | "PROMO",
): string => {
  const { creator, contentType, genre, title, v } = buildBaseSegments(ctx);
  return `${creator}/${contentType}/${genre}/${title}/Original/${v}/${assetRole}/original.mp4`;
};



export const buildOriginalAudioKey = (ctx: StoragePathContext): string => {
  const { creator, contentType, genre, title, v } = buildBaseSegments(ctx);
  return `${creator}/${contentType}/${genre}/${title}/Original/${v}/AUDIO/original.mp3`;
};



export const buildOriginalThumbnailKey = (ctx: StoragePathContext): string => {
  const { creator, contentType, genre, title, v } = buildBaseSegments(ctx);
  return `${creator}/${contentType}/${genre}/${title}/Original/${v}/THUMBNAIL/thumbnail.jpg`;
};



export const buildProcessingPrefix = (
  ctx: StoragePathContext,
  assetRole: "MAIN" | "TRAILER" | "PROMO",
): string => {
  const { creator, contentType, genre, title, v } = buildBaseSegments(ctx);
  return `${creator}/${contentType}/${genre}/${title}/Processing/${v}/${assetRole}`;
};


export const nextVersion = (
  currentMaxVersion: number | null | undefined,
): number => (currentMaxVersion ?? 0) + 1;


export const extractVersionFromKey = (key: string): number | null => {
  const match = key.match(/\/v(\d+)\//);
  return match ? parseInt(match[1], 10) : null;
};



const buildLegacySegments = (ctx: StoragePathContext) => ({
  creator  : toSlug(ctx.creatorEmail.split("@")[0]),
  category : toSlug(ctx.contentType),
  genre    : toSlug(ctx.genreName),
  title    : toSlug(ctx.contentTitle),
  uploadId : ctx.uploadId,
});

const buildSeriesSegment = (ctx: StoragePathContext): string | null => {
  if (!ctx.seasonNumber) return null;
  const season = `s${ctx.seasonNumber}`;
  return ctx.episodeNumber ? `${season}/e${ctx.episodeNumber}` : season;
};

const isSeriesLegacy = (ctx: StoragePathContext) =>
  ctx.contentType.toUpperCase() === "SERIES" ||
  ctx.contentType.toUpperCase() === "EPISODE";

/** @deprecated — naye uploads ke liye buildOriginalVideoKey use karo */
export const buildLegacyOriginalVideoKey = (
  ctx: StoragePathContext,
  assetRole: "MAIN" | "TRAILER" | "PROMO",
): string => {
  const s  = buildLegacySegments(ctx);
  const ts = Date.now();
  if (isSeriesLegacy(ctx)) {
    const seg = buildSeriesSegment(ctx);
    if (!seg) throw new Error("seasonNumber is required for series video upload");
    return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${seg}/${assetRole}/original-${ts}.mp4`;
  }
  return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${s.uploadId}/${assetRole}/original-${ts}.mp4`;
};

/** @deprecated — naye uploads ke liye buildOriginalAudioKey use karo */
export const buildLegacyOriginalAudioKey = (ctx: StoragePathContext): string => {
  const s  = buildLegacySegments(ctx);
  const ts = Date.now();
  if (isSeriesLegacy(ctx)) {
    const seg = buildSeriesSegment(ctx);
    if (!seg) throw new Error("seasonNumber is required for series audio upload");
    return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${seg}/AUDIO/original-${ts}.mp3`;
  }
  return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${s.uploadId}/AUDIO/original-${ts}.mp3`;
};

/** @deprecated — naye uploads ke liye buildOriginalThumbnailKey use karo */
export const buildLegacyOriginalThumbnailKey = (
  ctx: StoragePathContext,
): string => {
  const s  = buildLegacySegments(ctx);
  const ts = Date.now();
  if (isSeriesLegacy(ctx)) {
    const seg = buildSeriesSegment(ctx);
    if (!seg) throw new Error("seasonNumber is required for series thumbnail upload");
    return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${seg}/THUMBNAIL/thumbnail-${ts}.jpg`;
  }
  return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${s.uploadId}/THUMBNAIL/thumbnail-${ts}.jpg`;
};

/** @deprecated */
export const buildProcessingAssetPrefix = (
  sourceKey: string,
  assetRole: string,
): string => {
  const normalizedKey  = sourceKey.replace(/\\/g, "/");
  const withProcessing = normalizedKey.replace("/Original/", "/Processing/");
  const parts          = withProcessing.split("/");
  parts.splice(-2, 2);
  return `${parts.join("/")}/${assetRole}`;
};

// import { S3_CREDENTIAL } from "../constants/constant.js";
// import { BUNNY } from "../config/bunny.js";

// export const buildS3FileUrl = (key: string) =>
//   `${S3_CREDENTIAL.S3_ENDPOINT}/${S3_CREDENTIAL.S3_BUCKET}/${key}`;

// export const buildCdnFileUrl = (key: string) =>
//   `https://${BUNNY.VIDEO_CDN_URL}/${key}`;

// export const extractKeyFromUrl = (url: string | null | undefined) => {
//   if (!url) return null;
//   const bunnyBase = `https://${BUNNY.VIDEO_CDN_URL}/`;
//   if (url.startsWith(bunnyBase)) return url.slice(bunnyBase.length);
//   const hetznerBase = `${S3_CREDENTIAL.S3_ENDPOINT}/${S3_CREDENTIAL.S3_BUCKET}/`;
//   if (url.startsWith(hetznerBase)) return url.slice(hetznerBase.length);
//   return url;
// };

// export const toSlug = (value: string) =>
//   value
//     .toLowerCase()
//     .trim()
//     .replace(/[^a-z0-9\s-]/g, "")
//     .replace(/\s+/g, "-")
//     .replace(/-+/g, "-");

// // ─── Content type → folder name mapping ─────────────────────────────────────
// //
// // Structure:
// //   {category}/{genre}/{title}/Original/v{n}/MAIN/original.mp4
// //   {category}/{genre}/{title}/Original/v{n}/TRAILER/original.mp4
// //   {category}/{genre}/{title}/Original/v{n}/THUMBNAIL/thumbnail.jpg
// //   {category}/{genre}/{title}/Processing/v{n}/MAIN/   ← HLS output
// //   {category}/{genre}/{title}/Processing/v{n}/TRAILER/

// export interface StoragePathContext {
//   creatorId: string;           // UUID — kept for reference / DB lookups
//   creatorEmail: string;        // kept for backward compat (legacy paths)
//   category: string;            // contentKind / type  e.g. MOVIE, SHORT
//   genreName: string;           // e.g. Drama, Comedy
//   movieTitle: string;          // e.g. Housefull5
//   uploadId: string;            // UUID — kept for reference / DB lookups
//   version?: number;            // v1, v2, v3 … (default: 1)
//   showId?: string | null;
//   seasonNumber?: number | null;
//   episodeNumber?: number | null;
// }

// // ─── Internal helpers ────────────────────────────────────────────────────────

// const versionSegment = (version: number) => `v${version}`;

// const buildBaseSegments = (ctx: StoragePathContext) => ({
//   category : toSlug(ctx.category),    // e.g. movie
//   genre    : toSlug(ctx.genreName),   // e.g. drams
//   title    : toSlug(ctx.movieTitle),  // e.g. housefull5
//   v        : versionSegment(ctx.version ?? 1),
// });

// // ─── NEW: Versioned path helpers ─────────────────────────────────────────────

// /**
//  * Main / Trailer / Promo video original key
//  *
//  * movie/drams/housefull5/Original/v1/MAIN/original.mp4
//  * movie/drams/housefull5/Original/v1/TRAILER/original.mp4
//  * movie/drams/housefull5/Original/v1/PROMO/original.mp4
//  */
// export const buildOriginalVideoKey = (
//   ctx: StoragePathContext,
//   assetRole: "MAIN" | "TRAILER" | "PROMO",
// ): string => {
//   const { category, genre, title, v } = buildBaseSegments(ctx);
//   return `${category}/${genre}/${title}/Original/${v}/${assetRole}/original.mp4`;
// };

// /**
//  * Audio original key
//  *
//  * movie/drams/housefull5/Original/v1/AUDIO/original.mp3
//  */
// export const buildOriginalAudioKey = (ctx: StoragePathContext): string => {
//   const { category, genre, title, v } = buildBaseSegments(ctx);
//   return `${category}/${genre}/${title}/Original/${v}/AUDIO/original.mp3`;
// };

// /**
//  * Thumbnail key
//  *
//  * movie/drams/housefull5/Original/v1/THUMBNAIL/thumbnail.jpg
//  */
// export const buildOriginalThumbnailKey = (ctx: StoragePathContext): string => {
//   const { category, genre, title, v } = buildBaseSegments(ctx);
//   return `${category}/${genre}/${title}/Original/${v}/THUMBNAIL/thumbnail.jpg`;
// };

// /**
//  * HLS processing output prefix — transcoder writes here
//  *
//  * movie/drams/housefull5/Processing/v1/MAIN
//  * movie/drams/housefull5/Processing/v1/TRAILER
//  * movie/drams/housefull5/Processing/v1/PROMO
//  */
// export const buildProcessingPrefix = (
//   ctx: StoragePathContext,
//   assetRole: "MAIN" | "TRAILER" | "PROMO",
// ): string => {
//   const { category, genre, title, v } = buildBaseSegments(ctx);
//   return `${category}/${genre}/${title}/Processing/${v}/${assetRole}`;
// };

// /**
//  * Get the next version number for a given upload + assetRole.
//  * Pass current max version from DB; this just increments it.
//  */
// export const nextVersion = (
//   currentMaxVersion: number | null | undefined,
// ): number => (currentMaxVersion ?? 0) + 1;

// /**
//  * Derive version number from an existing S3 key.
//  * e.g. "movie/drams/housefull5/Original/v3/MAIN/original.mp4" → 3
//  */
// export const extractVersionFromKey = (key: string): number | null => {
//   const match = key.match(/\/v(\d+)\//);
//   return match ? parseInt(match[1], 10) : null;
// };

// // ─── LEGACY helpers (kept for backward compat — old paths still in S3) ───────
// // These are NOT used for new uploads.
// // Only used if you need to READ old objects that were stored before this change.

// const buildLegacySegments = (ctx: StoragePathContext) => ({
//   creator  : toSlug(ctx.creatorEmail.split("@")[0]),
//   category : toSlug(ctx.category),
//   genre    : toSlug(ctx.genreName),
//   title    : toSlug(ctx.movieTitle),
//   uploadId : ctx.uploadId,
// });

// const buildSeriesSegment = (ctx: StoragePathContext): string | null => {
//   if (!ctx.seasonNumber) return null;
//   const season = `s${ctx.seasonNumber}`;
//   return ctx.episodeNumber ? `${season}/e${ctx.episodeNumber}` : season;
// };

// const isSeriesLegacy = (ctx: StoragePathContext) =>
//   ctx.category.toUpperCase() === "SERIES" ||
//   ctx.category.toUpperCase() === "EPISODE";

// /** @deprecated Use buildOriginalVideoKey (versioned) for new uploads */
// export const buildLegacyOriginalVideoKey = (
//   ctx: StoragePathContext,
//   assetRole: "MAIN" | "TRAILER" | "PROMO",
// ): string => {
//   const s  = buildLegacySegments(ctx);
//   const ts = Date.now();
//   if (isSeriesLegacy(ctx)) {
//     const seg = buildSeriesSegment(ctx);
//     if (!seg) throw new Error("seasonNumber is required for series video upload");
//     return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${seg}/${assetRole}/original-${ts}.mp4`;
//   }
//   return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${s.uploadId}/${assetRole}/original-${ts}.mp4`;
// };

// /** @deprecated Use buildOriginalAudioKey (versioned) for new uploads */
// export const buildLegacyOriginalAudioKey = (ctx: StoragePathContext): string => {
//   const s  = buildLegacySegments(ctx);
//   const ts = Date.now();
//   if (isSeriesLegacy(ctx)) {
//     const seg = buildSeriesSegment(ctx);
//     if (!seg) throw new Error("seasonNumber is required for series audio upload");
//     return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${seg}/AUDIO/original-${ts}.mp3`;
//   }
//   return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${s.uploadId}/AUDIO/original-${ts}.mp3`;
// };

// /** @deprecated Use buildOriginalThumbnailKey (versioned) for new uploads */
// export const buildLegacyOriginalThumbnailKey = (
//   ctx: StoragePathContext,
// ): string => {
//   const s  = buildLegacySegments(ctx);
//   const ts = Date.now();
//   if (isSeriesLegacy(ctx)) {
//     const seg = buildSeriesSegment(ctx);
//     if (!seg) throw new Error("seasonNumber is required for series thumbnail upload");
//     return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${seg}/THUMBNAIL/thumbnail-${ts}.jpg`;
//   }
//   return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${s.uploadId}/THUMBNAIL/thumbnail-${ts}.jpg`;
// };

// /** @deprecated */
// export const buildProcessingAssetPrefix = (
//   sourceKey: string,
//   assetRole: string,
// ): string => {
//   const normalizedKey  = sourceKey.replace(/\\/g, "/");
//   const withProcessing = normalizedKey.replace("/Original/", "/Processing/");
//   const parts          = withProcessing.split("/");
//   parts.splice(-2, 2);
//   return `${parts.join("/")}/${assetRole}`;
// };


// import { S3_CREDENTIAL } from "../constants/constant.js";
// import { BUNNY } from "../config/bunny.js";

// export const buildS3FileUrl = (key: string) =>
//   `${S3_CREDENTIAL.S3_ENDPOINT}/${S3_CREDENTIAL.S3_BUCKET}/${key}`;
// export const buildCdnFileUrl = (key: string) =>
//   `https://${BUNNY.VIDEO_CDN_URL}/${key}`;

// export const extractKeyFromUrl = (url: string | null | undefined) => {
//   if (!url) return null;
//   const bunnyBase = `https://${BUNNY.VIDEO_CDN_URL}/`;
//   if (url.startsWith(bunnyBase)) return url.slice(bunnyBase.length);
//   const hetznerBase = `${S3_CREDENTIAL.S3_ENDPOINT}/${S3_CREDENTIAL.S3_BUCKET}/`;
//   if (url.startsWith(hetznerBase)) return url.slice(hetznerBase.length);
//   return url;
// };

// export const toSlug = (value: string) =>
//   value
//     .toLowerCase()
//     .trim()
//     .replace(/[^a-z0-9\s-]/g, "")
//     .replace(/\s+/g, "-")
//     .replace(/-+/g, "-");

// export interface StoragePathContext {
//   creatorEmail: string;
//   category: string;
//   genreName: string;
//   movieTitle: string;
//   uploadId: string;
//   showId?: string | null;
//   seasonNumber?: number | null;
//   episodeNumber?: number | null;
// }

// const buildSegments = (ctx: StoragePathContext) => ({
//   creator: toSlug(ctx.creatorEmail.split("@")[0]),
//   category: toSlug(ctx.category),
//   genre: toSlug(ctx.genreName),
//   title: toSlug(ctx.movieTitle),
//   uploadId: ctx.uploadId,
// });

// const buildSeriesSegment = (ctx: StoragePathContext): string | null => {
//   if (!ctx.seasonNumber) return null;
//   const season = `s${ctx.seasonNumber}`;
//   if (ctx.episodeNumber) {
//     return `${season}/e${ctx.episodeNumber}`;
//   }
//   return season;
// };

// const isSeries = (ctx: StoragePathContext) =>
//   ctx.category.toUpperCase() === "SERIES" ||
//   ctx.category.toUpperCase() === "EPISODE"

// export const buildOriginalVideoKey = (
//   ctx: StoragePathContext,
//   assetRole: "MAIN" | "TRAILER" | "PROMO",
// ): string => {
//   const s = buildSegments(ctx);
//   const ts = Date.now();

//   if (isSeries(ctx)) {
//     const seriesSegment = buildSeriesSegment(ctx);
//     if (!seriesSegment) {
//       throw new Error("seasonNumber is required for series video upload");
//     }
//     return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${seriesSegment}/${assetRole}/original-${ts}.mp4`;
//   }

//   return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${s.uploadId}/${assetRole}/original-${ts}.mp4`;
// };

// export const buildOriginalAudioKey = (ctx: StoragePathContext): string => {
//   const s = buildSegments(ctx);
//   const ts = Date.now();

//   if (isSeries(ctx)) {
//     const seriesSegment = buildSeriesSegment(ctx);
//     if (!seriesSegment) {
//       throw new Error("seasonNumber is required for series audio upload");
//     }
//     return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${seriesSegment}/AUDIO/original-${ts}.mp3`;
//   }

//   return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${s.uploadId}/AUDIO/original-${ts}.mp3`;
// };

// export const buildOriginalThumbnailKey = (ctx: StoragePathContext): string => {
//   const s = buildSegments(ctx);
//   const ts = Date.now();

//   if (isSeries(ctx)) {
//     const seriesSegment = buildSeriesSegment(ctx);
//     if (!seriesSegment) {
//       throw new Error("seasonNumber is required for series thumbnail upload");
//     }
//     return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${seriesSegment}/THUMBNAIL/thumbnail-${ts}.jpg`;
//   }

//   return `${s.creator}/${s.category}/${s.genre}/Original/${s.title}/${s.uploadId}/THUMBNAIL/thumbnail-${ts}.jpg`;
// };

// export const buildProcessingPrefix = (
//   ctx: StoragePathContext,
//   assetRole: "MAIN" | "TRAILER" | "PROMO",
// ): string => {
//   const s = buildSegments(ctx);

//   if (isSeries(ctx)) {
//     const seriesSegment = buildSeriesSegment(ctx);
//     if (!seriesSegment) {
//       throw new Error("seasonNumber is required for series processing prefix");
//     }
//     return `${s.creator}/${s.category}/${s.genre}/Processing/${s.title}/${seriesSegment}/${assetRole}`;
//   }

//   return `${s.creator}/${s.category}/${s.genre}/Processing/${s.title}/${s.uploadId}/${assetRole}`;
// };

// export const buildProcessingAssetPrefix = (
//   sourceKey: string,
//   assetRole: string,
// ): string => {
//   const normalizedKey = sourceKey.replace(/\\/g, "/");
//   const withProcessing = normalizedKey.replace("/Original/", "/Processing/");
//   const parts = withProcessing.split("/");
//   parts.splice(-2, 2);
//   return `${parts.join("/")}/${assetRole}`;
// };
