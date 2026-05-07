// video-processing.worker.ts
import { Worker } from "bullmq";
import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import ffmpeg from "fluent-ffmpeg";
import fs from "fs";
import path from "path";
import os from "os";
import axios from "axios";
import { and, eq } from "drizzle-orm";
import { connection } from "../config/queue.js";
import { db } from "../config/db.js";
import { s3 } from "../config/s3.js";
import { S3_CREDENTIAL } from "../constants/constant.js";
import { buildCdnFileUrl } from "../utils/storagePath.js";
import {
  uploads,
  uploadAssets,
  processingJobs,
  videoVariants,
  videos,
  videoAssets,
} from "@digiiplex6112/db";

// ─── Thread Pool Configuration ────────────────────────────────────────────
const CPU_COUNT = os.cpus().length;
const MAX_PARALLEL_TRANSCODES = Math.max(2, Math.min(CPU_COUNT - 1, 6));
const MAX_PARALLEL_UPLOADS = 8; // Increased from 4 → 8 for faster S3 uploads
const MAX_PART_RETRIES = 5;     // Increased from 3 → 5
const RETRY_DELAY_MS = 1000;    // Reduced from 1500 → 1000

type ContentKind =
  | "MOVIE"
  | "EPISODE"
  | "SHORT"
  | "STANDUP"
  | "PODCAST_EP"
  | "MUSIC_TRACK";

const AUDIO_ONLY_KINDS: ContentKind[] = ["MUSIC_TRACK"];
const isAudioOnly = (kind: ContentKind) => AUDIO_ONLY_KINDS.includes(kind);

const videoRenditions = [
  {
    label: "480p",
    width: 854,
    height: 480,
    videoBitrate: "1400k",
    maxrate: "1498k",
    bufsize: "2100k",
    audioBitrate: "128k",
    bandwidth: 1528000,
  },
  {
    label: "720p",
    width: 1280,
    height: 720,
    videoBitrate: "2800k",
    maxrate: "2996k",
    bufsize: "4200k",
    audioBitrate: "128k",
    bandwidth: 2928000,
  },
  {
    label: "1080p",
    width: 1920,
    height: 1080,
    videoBitrate: "5000k",
    maxrate: "5350k",
    bufsize: "7500k",
    audioBitrate: "192k",
    bandwidth: 5192000,
  },
  {
    label: "2k",
    width: 2560,
    height: 1440,
    videoBitrate: "10000k",
    maxrate: "10700k",
    bufsize: "15000k",
    audioBitrate: "192k",
    bandwidth: 10192000,
  },
] as const;

const audioRenditions = [
  {
    label: "128k",
    bitrate: "128k",
    bandwidth: 128000,
    sampleRate: 44100,
    channels: 2,
  },
  {
    label: "320k",
    bitrate: "320k",
    bandwidth: 320000,
    sampleRate: 44100,
    channels: 2,
  },
] as const;

// ─── Concurrency Limiter ──────────────────────────────────────────────────
class ConcurrencyLimiter {
  private running = 0;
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

// ─── Retry Helper with exponential backoff + jitter ───────────────────────
const withRetry = async <T>(
  fn: () => Promise<T>,
  maxRetries = MAX_PART_RETRIES,
  label = "operation",
): Promise<T> => {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      attempt++;
      if (attempt >= maxRetries) throw err;
      // Exponential backoff with jitter
      const base = RETRY_DELAY_MS * Math.pow(2, attempt - 1);
      const jitter = base * 0.3 * Math.random();
      const delay = Math.min(Math.round(base + jitter), 30_000);
      console.warn(
        `[retry] ${label} failed (attempt ${attempt}/${maxRetries}), retrying in ${delay}ms:`,
        err instanceof Error ? err.message : String(err),
      );
      await new Promise((r) => setTimeout(r, delay));
    }
  }
};

// ─── Utility Functions ────────────────────────────────────────────────────
const ensureDir = (dirPath: string) =>
  fs.mkdirSync(dirPath, { recursive: true });

const clearDirectory = (dirPath: string) => {
  if (fs.existsSync(dirPath))
    fs.rmSync(dirPath, { recursive: true, force: true });
};

const collectFiles = (dirPath: string): string[] => {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) files.push(...collectFiles(fullPath));
    else files.push(fullPath);
  }
  return files;
};

