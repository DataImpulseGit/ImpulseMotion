"use client";

/**
 * « Partager », inside the monthly card: who gets the deck, with which right.
 * Mo may have filled it in from what was said; nothing leaves before the click
 * on « Donner l'accès », and the server reads the same rules again
 * (lib/mo/monthly-share.ts). Addresses outside the agency are shown apart, with
 * their domain: one misheard letter gives a client's deck to somebody else.
 */

import { useState } from "react";
import { AlertTriangle, Loader2, UserPlus, X } from "lucide-react";
import type { DeckRole, MonthlyDoc } from "@/lib/mo/monthly";
import { SHARE_MAX, domainOf, emailsIn, splitByAgency } from "@/lib/mo/monthly-emails";
import { domainsLabel, externalRefusal } from "@/lib/mo/monthly-share";
import type { MonthlyOp } from "@/components/mo/monthly-card";

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

export function MonthlySharePanel({ doc, busy, onOp }: { doc: MonthlyDoc; busy: boolean; onOp: (op: MonthlyOp) => void }) {
  const draft = doc.share; const deckId = doc.deck?.id;
  const [typed, setTyped] = useState("");
  const [wrong, setWrong] = useState<string | null>(null);
  // Read again for another deck or other people: the tick answers for what is on screen, not for what comes next.
  const asked = `${deckId}:${draft?.emails.join(",") ?? ""}`;
  const [reviewedFor, setReviewedFor] = useState<string | null>(null);
  if (!draft || !doc.deck) return null;
  const { emails, role } = draft;
  const reviewed = reviewedFor === asked;
  const { internal, external } = splitByAgency(emails);
  const put = (next: { emails?: string[]; role?: DeckRole }) => onOp({ edit: { share: { emails, role, ...next } } });
  const add = () => {
    const text = typed.trim(); if (!text) return;
    const found = emailsIn(text);
    if (!found.length) { setWrong(`« ${text.slice(0, 60)} » n'est pas une adresse complète.`); return; }
    const all = [...new Set([...emails, ...found])];
    setWrong(all.length > SHARE_MAX ? `${SHARE_MAX} adresses au plus à la fois.` : null);
    setTyped(""); put({ emails: all.slice(0, SHARE_MAX) });
  };
  const refusal = external.length ? externalRefusal(doc, reviewed) : null;
  const onlyTick = external.length > 0 && !reviewed && externalRefusal(doc, true) === null;
  const pill = (e: string, out: boolean) => (
    <span key={e} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] text-ui-fg ${out ? "border-ui-warn" : "border-ui-line bg-ui-card"}`}>
      {out ? <span>{e.slice(0, e.length - domainOf(e).length)}<strong>{domainOf(e)}</strong></span> : e}
      <button type="button" aria-label={`Retirer ${e}`} onClick={() => put({ emails: emails.filter((x) => x !== e) })} className="rounded-full p-0.5 text-ui-muted hover:text-ui-fg"><X className="h-3 w-3" /></button>
    </span>
  );
  return (
    <section data-monthly-share aria-label="Partager le Google Slides" className="flex flex-col gap-2.5 rounded-xl border border-ui-line-strong bg-ui-raised p-3 text-[12px] text-ui-fg">
      <div className="flex items-center justify-between font-semibold">Partager le Google Slides
        <button type="button" onClick={() => onOp({ edit: { share: null } })} className="rounded px-1.5 py-0.5 text-[11px] font-normal text-ui-muted hover:text-ui-fg">Annuler</button>
      </div>
      {!deckId ? <p className="text-ui-fg2">Ce Slides date d&apos;avant le partage : clique sur « Mettre à jour », puis partage-le.</p> : (
        <>
          <div className="flex flex-wrap gap-2">
            <input value={typed} onChange={(e) => { setTyped(e.target.value); setWrong(null); }} onBlur={add} placeholder="prenom@client.fr" aria-label="Adresse à ajouter" inputMode="email" autoComplete="off"
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === "," || e.key === ";") { e.preventDefault(); add(); } }}
              className="min-w-[200px] flex-1 rounded-md border border-ui-line bg-ui-bg px-2 py-1.5 outline-none placeholder:text-ui-muted focus:border-ui-accent" />
            <div role="radiogroup" aria-label="Droit donné" className="flex overflow-hidden rounded-md border border-ui-line">
              {([["reader", "Lecture"], ["writer", "Modification"]] as const).map(([r, label]) => (
                <button key={r} type="button" role="radio" aria-checked={role === r} onClick={() => put({ role: r })} className={`px-2.5 py-1.5 text-[11px] ${role === r ? "bg-ui-accent-soft font-semibold text-ui-accent-ink" : "bg-ui-bg text-ui-fg2"}`}>{label}</button>
              ))}
            </div>
          </div>
          {wrong && <p role="alert" className="text-ui-neg">{wrong}</p>}
          {internal.length > 0 && <div className="flex flex-wrap items-center gap-1.5"><span className="text-[11px] text-ui-muted">Agence</span>{internal.map((e) => pill(e, false))}</div>}
          {external.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-lg border border-ui-warn/50 p-2">
              <span className="flex items-center gap-1 text-[11px] font-semibold text-ui-warn"><AlertTriangle className="h-3.5 w-3.5" /> {plural(external.length, "adresse", "adresses")} hors de l&apos;agence : {domainsLabel(external)}</span>
              <div className="flex flex-wrap gap-1.5">{external.map((e) => pill(e, true))}</div>
              <label className="flex items-center gap-2"><input type="checkbox" checked={reviewed} onChange={(e) => setReviewedFor(e.target.checked ? asked : null)} /> J&apos;ai relu le deck</label>
            </div>
          )}
          {draft.errors?.map((e) => <p key={e} role="alert" className="text-ui-neg">{e}</p>)}
          {refusal && !onlyTick && <p className="text-ui-neg">{refusal}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" data-monthly-give disabled={busy || !emails.length || !!refusal} onClick={() => onOp({ share: { emails, role, deckId, reviewed } })}
              className="inline-flex items-center gap-1.5 rounded-full bg-ui-accent px-3 py-1.5 text-[11px] font-semibold text-ui-on-accent disabled:opacity-50">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
              {busy ? "Je donne l'accès…" : emails.length ? `Donner l'accès à ${plural(emails.length, "personne", "personnes")}` : "Donner l'accès"}
            </button>
            <span className="min-w-[220px] flex-1 text-[10px] text-ui-muted">Pas de mail, sauf si l&apos;adresse n&apos;a pas de compte Google : Google lui envoie alors une invitation de data@.</span>
          </div>
        </>
      )}
    </section>
  );
}
