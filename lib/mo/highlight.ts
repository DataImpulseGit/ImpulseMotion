/**
 * The colour under the figures of the creatives: each one against the others of
 * the same card, best in green, worst in red, between in amber. A figure that
 * is neither good nor bad by itself (spend, impressions) has no colour. Pure.
 */

import { figure } from "@/lib/mo/card-edit";

export type Tone = "good" | "mid" | "bad";
const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const LOW_IS_GOOD = /\b(cpa|cpc|cpl|cpm|cpv|cpi|cout|couts|frequence|frequency|rebond)\b/;
const HIGH_IS_GOOD = /\b(roas|ctr|leads?|achats?|conversions?|conv|ventes?|ca|chiffre d'affaires|valeur|revenus?|hook|hold|taux|clics?|vues?|thruplays?|installations?|inscriptions?|ajouts?|panier)\b/;
export function direction(metric: string): 1 | -1 | 0 { const m = plain(metric); return LOW_IS_GOOD.test(m) ? -1 : HIGH_IS_GOOD.test(m) ? 1 : 0; }

/** metric → the tone of each item, in order; null = no colour. */
export function tonesOf(items: Array<{ metrics: Record<string, string> }>): Array<Record<string, Tone>> {
  const out: Array<Record<string, Tone>> = items.map(() => ({}));
  for (const metric of new Set(items.flatMap((i) => Object.keys(i.metrics)))) {
    const way = direction(metric); if (!way) continue;
    // « CPL 0 € » means no lead, not a free one.
    const at = items.map((i, n) => ({ n, v: figure(i.metrics[metric]) })).filter((x): x is { n: number; v: number } => x.v !== null && !(way < 0 && x.v === 0));
    const values = [...new Set(at.map((x) => x.v))].sort((a, b) => (b - a) * way);
    if (values.length < 2) continue;
    for (const { n, v } of at) { const r = values.indexOf(v) / (values.length - 1); out[n][metric] = r <= 0.34 ? "good" : r >= 0.67 ? "bad" : "mid"; }
  }
  return out;
}