const getContentType = (filePath: string): string => {
  if (filePath.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  if (filePath.endsWith(".ts")) return "video/MP2T";
  if (filePath.endsWith(".aac")) return "audio/aac";
  if (filePath.endsWith(".mp4")) return "video/mp4";
  return "application/octet-stream";
};

const deleteS3FolderByPrefix = async (prefix: string) => {
  let continuationToken: string | undefined;
  do {
    const listed = await s3.send(
      new ListObjectsV2Command({
        Bucket: S3_CREDENTIAL.S3_BUCKET,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }),
    );
    const keys =
      listed.Contents?.map((i) => i.Key).filter((k): k is string =>
        Boolean(k),
      ) ?? [];
    if (keys.length) {
      for (let i = 0; i < keys.length; i += 1000) {
        const batch = keys.slice(i, i + 1000);
        await s3.send(
          new DeleteObjectsCommand({
            Bucket: S3_CREDENTIAL.S3_BUCKET,
            Delete: { Objects: batch.map((k) => ({ Key: k })) },
          }),
        );
      }
    }
    continuationToken = listed.IsTruncated
      ? listed.NextContinuationToken
      : undefined;
  } while (continuationToken);
};

// ─── Transcoding Functions ────────────────────────────────────────────────
const transcodeVideoVariant = (
  inputPath: string,
  outputDir: string,
  rendition: (typeof videoRenditions)[number],
) =>
  new Promise<void>((resolve, reject) => {
    ensureDir(outputDir);
    const startTime = Date.now();
    console.log(`[transcode] Starting ${rendition.label}...`);

    ffmpeg(inputPath)
      .outputOptions([
        "-vf",
        `scale=w=${rendition.width}:h=${rendition.height}:force_original_aspect_ratio=decrease,pad=${rendition.width}:${rendition.height}:(ow-iw)/2:(oh-ih)/2`,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-profile:v",
        "main",
        "-crf",
        "20",
        "-sc_threshold",
        "0",
        "-g",
        "48",
        "-keyint_min",
        "48",
        "-c:a",
        "aac",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-b:v",
        rendition.videoBitrate,
        "-maxrate",
        rendition.maxrate,
        "-bufsize",
        rendition.bufsize,
        "-b:a",
        rendition.audioBitrate,
        "-hls_time",
        "6",
        "-hls_playlist_type",
        "vod",
        "-hls_segment_filename",
        path.join(outputDir, "segment_%03d.ts"),
      ])
      .output(path.join(outputDir, "index.m3u8"))
      .on("end", () => {
        const duration = ((Date.now() - startTime) / 1000).toFixed(1);
        console.log(`[transcode] ${rendition.label} complete in ${duration}s`);
        resolve();
      })
      .on("error", (err: Error) => reject(err))
      .run();
  });

const transcodeAudioVariant = (
  inputPath: string,
  outputDir: string,
  rendition: (typeof audioRenditions)[number],
) =>
  new Promise<void>((resolve, reject) => {
    ensureDir(outputDir);
    const startTime = Date.now();
    console.log(`[transcode] Starting audio ${rendition.label}...`);

    ffmpeg(inputPath)
      .outputOptions([
        "-vn",
        "-c:a",
        "aac",
        "-b:a",
        rendition.bitrate,
        "-ar",
        String(rendition.sampleRate),
        "-ac",
        String(rendition.channels),
        "-hls_time",
        "10",
        "-hls_playlist_type",
        "vod",
        "-hls_segment_filename",
        path.join(outputDir, "segment_%03d.aac"),
      ])
      .output(path.join(outputDir, "index.m3u8"))
      .on("end", () => {
        const duration = ((Date.now() - startTime) / 1000).toFixed(1);
        console.log(
          `[transcode] Audio ${rendition.label} complete in ${duration}s`,
        );
        resolve();
      })
      .on("error", (err: Error) => reject(err))
      .run();
  });

// ─── Parallel Upload with Concurrency Control ─────────────────────────────
const uploadFolderToS3 = async (
  tempDir: string,
  processingPrefix: string,
  onProgress: (uploaded: number, total: number) => Promise<void>,
): Promise<string> => {
  const allFiles = collectFiles(tempDir);
  const uploadableFiles = allFiles.filter(
    (f) =>
      f.endsWith(".ts") ||
      f.endsWith(".m3u8") ||
      f.endsWith(".aac") ||
      f.endsWith(".mp4"),
  );

  const totalFiles = uploadableFiles.length;
  let masterPlaylistUrl = "";
  let uploadedCount = 0;

  const uploadLimiter = new ConcurrencyLimiter(MAX_PARALLEL_UPLOADS);

  const uploadFile = async (file: string): Promise<void> => {
    await uploadLimiter.acquire();
    try {
      const fileBuffer = await fs.promises.readFile(file);
      const relativePath = path.relative(tempDir, file).replace(/\\/g, "/");
      const s3Key = `${processingPrefix}/${relativePath}`;

      await withRetry(
        () =>
          s3.send(
            new PutObjectCommand({
              Bucket: S3_CREDENTIAL.S3_BUCKET,
              Key: s3Key,
              Body: fileBuffer,
              ContentLength: fileBuffer.length,
              ContentType: getContentType(file),
              ACL: "public-read",
            }),
          ),
        MAX_PART_RETRIES,
        `Upload ${relativePath}`,
      );

      if (relativePath === "master.m3u8") {
        masterPlaylistUrl = buildCdnFileUrl(s3Key);
      }

      uploadedCount++;
      await onProgress(uploadedCount, totalFiles);
    } finally {
      uploadLimiter.release();
    }
  };

  await Promise.all(uploadableFiles.map(uploadFile));

  return masterPlaylistUrl;
};

// ─── Video Processing Pipeline ────────────────────────────────────────────
const processVideoJob = async (
  job: any,
  inputPath: string,
  tempDir: string,
  processingPrefix: string,
  processingJobId: string,
  updateProgress: (
    stage: string,
    percent: number,
    extra?: Record<string, unknown>,
  ) => Promise<void>,
) => {
  const totalRenditions = videoRenditions.length;
  const transcodeStart = 5;
  const transcodeEnd = 85;
  const perRendition = (transcodeEnd - transcodeStart) / totalRenditions;

  const transcodeLimiter = new ConcurrencyLimiter(MAX_PARALLEL_TRANSCODES);

  const transcodeTasks = videoRenditions.map(async (rendition, i) => {
    await transcodeLimiter.acquire();
    try {
      const startPercent = Math.round(transcodeStart + i * perRendition);

      await updateProgress("transcoding", startPercent, {
        currentRendition: rendition.label,
        renditionsDone: i,
        totalRenditions,
        activeTranscodes: transcodeLimiter.activeCount,
        pendingTranscodes: transcodeLimiter.pendingCount,
        message: `Transcoding ${rendition.label} (${transcodeLimiter.activeCount} active, ${transcodeLimiter.pendingCount} queued)...`,
      });

      await withRetry(
        () =>
          transcodeVideoVariant(
            inputPath,
            path.join(tempDir, rendition.label),
            rendition,
          ),
        MAX_PART_RETRIES,
        `Transcode ${rendition.label}`,
      );

      const endPercent = Math.round(transcodeStart + (i + 1) * perRendition);
      await updateProgress("transcoding", endPercent, {
        currentRendition: rendition.label,
        renditionsDone: i + 1,
        totalRenditions,
        activeTranscodes: transcodeLimiter.activeCount - 1,
        pendingTranscodes: transcodeLimiter.pendingCount,
        message: `${rendition.label} complete`,
      });
    } finally {
      transcodeLimiter.release();
    }
  });

  await Promise.all(transcodeTasks);
  console.log(
    `[transcode] All ${totalRenditions} renditions complete (parallel: ${MAX_PARALLEL_TRANSCODES})`,
  );

  const masterPlaylistContent = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    ...videoRenditions.flatMap((r) => [
      `#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},RESOLUTION=${r.width}x${r.height}`,
      `${r.label}/index.m3u8`,
    ]),
    "",
  ].join("\n");

  fs.writeFileSync(path.join(tempDir, "master.m3u8"), masterPlaylistContent);

  await updateProgress("uploading", 85, {
    message: `Uploading to S3 (${MAX_PARALLEL_UPLOADS} parallel)...`,
  });
  await deleteS3FolderByPrefix(processingPrefix);

  const masterPlaylistUrl = await uploadFolderToS3(
    tempDir,
    processingPrefix,
    async (uploaded, total) => {
      await updateProgress(
        "uploading",
        Math.round(85 + (uploaded / total) * 13),
        {
          uploadedFiles: uploaded,
          totalFiles: total,
          message: `Uploading (${uploaded}/${total})...`,
        },
      );
    },
  );

  return { masterPlaylistUrl, renditions: videoRenditions };
};

// ─── Audio Processing Pipeline ────────────────────────────────────────────
const processAudioJob = async (
  job: any,
  inputPath: string,
  tempDir: string,
  processingPrefix: string,
  processingJobId: string,
  updateProgress: (
    stage: string,
    percent: number,
    extra?: Record<string, unknown>,
  ) => Promise<void>,
) => {
  const totalRenditions = audioRenditions.length;
  const transcodeStart = 5;
  const transcodeEnd = 80;
  const perRendition = (transcodeEnd - transcodeStart) / totalRenditions;

  const transcodeLimiter = new ConcurrencyLimiter(MAX_PARALLEL_TRANSCODES);

  const transcodeTasks = audioRenditions.map(async (rendition, i) => {
    await transcodeLimiter.acquire();
    try {
      const startPercent = Math.round(transcodeStart + i * perRendition);

      await updateProgress("transcoding", startPercent, {
        currentRendition: rendition.label,
        renditionsDone: i,
        totalRenditions,
        message: `Transcoding audio ${rendition.label}...`,
      });

      await withRetry(
        () =>
          transcodeAudioVariant(
            inputPath,
            path.join(tempDir, rendition.label),
            rendition,
          ),
        MAX_PART_RETRIES,
        `Transcode audio ${rendition.label}`,
      );

      await updateProgress(
        "transcoding",
        Math.round(transcodeStart + (i + 1) * perRendition),
        {
          currentRendition: rendition.label,
          renditionsDone: i + 1,
          totalRenditions,
          message: `${rendition.label} complete`,
        },
      );
    } finally {
      transcodeLimiter.release();
    }
  });

  await Promise.all(transcodeTasks);

  const masterPlaylistContent = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    ...audioRenditions.flatMap((r) => [
      `#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},CODECS="mp4a.40.2"`,
      `${r.label}/index.m3u8`,
    ]),
    "",
  ].join("\n");

  fs.writeFileSync(path.join(tempDir, "master.m3u8"), masterPlaylistContent);

  await updateProgress("uploading", 80, {
    message: `Uploading to S3 (${MAX_PARALLEL_UPLOADS} parallel)...`,
  });
  await deleteS3FolderByPrefix(processingPrefix);

  const masterPlaylistUrl = await uploadFolderToS3(
    tempDir,
    processingPrefix,
    async (uploaded, total) => {
      await updateProgress(
        "uploading",
        Math.round(80 + (uploaded / total) * 18),
        {
          uploadedFiles: uploaded,
          totalFiles: total,
          message: `Uploading (${uploaded}/${total})...`,
        },
      );
    },
  );

  return { masterPlaylistUrl, renditions: audioRenditions };
};

