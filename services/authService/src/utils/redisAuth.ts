// redisAuth.ts
// @ts-nocheck

import redis from "./redisClient.js";
import ApiError from "./ApiError.js";
import { HTTP_STATUS, MAX_SESSIONS } from "../constants/constant.js";

const REFRESH_TOKEN_TTL = 7 * 24 * 60 * 60;
const BLACKLIST_PREFIX = "blacklist:";
const REFRESH_PREFIX = "refresh:";
const ACTIVE_SESSIONS_PREFIX = "activeSessions:";
const USER_TOKEN_VERSION_PREFIX = "user:";

// ─────────────────────────────
// TOKEN VERSION
// ─────────────────────────────

export const getTokenVersion = async (userId: string): Promise<number> => {
  const key = `${USER_TOKEN_VERSION_PREFIX}${userId}:tokenVersion`;
  await redis.set(key, "1", { NX: true }); // atomic — set only if not exists
  const val = await redis.get(key);
  return parseInt(val!, 10);
};

export const incrementTokenVersion = async (userId: string): Promise<number> => {
  const key = `${USER_TOKEN_VERSION_PREFIX}${userId}:tokenVersion`;
  return await redis.incr(key);
};

// ─────────────────────────────
// REFRESH TOKEN
// ─────────────────────────────

export const setRefreshToken = async (
  userId: string,
  deviceId: string,
  token: string
): Promise<void> => {
  const refreshKey = `${REFRESH_PREFIX}${userId}:${deviceId}`;
  const sessionsKey = `${ACTIVE_SESSIONS_PREFIX}${userId}`;

  // 1. Check — kya yeh deviceId already active session mein hai?
  const isExistingDevice = await redis.sIsMember(sessionsKey, deviceId);

  if (!isExistingDevice) {
    // Naya device hai — count check karo
    const sessionCount = await redis.sCard(sessionsKey);

    if (sessionCount >= MAX_SESSIONS) {
      throw new ApiError(
        HTTP_STATUS.FORBIDDEN,
        `Maximum device limit reached (${MAX_SESSIONS}). Please logout from another device first.`
      );
    }
  }

  // 2. Token set karo
  await redis.set(refreshKey, token, { EX: REFRESH_TOKEN_TTL });
  await redis.sAdd(sessionsKey, deviceId);
};

export const getRefreshToken = async (
  userId: string,
  deviceId: string
): Promise<string | null> => {
  return await redis.get(`${REFRESH_PREFIX}${userId}:${deviceId}`);
};

export const deleteRefreshToken = async (
  userId: string,
  deviceId: string
): Promise<void> => {
  await redis.del(`${REFRESH_PREFIX}${userId}:${deviceId}`);
  await redis.sRem(`${ACTIVE_SESSIONS_PREFIX}${userId}`, deviceId);
};

export const deleteAllRefreshTokens = async (userId: string): Promise<void> => {
  const sessionsKey = `${ACTIVE_SESSIONS_PREFIX}${userId}`;

  // activeSessions set se directly deviceIds lo — SCAN avoid
  const deviceIds = await redis.sMembers(sessionsKey);

  if (deviceIds.length > 0) {
    const keys = deviceIds.map((d) => `${REFRESH_PREFIX}${userId}:${d}`);
    await redis.del(keys);
  }

  await redis.del(sessionsKey);
};

// ─────────────────────────────
// BLACKLIST
// ─────────────────────────────

export const blacklistToken = async (
  jti: string,
  ttlSeconds: number
): Promise<void> => {
  await redis.set(`${BLACKLIST_PREFIX}${jti}`, "true", { EX: ttlSeconds });
};

export const isTokenBlacklisted = async (jti: string): Promise<boolean> => {
  const val = await redis.get(`${BLACKLIST_PREFIX}${jti}`);
  return val === "true";
};

// ─────────────────────────────
// ACTIVE SESSIONS
// ─────────────────────────────

export const getActiveSessions = async (userId: string): Promise<string[]> => {
  return await redis.sMembers(`${ACTIVE_SESSIONS_PREFIX}${userId}`);
};