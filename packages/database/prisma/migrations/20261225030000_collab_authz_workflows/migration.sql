-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM (
  'INVITATION_RECEIVED',
  'INVITATION_ACCEPTED',
  'COMMENT_MENTION',
  'COMMENT_REPLY',
  'BOARD_SHARING_CHANGED',
  'BOARD_ACCESS_GRANTED',
  'BOARD_ACCESS_REVOKED',
  'ROLE_CHANGED'
);

-- CreateEnum
CREATE TYPE "ActivityEventType" AS ENUM (
  'WORKSPACE_CREATED',
  'WORKSPACE_UPDATED',
  'WORKSPACE_MEMBER_ADDED',
  'WORKSPACE_MEMBER_ROLES_CHANGED',
  'WORKSPACE_MEMBER_REMOVED',
  'WORKSPACE_OWNERSHIP_TRANSFERRED',
  'BOARD_CREATED',
  'BOARD_UPDATED',
  'BOARD_ACCESS_MODE_CHANGED',
  'BOARD_GRANT_CREATED',
  'BOARD_GRANT_ROLES_CHANGED',
  'BOARD_GRANT_REVOKED',
  'BOARD_ARCHIVED',
  'BOARD_RESTORED',
  'BOARD_DELETED',
  'INVITATION_CREATED',
  'INVITATION_ACCEPTED',
  'INVITATION_REVOKED',
  'SHARE_LINK_CREATED',
  'SHARE_LINK_REVOKED',
  'COMMENT_CREATED',
  'COMMENT_REPLIED',
  'COMMENT_UPDATED',
  'COMMENT_DELETED',
  'COMMENT_RESOLVED',
  'COMMENT_REOPENED'
);

-- AlterTable: allow ephemeral ws_tickets to represent either a user session OR a share link
ALTER TABLE "ws_tickets"
  ALTER COLUMN "userId" DROP NOT NULL,
  ALTER COLUMN "sessionId" DROP NOT NULL,
  ADD COLUMN "shareLinkId" TEXT;

-- CreateIndex
CREATE INDEX "ws_tickets_shareLinkId_expiresAt_idx" ON "ws_tickets"("shareLinkId", "expiresAt");

-- AddForeignKey
ALTER TABLE "ws_tickets"
  ADD CONSTRAINT "ws_tickets_shareLinkId_fkey"
  FOREIGN KEY ("shareLinkId") REFERENCES "share_links"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Enforce exact XOR between user session ticket and anonymous share-link ticket
ALTER TABLE "ws_tickets"
  ADD CONSTRAINT "ws_tickets_principal_check"
  CHECK (
    ("userId" IS NOT NULL AND "sessionId" IS NOT NULL AND "shareLinkId" IS NULL)
    OR
    ("userId" IS NULL AND "sessionId" IS NULL AND "shareLinkId" IS NOT NULL)
  );

-- CreateTable: comments (strictly separate from Yjs board documents)
CREATE TABLE "comments" (
    "id" TEXT NOT NULL,
    "boardId" TEXT NOT NULL,
    "parentId" TEXT,
    "authorId" TEXT,
    "content" TEXT NOT NULL,
    "objectId" TEXT,
    "positionX" DOUBLE PRECISION,
    "positionY" DOUBLE PRECISION,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "editedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "comments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "comments_position_pair_check" CHECK (("positionX" IS NULL) = ("positionY" IS NULL))
);

-- CreateTable: comment_mentions
CREATE TABLE "comment_mentions" (
    "id" TEXT NOT NULL,
    "commentId" TEXT NOT NULL,
    "mentionedUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "comment_mentions_pkey" PRIMARY KEY ("id")
);

-- CreateTable: notifications
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actorId" TEXT,
    "type" "NotificationType" NOT NULL,
    "workspaceId" TEXT,
    "boardId" TEXT,
    "commentId" TEXT,
    "invitationId" TEXT,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "metadata" JSONB,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable: activity_events
CREATE TABLE "activity_events" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "boardId" TEXT,
    "actorId" TEXT,
    "targetUserId" TEXT,
    "type" "ActivityEventType" NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "activity_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "comments_boardId_parentId_createdAt_idx" ON "comments"("boardId", "parentId", "createdAt");
CREATE INDEX "comments_boardId_objectId_idx" ON "comments"("boardId", "objectId");
CREATE INDEX "comments_boardId_resolvedAt_idx" ON "comments"("boardId", "resolvedAt");

CREATE UNIQUE INDEX "comment_mentions_commentId_mentionedUserId_key" ON "comment_mentions"("commentId", "mentionedUserId");
CREATE INDEX "comment_mentions_mentionedUserId_idx" ON "comment_mentions"("mentionedUserId");

CREATE INDEX "notifications_userId_readAt_createdAt_idx" ON "notifications"("userId", "readAt", "createdAt");
CREATE INDEX "notifications_userId_createdAt_idx" ON "notifications"("userId", "createdAt");

CREATE INDEX "activity_events_workspaceId_createdAt_idx" ON "activity_events"("workspaceId", "createdAt");
CREATE INDEX "activity_events_boardId_createdAt_idx" ON "activity_events"("boardId", "createdAt");
CREATE INDEX "activity_events_actorId_createdAt_idx" ON "activity_events"("actorId", "createdAt");

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "boards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "comments" ADD CONSTRAINT "comments_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "comments" ADD CONSTRAINT "comments_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "comments" ADD CONSTRAINT "comments_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "comment_mentions" ADD CONSTRAINT "comment_mentions_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "comment_mentions" ADD CONSTRAINT "comment_mentions_mentionedUserId_fkey" FOREIGN KEY ("mentionedUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "notifications" ADD CONSTRAINT "notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "boards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "comments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "invitations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "boards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
