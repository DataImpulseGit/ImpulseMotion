import Link from "next/link";
import { redirect } from "next/navigation";
import { auth, signOut } from "@/auth";
import { Zap } from "lucide-react";
import { isOwner } from "@/lib/owner";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session?.userId) redirect("/login?callbackUrl=/admin");
  if (session.role !== "admin" && session.role !== "consultant") redirect("/");
  const isAdmin = session.role === "admin";
  const isRealAdmin = session.baseRole === "admin";

  return (
    <div className="min-h-screen bg-ui-bg text-ui-fg">
      <nav className="sticky top-0 z-40 flex items-center justify-between px-6 py-3 bg-ui-bg backdrop-blur-xl border-b border-ui-line">
        <div className="flex items-center gap-6">
          <Link href={isRealAdmin ? "/admin" : "/cockpit"} className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg flex items-center justify-center bg-ui-accent">
              <Zap className="w-3.5 h-3.5 text-ui-fg" />
            </div>
            <span className="font-medium text-sm tracking-tight">Admin · ImpulseMotion</span>
          </Link>
          <div className="flex items-center gap-1 text-sm">
            {isRealAdmin && <AdminNavLink href="/admin">Utilisateurs</AdminNavLink>}
            {isRealAdmin && <AdminNavLink href="/admin/bots">Bots clients</AdminNavLink>}
            {isAdmin && <AdminNavLink href="/admin/usage">Consommation IA</AdminNavLink>}
            {isAdmin && <AdminNavLink href="/admin/quotas">Quotas</AdminNavLink>}
            {isAdmin && <AdminNavLink href="/admin/hq">HQ</AdminNavLink>}
            {isOwner(session) && <AdminNavLink href="/admin/connexions">Connexions</AdminNavLink>}
            <AdminNavLink href="/reports">Rapports IA</AdminNavLink>
            <AdminNavLink href="/admin/alerts/assistant">Alertes</AdminNavLink>
            <AdminNavLink href="/admin/auto-alerts">Alertes automatiques</AdminNavLink>
            <AdminNavLink href="/portfolio">Portfolio</AdminNavLink>
            <span className="mx-2 h-4 w-px bg-ui-raised" />
            <AdminNavLink href="/cockpit" muted>Retour à l&apos;app</AdminNavLink>
          </div>
        </div>
        <form
          action={async () => {
            "use server";
            await signOut({ redirectTo: "/login" });
          }}
        >
          <button
            type="submit"
            className="text-xs font-medium px-3 py-1.5 rounded-lg bg-ui-card hover:bg-ui-raised border border-ui-line text-ui-fg2 transition-colors"
          >
            Déconnexion
          </button>
        </form>
      </nav>
      <main className="px-6 py-8 max-w-6xl mx-auto">{children}</main>
    </div>
  );
}

function AdminNavLink({ href, muted, children }: { href: string; muted?: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
        muted ? "text-ui-muted hover:text-ui-fg2" : "text-ui-fg2 hover:bg-ui-raised hover:text-ui-fg"
      }`}
    >
      {children}
    </Link>
  );
}
