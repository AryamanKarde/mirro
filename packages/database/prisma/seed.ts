import {
  PERMISSION_DEFINITIONS,
  ROLE_DEFINITIONS,
  ROLE_PERMISSION_DEFINITIONS,
} from "@mirro/permissions";
import dotenv from "dotenv";
import { resolve } from "node:path";
import { createPrismaClient } from "../src/index.js";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

/**
 * Idempotent system RBAC seed script.
 * Synchronizes predefined system roles, atomic permissions, and their exact mappings
 * from `@mirro/permissions` (single source of truth).
 *
 * Uses batched `createMany` + diff-based updates to minimize round-trips on remote
 * databases like Neon (6 queries total on a fresh or already-synced DB vs. 136+).
 */
async function seed(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required to run database seed.");
  }

  const prisma = createPrismaClient(connectionString);

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        // 1. Sync permissions
        await tx.permission.createMany({
          data: PERMISSION_DEFINITIONS.map((definition) => ({
            code: definition.code,
            scope: definition.scope,
            description: definition.description,
          })),
          skipDuplicates: true,
        });

        const existingPermissions = await tx.permission.findMany({
          where: { code: { in: PERMISSION_DEFINITIONS.map((d) => d.code) } },
          select: { id: true, code: true, scope: true, description: true },
        });
        const permissionIdByCode = new Map<string, string>();
        const existingPermissionByCode = new Map(existingPermissions.map((p) => [p.code, p]));
        for (const definition of PERMISSION_DEFINITIONS) {
          const existing = existingPermissionByCode.get(definition.code);
          if (!existing) {
            throw new Error(`Permission failed to seed: ${definition.code}`);
          }
          if (
            existing.scope !== definition.scope ||
            existing.description !== definition.description
          ) {
            await tx.permission.update({
              where: { id: existing.id },
              data: {
                scope: definition.scope,
                description: definition.description,
              },
            });
          }
          permissionIdByCode.set(existing.code, existing.id);
        }

        // 2. Sync system roles
        await tx.role.createMany({
          data: ROLE_DEFINITIONS.map((definition) => ({
            scope: definition.scope,
            code: definition.code,
            name: definition.name,
            description: definition.description,
            isSystem: true,
          })),
          skipDuplicates: true,
        });

        const existingRoles = await tx.role.findMany({
          where: {
            OR: ROLE_DEFINITIONS.map((d) => ({ scope: d.scope, code: d.code })),
          },
          select: { id: true, scope: true, code: true, name: true, description: true, isSystem: true },
        });
        const roleIdByKey = new Map<string, string>();
        const existingRoleByKey = new Map(existingRoles.map((r) => [`${r.scope}:${r.code}`, r]));
        for (const definition of ROLE_DEFINITIONS) {
          const key = `${definition.scope}:${definition.code}`;
          const existing = existingRoleByKey.get(key);
          if (!existing) {
            throw new Error(`Role failed to seed: ${key}`);
          }
          if (
            existing.name !== definition.name ||
            existing.description !== definition.description ||
            !existing.isSystem
          ) {
            await tx.role.update({
              where: { id: existing.id },
              data: {
                name: definition.name,
                description: definition.description,
                isSystem: true,
              },
            });
          }
          roleIdByKey.set(key, existing.id);
        }

        // 3. Sync role-permission mappings in one batch and remove only stale rows.
        const desiredMappings: Array<{ roleId: string; permissionId: string }> = [];
        const desiredKeySet = new Set<string>();
        for (const mapping of ROLE_PERMISSION_DEFINITIONS) {
          const roleId = roleIdByKey.get(`${mapping.scope}:${mapping.roleCode}`);
          const permissionId = permissionIdByCode.get(mapping.permissionCode);
          if (!roleId || !permissionId) {
            throw new Error(
              `Missing seeded entity for mapping ${mapping.scope}:${mapping.roleCode} -> ${mapping.permissionCode}`,
            );
          }
          desiredMappings.push({ roleId, permissionId });
          desiredKeySet.add(`${roleId}:${permissionId}`);
        }

        await tx.rolePermission.createMany({
          data: desiredMappings,
          skipDuplicates: true,
        });

        const seededRoleIds = Array.from(roleIdByKey.values());
        const existingMappings = await tx.rolePermission.findMany({
          where: { roleId: { in: seededRoleIds } },
          select: { roleId: true, permissionId: true },
        });
        const staleMappings = existingMappings.filter(
          (row) => !desiredKeySet.has(`${row.roleId}:${row.permissionId}`),
        );
        if (staleMappings.length > 0) {
          await tx.rolePermission.deleteMany({
            where: {
              OR: staleMappings.map((row) => ({
                roleId: row.roleId,
                permissionId: row.permissionId,
              })),
            },
          });
        }

        return {
          permissions: permissionIdByCode.size,
          roles: roleIdByKey.size,
          rolePermissions: desiredMappings.length,
        };
      },
      { maxWait: 10_000, timeout: 60_000 },
    );

    console.log(
      `[db:seed] Synced ${result.permissions} permissions, ${result.roles} system roles, and ${result.rolePermissions} role-permission mappings.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

seed().catch((error: unknown) => {
  console.error("[db:seed] Failed:", error);
  process.exit(1);
});
