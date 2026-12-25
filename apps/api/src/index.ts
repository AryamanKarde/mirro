import { createPrismaClient } from "@mirro/database";
import dotenv from "dotenv";
import { resolve } from "node:path";
import { loadApiConfig } from "./config/env.js";
import { createMirroServer } from "./server.js";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

const config = loadApiConfig();
// Create PrismaClient AFTER dotenv loads DATABASE_URL (ESM imports are hoisted).
const prisma = createPrismaClient(config.databaseUrl);

const mirroServer = await createMirroServer({ prisma, config });
const port = await mirroServer.start(config.port);

console.log(
  `[api] Mirro server listening on http://localhost:${port} (REST /api, health /health, WS /ws)`,
);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`[api] Received ${signal}, shutting down...`);
  try {
    await mirroServer.close();
  } finally {
    await prisma.$disconnect();
    process.exit(0);
  }
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
