-- Historique des connexions (lib/login-history.ts) : adresse IP de chaque connexion réussie,
-- comparée aux adresses déjà vues pour le compte. Une table nouvelle, aucune table existante modifiée.
-- Idempotent (IF NOT EXISTS) : rejouable sans risque.
CREATE TABLE IF NOT EXISTS "LoginEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ip" TEXT,
    "provider" TEXT NOT NULL,
    "unusual" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LoginEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "LoginEvent_userId_createdAt_idx" ON "LoginEvent"("userId", "createdAt");
