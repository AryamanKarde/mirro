import { HealthResponseSchema } from "@mirro/shared";
import cors from "cors";
import dotenv from "dotenv";
import express, { type NextFunction, type Request, type Response } from "express";
import { resolve } from "node:path";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

const port = Number(process.env.API_PORT ?? 4000);
const corsOrigin = process.env.CORS_ORIGIN ?? "http://localhost:5173";

const app = express();

app.use(cors({ origin: corsOrigin }));
app.use(express.json());

app.get("/health", (_req: Request, res: Response) => {
  const payload = HealthResponseSchema.parse({
    status: "ok",
    service: "api",
    timestamp: new Date().toISOString(),
  });
  res.status(200).json(payload);
});

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: "Not Found" });
});

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error("[api] Unhandled error:", err.message);
  res.status(500).json({ error: "Internal Server Error" });
});

const server = app.listen(port, () => {
  console.log(`[api] Mirro API listening on http://localhost:${port}`);
});

function shutdown(signal: string): void {
  console.log(`[api] Received ${signal}, shutting down...`);
  server.close(() => {
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
