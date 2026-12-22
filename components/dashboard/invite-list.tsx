type Invite = { email: string; tempPassword: string };

/** Temp passwords of logins just created — shown once, to hand over. */
export function InviteList({ invites }: { invites: Invite[] }) {
  if (invites.length === 0) return null;
  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 space-y-1">
      <p className="text-xs font-medium text-amber-300">Comptes créés — mots de passe temporaires (affichés une seule fois)</p>
      {invites.map((i) => (
        <p key={i.email} className="text-xs text-ui-fg2 font-mono break-all">
          {i.email} · {i.tempPassword}
        </p>
      ))}
    </div>
  );
}
