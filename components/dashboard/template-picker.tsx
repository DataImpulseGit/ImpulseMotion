"use client";

/**
 * Starting point of a new dashboard: one of the templates (lib/dashboard-templates.ts)
 * or the layout of an existing dashboard (its pages and widgets are copied, the
 * figures are those of the new dashboard's accounts).
 */

import { DASHBOARD_TEMPLATES, type DashboardTemplateId } from "@/lib/dashboard-templates";

export interface CopySource { id: string; name: string; kind: string; widgets: number; pages: number }
export type StartingPoint = { template: DashboardTemplateId; copyFromId: string };

const COPY = "__copy";

export function TemplatePicker({ value, onChange, sources }: { value: StartingPoint; onChange: (v: StartingPoint) => void; sources: CopySource[] | null }) {
  const copying = value.copyFromId !== "";
  const active = copying ? COPY : value.template;
  const cardCls = (on: boolean) =>
    `text-left rounded-lg border px-3 py-2 transition-colors ${on ? "border-ui-accent bg-ui-accent/10" : "border-ui-line bg-ui-bg hover:border-ui-line-strong"}`;
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="radiogroup" aria-label="Modèle">
        {DASHBOARD_TEMPLATES.map((t) => (
          <button key={t.id} type="button" role="radio" aria-checked={active === t.id} onClick={() => onChange({ template: t.id, copyFromId: "" })} className={cardCls(active === t.id)}>
            <span className="block text-sm font-medium text-ui-fg">{t.label}</span>
            <span className="block text-xs text-ui-fg2 mt-0.5 leading-relaxed">{t.description}</span>
          </button>
        ))}
        <button
          type="button" role="radio" aria-checked={copying} disabled={!sources?.length}
          onClick={() => sources?.length && onChange({ template: value.template, copyFromId: sources[0].id })}
          className={`${cardCls(copying)} disabled:opacity-50`}
        >
          <span className="block text-sm font-medium text-ui-fg">Copier un dashboard existant</span>
          <span className="block text-xs text-ui-fg2 mt-0.5 leading-relaxed">Mêmes pages et mêmes widgets, avec les chiffres des comptes de ce dashboard.</span>
        </button>
      </div>
      {copying && sources && (
        <select
          value={value.copyFromId}
          onChange={(e) => onChange({ template: value.template, copyFromId: e.target.value })}
          className="w-full px-3 py-2 rounded-lg text-sm bg-ui-bg border border-ui-line text-ui-fg focus:border-ui-accent focus:outline-none"
          aria-label="Dashboard à copier"
        >
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} — {s.kind === "consultant" ? "consultant" : "client"} · {s.widgets} widgets{s.pages > 1 ? ` · ${s.pages} pages` : ""}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
