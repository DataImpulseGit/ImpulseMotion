/**
 * The figures a consultant can choose for a line of a table or a card of a
 * creative (widgets `table` and `top_creatives`), and how the lines are picked:
 * names to keep or leave out, minimum spend, sort. Client-safe, pure.
 */

export const FIGURE_IDS = ["spend", "impressions", "clicks", "ctr", "cpc", "cpm", "conversions", "cpa", "cr", "revenue", "roas"] as const;
export const CREATIVE_FIGURE_IDS = [...FIGURE_IDS, "hook", "hold", "reach", "frequency"] as const;
export type FigureId = (typeof CREATIVE_FIGURE_IDS)[number];
export type FigureUnit = "money" | "cents" | "number" | "percent" | "ratio";

/** `up`: a higher figure is better (true), worse (false), or neither (null). */
export const FIGURE_INFO: Record<FigureId, { label: string; unit: FigureUnit; up: boolean | null }> = {
  spend: { label: "Dépense", unit: "money", up: null },
  impressions: { label: "Impressions", unit: "number", up: true },
  clicks: { label: "Clics", unit: "number", up: true },
  ctr: { label: "CTR", unit: "percent", up: true },
  cpc: { label: "CPC", unit: "cents", up: false },
  cpm: { label: "CPM", unit: "cents", up: false },
  conversions: { label: "Conversions", unit: "number", up: true },
  cpa: { label: "CPA", unit: "cents", up: false },
  cr: { label: "Taux de conv.", unit: "percent", up: true },
  revenue: { label: "Revenu", unit: "money", up: true },
  roas: { label: "ROAS", unit: "ratio", up: true },
  hook: { label: "Hook rate", unit: "percent", up: true },
  hold: { label: "Hold rate", unit: "percent", up: true },
  reach: { label: "Couverture", unit: "number", up: true },
  frequency: { label: "Répétition", unit: "ratio", up: null },
};

/** null = cannot be computed (no conversion → no cost per conversion): shown « — », never 0. */
export type Figures = Partial<Record<FigureId, number | null>>;

const div = (a: number, b: number, k = 1): number | null => (b > 0 ? (a / b) * k : null);

export function baseFigures(r: { spend: number; impressions: number; clicks: number; conversions: number; revenue: number | null }): Figures {
  return {
    spend: r.spend, impressions: r.impressions, clicks: r.clicks, conversions: r.conversions, revenue: r.revenue,
    ctr: div(r.clicks, r.impressions, 100), cpc: div(r.spend, r.clicks), cpm: div(r.spend, r.impressions, 1000),
    cpa: div(r.spend, r.conversions), cr: div(r.conversions, r.clicks, 100),
    roas: r.revenue === null ? null : div(r.revenue, r.spend),
  };
}

export const roundFigure = (v: number | null | undefined): number | null => (v === null || v === undefined ? null : Math.round(v * 100) / 100);

export interface LineChoice { include?: string[]; exclude?: string[]; minSpend?: number; sort?: FigureId }

/**
 * Keeps and sorts lines. `names` = every name the line answers to (campaign,
 * ad set, ad). Best first for the chosen figure: cheapest first for a cost;
 * a line without the figure goes last. Without `sort`, the order is kept.
 */
export function chooseLines<T extends { names: string[]; figures: Figures }>(lines: T[], c: LineChoice): T[] {
  const has = (l: T, list: string[]) => list.some((t) => l.names.some((n) => n.toLowerCase().includes(t.toLowerCase())));
  const kept = lines.filter((l) =>
    (!c.include?.length || has(l, c.include)) && (!c.exclude?.length || !has(l, c.exclude))
    && (c.minSpend === undefined || (l.figures.spend ?? 0) >= c.minSpend));
  if (!c.sort) return kept;
  const id = c.sort;
  const way = FIGURE_INFO[id].up === false ? 1 : -1;
  return [...kept].sort((a, b) => {
    const x = a.figures[id] ?? null;
    const y = b.figures[id] ?? null;
    if (x === null || y === null) return (x === null ? 1 : 0) - (y === null ? 1 : 0);
    return (x - y) * way;
  });
}
