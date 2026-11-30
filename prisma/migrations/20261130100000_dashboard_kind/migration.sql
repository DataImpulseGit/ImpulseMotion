-- Dashboards consultant : même moteur (widgets + copilote) que les dashboards client,
-- réservés au staff. Colonne ajoutée avec une valeur par défaut : aucune ligne existante ne change.
-- Idempotent (IF NOT EXISTS) : la colonne a été posée à la main sur la base avant le déploiement pour la recette.
ALTER TABLE "Dashboard" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'client';
CREATE INDEX IF NOT EXISTS "Dashboard_kind_idx" ON "Dashboard"("kind");
