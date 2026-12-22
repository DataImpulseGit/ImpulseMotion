/**
 * GET /api/go-no-go/[dashboardId]/media/[file] — a file of a creative of the
 * board: the access is checked (lib/gonogo.ts), then the browser is sent to a
 * short-lived signed link of the relay (Range requests for the videos are
 * served there). A client never gets a file still with the consultant. Only a file that belongs to a creative of this board.
 */

import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { GonogoError, gonogoAccess, signedReadUrl, FILE_RE } from "@/lib/gonogo";

type Ctx = { params: Promise<{ dashboardId: string; file: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const session = await auth();
  if (!session?.userId) return new NextResponse("401", { status: 401 });
  const { dashboardId, file } = await params;
  if (!FILE_RE.test(file)) return new NextResponse("404", { status: 404 });
  let canManage = false;
  try {
    ({ canManage } = await gonogoAccess({ userId: session.userId, role: session.role }, dashboardId));
  } catch (e) {
    if (e instanceof GonogoError) return new NextResponse(String(e.status), { status: e.status });
    throw e;
  }
  const owned = await prisma.creaReviewItem.count({ where: { dashboardId, ...(canManage ? {} : { stage: "client", deletedAt: null }), mediaJson: { contains: `"${file}"` } } });
  if (!owned) return new NextResponse("404", { status: 404 });
  const res = NextResponse.redirect(signedReadUrl(file, 2 * 3600), 302);
  res.headers.set("Cache-Control", "private, max-age=1800");
  return res;
}
