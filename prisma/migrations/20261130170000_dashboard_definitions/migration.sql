-- Définitions propres à un dashboard (segments, métriques, ratios) : reprises de l'outil de reporting de l'agence.
-- Colonne ajoutée avec une valeur par défaut : aucune ligne existante ne change. Rejouable sans risque.
ALTER TABLE "Dashboard" ADD COLUMN IF NOT EXISTS "definitions" TEXT NOT NULL DEFAULT '{}';
