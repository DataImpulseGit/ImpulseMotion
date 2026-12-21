-- OAuth connection of a client bot's MCP server (Zoho MCP refuses a bare URL).
ALTER TABLE "BotMcpServer" ADD COLUMN IF NOT EXISTS "oauthEnc" TEXT;
ALTER TABLE "BotMcpServer" ADD COLUMN IF NOT EXISTS "oauthConnectedAt" TIMESTAMP(3);
