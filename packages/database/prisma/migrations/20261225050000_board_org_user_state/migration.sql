-- AlterEnum
ALTER TYPE "ActivityEventType" ADD VALUE IF NOT EXISTS 'BOARD_MOVED';
ALTER TYPE "ActivityEventType" ADD VALUE IF NOT EXISTS 'BOARD_VERSION_RESTORED';

-- CreateTable
CREATE TABLE IF NOT EXISTS "user_board_states" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "boardId" TEXT NOT NULL,
    "favoritedAt" TIMESTAMP(3),
    "lastOpenedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_board_states_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "user_board_states_userId_boardId_key" ON "user_board_states"("userId", "boardId");
CREATE INDEX IF NOT EXISTS "user_board_states_userId_favoritedAt_idx" ON "user_board_states"("userId", "favoritedAt");
CREATE INDEX IF NOT EXISTS "user_board_states_userId_lastOpenedAt_idx" ON "user_board_states"("userId", "lastOpenedAt");
CREATE INDEX IF NOT EXISTS "user_board_states_boardId_idx" ON "user_board_states"("boardId");
CREATE INDEX IF NOT EXISTS "boards_workspaceId_deletedAt_archivedAt_updatedAt_idx" ON "boards"("workspaceId", "deletedAt", "archivedAt", "updatedAt");
CREATE INDEX IF NOT EXISTS "boards_deletedAt_archivedAt_updatedAt_idx" ON "boards"("deletedAt", "archivedAt", "updatedAt");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'user_board_states_userId_fkey'
  ) THEN
    ALTER TABLE "user_board_states" ADD CONSTRAINT "user_board_states_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'user_board_states_boardId_fkey'
  ) THEN
    ALTER TABLE "user_board_states" ADD CONSTRAINT "user_board_states_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "boards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
