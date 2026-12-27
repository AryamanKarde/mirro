-- AlterTable
ALTER TABLE "board_documents" ADD COLUMN "compactedVersion" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "ws_tickets" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "boardId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ws_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ws_tickets_tokenHash_key" ON "ws_tickets"("tokenHash");

-- CreateIndex
CREATE INDEX "ws_tickets_boardId_expiresAt_idx" ON "ws_tickets"("boardId", "expiresAt");

-- CreateIndex
CREATE INDEX "ws_tickets_userId_expiresAt_idx" ON "ws_tickets"("userId", "expiresAt");

-- CreateIndex
CREATE INDEX "ws_tickets_expiresAt_idx" ON "ws_tickets"("expiresAt");

-- AddForeignKey
ALTER TABLE "ws_tickets" ADD CONSTRAINT "ws_tickets_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ws_tickets" ADD CONSTRAINT "ws_tickets_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "user_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ws_tickets" ADD CONSTRAINT "ws_tickets_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "boards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
