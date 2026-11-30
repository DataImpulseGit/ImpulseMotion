/**
 * GET /api/cron/dashboard-warm — prepares the dashboards clients open.
 *
 * The default period moves every night, so the first visit of the day used to
 * wait for Meta, Google and TikTok. This pass reads them ahead of the client
 * (lib/dashboard-warm.ts): the page then opens from the cache.
 */

import { NextRequest, NextResponse } from "next/server";
import { checkCronAuth } from "@/lib/cron-auth";
import { warmClientDashboards } from "@/lib/dashboard-warm";

export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!checkCronAuth(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await warmClientDashboards({ deadline: Date.now() + 270_000 }));
}

export async function POST(req: NextRequest) {
  return GET(req);
}
