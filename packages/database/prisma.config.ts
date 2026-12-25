import dotenv from "dotenv";
import { resolve } from "node:path";
import { defineConfig } from "prisma/config";

// Load monorepo root .env first, then allow package-local .env overrides.
dotenv.config({ path: resolve(import.meta.dirname, "../../.env") });
dotenv.config();

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    url: process.env.DATABASE_URL ?? "",
  },
});
