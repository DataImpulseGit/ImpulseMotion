"use client";

/**
 * Editor of a dashboard's own definitions (lib/dashboard-definitions): the
 * segments (a label read in the names), the metrics (precise platform events)
 * and the ratios. Staff only — the API checks it. Ids never change once
 * saved: the widgets point at them.
 */

import { useEffect, useMemo, useState } from "react";
import { Card } from "@/components/ui/surface";
import {
  BASE_MEASURES, segmentValue,
  type Condition, type DashboardDefinitions, type DefPlatform, type MetaWindow, type MetricDef, type MetricTerm, type NameField,
  type RatioDef, type SegmentDef, type SegmentRule, type TextOp,
} from "@/lib/dashboard-definitions";

const inputCls = "px-2.5 py-1.5 rounded-lg text-xs bg-ui-bg border border-ui-line text-ui-fg focus:border-ui-accent focus:outline-none";
const btnCls = "px-2.5 py-1 rounded-lg text-xs font-medium bg-ui-raised hover:bg-ui-line-strong text-ui-fg transition-colors disabled:opacity-50";
const primaryBtnCls = "px-3 py-1.5 rounded-lg text-xs font-medium bg-ui-accent hover:brightness-110 text-ui-on-accent transition-colors disabled:opacity-50";
const linkCls = "text-[11px] text-ui-muted hover:text-ui-fg2";

const OP_LABEL: Record<TextOp, string> = {
  contains: "contient", icontains: "contient (sans la casse)", notcontains: "ne contient pas", noticontains: "ne contient pas (sans la casse)",
  startswith: "commence par", istartswith: "commence par (sans la casse)", eq: "est exactement", regex: "correspond à l'expression",
};
const FIELD_LABEL: Record<NameField, string> = { campaign: "Nom de la campagne", adGroup: "Nom du groupe d'annonces / de l'ensemble", ad: "Nom de l'annonce" };
const PLATFORM_LABEL: Record<DefPlatform, string> = { meta: "Meta", google: "Google", tiktok: "TikTok" };
const BASE_LABEL: Record<string, string> = { cost: "Dépenses", clicks: "Clics", impressions: "Impressions" };

interface Catalog { googleActions: Array<{ id: string; name: string; category: string }>; metaActions: Array<{ actionType: string; label: string }> }
type Tab = "segments" | "metrics" | "ratios";

/** What a term designates, as one choice in the form. */
type TermMode = "google_id" | "google_name" | "google_exact" | "google_category" | "meta" | "tiktok";
const TERM_MODE_LABEL: Record<TermMode, string> = {
  google_id: "Google — une action de conversion", google_name: "Google — actions dont le nom contient", google_exact: "Google — action nommée exactement",
  google_category: "Google — actions de la catégorie", meta: "Meta — une action", tiktok: "TikTok — un champ du rapport",
};
function termMode(t: MetricTerm): TermMode {
  if (t.platform === "meta") return "meta";
  if (t.platform === "tiktok") return "tiktok";
  if (t.by === "category") return "google_category";
  if (t.by === "name") return t.exact ? "google_exact" : "google_name";
  return "google_id";
}
function withMode(t: MetricTerm, mode: TermMode): MetricTerm {
  const value = t.kind.endsWith("_value");
  if (mode === "meta") return { platform: "meta", kind: value ? "meta_action_value" : "meta_action", key: "" };
  if (mode === "tiktok") return { platform: "tiktok", kind: "tiktok_field", key: "" };
  const base: MetricTerm = { platform: "google", kind: value ? "google_conversion_value" : "google_conversion", key: "", ...(t.platform === "google" && t.all ? { all: true } : {}) };
  if (mode === "google_id") return base;
  return { ...base, by: mode === "google_category" ? "category" : "name", ...(mode === "google_exact" ? { exact: true } : {}) };
}

const move = <T,>(list: T[], i: number, by: number): T[] => {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
};
const replaceAt = <T,>(list: T[], i: number, item: T): T[] => list.map((x, k) => (k === i ? item : x));
const removeAt = <T,>(list: T[], i: number): T[] => list.filter((_, k) => k !== i);

