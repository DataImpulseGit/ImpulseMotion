"use client";

/**
 * What Mo prepared for HQ, on its card: every field of the call exactly as it
 * would leave (plain text, nothing interpreted, nothing left out), and the two
 * buttons. The click carries the digest of what is shown here
 * (lib/mo/hq-write.ts).
 */

import { useEffect, useState } from "react";
import { Check, Loader2, X } from "lucide-react";
import { HQ_WRITE_LOST_MS, hqOutcomeUnknown, type MoHqDraft } from "@/lib/mo/model";

const LABELS: Record<string, string> = {
  company: "Espace", project: "Dossier", slug: "Nom", title: "Titre", name: "Nom", path: "Fichier", content: "Texte", body: "Texte", description: "Description",
  instructionText: "Texte", tags: "Étiquettes", skillUid: "Skill", expectedEtag: "Version lue", expectedContentHash: "Version lue",
};
const textOf = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v, null, 2));

/** True once a write has been « en cours » for too long to still answer. */
function useOutcomeUnknown(draft: MoHqDraft): boolean {
  const [, tick] = useState(0);
  const unknown = hqOutcomeUnknown(draft);
  useEffect(() => {
    if (draft.status !== "writing" || unknown) return;
    const t = window.setTimeout(() => tick((n) => n + 1), HQ_WRITE_LOST_MS + 1000);
    return () => window.clearTimeout(t);
  }, [draft.status, unknown]);
  return unknown;
}

export function HqDraftBody({ draft, busy, onConfirm, onCancel }: { draft: MoHqDraft; busy: boolean; onConfirm?: (digest: string) => void; onCancel?: () => void }) {
  const fields = Object.entries(draft.args).map(([k, v]) => ({ key: k, label: LABELS[k] ?? k, text: textOf(v) }));
  const isShort = (t: string) => t.length <= 90 && !t.includes("\n");
  const unknown = useOutcomeUnknown(draft);
  const state = unknown ? { text: "Résultat inconnu, vérifie dans HQ", cls: "text-rose-300" } : draft.replacedBy ? { text: "Remplacé par une version corrigée", cls: "text-ui-muted" } : draft.status === "done" ? { text: "Enregistré dans HQ", cls: "text-emerald-300" } : draft.status === "failed" ? { text: "Échec de l'enregistrement", cls: "text-rose-300" }
    : draft.status === "cancelled" ? { text: "Annulé, rien n'a été écrit", cls: "text-ui-muted" } : draft.status === "writing" ? { text: "Enregistrement en cours", cls: "text-amber-200" } : { text: "Pas encore écrit dans HQ", cls: "text-amber-200" };
  return (
    <div className="flex flex-col gap-2.5 text-[12px]" onPointerDown={(e) => e.stopPropagation()}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[11px]">
        <dt className="text-ui-muted">État</dt><dd className={state.cls}>{state.text}</dd>
        {fields.filter((f) => isShort(f.text)).map((f) => <div key={f.key} className="contents"><dt className="text-ui-muted">{f.label}</dt><dd className="min-w-0 break-words text-ui-fg">{f.text}</dd></div>)}
      </dl>
      {fields.filter((f) => !isShort(f.text)).map((f) => (
        <div key={f.key}>
          <div className="text-[10px] text-ui-muted">{f.label}</div>
          <div className="mo-scroll mt-0.5 max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-ui-line bg-ui-raised px-2.5 py-1.5 text-ui-fg">{f.text}</div>
        </div>
      ))}
      {draft.error && <div className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">{draft.error}</div>}
      {draft.status === "to_confirm" && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button type="button" disabled={busy || !onConfirm} onClick={() => onConfirm?.(draft.digest)} className="inline-flex items-center gap-1.5 rounded-full bg-ui-accent px-3.5 py-1.5 text-[12px] font-medium text-ui-on-accent hover:brightness-110 disabled:opacity-40">
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Confirmer
          </button>
          <button type="button" disabled={busy || !onCancel} onClick={onCancel} className="inline-flex items-center gap-1.5 rounded-full border border-ui-line px-3 py-1.5 text-[12px] text-ui-fg2 hover:bg-ui-raised disabled:opacity-40"><X className="h-3.5 w-3.5" /> Annuler</button>
        </div>
      )}
    </div>
  );
}
