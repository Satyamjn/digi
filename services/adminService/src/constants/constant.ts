import { config } from "dotenv";
config();

const requiredEnv = (value: string | undefined, key: string): string => {
  if (!value) {
    throw new Error(`Missing env variable: ${key}`);
  }
  return value;
};

export const PORT = process.env.PORT || 3007;
export const NODE_ENV = process.env.NODE_ENV || "development";
export const JWT_SECRET = process.env.JWT_SECRET || "secret";
export const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || "1d";

export const ACCESS_TOKEN_EXPIRES_IN =
  process.env.ACCESS_TOKEN_EXPIRES_IN || "15m";
export const REFRESH_TOKEN_EXPIRES_IN =
  process.env.REFRESH_TOKEN_EXPIRES_IN || process.env.JWT_EXPIRES_IN || "7d";
export const KEY_MANAGEMENT_GRPC_ADDRESS =
  process.env.KEY_MANAGEMENT_GRPC_ADDRESS || "localhost:50051";

export const HTTP_STATUS = {
  OK: 200,
  CREATED: 201,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  INTERNAL_SERVER_ERROR: 500,
  FORBIDDEN: 403,
  CONFLICT: 409,
};

export const MESSAGES = {
  COMMON: {
    SOMETHING_WENT_WRONG: "Something went wrong",
  },

  AUTH: {
    INVALID_CREDENTIALS: "Invalid credentials",
    TOKEN_EXPIRED: "Token expired",
  },

  ADMIN: {
    CREATED: "Admin created successfully",
    UPDATED: "Admin updated successfully",
    DELETED: "Admin deleted successfully",
    LOGIN_SUCCESS: "Login successful",
    NOT_FOUND: "Admin not found",
    ALREADY_EXISTS: "Admin already exists",
  },

  CREATOR: {
    CREATED: "Creator created successfully",
    UPDATED: "Creator updated successfully",
    DELETED: "Creator deleted successfully",
    LOGIN_SUCCESS: "Login successful",
    NOT_FOUND: "Creator not found",
    ALREADY_EXISTS: "Creator already exists",
  },
};

export const MongoDB_URL = {
  URL: requiredEnv(process.env.MONGO_URI, "MONGO_URI"),
};

export const S3_CREDENTIAL = {
  S3_ENDPOINT: requiredEnv(process.env.S3_ENDPOINT, "S3_ENDPOINT"),
  S3_REGION: requiredEnv(process.env.S3_REGION, "S3_REGION"),
  S3_ACCESS_KEY: requiredEnv(process.env.S3_ACCESS_KEY, "S3_ACCESS_KEY"),
  S3_SECRET_KEY: requiredEnv(process.env.S3_SECRET_KEY, "S3_SECRET_KEY"),
  S3_BUCKET: requiredEnv(process.env.S3_BUCKET, "S3_BUCKET"),
};

export const BUNNY_CDN = {
  API_KEY: requiredEnv(process.env.BUNNY_API_KEY, "BUNNY_API_KEY"),
  VIDEO_CDN_URL: requiredEnv(
    process.env.BUNNY_VIDEO_CDN_URL,
    "BUNNY_VIDEO_CDN_URL",
  ),
  VIDEO_PULL_ZONE_ID: requiredEnv(
    process.env.BUNNY_VIDEO_PULL_ZONE_ID,
    "BUNNY_VIDEO_PULL_ZONE_ID",
  ),
};

export const FRONTEND_URL = requiredEnv(process.env.FRONTEND_URL, "FRONTEND_URL");