function RuleRow({ rule, onChange, onRemove, onMove }: { rule: SegmentRule; onChange: (r: SegmentRule) => void; onRemove: () => void; onMove: (by: number) => void }) {
  const hasRegex = rule.when.some((c) => c.any.some((t) => t.op === "regex"));
  const setCondition = (i: number, c: Condition) => onChange({ ...rule, when: replaceAt(rule.when, i, c) });
  return (
    <div className="rounded-lg border border-ui-line p-2.5 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <select value={rule.platform ?? ""} onChange={(e) => onChange({ ...rule, platform: (e.target.value || undefined) as DefPlatform | undefined })} className={inputCls} title="Plateforme concernée">
          <option value="">Toutes les plateformes</option>
          {(Object.keys(PLATFORM_LABEL) as DefPlatform[]).map((p) => <option key={p} value={p}>{PLATFORM_LABEL[p]} seulement</option>)}
        </select>
        <span className="text-xs text-ui-muted">→</span>
        {rule.capture ? (
          <span className="text-xs text-ui-fg2">valeur lue dans le nom{rule.capture.remove?.length ? ` (sans ${rule.capture.remove.join(" ")})` : ""}</span>
        ) : (
          <input value={rule.value} onChange={(e) => onChange({ ...rule, value: e.target.value })} placeholder="Valeur (ex. NA)" className={inputCls + " w-40"} />
        )}
        {hasRegex && (
          <label className="text-[11px] text-ui-muted flex items-center gap-1" title="La valeur devient ce que l'expression trouve entre ses premières parenthèses">
            <input type="checkbox" checked={!!rule.capture} onChange={(e) => onChange(e.target.checked ? { ...rule, capture: { group: 1 } } : { platform: rule.platform, when: rule.when, value: rule.value })} />
            lire la valeur dans le nom
          </label>
        )}
        <span className="ml-auto flex items-center gap-2">
          <button type="button" onClick={() => onMove(-1)} className={linkCls} title="Monter (la première règle qui s'applique gagne)">↑</button>
          <button type="button" onClick={() => onMove(1)} className={linkCls} title="Descendre">↓</button>
          <button type="button" onClick={onRemove} className={linkCls}>Supprimer</button>
        </span>
      </div>
      {rule.when.map((c, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2 pl-2">
          <span className="text-[11px] text-ui-muted w-6">{i === 0 ? "si" : "et"}</span>
          <select value={c.field} onChange={(e) => setCondition(i, { ...c, field: e.target.value as NameField })} className={inputCls}>
            {(Object.keys(FIELD_LABEL) as NameField[]).map((f) => <option key={f} value={f}>{FIELD_LABEL[f]}</option>)}
          </select>
          {c.any.map((t, k) => (
            <span key={k} className="flex items-center gap-1">
              {k > 0 && <span className="text-[11px] text-ui-muted">ou</span>}
              <select value={t.op} onChange={(e) => setCondition(i, { ...c, any: replaceAt(c.any, k, { ...t, op: e.target.value as TextOp }) })} className={inputCls}>
                {(Object.keys(OP_LABEL) as TextOp[]).map((op) => <option key={op} value={op}>{OP_LABEL[op]}</option>)}
              </select>
              <input value={t.value} onChange={(e) => setCondition(i, { ...c, any: replaceAt(c.any, k, { ...t, value: e.target.value }) })} placeholder="texte" className={inputCls + " w-28 font-mono"} />
              {c.any.length > 1 && <button type="button" onClick={() => setCondition(i, { ...c, any: removeAt(c.any, k) })} className={linkCls} aria-label="Retirer ce texte">×</button>}
            </span>
          ))}
          <button type="button" onClick={() => setCondition(i, { ...c, any: [...c.any, { op: c.any[c.any.length - 1]?.op ?? "contains", value: "" }] })} className={linkCls}>+ ou</button>
          <button type="button" onClick={() => onChange({ ...rule, when: removeAt(rule.when, i) })} className={linkCls}>retirer la condition</button>
        </div>
      ))}
      <button type="button" onClick={() => onChange({ ...rule, when: [...rule.when, { field: "campaign", any: [{ op: "contains", value: "" }] }] })} className={linkCls + " pl-2"}>
        + {rule.when.length ? "et une autre condition" : "une condition"}
      </button>
      {!rule.when.length && <div className="text-[11px] text-ui-muted pl-2">Sans condition : la règle vaut pour toutes les lignes de la plateforme choisie.</div>}
    </div>
  );
}

