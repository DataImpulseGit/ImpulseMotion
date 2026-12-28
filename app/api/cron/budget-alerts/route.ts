/** GET /api/cron/budget-alerts — private Slack messages when a client's monthly budget is exceeded (lib/budget-alerts.ts), 4 times a day. */

import { NextRequest, NextResponse } from "next/server";
import { checkCronAuth } from "@/lib/cron-auth";
import { runBudgetAlerts } from "@/lib/budget-alerts";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!checkCronAuth(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    return NextResponse.json(await runBudgetAlerts({ deadline: Date.now() + 200_000 }));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
