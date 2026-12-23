import { Server } from "@hocuspocus/server";
import { BOARD_DOC_KEYS } from "@mirro/crdt";
import dotenv from "dotenv";
import { resolve } from "node:path";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

const port = Number(process.env.REALTIME_PORT ?? 4001);

const server = new Server({
  port,
  async onLoadDocument({ document, documentName }) {
    document.getMap(BOARD_DOC_KEYS.objects);
    document.getMap(BOARD_DOC_KEYS.meta);
    console.log(`[realtime] Initialized board document: ${documentName}`);
  },
  async onConnect({ documentName }) {
    // Authentication and @mirro/permissions authorization checks will be enforced here.
    console.log(`[realtime] Client connected to document: ${documentName}`);
  },
  async onDisconnect({ documentName }) {
    console.log(`[realtime] Client disconnected from document: ${documentName}`);
  },
});

server
  .listen()
  .then(() => {
    console.log(`[realtime] Mirro Hocuspocus server listening on ws://localhost:${port}`);
  })
  .catch((err: unknown) => {
    console.error("[realtime] Failed to start server:", err);
    process.exit(1);
  });

async function shutdown(signal: string): Promise<void> {
  console.log(`[realtime] Received ${signal}, shutting down...`);
  await server.destroy();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
