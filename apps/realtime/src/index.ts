/**
 * @mirro/realtime — importable Yjs WebSocket collaboration module.
 *
 * IMPORTANT: This module intentionally has NO HTTP server and NO `listen()` call.
 * `apps/api` owns the single HTTP server lifecycle and mounts this module on `/ws`.
 */
export * from "./origin.js";
export * from "./redis-coordination.js";
export * from "./room.js";
export * from "./types.js";
export * from "./ws-server.js";
