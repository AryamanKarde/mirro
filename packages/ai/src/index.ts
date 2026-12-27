import type { MutationSource } from "@mirro/crdt";

export * from "./constants.js";
export * from "./context-sanitizer.js";
export * from "./output-normalizer.js";
export * from "./prompts.js";
export * from "./validation.js";
export * from "./provider.js";
export * from "./proposal-compiler.js";
export * from "./processor.js";

/**
 * Contract representing an AI job result destined for the shared CRDT mutation layer.
 */
export interface AiMutationContext {
  boardId: string;
  requestedBy: string;
  source: Extract<MutationSource, "ai-worker">;
}
