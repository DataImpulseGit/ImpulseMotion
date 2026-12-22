/**
 * /go-no-go — the Créas Go / No go boards of the person: a client opened to
 * one goes straight to it; the staff see the clients of their scope.
 */

import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { ClientLogo } from "@/components/gonogo/client-logo";
import { isStaffRole, listGonogoBoards } from "@/lib/gonogo";

export const metadata = { title: "Créas Go / No go" };

export default async function GonogoIndex() {
  const session = await auth();
  if (!session?.userId) redirect("/login?callbackUrl=/go-no-go");
  const boards = await listGonogoBoards({ userId: session.userId, role: session.role });
  const staff = isStaffRole(session.role);
  if (!staff && boards.length === 1) redirect(`/go-no-go/${boards[0].id}`);
  const shown = staff ? [...boards].sort((a, b) => b.toReview - a.toReview || b.total - a.total || a.name.localeCompare(b.name)) : boards;

  return (
    <div className="max-w-3xl mx-auto px-6 py-10 space-y-6">
      <div>
        <h1 className="text-3xl font-normal text-ui-fg">Créas Go / No go</h1>
        <p className="text-[15px] text-ui-fg2 mt-2">
          {staff
            ? "Chaque créa est validée par le consultant en charge, puis par le client. Déposez-les ici ou depuis votre Claude (connecteur ImpulseMotion)."
            : "Les créas à valider avant leur mise en ligne."}
        </p>
      </div>
      <div className="border-t border-ui-line">
        {shown.map((b) => (
          <Link key={b.id} href={`/go-no-go/${b.id}`} className="group flex items-center justify-between gap-4 h-14 px-1 border-b border-ui-line">
            <span className="flex items-center gap-3 min-w-0">
              <ClientLogo dashboardId={b.id} name={b.name} size={30} />
              <span className="text-sm text-ui-fg group-hover:text-ui-accent-ink transition-colors truncate">{b.name}</span>
            </span>
            <span className="flex items-center gap-3 text-xs text-ui-muted">
              {b.toReview > 0 && <span className="text-violet-500">{b.toReview} à valider en interne</span>}
              {b.total === 0 ? (b.toReview === 0 && <span>aucune créa</span>) : (
                <>
                  {b.pending > 0 && <span className="text-amber-500">{b.pending} en attente</span>}
                  {b.revoir > 0 && <span>{b.revoir} à revoir</span>}
                  {b.ok > 0 && <span className="text-emerald-500">{b.ok} validée{b.ok > 1 ? "s" : ""}</span>}
                  {b.non > 0 && <span className="text-rose-500">{b.non} no go</span>}
                </>
              )}
              <span aria-hidden>→</span>
            </span>
          </Link>
        ))}
        {shown.length === 0 && <p className="text-sm text-ui-fg2 py-6">Aucun espace de validation ne vous est encore ouvert.</p>}
      </div>
    </div>
  );
}
