-- Connecteurs MCP par bot client (CRM du client, etc.), réglés sur /admin/bots/[id].
-- Une table nouvelle, aucune table existante modifiée. Idempotent (IF NOT EXISTS).
CREATE TABLE IF NOT EXISTS "BotMcpServer" (
    "id" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "urlEnc" TEXT NOT NULL,
    "urlHost" TEXT NOT NULL,
    "transport" TEXT NOT NULL DEFAULT 'http',
    "headerName" TEXT,
    "headerValueEnc" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "allowedToolsJson" TEXT NOT NULL DEFAULT '[]',
    "toolsJson" TEXT NOT NULL DEFAULT '[]',
    "lastCheckedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BotMcpServer_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "BotMcpServer_botId_name_key" ON "BotMcpServer"("botId", "name");
DO $$ BEGIN
  ALTER TABLE "BotMcpServer" ADD CONSTRAINT "BotMcpServer_botId_fkey" FOREIGN KEY ("botId") REFERENCES "ClientBot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
