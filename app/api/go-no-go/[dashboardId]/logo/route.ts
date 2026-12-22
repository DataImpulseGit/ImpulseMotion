/** GET /api/go-no-go/[dashboardId]/logo — the client's logo (lib/client-logo.ts), for whoever may open the board; 404 = none. */

import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { GonogoError, gonogoAccess } from "@/lib/gonogo";
import { clientLogo } from "@/lib/client-logo";

type Ctx = { params: Promise<{ dashboardId: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const session = await auth();
  if (!session?.userId) return new NextResponse("401", { status: 401 });
  try {
    const { dashboard } = await gonogoAccess({ userId: session.userId, role: session.role }, (await params).dashboardId);
    const logo = await clientLogo(dashboard);
    if (!logo) return new NextResponse("404", { status: 404, headers: { "Cache-Control": "private, max-age=3600" } });
    return new NextResponse(Buffer.from(logo.data), {
      headers: { "Content-Type": logo.mime, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400" },
    });
  } catch (e) {
    if (e instanceof GonogoError) return new NextResponse(String(e.status), { status: e.status });
    throw e;
  }
}
