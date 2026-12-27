import { describe, expect, it } from "vitest";
import { loadApiConfig } from "./env.js";

const BASE_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://mirro:mirro@localhost:5432/mirro",
  AUTH_TOKEN_SECRET: "test-secret-with-sufficient-length-123456",
};

describe("loadApiConfig EMBED_AI_WORKER", () => {
  it("defaults embedAiWorker to false when unset", () => {
    const config = loadApiConfig(BASE_ENV);
    expect(config.embedAiWorker).toBe(false);
  });

  it("keeps embedAiWorker false when set to 'false'", () => {
    const config = loadApiConfig({ ...BASE_ENV, EMBED_AI_WORKER: "false" });
    expect(config.embedAiWorker).toBe(false);
  });

  it("enables embedAiWorker when set to 'true'", () => {
    const config = loadApiConfig({ ...BASE_ENV, EMBED_AI_WORKER: "true" });
    expect(config.embedAiWorker).toBe(true);
  });
});
