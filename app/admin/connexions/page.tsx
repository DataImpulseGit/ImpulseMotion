import { notFound } from "next/navigation";
import { auth } from "@/auth";
import { isOwner } from "@/lib/owner";
import { ConnectionsPage } from "@/components/admin/connections";

export const metadata = { title: "Connexions", robots: { index: false } };

/** The owner's private page: for anyone else, admins included, it does not exist. */
export default async function Page({ searchParams }: { searchParams: Promise<{ reconnecte?: string; erreur?: string }> }) {
  if (!isOwner(await auth())) notFound();
  const q = await searchParams;
  return <ConnectionsPage justReconnected={q.reconnecte === "hq"} error={typeof q.erreur === "string" ? q.erreur.slice(0, 300) : null} />;
}
