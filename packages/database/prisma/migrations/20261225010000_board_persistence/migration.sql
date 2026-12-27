-- DropIndex
DROP INDEX "boards_workspaceId_deletedAt_idx";

-- AlterTable
ALTER TABLE "boards" ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "description" TEXT;

-- CreateTable
CREATE TABLE "board_documents" (
    "id" TEXT NOT NULL,
    "boardId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "snapshot" BYTEA NOT NULL,
    "stateVector" BYTEA,
    "lastCompactedAt" TIMESTAMP(3),
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "board_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "board_document_updates" (
    "id" TEXT NOT NULL,
    "boardId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "update" BYTEA NOT NULL,
    "origin" TEXT NOT NULL DEFAULT 'api',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "board_document_updates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "board_document_snapshots" (
    "id" TEXT NOT NULL,
    "boardId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "label" TEXT,
    "snapshot" BYTEA NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "board_document_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "board_documents_boardId_key" ON "board_documents"("boardId");

-- CreateIndex
CREATE INDEX "board_document_updates_boardId_createdAt_idx" ON "board_document_updates"("boardId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "board_document_updates_boardId_version_key" ON "board_document_updates"("boardId", "version");

-- CreateIndex
CREATE INDEX "board_document_snapshots_boardId_createdAt_idx" ON "board_document_snapshots"("boardId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "board_document_snapshots_boardId_version_key" ON "board_document_snapshots"("boardId", "version");

-- CreateIndex
CREATE INDEX "boards_workspaceId_deletedAt_archivedAt_idx" ON "boards"("workspaceId", "deletedAt", "archivedAt");

-- AddForeignKey
ALTER TABLE "board_documents" ADD CONSTRAINT "board_documents_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "boards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_documents" ADD CONSTRAINT "board_documents_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_document_updates" ADD CONSTRAINT "board_document_updates_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "boards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_document_updates" ADD CONSTRAINT "board_document_updates_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_document_snapshots" ADD CONSTRAINT "board_document_snapshots_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "boards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_document_snapshots" ADD CONSTRAINT "board_document_snapshots_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

