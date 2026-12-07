import { Suspense } from "react";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { isStaff } from "@/lib/auth-helpers";

export const dynamic = "force-dynamic";

// Staff only: proxy.ts keeps /tracking out of the clients' prefixes; checked again here before anything is rendered.
export default async function TrackingLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session?.userId) redirect("/login");
  if (!isStaff(session)) redirect("/d");
  return <Suspense fallback={<div className="p-6 text-sm text-ui-muted">Chargement…</div>}>{children}</Suspense>;
}
