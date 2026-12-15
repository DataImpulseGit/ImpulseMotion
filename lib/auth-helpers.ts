import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { isOwner } from "@/lib/owner";

export async function requireSession() {
  const session = await auth();
  if (!session?.userId) {
    return { error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) } as const;
  }
  return { session } as const;
}

/** Staff = admin or consultant. Consultants have every staff capability except
 *  user & ACL management, which stays admin-only (requireAdmin). */
export async function requireStaff() {
  const session = await auth();
  if (!session?.userId) {
    return { error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) } as const;
  }
  if (session.role !== "admin" && session.role !== "consultant") {
    return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as const;
  }
  return { session } as const;
}

/** True for admin or consultant sessions (same scope as requireStaff). */
export function isStaff(session: { role?: string | null } | null | undefined): boolean {
  return session?.role === "admin" || session?.role === "consultant";
}

/** People management and AI subscriptions: the person must really be an admin (lib/roles.ts). */
export async function requireRealAdmin() {
  const session = await auth();
  if (!session?.userId) {
    return { error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) } as const;
  }
  if (session.baseRole !== "admin") {
    return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as const;
  }
  return { session } as const;
}

export async function requireAdmin() {
  const session = await auth();
  if (!session?.userId) {
    return { error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) } as const;
  }
  if (session.role !== "admin") {
    return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as const;
  }
  return { session } as const;
}

/** The connections of the server (/admin/connexions): the owner alone, not every admin (lib/owner.ts).
 *  Anyone else gets a 404: the page is not advertised. */
export async function requireOwner() {
  const session = await auth();
  if (!session?.userId || !isOwner(session)) {
    return { error: NextResponse.json({ error: "not found" }, { status: 404 }) } as const;
  }
  return { session } as const;
}