function SegmentCard({ segment, onChange, onRemove }: { segment: SegmentDef; onChange: (s: SegmentDef) => void; onRemove: () => void }) {
  const [open, setOpen] = useState(false);
  const [probe, setProbe] = useState("");
  const tried = useMemo(() => (probe.trim()
    ? (["google", "meta"] as const).map((p) => `${PLATFORM_LABEL[p]} : ${segmentValue(segment, p, { campaign: probe, adGroup: probe, ad: probe })}`).join(" · ")
    : ""), [probe, segment]);
  return (
    <div className="rounded-xl border border-ui-line p-3 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input value={segment.name} onChange={(e) => onChange({ ...segment, name: e.target.value })} placeholder="Nom du segment (ex. Zone)" className={inputCls + " w-52"} />
        <span className="text-xs text-ui-muted">sinon</span>
        <input value={segment.fallback} onChange={(e) => onChange({ ...segment, fallback: e.target.value })} placeholder="Autre" className={inputCls + " w-32"} title="Valeur quand aucune règle ne s'applique" />
        <span className="text-[11px] text-ui-muted">{segment.rules.length} règle{segment.rules.length > 1 ? "s" : ""}</span>
        <span className="ml-auto flex items-center gap-3">
          <button type="button" onClick={() => setOpen((v) => !v)} className={btnCls}>{open ? "Replier" : "Voir les règles"}</button>
          <button type="button" onClick={onRemove} className={linkCls}>Supprimer le segment</button>
        </span>
      </div>
      {open && (
        <>
          <div className="text-[11px] text-ui-muted">Les règles se lisent de haut en bas : la première qui s&apos;applique donne la valeur.</div>
          {segment.rules.map((r, i) => (
            <RuleRow
              key={i} rule={r}
              onChange={(next) => onChange({ ...segment, rules: replaceAt(segment.rules, i, next) })}
              onRemove={() => onChange({ ...segment, rules: removeAt(segment.rules, i) })}
              onMove={(by) => onChange({ ...segment, rules: move(segment.rules, i, by) })}
            />
          ))}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => onChange({ ...segment, rules: [...segment.rules, { when: [{ field: "campaign", any: [{ op: "contains", value: "" }] }], value: "" }] })} className={btnCls}>+ Ajouter une règle</button>
            <input value={probe} onChange={(e) => setProbe(e.target.value)} placeholder="Essayer un nom de campagne…" className={inputCls + " w-72"} />
            {tried && <span className="text-xs text-ui-fg2">{tried}</span>}
          </div>
        </>
      )}
    </div>
  );
}