// ─── Main Worker ──────────────────────────────────────────────────────────
const worker = new Worker(
  "video-processing",
  async (job) => {
    console.log(
      `[worker] Job started: ${job.id} | CPU cores: ${CPU_COUNT} | Parallel transcodes: ${MAX_PARALLEL_TRANSCODES} | Parallel uploads: ${MAX_PARALLEL_UPLOADS}`,
      job.data,
    );

    const {
      fileUrl,
      uploadId,
      uploadAssetId,
      sourceKey,
      assetRole,
      processingPrefix,
      contentKind,
      showId,
      seasonNumber,
      episodeNumber,
    } = job.data;

    const kind = (contentKind ?? "MOVIE") as ContentKind;
    const isMusic = isAudioOnly(kind);

    const tempDir = path.join("tmp", uploadId, assetRole);
    const inputExt = isMusic ? "mp3" : "mp4";
    const inputPath = path.join(tempDir, `input.${inputExt}`);

    clearDirectory(tempDir);
    ensureDir(tempDir);

    console.log(
      `[worker] Temp dir: ${tempDir} | contentKind: ${kind} | assetRole: ${assetRole}`,
    );

    const updateProgress = async (
      stage: string,
      percent: number,
      extra: Record<string, unknown> = {},
    ) => {
      const logExtra = JSON.stringify(extra);
      console.log(`[${kind}] ${stage} - ${percent}% ${logExtra}`);
      await job.updateProgress({ stage, percent, ...extra });
    };

    const [processingJob] = await db
      .insert(processingJobs)
      .values({
        uploadId,
        uploadAssetId,
        jobType: "TRANSCODE",
        status: "PROCESSING",
        videoInputKey: sourceKey,
        priority: assetRole === "MAIN" ? 1 : 5,
      })
      .returning();

    console.log(`[worker] Processing job created: ${processingJob.id}`);

    await db
      .update(uploadAssets)
      .set({ status: "PROCESSING", updatedAt: new Date() })
      .where(eq(uploadAssets.id, uploadAssetId));

    try {
      await updateProgress("downloading", 0, {
        message: "Downloading file...",
      });
      console.log(`[worker] Downloading: ${fileUrl}`);

      const response = await axios({
        url: fileUrl,
        method: "GET",
        responseType: "stream",
        timeout: 300000,
      });

      const writer = fs.createWriteStream(inputPath);
      response.data.pipe(writer);

      await new Promise<void>((resolve, reject) => {
        writer.on("finish", resolve);
        writer.on("error", reject);
        response.data.on("error", reject);
      });

      const fileSizeMB = (
        fs.statSync(inputPath).size /
        (1024 * 1024)
      ).toFixed(1);
      console.log(`[worker] Download complete (${fileSizeMB} MB)`);

      await updateProgress("downloading", 5, {
        message: `Download complete (${fileSizeMB} MB)`,
        fileSizeMB,
      });

      let masterPlaylistUrl = "";
      let usedRenditions: readonly any[] = [];

      if (isMusic) {
        const result = await processAudioJob(
          job,
          inputPath,
          tempDir,
          processingPrefix,
          processingJob.id,
          updateProgress,
        );
        masterPlaylistUrl = result.masterPlaylistUrl;
        usedRenditions = result.renditions;
      } else {
        const result = await processVideoJob(
          job,
          inputPath,
          tempDir,
          processingPrefix,
          processingJob.id,
          updateProgress,
        );
        masterPlaylistUrl = result.masterPlaylistUrl;
        usedRenditions = result.renditions;
      }

      await updateProgress("finalizing", 98, {
        message: "Updating database...",
      });

      if (!isMusic) {
        const baseUrl = masterPlaylistUrl.replace("master.m3u8", "");
        await db.insert(videoVariants).values(
          (usedRenditions as typeof videoRenditions).map((r) => ({
            processingJobId: processingJob.id,
            uploadId,
            uploadAssetId,
            resolution: r.label,
            bitrate: r.bandwidth,
            width: r.width,
            height: r.height,
            videoCodec: "h264",
            audioCodec: "aac",
            audioBitrate: parseInt(r.audioBitrate),
            audioChannels: 2,
            container: "m3u8",
            segmentDuration: 6,
            playlistUrl: `${baseUrl}${r.label}/index.m3u8`,
          })),
        );
        console.log(`[worker] ${usedRenditions.length} video variants saved`);
      }

      await db
        .update(processingJobs)
        .set({
          status: "COMPLETED",
          progress: 100,
          masterPlaylistUrl,
          outputFormat: isMusic ? "HLS_AUDIO" : "HLS",
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(processingJobs.id, processingJob.id));

      await db
        .update(uploadAssets)
        .set({
          status: "PENDING_APPROVAL",
          masterPlaylistUrl,
          updatedAt: new Date(),
        })
        .where(eq(uploadAssets.id, uploadAssetId));

      if (assetRole === "MAIN") {
        const uploadRecord = await db
          .select()
          .from(uploads)
          .where(eq(uploads.id, uploadId))
          .limit(1)
          .then((res) => res[0]);

        if (!uploadRecord) {
          throw new Error(`Upload record not found for uploadId: ${uploadId}`);
        }

        const thumbnailAsset = await db
          .select()
          .from(uploadAssets)
          .where(
            and(
              eq(uploadAssets.uploadId, uploadId),
              eq(uploadAssets.assetRole, "THUMBNAIL"),
            ),
          )
          .limit(1)
          .then((res) => res[0]);

        let video = await db
          .select()
          .from(videos)
          .where(eq(videos.uploadId, uploadId))
          .limit(1)
          .then((res) => res[0] ?? null);

        if (video) {
          const [updatedVideo] = await db
            .update(videos)
            .set({
              title: uploadRecord.title,
              description: uploadRecord.description ?? null,
              maturityRating: (uploadRecord.metadata as any)?.ageRating ?? null,
              genres: (uploadRecord.metadata as any)?.genres ?? [],
              tags: (uploadRecord.metadata as any)?.tags ?? [],
              cast: (uploadRecord.metadata as any)?.cast ?? [],
              updatedAt: new Date(),
            })
            .where(eq(videos.id, video.id))
            .returning();

          video = updatedVideo;
          console.log(`[worker] Video record updated: ${video.id}`);
        } else {
          [video] = await db
            .insert(videos)
            .values({
              uploadId,
              title: uploadRecord.title,
              description: uploadRecord.description ?? null,
              status: "DRAFT",
              maturityRating: (uploadRecord.metadata as any)?.ageRating ?? null,
              genres: (uploadRecord.metadata as any)?.genres ?? [],
              tags: (uploadRecord.metadata as any)?.tags ?? [],
              cast: (uploadRecord.metadata as any)?.cast ?? [],
            })
            .returning();

          console.log(`[worker] Video record created: ${video.id}`);
        }

        const existingMainAsset = await db
          .select()
          .from(videoAssets)
          .where(
            and(
              eq(videoAssets.videoId, video.id),
              eq(videoAssets.assetType, "MAIN"),
            ),
          )
          .limit(1)
          .then((res) => res[0] ?? null);

        if (existingMainAsset) {
          await db
            .update(videoAssets)
            .set({
              uploadAssetId,
              streamingProtocol: "HLS",
              masterPlaylistUrl,
              thumbnailUrl: thumbnailAsset?.masterPlaylistUrl ?? null,
              drmEnabled: false,
              availableQualities: isMusic
                ? (usedRenditions as typeof audioRenditions).map((r) => r.label)
                : (usedRenditions as typeof videoRenditions).map((r) => r.label),
              updatedAt: new Date(),
            })
            .where(eq(videoAssets.id, existingMainAsset.id));
        } else {
          await db.insert(videoAssets).values({
            videoId: video.id,
            uploadAssetId,
            assetType: "MAIN",
            streamingProtocol: "HLS",
            masterPlaylistUrl,
            thumbnailUrl: thumbnailAsset?.masterPlaylistUrl ?? null,
            drmEnabled: false,
            availableQualities: isMusic
              ? (usedRenditions as typeof audioRenditions).map((r) => r.label)
              : (usedRenditions as typeof videoRenditions).map((r) => r.label),
          });
        }

        console.log(`[worker] Main videoAsset created/updated`);
      } else if (assetRole === "TRAILER") {
        const existingVideo = await db
          .select()
          .from(videos)
          .where(eq(videos.uploadId, uploadId))
          .limit(1)
          .then((res) => res[0] ?? null);

        if (existingVideo) {
          const existingTrailerAsset = await db
            .select()
            .from(videoAssets)
            .where(
              and(
                eq(videoAssets.videoId, existingVideo.id),
                eq(videoAssets.assetType, "TRAILER"),
              ),
            )
            .limit(1)
            .then((res) => res[0] ?? null);

          if (existingTrailerAsset) {
            await db
              .update(videoAssets)
              .set({
                uploadAssetId,
                streamingProtocol: "HLS",
                masterPlaylistUrl,
                drmEnabled: false,
                availableQualities: (usedRenditions as typeof videoRenditions).map(
                  (r) => r.label,
                ),
                updatedAt: new Date(),
              })
              .where(eq(videoAssets.id, existingTrailerAsset.id));
          } else {
            await db.insert(videoAssets).values({
              videoId: existingVideo.id,
              uploadAssetId,
              assetType: "TRAILER",
              streamingProtocol: "HLS",
              masterPlaylistUrl,
              drmEnabled: false,
              availableQualities: (usedRenditions as typeof videoRenditions).map(
                (r) => r.label,
              ),
            });
          }

          console.log(`[worker] Trailer videoAsset created/updated`);
        }
      }

      await db
        .update(uploads)
        .set({ status: "READY", updatedAt: new Date() })
        .where(eq(uploads.id, uploadId));

      await updateProgress("completed", 100, {
        message: "Processing complete!",
        masterPlaylistUrl,
      });

      console.log(`[worker] Job completed: ${masterPlaylistUrl}`);

      return {
        success: true,
        masterPlaylistUrl,
        processingJobId: processingJob.id,
        contentKind: kind,
        assetRole,
      };
    } catch (error) {
      console.error(`[worker] Job failed:`, error);

      const errMsg = error instanceof Error ? error.message : String(error);

      await db
        .update(processingJobs)
        .set({
          status: "FAILED",
          errorMessage: errMsg,
          updatedAt: new Date(),
        })
        .where(eq(processingJobs.id, processingJob.id));

      await db
        .update(uploadAssets)
        .set({
          status: "REJECTED",
          reason: errMsg,
          updatedAt: new Date(),
        })
        .where(eq(uploadAssets.id, uploadAssetId));

      await db
        .update(uploads)
        .set({
          status: "REJECTED",
          errorMessage: errMsg,
          updatedAt: new Date(),
        })
        .where(eq(uploads.id, uploadId));

      throw error;
    } finally {
      console.log(`[worker] Cleaning temp folder: ${tempDir}`);
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch (cleanupErr) {
        console.error(
          `[worker] Failed to clean temp dir: ${tempDir}`,
          cleanupErr,
        );
      }
    }
  },
  {
    connection,
    concurrency: Math.max(2, Math.floor(CPU_COUNT / 2)),
    limiter: {
      max: 20,
      duration: 60000,
    },
  },
);

console.log(
  `[worker] Video Processing Worker Started`,
  `\n  CPU cores: ${CPU_COUNT}`,
  `\n  Parallel transcodes: ${MAX_PARALLEL_TRANSCODES}`,
  `\n  Parallel uploads: ${MAX_PARALLEL_UPLOADS}`,
  `\n  Worker concurrency: ${Math.max(2, Math.floor(CPU_COUNT / 2))}`,
);

export default worker;




// // video-processing.worker.ts
// import { Worker } from "bullmq";
// import {
//   DeleteObjectsCommand,
//   ListObjectsV2Command,
//   PutObjectCommand,
// } from "@aws-sdk/client-s3";
// import ffmpeg from "fluent-ffmpeg";
// import fs from "fs";
// import path from "path";
// import os from "os";
// import axios from "axios";
// import { and, eq } from "drizzle-orm";
// import { connection } from "../config/queue.js";
// import { db } from "../config/db.js";
// import { s3 } from "../config/s3.js";
// import { S3_CREDENTIAL } from "../constants/constant.js";
// import { buildCdnFileUrl } from "../utils/storagePath.js";
// import {
//   uploads,
//   uploadAssets,
//   processingJobs,
//   videoVariants,
//   videos,
//   videoAssets,
// } from "@digiiplex6112/db";

// // ─── Thread Pool Configuration ────────────────────────────────────────────
// const CPU_COUNT = os.cpus().length;
// const MAX_PARALLEL_TRANSCODES = Math.max(2, Math.min(CPU_COUNT - 1, 6)); // Leave 1 CPU free
// const MAX_PARALLEL_UPLOADS = 4; // Match frontend PARALLEL_CHUNKS
// const MAX_PART_RETRIES = 3;
// const RETRY_DELAY_MS = 1500;

// type ContentKind =
//   | "MOVIE"
//   | "EPISODE"
//   | "SHORT"
//   | "STANDUP"
//   | "PODCAST_EP"
//   | "MUSIC_TRACK";

// const AUDIO_ONLY_KINDS: ContentKind[] = ["MUSIC_TRACK"];
// const isAudioOnly = (kind: ContentKind) => AUDIO_ONLY_KINDS.includes(kind);

// const videoRenditions = [
//   {
//     label: "480p",
//     width: 854,
//     height: 480,
//     videoBitrate: "1400k",
//     maxrate: "1498k",
//     bufsize: "2100k",
//     audioBitrate: "128k",
//     bandwidth: 1528000,
//   },
//   {
//     label: "720p",
//     width: 1280,
//     height: 720,
//     videoBitrate: "2800k",
//     maxrate: "2996k",
//     bufsize: "4200k",
//     audioBitrate: "128k",
//     bandwidth: 2928000,
//   },
//   {
//     label: "1080p",
//     width: 1920,
//     height: 1080,
//     videoBitrate: "5000k",
//     maxrate: "5350k",
//     bufsize: "7500k",
//     audioBitrate: "192k",
//     bandwidth: 5192000,
//   },
//   {
//     label: "2k",
//     width: 2560,
//     height: 1440,
//     videoBitrate: "10000k",
//     maxrate: "10700k",
//     bufsize: "15000k",
//     audioBitrate: "192k",
//     bandwidth: 10192000,
//   },
// ] as const;

// const audioRenditions = [
//   {
//     label: "128k",
//     bitrate: "128k",
//     bandwidth: 128000,
//     sampleRate: 44100,
//     channels: 2,
//   },
//   {
//     label: "320k",
//     bitrate: "320k",
//     bandwidth: 320000,
//     sampleRate: 44100,
//     channels: 2,
//   },
// ] as const;

// // ─── Concurrency Limiter ──────────────────────────────────────────────────
// class ConcurrencyLimiter {
//   private running = 0;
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

// // ─── Retry Helper ─────────────────────────────────────────────────────────
// const withRetry = async <T>(
//   fn: () => Promise<T>,
//   maxRetries = MAX_PART_RETRIES,
//   label = "operation",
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
//         `[retry] ${label} failed (attempt ${attempt}), retrying in ${delay}ms:`,
//         err instanceof Error ? err.message : String(err),
//       );
//       await new Promise((r) => setTimeout(r, delay));
//     }
//   }
// };

// // ─── Utility Functions ────────────────────────────────────────────────────
// const ensureDir = (dirPath: string) =>
//   fs.mkdirSync(dirPath, { recursive: true });

// const clearDirectory = (dirPath: string) => {
//   if (fs.existsSync(dirPath))
//     fs.rmSync(dirPath, { recursive: true, force: true });
// };

// const collectFiles = (dirPath: string): string[] => {
//   const entries = fs.readdirSync(dirPath, { withFileTypes: true });
//   const files: string[] = [];
//   for (const entry of entries) {
//     const fullPath = path.join(dirPath, entry.name);
//     if (entry.isDirectory()) files.push(...collectFiles(fullPath));
//     else files.push(fullPath);
//   }
//   return files;
// };

// const getContentType = (filePath: string): string => {
//   if (filePath.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
//   if (filePath.endsWith(".ts")) return "video/MP2T";
//   if (filePath.endsWith(".aac")) return "audio/aac";
//   if (filePath.endsWith(".mp4")) return "video/mp4";
//   return "application/octet-stream";
// };

// const deleteS3FolderByPrefix = async (prefix: string) => {
//   let continuationToken: string | undefined;
//   do {
//     const listed = await s3.send(
//       new ListObjectsV2Command({
//         Bucket: S3_CREDENTIAL.S3_BUCKET,
//         Prefix: prefix,
//         ContinuationToken: continuationToken,
//       }),
//     );
//     const keys =
//       listed.Contents?.map((i) => i.Key).filter((k): k is string =>
//         Boolean(k),
//       ) ?? [];
//     if (keys.length) {
//       // Delete in batches of 1000 (S3 limit)
//       for (let i = 0; i < keys.length; i += 1000) {
//         const batch = keys.slice(i, i + 1000);
//         await s3.send(
//           new DeleteObjectsCommand({
//             Bucket: S3_CREDENTIAL.S3_BUCKET,
//             Delete: { Objects: batch.map((k) => ({ Key: k })) },
//           }),
//         );
//       }
//     }
//     continuationToken = listed.IsTruncated
//       ? listed.NextContinuationToken
//       : undefined;
//   } while (continuationToken);
// };

// // ─── Transcoding Functions ────────────────────────────────────────────────
// const transcodeVideoVariant = (
//   inputPath: string,
//   outputDir: string,
//   rendition: (typeof videoRenditions)[number],
// ) =>
//   new Promise<void>((resolve, reject) => {
//     ensureDir(outputDir);
//     const startTime = Date.now();
//     console.log(`[transcode] Starting ${rendition.label}...`);

//     ffmpeg(inputPath)
//       .outputOptions([
//         "-vf",
//         `scale=w=${rendition.width}:h=${rendition.height}:force_original_aspect_ratio=decrease,pad=${rendition.width}:${rendition.height}:(ow-iw)/2:(oh-ih)/2`,
//         "-c:v",
//         "libx264",
//         "-preset",
//         "veryfast",
//         "-profile:v",
//         "main",
//         "-crf",
//         "20",
//         "-sc_threshold",
//         "0",
//         "-g",
//         "48",
//         "-keyint_min",
//         "48",
//         "-c:a",
//         "aac",
//         "-ar",
//         "48000",
//         "-ac",
//         "2",
//         "-b:v",
//         rendition.videoBitrate,
//         "-maxrate",
//         rendition.maxrate,
//         "-bufsize",
//         rendition.bufsize,
//         "-b:a",
//         rendition.audioBitrate,
//         "-hls_time",
//         "6",
//         "-hls_playlist_type",
//         "vod",
//         "-hls_segment_filename",
//         path.join(outputDir, "segment_%03d.ts"),
//       ])
//       .output(path.join(outputDir, "index.m3u8"))
//       .on("end", () => {
//         const duration = ((Date.now() - startTime) / 1000).toFixed(1);
//         console.log(`[transcode] ${rendition.label} complete in ${duration}s`);
//         resolve();
//       })
//       .on("error", (err: Error) => reject(err))
//       .run();
//   });

// const transcodeAudioVariant = (
//   inputPath: string,
//   outputDir: string,
//   rendition: (typeof audioRenditions)[number],
// ) =>
//   new Promise<void>((resolve, reject) => {
//     ensureDir(outputDir);
//     const startTime = Date.now();
//     console.log(`[transcode] Starting audio ${rendition.label}...`);

//     ffmpeg(inputPath)
//       .outputOptions([
//         "-vn",
//         "-c:a",
//         "aac",
//         "-b:a",
//         rendition.bitrate,
//         "-ar",
//         String(rendition.sampleRate),
//         "-ac",
//         String(rendition.channels),
//         "-hls_time",
//         "10",
//         "-hls_playlist_type",
//         "vod",
//         "-hls_segment_filename",
//         path.join(outputDir, "segment_%03d.aac"),
//       ])
//       .output(path.join(outputDir, "index.m3u8"))
//       .on("end", () => {
//         const duration = ((Date.now() - startTime) / 1000).toFixed(1);
//         console.log(
//           `[transcode] Audio ${rendition.label} complete in ${duration}s`,
//         );
//         resolve();
//       })
//       .on("error", (err: Error) => reject(err))
//       .run();
//   });

// // ─── Parallel Upload with Concurrency Control ─────────────────────────────
// const uploadFolderToS3 = async (
//   tempDir: string,
//   processingPrefix: string,
//   onProgress: (uploaded: number, total: number) => Promise<void>,
// ): Promise<string> => {
//   const allFiles = collectFiles(tempDir);
//   const uploadableFiles = allFiles.filter(
//     (f) =>
//       f.endsWith(".ts") ||
//       f.endsWith(".m3u8") ||
//       f.endsWith(".aac") ||
//       f.endsWith(".mp4"),
//   );

//   const totalFiles = uploadableFiles.length;
//   let masterPlaylistUrl = "";
//   let uploadedCount = 0;

//   const uploadLimiter = new ConcurrencyLimiter(MAX_PARALLEL_UPLOADS);

//   const uploadFile = async (file: string): Promise<void> => {
//     await uploadLimiter.acquire();
//     try {
//       const fileBuffer = await fs.promises.readFile(file);
//       const relativePath = path.relative(tempDir, file).replace(/\\/g, "/");
//       const s3Key = `${processingPrefix}/${relativePath}`;

//       await withRetry(
//         () =>
//           s3.send(
//             new PutObjectCommand({
//               Bucket: S3_CREDENTIAL.S3_BUCKET,
//               Key: s3Key,
//               Body: fileBuffer,
//               ContentLength: fileBuffer.length,
//               ContentType: getContentType(file),
//               ACL: "public-read",
//             }),
//           ),
//         MAX_PART_RETRIES,
//         `Upload ${relativePath}`,
//       );

//       if (relativePath === "master.m3u8") {
//         masterPlaylistUrl = buildCdnFileUrl(s3Key);
//       }

//       uploadedCount++;
//       await onProgress(uploadedCount, totalFiles);
//     } finally {
//       uploadLimiter.release();
//     }
//   };

//   // Upload all files in parallel with concurrency control
//   await Promise.all(uploadableFiles.map(uploadFile));

//   return masterPlaylistUrl;
// };

// // ─── Video Processing Pipeline ────────────────────────────────────────────
// const processVideoJob = async (
//   job: any,
//   inputPath: string,
//   tempDir: string,
//   processingPrefix: string,
//   processingJobId: string,
//   updateProgress: (
//     stage: string,
//     percent: number,
//     extra?: Record<string, unknown>,
//   ) => Promise<void>,
// ) => {
//   const totalRenditions = videoRenditions.length;
//   const transcodeStart = 5;
//   const transcodeEnd = 85;
//   const perRendition = (transcodeEnd - transcodeStart) / totalRenditions;

//   const transcodeLimiter = new ConcurrencyLimiter(MAX_PARALLEL_TRANSCODES);

//   // ── Parallel Transcoding ───────────────────────────────────────────────
//   const transcodeTasks = videoRenditions.map(async (rendition, i) => {
//     await transcodeLimiter.acquire();
//     try {
//       const startPercent = Math.round(transcodeStart + i * perRendition);

//       await updateProgress("transcoding", startPercent, {
//         currentRendition: rendition.label,
//         renditionsDone: i,
//         totalRenditions,
//         activeTranscodes: transcodeLimiter.activeCount,
//         pendingTranscodes: transcodeLimiter.pendingCount,
//         message: `Transcoding ${rendition.label} (${transcodeLimiter.activeCount} active, ${transcodeLimiter.pendingCount} queued)...`,
//       });

//       await withRetry(
//         () =>
//           transcodeVideoVariant(
//             inputPath,
//             path.join(tempDir, rendition.label),
//             rendition,
//           ),
//         MAX_PART_RETRIES,
//         `Transcode ${rendition.label}`,
//       );

//       const endPercent = Math.round(transcodeStart + (i + 1) * perRendition);
//       await updateProgress("transcoding", endPercent, {
//         currentRendition: rendition.label,
//         renditionsDone: i + 1,
//         totalRenditions,
//         activeTranscodes: transcodeLimiter.activeCount - 1,
//         pendingTranscodes: transcodeLimiter.pendingCount,
//         message: `${rendition.label} complete`,
//       });
//     } finally {
//       transcodeLimiter.release();
//     }
//   });

//   await Promise.all(transcodeTasks);
//   console.log(
//     `[transcode] All ${totalRenditions} renditions complete (parallel: ${MAX_PARALLEL_TRANSCODES})`,
//   );

//   // ── Build Master Playlist ──────────────────────────────────────────────
//   const masterPlaylistContent = [
//     "#EXTM3U",
//     "#EXT-X-VERSION:3",
//     ...videoRenditions.flatMap((r) => [
//       `#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},RESOLUTION=${r.width}x${r.height}`,
//       `${r.label}/index.m3u8`,
//     ]),
//     "",
//   ].join("\n");

//   fs.writeFileSync(path.join(tempDir, "master.m3u8"), masterPlaylistContent);

//   // ── Upload to S3 with parallel concurrency ─────────────────────────────
//   await updateProgress("uploading", 85, {
//     message: `Uploading to S3 (${MAX_PARALLEL_UPLOADS} parallel)...`,
//   });
//   await deleteS3FolderByPrefix(processingPrefix);

//   const masterPlaylistUrl = await uploadFolderToS3(
//     tempDir,
//     processingPrefix,
//     async (uploaded, total) => {
//       await updateProgress(
//         "uploading",
//         Math.round(85 + (uploaded / total) * 13),
//         {
//           uploadedFiles: uploaded,
//           totalFiles: total,
//           message: `Uploading (${uploaded}/${total})...`,
//         },
//       );
//     },
//   );

//   return { masterPlaylistUrl, renditions: videoRenditions };
// };

// // ─── Audio Processing Pipeline ────────────────────────────────────────────
// const processAudioJob = async (
//   job: any,
//   inputPath: string,
//   tempDir: string,
//   processingPrefix: string,
//   processingJobId: string,
//   updateProgress: (
//     stage: string,
//     percent: number,
//     extra?: Record<string, unknown>,
//   ) => Promise<void>,
// ) => {
//   const totalRenditions = audioRenditions.length;
//   const transcodeStart = 5;
//   const transcodeEnd = 80;
//   const perRendition = (transcodeEnd - transcodeStart) / totalRenditions;

//   const transcodeLimiter = new ConcurrencyLimiter(MAX_PARALLEL_TRANSCODES);

//   // ── Parallel Audio Transcoding ─────────────────────────────────────────
//   const transcodeTasks = audioRenditions.map(async (rendition, i) => {
//     await transcodeLimiter.acquire();
//     try {
//       const startPercent = Math.round(transcodeStart + i * perRendition);

//       await updateProgress("transcoding", startPercent, {
//         currentRendition: rendition.label,
//         renditionsDone: i,
//         totalRenditions,
//         message: `Transcoding audio ${rendition.label}...`,
//       });

//       await withRetry(
//         () =>
//           transcodeAudioVariant(
//             inputPath,
//             path.join(tempDir, rendition.label),
//             rendition,
//           ),
//         MAX_PART_RETRIES,
//         `Transcode audio ${rendition.label}`,
//       );

//       await updateProgress(
//         "transcoding",
//         Math.round(transcodeStart + (i + 1) * perRendition),
//         {
//           currentRendition: rendition.label,
//           renditionsDone: i + 1,
//           totalRenditions,
//           message: `${rendition.label} complete`,
//         },
//       );
//     } finally {
//       transcodeLimiter.release();
//     }
//   });

//   await Promise.all(transcodeTasks);

//   // Build audio master playlist
//   const masterPlaylistContent = [
//     "#EXTM3U",
//     "#EXT-X-VERSION:3",
//     ...audioRenditions.flatMap((r) => [
//       `#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},CODECS="mp4a.40.2"`,
//       `${r.label}/index.m3u8`,
//     ]),
//     "",
//   ].join("\n");

//   fs.writeFileSync(path.join(tempDir, "master.m3u8"), masterPlaylistContent);

//   // Upload to S3 with parallel concurrency
//   await updateProgress("uploading", 80, {
//     message: `Uploading to S3 (${MAX_PARALLEL_UPLOADS} parallel)...`,
//   });
//   await deleteS3FolderByPrefix(processingPrefix);

//   const masterPlaylistUrl = await uploadFolderToS3(
//     tempDir,
//     processingPrefix,
//     async (uploaded, total) => {
//       await updateProgress(
//         "uploading",
//         Math.round(80 + (uploaded / total) * 18),
//         {
//           uploadedFiles: uploaded,
//           totalFiles: total,
//           message: `Uploading (${uploaded}/${total})...`,
//         },
//       );
//     },
//   );

//   return { masterPlaylistUrl, renditions: audioRenditions };
// };

// // ─── Main Worker ──────────────────────────────────────────────────────────
// const worker = new Worker(
//   "video-processing",
//   async (job) => {
//     console.log(
//       `[worker] Job started: ${job.id} | CPU cores: ${CPU_COUNT} | Parallel transcodes: ${MAX_PARALLEL_TRANSCODES} | Parallel uploads: ${MAX_PARALLEL_UPLOADS}`,
//       job.data,
//     );

//     const {
//       fileUrl,
//       uploadId,
//       uploadAssetId,
//       sourceKey,
//       assetRole,
//       processingPrefix,
//       contentKind,
//       showId,
//       seasonNumber,
//       episodeNumber,
//     } = job.data;

//     const kind = (contentKind ?? "MOVIE") as ContentKind;
//     const isMusic = isAudioOnly(kind);

//     const tempDir = path.join("tmp", uploadId, assetRole);
//     const inputExt = isMusic ? "mp3" : "mp4";
//     const inputPath = path.join(tempDir, `input.${inputExt}`);

//     clearDirectory(tempDir);
//     ensureDir(tempDir);

//     console.log(
//       `[worker] Temp dir: ${tempDir} | contentKind: ${kind} | assetRole: ${assetRole}`,
//     );

//     // ── Progress Helper ──────────────────────────────────────────────
//     const updateProgress = async (
//       stage: string,
//       percent: number,
//       extra: Record<string, unknown> = {},
//     ) => {
//       const logExtra = JSON.stringify(extra);
//       console.log(`[${kind}] ${stage} - ${percent}% ${logExtra}`);
//       await job.updateProgress({ stage, percent, ...extra });
//     };

//     // ── 1. Insert Processing Job ─────────────────────────────────────
//     const [processingJob] = await db
//       .insert(processingJobs)
//       .values({
//         uploadId,
//         uploadAssetId,
//         jobType: "TRANSCODE",
//         status: "PROCESSING",
//         videoInputKey: sourceKey,
//         priority: assetRole === "MAIN" ? 1 : 5,
//       })
//       .returning();

//     console.log(`[worker] Processing job created: ${processingJob.id}`);

//     // Mark uploadAsset as PROCESSING
//     await db
//       .update(uploadAssets)
//       .set({ status: "PROCESSING", updatedAt: new Date() })
//       .where(eq(uploadAssets.id, uploadAssetId));

//     try {
//       // ── 2. Download Source File ────────────────────────────────────
//       await updateProgress("downloading", 0, {
//         message: "Downloading file...",
//       });
//       console.log(`[worker] Downloading: ${fileUrl}`);

//       const response = await axios({
//         url: fileUrl,
//         method: "GET",
//         responseType: "stream",
//         timeout: 300000, // 5 minute timeout for download
//       });

//       const writer = fs.createWriteStream(inputPath);
//       response.data.pipe(writer);

//       await new Promise<void>((resolve, reject) => {
//         writer.on("finish", resolve);
//         writer.on("error", reject);
//         response.data.on("error", reject);
//       });

//       const fileSizeMB = (
//         fs.statSync(inputPath).size /
//         (1024 * 1024)
//       ).toFixed(1);
//       console.log(`[worker] Download complete (${fileSizeMB} MB)`);

//       await updateProgress("downloading", 5, {
//         message: `Download complete (${fileSizeMB} MB)`,
//         fileSizeMB,
//       });

//       // ── 3. Transcode + Upload ─────────────────────────────────────
//       let masterPlaylistUrl = "";
//       let usedRenditions: readonly any[] = [];

//       if (isMusic) {
//         const result = await processAudioJob(
//           job,
//           inputPath,
//           tempDir,
//           processingPrefix,
//           processingJob.id,
//           updateProgress,
//         );
//         masterPlaylistUrl = result.masterPlaylistUrl;
//         usedRenditions = result.renditions;
//       } else {
//         const result = await processVideoJob(
//           job,
//           inputPath,
//           tempDir,
//           processingPrefix,
//           processingJob.id,
//           updateProgress,
//         );
//         masterPlaylistUrl = result.masterPlaylistUrl;
//         usedRenditions = result.renditions;
//       }

//       await updateProgress("finalizing", 98, {
//         message: "Updating database...",
//       });

//       // ── 4. Save Video Variants ────────────────────────────────────
//       if (!isMusic) {
//         const baseUrl = masterPlaylistUrl.replace("master.m3u8", "");
//         await db.insert(videoVariants).values(
//           (usedRenditions as typeof videoRenditions).map((r) => ({
//             processingJobId: processingJob.id,
//             uploadId,
//             uploadAssetId,
//             resolution: r.label,
//             bitrate: r.bandwidth,
//             width: r.width,
//             height: r.height,
//             videoCodec: "h264",
//             audioCodec: "aac",
//             audioBitrate: parseInt(r.audioBitrate),
//             audioChannels: 2,
//             container: "m3u8",
//             segmentDuration: 6,
//             playlistUrl: `${baseUrl}${r.label}/index.m3u8`,
//           })),
//         );
//         console.log(`[worker] ${usedRenditions.length} video variants saved`);
//       }

//       // ── 5. Update Processing Job → COMPLETED ──────────────────────
//       await db
//         .update(processingJobs)
//         .set({
//           status: "COMPLETED",
//           progress: 100,
//           masterPlaylistUrl,
//           outputFormat: isMusic ? "HLS_AUDIO" : "HLS",
//           completedAt: new Date(),
//           updatedAt: new Date(),
//         })
//         .where(eq(processingJobs.id, processingJob.id));

//       // ── 6. Update Upload Asset → PENDING_APPROVAL ─────────────────
//       await db
//         .update(uploadAssets)
//         .set({
//           status: "PENDING_APPROVAL",
//           masterPlaylistUrl,
//           updatedAt: new Date(),
//         })
//         .where(eq(uploadAssets.id, uploadAssetId));

//       // ── 7. Create/Update Streaming Records ────────────────────────
//       if (assetRole === "MAIN") {
//         const uploadRecord = await db
//           .select()
//           .from(uploads)
//           .where(eq(uploads.id, uploadId))
//           .limit(1)
//           .then((res) => res[0]);

//         if (!uploadRecord) {
//           throw new Error(
//             `Upload record not found for uploadId: ${uploadId}`,
//           );
//         }

//         const thumbnailAsset = await db
//           .select()
//           .from(uploadAssets)
//           .where(
//             and(
//               eq(uploadAssets.uploadId, uploadId),
//               eq(uploadAssets.assetRole, "THUMBNAIL"),
//             ),
//           )
//           .limit(1)
//           .then((res) => res[0]);

//         let video = await db
//           .select()
//           .from(videos)
//           .where(eq(videos.uploadId, uploadId))
//           .limit(1)
//           .then((res) => res[0] ?? null);

//         if (video) {
//           const [updatedVideo] = await db
//             .update(videos)
//             .set({
//               title: uploadRecord.title,
//               description: uploadRecord.description ?? null,
//               maturityRating:
//                 (uploadRecord.metadata as any)?.ageRating ?? null,
//               genres: (uploadRecord.metadata as any)?.genres ?? [],
//               tags: (uploadRecord.metadata as any)?.tags ?? [],
//               cast: (uploadRecord.metadata as any)?.cast ?? [],
//               updatedAt: new Date(),
//             })
//             .where(eq(videos.id, video.id))
//             .returning();

//           video = updatedVideo;
//           console.log(`[worker] Video record updated: ${video.id}`);
//         } else {
//           [video] = await db
//             .insert(videos)
//             .values({
//               uploadId,
//               title: uploadRecord.title,
//               description: uploadRecord.description ?? null,
//               status: "DRAFT",
//               maturityRating:
//                 (uploadRecord.metadata as any)?.ageRating ?? null,
//               genres: (uploadRecord.metadata as any)?.genres ?? [],
//               tags: (uploadRecord.metadata as any)?.tags ?? [],
//               cast: (uploadRecord.metadata as any)?.cast ?? [],
//             })
//             .returning();

//           console.log(`[worker] Video record created: ${video.id}`);
//         }

//         const existingMainAsset = await db
//           .select()
//           .from(videoAssets)
//           .where(
//             and(
//               eq(videoAssets.videoId, video.id),
//               eq(videoAssets.assetType, "MAIN"),
//             ),
//           )
//           .limit(1)
//           .then((res) => res[0] ?? null);

//         if (existingMainAsset) {
//           await db
//             .update(videoAssets)
//             .set({
//               uploadAssetId,
//               streamingProtocol: "HLS",
//               masterPlaylistUrl,
//               thumbnailUrl: thumbnailAsset?.masterPlaylistUrl ?? null,
//               drmEnabled: false,
//               availableQualities: isMusic
//                 ? (usedRenditions as typeof audioRenditions).map(
//                     (r) => r.label,
//                   )
//                 : (usedRenditions as typeof videoRenditions).map(
//                     (r) => r.label,
//                   ),
//               updatedAt: new Date(),
//             })
//             .where(eq(videoAssets.id, existingMainAsset.id));
//         } else {
//           await db.insert(videoAssets).values({
//             videoId: video.id,
//             uploadAssetId,
//             assetType: "MAIN",
//             streamingProtocol: "HLS",
//             masterPlaylistUrl,
//             thumbnailUrl: thumbnailAsset?.masterPlaylistUrl ?? null,
//             drmEnabled: false,
//             availableQualities: isMusic
//               ? (usedRenditions as typeof audioRenditions).map((r) => r.label)
//               : (usedRenditions as typeof videoRenditions).map(
//                   (r) => r.label,
//                 ),
//           });
//         }

//         console.log(`[worker] Main videoAsset created/updated`);
//       } else if (assetRole === "TRAILER") {
//         const existingVideo = await db
//           .select()
//           .from(videos)
//           .where(eq(videos.uploadId, uploadId))
//           .limit(1)
//           .then((res) => res[0] ?? null);

//         if (existingVideo) {
//           const existingTrailerAsset = await db
//             .select()
//             .from(videoAssets)
//             .where(
//               and(
//                 eq(videoAssets.videoId, existingVideo.id),
//                 eq(videoAssets.assetType, "TRAILER"),
//               ),
//             )
//             .limit(1)
//             .then((res) => res[0] ?? null);

//           if (existingTrailerAsset) {
//             await db
//               .update(videoAssets)
//               .set({
//                 uploadAssetId,
//                 streamingProtocol: "HLS",
//                 masterPlaylistUrl,
//                 drmEnabled: false,
//                 availableQualities: (
//                   usedRenditions as typeof videoRenditions
//                 ).map((r) => r.label),
//                 updatedAt: new Date(),
//               })
//               .where(eq(videoAssets.id, existingTrailerAsset.id));
//           } else {
//             await db.insert(videoAssets).values({
//               videoId: existingVideo.id,
//               uploadAssetId,
//               assetType: "TRAILER",
//               streamingProtocol: "HLS",
//               masterPlaylistUrl,
//               drmEnabled: false,
//               availableQualities: (
//                 usedRenditions as typeof videoRenditions
//               ).map((r) => r.label),
//             });
//           }

//           console.log(`[worker] Trailer videoAsset created/updated`);
//         }
//       }

//       // ── 8. Mark Upload → READY ────────────────────────────────────
//       await db
//         .update(uploads)
//         .set({ status: "READY", updatedAt: new Date() })
//         .where(eq(uploads.id, uploadId));

//       await updateProgress("completed", 100, {
//         message: "Processing complete!",
//         masterPlaylistUrl,
//       });

//       console.log(`[worker] Job completed: ${masterPlaylistUrl}`);

//       return {
//         success: true,
//         masterPlaylistUrl,
//         processingJobId: processingJob.id,
//         contentKind: kind,
//         assetRole,
//       };
//     } catch (error) {
//       console.error(`[worker] Job failed:`, error);

//       const errMsg = error instanceof Error ? error.message : String(error);

//       await db
//         .update(processingJobs)
//         .set({
//           status: "FAILED",
//           errorMessage: errMsg,
//           updatedAt: new Date(),
//         })
//         .where(eq(processingJobs.id, processingJob.id));

//       await db
//         .update(uploadAssets)
//         .set({
//           status: "REJECTED",
//           reason: errMsg,
//           updatedAt: new Date(),
//         })
//         .where(eq(uploadAssets.id, uploadAssetId));

//       await db
//         .update(uploads)
//         .set({
//           status: "REJECTED",
//           errorMessage: errMsg,
//           updatedAt: new Date(),
//         })
//         .where(eq(uploads.id, uploadId));

//       throw error;
//     } finally {
//       console.log(`[worker] Cleaning temp folder: ${tempDir}`);
//       try {
//         fs.rmSync(tempDir, { recursive: true, force: true });
//       } catch (cleanupErr) {
//         console.error(
//           `[worker] Failed to clean temp dir: ${tempDir}`,
//           cleanupErr,
//         );
//       }
//     }
//   },
//   {
//     connection,
//     concurrency: Math.max(2, Math.floor(CPU_COUNT / 2)), // Worker-level concurrency
//     limiter: {
//       max: 20, // Max jobs processed per duration
//       duration: 60000, // Per minute
//     },
//   },
// );

// console.log(
//   `[worker] Video Processing Worker Started`,
//   `\n  CPU cores: ${CPU_COUNT}`,
//   `\n  Parallel transcodes: ${MAX_PARALLEL_TRANSCODES}`,
//   `\n  Parallel uploads: ${MAX_PARALLEL_UPLOADS}`,
//   `\n  Worker concurrency: ${Math.max(2, Math.floor(CPU_COUNT / 2))}`,
// );

// export default worker;