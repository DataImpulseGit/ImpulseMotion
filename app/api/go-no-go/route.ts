/**
 * GET /api/go-no-go — the Créas Go / No go boards the person may open, with
 * counts (staff: the clients of their scope; a client: the ones opened to them).
 */

import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { listGonogoBoards } from "@/lib/gonogo";

export async function GET() {
  const session = await auth();
  if (!session?.userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const boards = await listGonogoBoards({ userId: session.userId, role: session.role });
  return NextResponse.json({ boards });
}
