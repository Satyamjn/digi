import { Request, Response, NextFunction } from "express";
import ApiError from "../utils/ApiError.js";
import { HTTP_STATUS } from "../constants/constant.js";
import { verifyAccessToken } from "../utils/jwt.js";
import { ACCESS_TOKEN_COOKIE } from "../utils/authCookies.js";
import { isTokenBlacklisted, getTokenVersion } from "../utils/redisAuth.js";

export const authMiddleware = async (
  req: Request,
  _res: Response,
  next: NextFunction,
) => {
  try {
    const authHeader = req.headers.authorization;
    const token =
      req.cookies?.[ACCESS_TOKEN_COOKIE] ||
      (authHeader?.startsWith("Bearer ") ? authHeader.split(" ")[1] : undefined);

    if (!token) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Token missing");
    }

    // ── 1. JWT verify ──
    let decoded: any;
    try {
      decoded = await verifyAccessToken(token);
    } catch (err: any) {
      if (err.name === "TokenExpiredError") {
        throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Token expired");
      }
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Invalid token");
    }

    // ── 2. Token type check ──
    if (decoded.tokenType !== "access") {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Invalid token type");
    }

    // ── 3. JTI blacklist check (single logout) ──
    if (decoded.jti) {
      const blacklisted = await isTokenBlacklisted(decoded.jti);
      if (blacklisted) {
        throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Token revoked. Please login again.");
      }
    }

    // ── 4. tokenVersion check via Redis (logout-all / ban) ──
    const currentVersion = await getTokenVersion(decoded.id);
    if (decoded.tokenVersion !== currentVersion) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Session expired. Please login again.");
      }

    // ── 5. User attach karo ──
    req.user = decoded;
    next();

  } catch (err) {
    if (err instanceof ApiError) return next(err);
    next(new ApiError(HTTP_STATUS.UNAUTHORIZED, "Invalid token"));
  }
};