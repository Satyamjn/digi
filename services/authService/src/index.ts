// index.ts
import express, { Request, Response, NextFunction } from "express";
import dotenv from "dotenv";
import { sql } from "drizzle-orm";
import cookieParser from "cookie-parser";
// import { db } from "./config/db.js";
import authRoutes from "./routes/authRoutes.js";
import { errorMiddleware } from "./middleware/errorMiddleware.js";
import { PORT } from "./constants/constant.js";
import { connectPostgresDB, db, Users } from "@digiiplex6112/db";
import { connectRedis } from "./utils/redisClient.js";


dotenv.config();
await connectRedis();
const app = express();
const port = PORT || 3001;

// Body parser
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
connectPostgresDB();



// Health check
app.get("/", (_req: Request, res: Response) => {
  res.json({ service: "Auth Service running" });
});

app.get("/health", async (_req: Request, res: Response) => {
  try {
    res.json({ ok: true, service: "auth-service" });
  } catch (err) {
    res.status(500).json({ ok: false, error: "Database connection failed" });
  }
});

// Routes
app.use("/auth", authRoutes);

app.use(errorMiddleware);

// Start server
app.listen(port, () => {
  console.log(`Auth Service running at http://localhost:${port}`);
});
