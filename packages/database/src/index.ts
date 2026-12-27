import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

/**
 * Creates a new PrismaClient backed by the PostgreSQL driver adapter.
 * Prefer the default `prisma` singleton for long-lived services; use this
 * factory for scripts, tests, or isolated database connections.
 */
export function createPrismaClient(connectionString = process.env.DATABASE_URL): PrismaClient {
  const adapter = new PrismaPg({
    connectionString,
  });

  return new PrismaClient({
    adapter,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

/**
 * Shared Prisma client singleton for backend services.
 * Run `npm run db:generate` after schema updates to generate client types.
 */
export const prisma: PrismaClient = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

export * from "./generated/prisma/client.js";
