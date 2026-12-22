/** GET /api/cron/gonogo-notify — Slack messages of the clients' Go / No go steps (lib/gonogo-notify.ts), every minute. */

import { NextRequest, NextResponse } from "next/server";
import { checkCronAuth } from "@/lib/cron-auth";
import { notifyGonogo } from "@/lib/gonogo-notify";

export const maxDuration = 120;
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!checkCronAuth(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await notifyGonogo());
}