function TermRow({ term, catalog, onChange, onRemove }: { term: MetricTerm; catalog: Catalog | null; onChange: (t: MetricTerm) => void; onRemove: () => void }) {
  const mode = termMode(term);
  const value = term.kind.endsWith("_value");
  const setValueKind = (v: boolean) => onChange({ ...term, kind: term.platform === "meta" ? (v ? "meta_action_value" : "meta_action") : term.platform === "google" ? (v ? "google_conversion_value" : "google_conversion") : term.kind });
  const googleKnown = catalog?.googleActions.some((a) => a.id === term.key);
  const metaKnown = catalog?.metaActions.some((a) => a.actionType === term.key);
  return (
    <div className="flex flex-wrap items-center gap-2 pl-2">
      <select value={mode} onChange={(e) => onChange(withMode(term, e.target.value as TermMode))} className={inputCls}>
        {(Object.keys(TERM_MODE_LABEL) as TermMode[]).map((m) => <option key={m} value={m}>{TERM_MODE_LABEL[m]}</option>)}
      </select>
      {mode === "google_id" && catalog?.googleActions.length ? (
        <select value={googleKnown ? term.key : ""} onChange={(e) => { const a = catalog.googleActions.find((x) => x.id === e.target.value); onChange({ ...term, key: e.target.value, ...(a ? { label: a.name } : {}) }); }} className={inputCls + " max-w-72"}>
          <option value="" disabled>{term.key && !googleKnown ? `${term.label || "Action"} (${term.key}) — plus active` : "Action de conversion…"}</option>
          {catalog.googleActions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      ) : mode === "meta" && catalog?.metaActions.length ? (
        <select value={metaKnown ? term.key : ""} onChange={(e) => { const a = catalog.metaActions.find((x) => x.actionType === e.target.value); onChange({ ...term, key: e.target.value, ...(a ? { label: a.label } : {}) }); }} className={inputCls + " max-w-72"}>
          <option value="" disabled>{term.key && !metaKnown ? `${term.label || term.key} — pas vue sur 30 jours` : "Action Meta…"}</option>
          {catalog.metaActions.map((a) => <option key={a.actionType} value={a.actionType}>{a.label}</option>)}
        </select>
      ) : (
        <input
          value={term.key} onChange={(e) => onChange({ ...term, key: e.target.value })} className={inputCls + " w-64 font-mono"}
          placeholder={mode === "google_id" ? "Identifiant de l'action (ex. 370385645)" : mode === "google_category" ? "ex. PURCHASE" : mode === "meta" ? "ex. onsite_conversion.lead_grouped" : mode === "tiktok" ? "ex. complete_payment" : "Texte du nom"}
        />
      )}
      {term.platform !== "tiktok" && (
        <select value={value ? "value" : "count"} onChange={(e) => setValueKind(e.target.value === "value")} className={inputCls} title="Ce qui est additionné">
          <option value="count">nombre</option>
          <option value="value">valeur (montant)</option>
        </select>
      )}
      {term.platform === "google" && (
        <label className="text-[11px] text-ui-muted flex items-center gap-1" title="« Toutes les conversions » de Google : actions secondaires comprises">
          <input type="checkbox" checked={!!term.all} onChange={(e) => { const { all: _all, ...rest } = term; void _all; onChange(e.target.checked ? { ...rest, all: true } : rest); }} />
          toutes les conversions
        </label>
      )}
      <button type="button" onClick={onRemove} className={linkCls + " ml-auto"}>Retirer</button>
    </div>
  );
}

function MetricCard({ metric, catalog, onChange, onRemove }: { metric: MetricDef; catalog: Catalog | null; onChange: (m: MetricDef) => void; onRemove: () => void }) {
  return (
    <div className="rounded-xl border border-ui-line p-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input value={metric.name} onChange={(e) => onChange({ ...metric, name: e.target.value })} placeholder="Nom de la métrique (ex. Leads)" className={inputCls + " w-52"} />
        <select value={metric.unit} onChange={(e) => onChange({ ...metric, unit: e.target.value as MetricDef["unit"] })} className={inputCls}>
          <option value="number">un nombre</option>
          <option value="money">un montant</option>
        </select>
        <span className="text-[11px] text-ui-muted">= la somme de :</span>
        <button type="button" onClick={onRemove} className={linkCls + " ml-auto"}>Supprimer la métrique</button>
      </div>
      {metric.terms.map((t, i) => (
        <TermRow key={i} term={t} catalog={catalog} onChange={(next) => onChange({ ...metric, terms: replaceAt(metric.terms, i, next) })} onRemove={() => onChange({ ...metric, terms: removeAt(metric.terms, i) })} />
      ))}
      <button type="button" onClick={() => onChange({ ...metric, terms: [...metric.terms, { platform: "google", kind: "google_conversion", key: "" }] })} className={linkCls + " pl-2"}>+ Ajouter un événement</button>
    </div>
  );
}

function RatioRow({ ratio, sides, onChange, onRemove }: { ratio: RatioDef; sides: Array<{ id: string; name: string }>; onChange: (r: RatioDef) => void; onRemove: () => void }) {
  const side = (key: "numerator" | "denominator") => (
    <select value={sides.some((s) => s.id === ratio[key]) ? ratio[key] : ""} onChange={(e) => onChange({ ...ratio, [key]: e.target.value })} className={inputCls}>
      <option value="" disabled>Choisir…</option>
      {sides.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select>
  );
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-ui-line p-3">
      <input value={ratio.name} onChange={(e) => onChange({ ...ratio, name: e.target.value })} placeholder="Nom (ex. CP Lead)" className={inputCls + " w-44"} />
      <span className="text-xs text-ui-muted">=</span>
      {side("numerator")}
      <span className="text-xs text-ui-muted">÷</span>
      {side("denominator")}
      <select value={ratio.unit} onChange={(e) => onChange({ ...ratio, unit: e.target.value as RatioDef["unit"] })} className={inputCls} title="Comment l'afficher">
        <option value="money">en montant (coût par…)</option>
        <option value="percent">en pourcentage (taux)</option>
        <option value="number">en nombre</option>
      </select>
      <button type="button" onClick={onRemove} className={linkCls + " ml-auto"}>Supprimer</button>
    </div>
  );
}

/** Slug the server would give a new metric — lets a ratio point at a metric not saved yet. */
const draftId = (name: string): string => name.slice(0, 60).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

export function DefinitionsEditor({ dashboardId, onDone, onCancel }: { dashboardId: string; onDone: () => void; onCancel: () => void }) {
  const [defs, setDefs] = useState<DashboardDefinitions | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [tab, setTab] = useState<Tab>("segments");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/dashboards/${dashboardId}/definitions`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Erreur ${r.status}`))))
      .then((b) => { if (!cancelled) setDefs(b.definitions ?? { segments: [], metrics: [], ratios: [] }); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : "Lecture impossible"); });
    fetch(`/api/dashboards/${dashboardId}/definitions/catalog`)
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => { if (!cancelled && b) setCatalog({ googleActions: b.googleActions ?? [], metaActions: b.metaActions ?? [] }); })
      .catch(() => { /* the pickers fall back to free text */ });
    return () => { cancelled = true; };
  }, [dashboardId]);

  const sides = useMemo(() => [
    ...(defs?.metrics ?? []).map((m) => ({ id: m.id || draftId(m.name), name: m.name || "(sans nom)" })).filter((s) => s.id),
    ...BASE_MEASURES.map((id) => ({ id, name: BASE_LABEL[id] })),
  ], [defs]);

  async function save() {
    if (!defs) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    // New metrics get the id a ratio may already point at.
    const sent: DashboardDefinitions = { ...defs, metrics: defs.metrics.map((m) => (m.id ? m : { ...m, id: draftId(m.name) })) };
    const res = await fetch(`/api/dashboards/${dashboardId}/definitions`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ definitions: sent }) });
    setSaving(false);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { setError(body.error ?? `Erreur ${res.status}`); return; }
    const kept: DashboardDefinitions = body.definitions;
    const count = (d: DashboardDefinitions) => d.segments.reduce((n, s) => n + s.rules.length, d.segments.length) + d.metrics.reduce((n, m) => n + m.terms.length, d.metrics.length) + d.ratios.length;
    if (count(kept) < count(sent)) {
      // The server drops what is incomplete (a rule without value, an event without key, a ratio without both sides).
      setDefs(kept);
      setNotice("Enregistré, mais les éléments incomplets ont été retirés (règle sans valeur, événement sans identifiant, ratio sans ses deux côtés). Vérifiez ci-dessous.");
      return;
    }
    onDone();
  }

  const tabBtn = (id: Tab, label: string, n: number) => (
    <button type="button" onClick={() => setTab(id)} className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${tab === id ? "bg-ui-raised text-ui-fg" : "text-ui-muted hover:text-ui-fg2"}`}>
      {label} <span className="text-ui-muted">{n}</span>
    </button>
  );

  return (
    <Card padded className="border-ui-accent">
      <div className="flex items-center justify-between mb-1">
        <h3 className="text-sm font-medium text-ui-fg">Définitions du dashboard</h3>
        <button type="button" onClick={onCancel} className="text-xs text-ui-muted hover:text-ui-fg2">Fermer</button>
      </div>
      <p className="text-[11px] text-ui-muted mb-3">
        Ce que ce dashboard appelle « Zone », « Leads » ou « CP Lead ». Les widgets « Tableau par segment », « KPI personnalisé » et « Courbe personnalisée » s&apos;en servent :
        supprimer une définition qu&apos;un widget utilise le met en erreur.
      </p>
      {!defs ? (
        <div className="text-sm text-ui-muted py-4">{error ?? "Chargement…"}</div>
      ) : (
        <>
          <div className="flex gap-1 mb-3">
            {tabBtn("segments", "Segments", defs.segments.length)}
            {tabBtn("metrics", "Métriques", defs.metrics.length)}
            {tabBtn("ratios", "Ratios", defs.ratios.length)}
          </div>
          <div className="space-y-3">
            {tab === "segments" && (
              <>
                {defs.segments.map((s, i) => (
                  <SegmentCard key={s.id || i} segment={s} onChange={(next) => setDefs({ ...defs, segments: replaceAt(defs.segments, i, next) })} onRemove={() => setDefs({ ...defs, segments: removeAt(defs.segments, i) })} />
                ))}
                <button type="button" onClick={() => setDefs({ ...defs, segments: [...defs.segments, { id: "", name: "", rules: [], fallback: "Autre" }] })} className={btnCls}>+ Nouveau segment</button>
              </>
            )}
            {tab === "metrics" && (
              <>
                {defs.metrics.map((m, i) => (
                  <MetricCard key={m.id || i} metric={m} catalog={catalog} onChange={(next) => setDefs({ ...defs, metrics: replaceAt(defs.metrics, i, next) })} onRemove={() => setDefs({ ...defs, metrics: removeAt(defs.metrics, i) })} />
                ))}
                <button type="button" onClick={() => setDefs({ ...defs, metrics: [...defs.metrics, { id: "", name: "", unit: "number", terms: [{ platform: "google", kind: "google_conversion", key: "" }] }] })} className={btnCls}>+ Nouvelle métrique</button>
              </>
            )}
            {tab === "ratios" && (
              <>
                {defs.ratios.map((r, i) => (
                  <RatioRow key={r.id || i} ratio={r} sides={sides} onChange={(next) => setDefs({ ...defs, ratios: replaceAt(defs.ratios, i, next) })} onRemove={() => setDefs({ ...defs, ratios: removeAt(defs.ratios, i) })} />
                ))}
                <button type="button" onClick={() => setDefs({ ...defs, ratios: [...defs.ratios, { id: "", name: "", unit: "money", numerator: "cost", denominator: "" }] })} className={btnCls}>+ Nouveau ratio</button>
              </>
            )}
          </div>
          <label className="mt-4 flex flex-wrap items-center gap-2 text-xs text-ui-fg2">
            Conversions Meta attribuées :
            <select
              value={(defs.metaWindows ?? []).join("+")}
              onChange={(e) => { const { metaWindows: _old, ...rest } = defs; void _old; setDefs(e.target.value ? { ...rest, metaWindows: e.target.value.split("+") as MetaWindow[] } : rest); }}
              className={inputCls}
              title="La fenêtre d'attribution des conversions Meta dans les KPI, courbes et tableaux personnalisés de ce dashboard"
            >
              <option value="">selon le réglage de chaque ensemble de publicités (comme Ads Manager)</option>
              <option value="7d_click">7 jours après un clic</option>
              <option value="7d_click+1d_view">7 jours après un clic + 1 jour après une vue</option>
              <option value="1d_click">1 jour après un clic</option>
              <option value="1d_click+1d_view">1 jour après un clic + 1 jour après une vue</option>
            </select>
          </label>
          <label className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ui-fg2">
            Clics Meta comptés :
            <select
              value={defs.metaClicks ?? ""}
              onChange={(e) => { const { metaClicks: _old, ...rest } = defs; void _old; setDefs(e.target.value === "link" ? { ...rest, metaClicks: "link" } : rest); }}
              className={inputCls}
            >
              <option value="">tous les clics sur la publicité</option>
              <option value="link">les clics sur le lien seulement</option>
            </select>
          </label>
          {notice && <div className="text-xs text-ui-warn mt-3">{notice}</div>}
          {error && <div className="text-xs text-ui-neg mt-3">{error}</div>}
          <div className="mt-4 flex items-center gap-3">
            <button type="button" onClick={save} disabled={saving} className={primaryBtnCls}>{saving ? "Enregistrement…" : "Enregistrer les définitions"}</button>
            <span className="text-[11px] text-ui-muted">TikTok : conversions, achats et leur valeur, formulaires, vues vidéo (lectures, 2 s, 100 %). Les autres champs du rapport ne sont pas encore lus.</span>
          </div>
        </>
      )}
    </Card>
  );
}
