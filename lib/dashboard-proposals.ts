/**
 * What the copilot may propose (```action blocks), read and checked before an
 * « Appliquer » button is shown. Client-safe, pure.
 */

import { validateWidgetConfig, validateWidgetWidth } from "@/lib/dashboard-types";

export type ProposalAction = Record<string, unknown>;
export interface KnownWidget { id: string; type: string; title: string | null; config: Record<string, unknown> }

// Tolerant fence matcher: ```action, ```json, or bare ``` — the JSON content
// decides whether it's really a proposal.
export const FENCE_RE = /```[a-zA-Z]*[ \t]*\r?\n?([\s\S]*?)```/g;

export function parseActionBlock(inner: string): ProposalAction | null {
  const text = inner.trim();
  if (!text.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && typeof parsed.action === "string") return parsed;
  } catch { /* not a proposal */ }
  return null;
}

export function extractProposals(content: string, msgIndex: number): Array<{ key: string; action: ProposalAction }> {
  const out: Array<{ key: string; action: ProposalAction }> = [];
  let i = 0;
  for (const m of content.matchAll(FENCE_RE)) {
    const action = parseActionBlock(m[1]);
    if (action) out.push({ key: `${msgIndex}-${i}`, action });
    i++;
  }
  return out;
}

const spec = (a: ProposalAction) => { validateWidgetConfig(String(a.type ?? ""), a.config ?? {}); if (a.width !== undefined) validateWidgetWidth(a.width); };

/** Why a proposal cannot be applied, or null. `widgets` = those of EVERY page of the dashboard. */
export function proposalProblem(action: ProposalAction, widgets: KnownWidget[]): string | null {
  const unknown = (id: unknown) => `Widget introuvable : ${String(id ?? "?")}`;
  try {
    switch (action.action) {
      case "add_widget": spec(action); return null;
      case "add_page": {
        if (typeof action.name !== "string" || !action.name.trim()) return "add_page : 'name' requis";
        if (action.widgets !== undefined && !Array.isArray(action.widgets)) return "add_page : 'widgets' doit être une liste";
        for (const w of (action.widgets as ProposalAction[] | undefined) ?? []) spec(w);
        return null;
      }
      case "rename_page": return typeof action.pageId === "string" && typeof action.name === "string" && action.name.trim() ? null : "rename_page : 'pageId' et 'name' requis";
      case "set_definitions": return ["segments", "metrics", "ratios", "metaWindows", "metaClicks"].some((k) => action[k] !== undefined) ? null : "set_definitions : rien à définir";
      case "update_widget": {
        const target = widgets.find((w) => w.id === action.widgetId);
        if (!target) return unknown(action.widgetId);
        if (action.config !== undefined) validateWidgetConfig(target.type, { ...target.config, ...(action.config as Record<string, unknown>) });
        return null;
      }
      case "remove_widget": return widgets.some((w) => w.id === action.widgetId) ? null : unknown(action.widgetId);
      case "reorder": {
        if (!Array.isArray(action.order)) return "reorder : 'order' doit être une liste d'ids";
        const stale = (action.order as string[]).filter((id) => !widgets.some((w) => w.id === id));
        return stale.length ? `Ids inconnus dans l'ordre : ${stale.join(", ")}` : null;
      }
      default: return `Action inconnue : ${String(action.action)}`;
    }
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export function proposalLabel(action: ProposalAction, widgets: KnownWidget[]): string {
  const name = (id: unknown) => { const w = widgets.find((x) => x.id === id); return w ? `« ${w.title ?? w.type} »` : `${String(id ?? "").slice(0, 8)}…`; };
  const names = (k: string) => (Array.isArray(action[k]) ? (action[k] as Array<{ name?: unknown }>).map((d) => String(d?.name ?? "?")) : []);
  switch (action.action) {
    case "add_widget": return `Ajouter un widget ${String(action.type)}${action.title ? ` « ${String(action.title)} »` : ""}`;
    case "add_page": return `Créer la page « ${String(action.name)} »${Array.isArray(action.widgets) && action.widgets.length ? ` (${action.widgets.length} widgets)` : ""}`;
    case "rename_page": return `Renommer la page en « ${String(action.name)} »`;
    case "set_definitions": {
      const list = [...names("segments"), ...names("metrics"), ...names("ratios")];
      return `Définir ${list.length ? list.map((n) => `« ${n} »`).join(", ") : "la lecture des conversions et clics Meta"}`;
    }
    case "update_widget": return `Modifier le widget ${name(action.widgetId)}`;
    case "remove_widget": return `Supprimer le widget ${name(action.widgetId)}`;
    case "reorder": return "Réorganiser les widgets";
    default: return `Action inconnue : ${String(action.action)}`;
  }
}
