-- A client bot's MCP server can also be offered to the staff assistants.
ALTER TABLE "BotMcpServer" ADD COLUMN IF NOT EXISTS "staffAccess" BOOLEAN NOT NULL DEFAULT false;
