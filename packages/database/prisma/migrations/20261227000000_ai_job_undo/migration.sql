ALTER TYPE "ActivityEventType" ADD VALUE IF NOT EXISTS 'AI_JOB_REVERTED';
ALTER TYPE "AiJobDecision" ADD VALUE IF NOT EXISTS 'REVERTED';

ALTER TABLE "ai_jobs"
  ADD COLUMN "appliedUndoData" JSONB,
  ADD COLUMN "revertedVersion" INTEGER,
  ADD COLUMN "revertedAt" TIMESTAMP(3),
  ADD COLUMN "revertedById" TEXT,
  ADD COLUMN "revertReason" TEXT,
  ADD COLUMN "revertIdempotencyKey" TEXT;

ALTER TABLE "ai_jobs"
  ADD CONSTRAINT "ai_jobs_revertedById_fkey"
  FOREIGN KEY ("revertedById") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
