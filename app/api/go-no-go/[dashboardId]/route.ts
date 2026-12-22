/**
 * GET  /api/go-no-go/[dashboardId] — the board (creatives, verdicts, history).
 * POST /api/go-no-go/[dashboardId] — one action:
 *   { action: "verdict", itemId, verdict: "ok"|"revoir"|"non"|"", comment?, stage? }   consultant in charge, then client
 *   { action: "recall", itemId }                                                consultant in charge: takes it back from the client
 *   { action: "comment", itemId | null, comment }                               client or staff (null = general)
 *   { action: "done", eventId, done }                                           staff: comment « intégré »
 *   { action: "fixed", itemId, note? }                                          staff: « corrigée, à revalider »
 *   { action: "update", itemId, fields }                                        staff
 *   { action: "delete", itemId }                                                staff
 *   { action: "upload-link", filename }                                         staff: signed link to send a file
 *   { action: "create", fields, media: [{ upload_id | url, label }] }           staff
 * Every rule is in lib/gonogo.ts (access checked there on each call).
 */

import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import {
  GonogoError, loadBoard, setVerdict, recallItem, addComment, setCommentDone, updateItem, deleteItem, createItem,
  newFileName, signedUploadUrl, ingestMedia, gonogoAccess, type GonogoUser, type MediaSource,
} from "@/lib/gonogo";

export const maxDuration = 300;
type Ctx = { params: Promise<{ dashboardId: string }> };

async function viewer(): Promise<GonogoUser | null> {
  const session = await auth();
  if (!session?.userId) return null;
  return { userId: session.userId, role: session.role, name: session.user?.name ?? null, email: session.user?.email ?? null };
}

function fail(e: unknown) {
  if (e instanceof GonogoError) return NextResponse.json({ error: e.message }, { status: e.status });
  throw e;
}

export async function GET(_req: NextRequest, { params }: Ctx) {
  const user = await viewer();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { dashboardId } = await params;
  try { return NextResponse.json(await loadBoard(user, dashboardId)); } catch (e) { return fail(e); }
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const user = await viewer();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { dashboardId } = await params;
  const b = await req.json().catch(() => ({}));
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  try {
    switch (b?.action) {
      case "verdict": await setVerdict(user, dashboardId, str(b.itemId), str(b.verdict), str(b.comment), str(b.stage)); break;
      case "recall": await recallItem(user, dashboardId, str(b.itemId)); break;
      case "comment": await addComment(user, dashboardId, b.itemId ? str(b.itemId) : null, str(b.comment)); break;
      case "done": await setCommentDone(user, dashboardId, str(b.eventId), b.done !== false); break;
      case "fixed": await updateItem(user, dashboardId, str(b.itemId), {}, { markFixed: true, note: str(b.note) }); break;
      case "update": await updateItem(user, dashboardId, str(b.itemId), b.fields ?? {}); break;
      case "delete": await deleteItem(user, dashboardId, str(b.itemId)); break;
      case "upload-link": {
        const a = await gonogoAccess(user, dashboardId);
        if (!a.canManage) throw new GonogoError("réservé à l'équipe", 403);
        const { file, kind } = newFileName(str(b.filename) || str(b.type));
        return NextResponse.json({ upload_id: file, kind, upload_url: signedUploadUrl(file) });
      }
      case "create": {
        const a = await gonogoAccess(user, dashboardId);
        if (!a.canManage) throw new GonogoError("réservé à l'équipe", 403);
        const list: MediaSource[] = Array.isArray(b.media) ? b.media.slice(0, 12) : [];
        const media = [];
        for (const [i, m] of list.entries()) media.push(await ingestMedia(m, `Visuel ${i + 1}`));
        const item = await createItem(user, dashboardId, b.fields ?? {}, media, "app");
        return NextResponse.json({ ok: true, id: item.id });
      }
      default: return NextResponse.json({ error: "action inconnue" }, { status: 400 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) { return fail(e); }
}
