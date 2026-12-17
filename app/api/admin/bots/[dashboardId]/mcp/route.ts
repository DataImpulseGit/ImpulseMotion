import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRealAdmin } from "@/lib/auth-helpers";
import { encryptSecret, hasSecretsKey } from "@/lib/secrets";
import { BOT_MCP_HEADER_RE, BOT_MCP_MAX_PER_BOT, botMcpName, checkBotMcpUrl } from "@/lib/bot-mcp";
import { botIdOf, mcpSelect, serializeMcp } from "./shared";

type Ctx = { params: Promise<{ dashboardId: string }> };

/** Connecteurs MCP du bot (sans adresse ni clé). */
export async function GET(_req: Request, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { dashboardId } = await params;
  const botId = await botIdOf(dashboardId);
  if (!botId) return NextResponse.json({ servers: [] });
  const rows = await prisma.botMcpServer.findMany({ where: { botId }, orderBy: { createdAt: "asc" }, select: mcpSelect });
  return NextResponse.json({ servers: rows.map(serializeMcp) });
}

/** Ajout : { label, url, description?, headerName?, headerValue? }. Aucun outil autorisé tant qu'on n'a pas testé et coché. */
export async function POST(req: Request, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { dashboardId } = await params;
  const botId = await botIdOf(dashboardId);
  if (!botId) return NextResponse.json({ error: "bot non configuré : enregistrez d'abord le bot" }, { status: 404 });
  if (!hasSecretsKey()) return NextResponse.json({ error: "SOURCE_SECRETS_KEY absente du serveur : impossible de stocker la clé chiffrée." }, { status: 500 });

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const label = typeof body.label === "string" ? body.label.trim() : "";
  if (!label) return NextResponse.json({ error: "Donnez un nom au connecteur (ex. Zoho CRM)." }, { status: 400 });
  const checked = checkBotMcpUrl(typeof body.url === "string" ? body.url : "");
  if ("error" in checked) return NextResponse.json({ error: checked.error }, { status: 400 });
  const headerName = typeof body.headerName === "string" && body.headerName.trim() ? body.headerName.trim() : null;
  const headerValue = typeof body.headerValue === "string" && body.headerValue.trim() ? body.headerValue.trim() : null;
  if (headerName && !BOT_MCP_HEADER_RE.test(headerName)) return NextResponse.json({ error: "Nom d'en-tête invalide (lettres, chiffres, tirets)." }, { status: 400 });
  if (!!headerName !== !!headerValue) return NextResponse.json({ error: "Renseignez le nom ET la valeur de l'en-tête, ou aucun des deux." }, { status: 400 });

  const count = await prisma.botMcpServer.count({ where: { botId } });
  if (count >= BOT_MCP_MAX_PER_BOT) return NextResponse.json({ error: `${BOT_MCP_MAX_PER_BOT} connecteurs au plus par bot.` }, { status: 400 });
  const name = botMcpName(label);
  if (await prisma.botMcpServer.findUnique({ where: { botId_name: { botId, name } }, select: { id: true } })) {
    return NextResponse.json({ error: `Un connecteur « ${name} » existe déjà pour ce bot.` }, { status: 409 });
  }
  const row = await prisma.botMcpServer.create({
    data: {
      botId,
      name,
      description: typeof body.description === "string" ? body.description.trim().slice(0, 300) : "",
      urlEnc: encryptSecret(checked.url.toString()),
      urlHost: checked.url.host,
      headerName,
      headerValueEnc: headerValue ? encryptSecret(headerValue) : null,
    },
    select: mcpSelect,
  });
  return NextResponse.json({ server: serializeMcp(row) });
}
