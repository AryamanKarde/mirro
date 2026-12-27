-- AlterEnum: add AI lifecycle activity events
ALTER TYPE "ActivityEventType" ADD VALUE IF NOT EXISTS 'AI_JOB_CREATED';
ALTER TYPE "ActivityEventType" ADD VALUE IF NOT EXISTS 'AI_JOB_CANCELLED';
ALTER TYPE "ActivityEventType" ADD VALUE IF NOT EXISTS 'AI_JOB_APPLIED';
ALTER TYPE "ActivityEventType" ADD VALUE IF NOT EXISTS 'AI_JOB_REJECTED';

-- CreateEnum
CREATE TYPE "AiJobType" AS ENUM (
  'SUMMARIZE_BOARD',
  'EXTRACT_ACTION_ITEMS',
  'CLUSTER_NOTES',
  'GENERATE_DIAGRAM',
  'DESIGN_CRITIQUE',
  'DETECT_THEMES',
  'BRAINSTORM_SUGGESTIONS'
);

-- CreateEnum
CREATE TYPE "AiJobStatus" AS ENUM (
  'QUEUED',
  'PROCESSING',
  'COMPLETED',
  'FAILED',
  'CANCELLED'
);

-- CreateEnum
CREATE TYPE "AiJobDecision" AS ENUM (
  'NONE',
  'PENDING_REVIEW',
  'APPLIED',
  'REJECTED'
);

-- CreateTable
CREATE TABLE "ai_jobs" (
  "id" TEXT NOT NULL,
  "boardId" TEXT NOT NULL,
  "requestedById" TEXT,
  "type" "AiJobType" NOT NULL,
  "status" "AiJobStatus" NOT NULL DEFAULT 'QUEUED',
  "decision" "AiJobDecision" NOT NULL DEFAULT 'NONE',
  "idempotencyKey" TEXT,
  "applyIdempotencyKey" TEXT,
  "prompt" TEXT,
  "selectedObjectIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "baseBoardVersion" INTEGER NOT NULL,
  "baseStateVector" BYTEA,
  "progressMessage" TEXT,
  "bullmqJobId" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  "result" JSONB,
  "proposedOperations" JSONB,
  "model" TEXT,
  "promptTokens" INTEGER,
  "completionTokens" INTEGER,
  "totalTokens" INTEGER,
  "errorCode" TEXT,
  "errorMessage" TEXT,
  "appliedVersion" INTEGER,
  "appliedObjectIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "appliedAt" TIMESTAMP(3),
  "appliedById" TEXT,
  "rejectedAt" TIMESTAMP(3),
  "rejectedById" TEXT,
  "rejectionReason" TEXT,
  "cancelledAt" TIMESTAMP(3),
  "cancelledById" TEXT,
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ai_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_jobs_boardId_requestedById_idempotencyKey_key"
  ON "ai_jobs"("boardId", "requestedById", "idempotencyKey");

CREATE INDEX "ai_jobs_boardId_createdAt_idx" ON "ai_jobs"("boardId", "createdAt");
CREATE INDEX "ai_jobs_boardId_status_idx" ON "ai_jobs"("boardId", "status");
CREATE INDEX "ai_jobs_requestedById_status_idx" ON "ai_jobs"("requestedById", "status");

-- AddForeignKey
ALTER TABLE "ai_jobs"
  ADD CONSTRAINT "ai_jobs_boardId_fkey"
  FOREIGN KEY ("boardId") REFERENCES "boards"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_jobs"
  ADD CONSTRAINT "ai_jobs_requestedById_fkey"
  FOREIGN KEY ("requestedById") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ai_jobs"
  ADD CONSTRAINT "ai_jobs_appliedById_fkey"
  FOREIGN KEY ("appliedById") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ai_jobs"
  ADD CONSTRAINT "ai_jobs_rejectedById_fkey"
  FOREIGN KEY ("rejectedById") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ai_jobs"
  ADD CONSTRAINT "ai_jobs_cancelledById_fkey"
  FOREIGN KEY ("cancelledById") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
