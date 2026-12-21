import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { finishBotMcpOAuth } from "@/lib/bot-mcp-oauth";
import { appUrl } from "@/lib/app-url";
import { runMcpTest } from "@/app/api/admin/bots/[dashboardId]/mcp/shared";

export const maxDuration = 60;

/**
 * Retour de la page de consentement d'un serveur MCP (Zoho…) : échange le
 * code, garde les jetons, relit aussitôt les outils, puis renvoie sur la page
 * du bot avec le résultat (?mcpOauth=ok ou le message d'erreur).
 *
 * Route publique (proxy.ts) : le retour arrive parfois sans la session
 * ImpulseMotion (autre adresse de l'app, cookies). La sécurité tient au
 * « state » : 144 bits aléatoires, liés au connecteur, à usage unique,
 * valables 15 minutes, posés par un admin qui a cliqué « Connecter ».
 */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const state = u.searchParams.get("state") ?? "";
  const code = u.searchParams.get("code") ?? "";
  const denied = u.searchParams.get("error_description") || u.searchParams.get("error");
  const back = (dashboardId: string | undefined, result: string) =>
    NextResponse.redirect(`${appUrl()}${dashboardId ? `/admin/bots/${dashboardId}` : "/admin/bots"}?mcpOauth=${encodeURIComponent(result)}`);
  if (denied || !code) {
    const id = state.split(".")[0];
    const row = id ? await prisma.botMcpServer.findUnique({ where: { id }, select: { bot: { select: { dashboardId: true } } } }) : null;
    return back(row?.bot.dashboardId, `Connexion refusée par le serveur${denied ? ` : ${denied.slice(0, 150)}` : ""}.`);
  }
  const r = await finishBotMcpOAuth(state, code);
  if ("error" in r) return back(r.dashboardId, r.error);
  const id = state.split(".")[0];
  const t = await runMcpTest(id);
  return back(r.dashboardId, "error" in t && t.error ? `Connecté, mais le test a échoué : ${t.error}` : "ok");
}
