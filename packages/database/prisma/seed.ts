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
 */
async function seed(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required to run database seed.");
  }

  const prisma = createPrismaClient(connectionString);

  try {
    const result = await prisma.$transaction(async (tx) => {
      const permissionIdByCode = new Map<string, string>();
      for (const definition of PERMISSION_DEFINITIONS) {
        const record = await tx.permission.upsert({
          where: { code: definition.code },
          create: {
            code: definition.code,
            scope: definition.scope,
            description: definition.description,
          },
          update: {
            scope: definition.scope,
            description: definition.description,
          },
        });
        permissionIdByCode.set(record.code, record.id);
      }

      const roleIdByKey = new Map<string, string>();
      for (const definition of ROLE_DEFINITIONS) {
        const record = await tx.role.upsert({
          where: {
            scope_code: {
              scope: definition.scope,
              code: definition.code,
            },
          },
          create: {
            scope: definition.scope,
            code: definition.code,
            name: definition.name,
            description: definition.description,
            isSystem: true,
          },
          update: {
            name: definition.name,
            description: definition.description,
            isSystem: true,
          },
        });
        roleIdByKey.set(`${record.scope}:${record.code}`, record.id);
      }

      // Compute desired (roleId, permissionId) pairs per system role so re-seeding
      // stays idempotent and removes stale mappings if the catalog ever changes.
      const desiredPermissionIdsByRoleId = new Map<string, Set<string>>();
      for (const roleId of roleIdByKey.values()) {
        desiredPermissionIdsByRoleId.set(roleId, new Set());
      }

      let mappingCount = 0;
      for (const mapping of ROLE_PERMISSION_DEFINITIONS) {
        const roleId = roleIdByKey.get(`${mapping.scope}:${mapping.roleCode}`);
        const permissionId = permissionIdByCode.get(mapping.permissionCode);
        if (!roleId || !permissionId) {
          throw new Error(
            `Missing seeded entity for mapping ${mapping.scope}:${mapping.roleCode} -> ${mapping.permissionCode}`,
          );
        }

        desiredPermissionIdsByRoleId.get(roleId)?.add(permissionId);
        await tx.rolePermission.upsert({
          where: {
            roleId_permissionId: {
              roleId,
              permissionId,
            },
          },
          create: { roleId, permissionId },
          update: {},
        });
        mappingCount += 1;
      }

      for (const [roleId, desiredPermissionIds] of desiredPermissionIdsByRoleId.entries()) {
        await tx.rolePermission.deleteMany({
          where: {
            roleId,
            permissionId: {
              notIn: Array.from(desiredPermissionIds),
            },
          },
        });
      }

      return {
        permissions: permissionIdByCode.size,
        roles: roleIdByKey.size,
        rolePermissions: mappingCount,
      };
    });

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
