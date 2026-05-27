import express from "express";
import type { Request, Response } from "express";
import dotenv from "dotenv";
import { sql } from "drizzle-orm";
import { connectPostgresDB } from "./config/db.js";
dotenv.config();
import streamingRoutes from "./routes/streamRoutes.js";
import { connectRedis } from "./utils/redisClient.js";
 

const app = express();
const PORT = Number(process.env.PORT) || 3005;

app.use(express.json());


// ── DB + Redis parallel connect ──
await Promise.all([
  connectPostgresDB(),
  connectRedis(),
]);



app.get("/", async (_req: Request, res: Response) => {
  res.json({ service: "Streaming Service running" });
});

app.use("/streaming", streamingRoutes);

app.get("/health", async (_req: Request, res: Response) => {
  res.json({ ok: true, service: "streaming-service" });
});

app.listen(PORT, () => {
  console.log(`Streaming Service running on ${PORT}`);
});
