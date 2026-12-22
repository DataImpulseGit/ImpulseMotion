-- Go / No go consultant avant le client, consultants en charge (Slack), logos (additif uniquement)
ALTER TABLE "CreaReviewEvent" ADD COLUMN "internal" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "notifiedAt" TIMESTAMP(3);

-- Les créas déjà déposées restent chez le client ; les suivantes passent d'abord par le consultant.
ALTER TABLE "CreaReviewItem" ADD COLUMN "stage" TEXT NOT NULL DEFAULT 'client',
  ADD COLUMN "internalVerdict" TEXT,
  ADD COLUMN "internalAt" TIMESTAMP(3),
  ADD COLUMN "internalByName" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "sharedAt" TIMESTAMP(3);
UPDATE "CreaReviewItem" SET "sharedAt" = "createdAt";
ALTER TABLE "CreaReviewItem" ALTER COLUMN "stage" SET DEFAULT 'internal';

CREATE TABLE "ClientFollower" (
    "id" TEXT NOT NULL,
    "dashboardId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ClientFollower_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ClientFollower_dashboardId_userId_key" ON "ClientFollower"("dashboardId", "userId");
CREATE INDEX "ClientFollower_userId_idx" ON "ClientFollower"("userId");
ALTER TABLE "ClientFollower" ADD CONSTRAINT "ClientFollower_dashboardId_fkey" FOREIGN KEY ("dashboardId") REFERENCES "Dashboard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClientFollower" ADD CONSTRAINT "ClientFollower_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ClientLogo" (
    "dashboardId" TEXT NOT NULL,
    "mime" TEXT NOT NULL DEFAULT '',
    "data" BYTEA,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ClientLogo_pkey" PRIMARY KEY ("dashboardId")
);
ALTER TABLE "ClientLogo" ADD CONSTRAINT "ClientLogo_dashboardId_fkey" FOREIGN KEY ("dashboardId") REFERENCES "Dashboard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
