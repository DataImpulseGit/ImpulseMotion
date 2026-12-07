-- Monitoring du tracking (lib/tracking) : contrôle de nuit des sites, de GTM, de GA4, des pixels Meta
-- et de Google Ads. Trois tables nouvelles, aucune table existante modifiée.
-- Idempotent (IF NOT EXISTS) : rejouable sans risque.
CREATE TABLE IF NOT EXISTS "TrackingTarget" (
    "clientId" TEXT NOT NULL,
    "siteUrl" TEXT,
    "ga4PropertyId" TEXT,
    "muted" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TrackingTarget_pkey" PRIMARY KEY ("clientId")
);

CREATE TABLE IF NOT EXISTS "TrackingScan" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "critical" INTEGER NOT NULL DEFAULT 0,
    "warning" INTEGER NOT NULL DEFAULT 0,
    "dataJson" TEXT NOT NULL,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TrackingScan_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "TrackingScan_clientId_day_key" ON "TrackingScan"("clientId", "day");
CREATE INDEX IF NOT EXISTS "TrackingScan_day_idx" ON "TrackingScan"("day");

CREATE TABLE IF NOT EXISTS "TrackingFinding" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "layer" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "missCount" INTEGER NOT NULL DEFAULT 0,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "notifiedAt" TIMESTAMP(3),
    CONSTRAINT "TrackingFinding_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "TrackingFinding_clientId_key_key" ON "TrackingFinding"("clientId", "key");
CREATE INDEX IF NOT EXISTS "TrackingFinding_status_severity_idx" ON "TrackingFinding"("status", "severity");
