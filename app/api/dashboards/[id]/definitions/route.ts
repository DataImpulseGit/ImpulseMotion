/**
 * The dashboard's own definitions (lib/dashboard-definitions) — staff only.
 *   GET → { definitions, fields } (fields = what a custom KPI can show)
 *   PUT → { definitions } replaces them; the body is parsed tolerantly and the
 *         cleaned result is what is stored and returned.
 *   PATCH → { segments?, metrics?, ratios?, metaWindows?, metaClicks? } adds or
 *         replaces by id (copilot); refused as a whole when anything is unreadable.
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireStaff } from "@/lib/auth-helpers";
import { denyIfDashboardOutOfScope } from "@/lib/dashboard-auth";
import { mergeDefinitions, parseDefinitions } from "@/lib/dashboard-definitions";
import { customFields } from "@/lib/dashboard-custom";

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_BYTES = 200_000;

async function guardFor(id: string) {
  const guard = await requireStaff();
  if ("error" in guard) return { error: guard.error };
  const denied = await denyIfDashboardOutOfScope(guard.session, id);
  return denied ? { error: denied } : { ok: true as const };
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await guardFor(id);
  if ("error" in g) return g.error;
  const dashboard = await prisma.dashboard.findUnique({ where: { id }, select: { definitions: true } });
  if (!dashboard) return NextResponse.json({ error: "not found" }, { status: 404, headers: NO_STORE });
  const definitions = parseDefinitions(dashboard.definitions);
  return NextResponse.json({ definitions, fields: customFields(definitions) }, { headers: NO_STORE });
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await guardFor(id);
  if ("error" in g) return g.error;
  const raw = await req.text();
  if (raw.length > MAX_BYTES) return NextResponse.json({ error: "Définitions trop volumineuses" }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ error: "JSON invalide" }, { status: 400 }); }
  const input = body && typeof body === "object" && "definitions" in body ? (body as { definitions: unknown }).definitions : null;
  if (!input || typeof input !== "object") return NextResponse.json({ error: "definitions requis" }, { status: 400 });
  const definitions = parseDefinitions(input);
  const existing = await prisma.dashboard.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return NextResponse.json({ error: "not found" }, { status: 404 });
  await prisma.dashboard.update({ where: { id }, data: { definitions: JSON.stringify(definitions) } });
  return NextResponse.json({ definitions, fields: customFields(definitions) }, { headers: NO_STORE });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await guardFor(id);
  if ("error" in g) return g.error;
  const raw = await req.text();
  if (raw.length > MAX_BYTES) return NextResponse.json({ error: "Définitions trop volumineuses" }, { status: 413 });
  let patch: unknown;
  try { patch = JSON.parse(raw); } catch { return NextResponse.json({ error: "JSON invalide" }, { status: 400 }); }
  const row = await prisma.dashboard.findUnique({ where: { id }, select: { definitions: true } });
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  const { definitions, problems } = mergeDefinitions(parseDefinitions(row.definitions), patch);
  if (problems.length) return NextResponse.json({ error: problems.join(" ; ") }, { status: 400 });
  await prisma.dashboard.update({ where: { id }, data: { definitions: JSON.stringify(definitions) } });
  return NextResponse.json({ definitions, fields: customFields(definitions) }, { headers: NO_STORE });
}
