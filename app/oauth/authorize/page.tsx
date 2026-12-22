/**
 * /oauth/authorize — a person connects their own Claude (claude.ai, Desktop,
 * Claude Code) to ImpulseMotion: they sign in here, see which app asks, and
 * approve. Staff only. The code goes back to the redirect registered by the
 * client (lib/mcp-server-auth.ts); nothing else is shared.
 */

import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { LogoMark } from "@/components/brand/logo-mark";
import { OAuthError, checkAuthorizeRequest } from "@/lib/mcp-server-auth";
import { AuthorizeButtons } from "./buttons";

export const dynamic = "force-dynamic";
export const metadata = { title: "Connecter Claude à ImpulseMotion" };

type Search = Record<string, string | string[] | undefined>;
const flat = (s: Search) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-ui-bg text-ui-fg flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl border border-ui-line bg-ui-card p-8 space-y-5">
        <div className="flex items-center gap-2"><LogoMark size={26} /><span className="font-medium text-[15px]">ImpulseMotion</span></div>
        {children}
      </div>
    </div>
  );
}

export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Search> }) {
  const q = flat(await searchParams);
  let req;
  try {
    req = await checkAuthorizeRequest(q);
  } catch (e) {
    return (
      <Shell>
        <h1 className="text-xl font-medium">Connexion impossible</h1>
        <p className="text-sm text-ui-fg2">{e instanceof OAuthError ? e.message : "demande invalide"}</p>
      </Shell>
    );
  }

  const session = await auth();
  if (!session?.userId) {
    const here = `/oauth/authorize?${new URLSearchParams(q as Record<string, string>).toString()}`;
    redirect(`/login?callbackUrl=${encodeURIComponent(here)}`);
  }
  const staff = session.baseRole === "admin" || session.baseRole === "consultant";

  return (
    <Shell>
      <div className="space-y-2">
        <h1 className="text-xl font-medium">Connecter {req.clientName} à ImpulseMotion</h1>
        <p className="text-sm text-ui-fg2">
          Connecté en tant que <span className="text-ui-fg">{session.user?.email ?? session.user?.name}</span>.
        </p>
      </div>
      {staff ? (
        <>
          <div className="rounded-xl border border-ui-line bg-ui-bg p-4 text-sm text-ui-fg2 space-y-1.5">
            <p className="text-ui-fg font-medium">{req.clientName} pourra, en votre nom :</p>
            <p>· voir les clients de vos comptes et leurs créas Go / No go ;</p>
            <p>· déposer des créas, les corriger et lire les retours des clients.</p>
            <p className="text-xs text-ui-muted pt-1">Rien d&apos;autre : pas de chiffres, pas de dashboards. L&apos;accès se coupe en retirant le connecteur dans Claude.</p>
          </div>
          <AuthorizeButtons query={Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined)) as Record<string, string>} />
        </>
      ) : (
        <p className="text-sm text-ui-fg2">Ce connecteur est réservé à l&apos;équipe Impulse Analytics.</p>
      )}
    </Shell>
  );
}
