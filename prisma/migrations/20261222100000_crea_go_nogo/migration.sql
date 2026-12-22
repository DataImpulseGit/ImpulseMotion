-- Créas Go / No go + serveur MCP ImpulseMotion (additif uniquement)
ALTER TABLE "DashboardMember" ADD COLUMN "creaReview" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "CreaReviewItem" (
    "id" TEXT NOT NULL,
    "dashboardId" TEXT NOT NULL,
    "code" TEXT NOT NULL DEFAULT '',
    "wave" TEXT NOT NULL DEFAULT '',
    "month" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "concept" TEXT NOT NULL DEFAULT '',
    "angle" TEXT NOT NULL DEFAULT '',
    "inspiLabel" TEXT NOT NULL DEFAULT '',
    "inspiLinksJson" TEXT NOT NULL DEFAULT '[]',
    "mediaJson" TEXT NOT NULL DEFAULT '[]',
    "verdict" TEXT,
    "verdictAt" TIMESTAMP(3),
    "verdictByName" TEXT NOT NULL DEFAULT '',
    "teamStatus" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL DEFAULT 'app',
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CreaReviewItem_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CreaReviewItem_dashboardId_month_idx" ON "CreaReviewItem"("dashboardId", "month");
ALTER TABLE "CreaReviewItem" ADD CONSTRAINT "CreaReviewItem_dashboardId_fkey" FOREIGN KEY ("dashboardId") REFERENCES "Dashboard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CreaReviewEvent" (
    "id" TEXT NOT NULL,
    "dashboardId" TEXT NOT NULL,
    "itemId" TEXT,
    "userId" TEXT NOT NULL,
    "userName" TEXT NOT NULL DEFAULT '',
    "userRole" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL,
    "verdict" TEXT,
    "comment" TEXT NOT NULL DEFAULT '',
    "done" BOOLEAN NOT NULL DEFAULT false,
    "doneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CreaReviewEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CreaReviewEvent_dashboardId_createdAt_idx" ON "CreaReviewEvent"("dashboardId", "createdAt");
CREATE INDEX "CreaReviewEvent_itemId_createdAt_idx" ON "CreaReviewEvent"("itemId", "createdAt");
ALTER TABLE "CreaReviewEvent" ADD CONSTRAINT "CreaReviewEvent_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "CreaReviewItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "McpServerClient" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "redirectUrisJson" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpServerClient_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "McpServerToken" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "redirectUri" TEXT,
    "codeChallenge" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpServerToken_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "McpServerToken_tokenHash_key" ON "McpServerToken"("tokenHash");
CREATE INDEX "McpServerToken_userId_idx" ON "McpServerToken"("userId");
CREATE INDEX "McpServerToken_expiresAt_idx" ON "McpServerToken"("expiresAt");
