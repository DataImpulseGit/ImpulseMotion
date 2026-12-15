/**
 * The inside of a card changed as asked (« deux par deux », « trie par CPL »,
 * « garde les trois premières », « enlève le CTR », « mets-le en barres »). The
 * model only says what; what the card holds is never rewritten by it, so no
 * figure can change on the way. Pure: used by the answer of Mo
 * (lib/mo/model.ts) and by the orders said to the board.
 */

import type { MoCard, MoCreative } from "@/lib/mo/model";

export interface MoCardEdit {
  /** Creatives: so many side by side, or on so many lines. */
  cols?: number; rows?: number;
  /** A figure (creatives), a column (table), a label (figures). */
  sort?: { by: string; desc: boolean };
  /** Places, from 1, as shown: those kept (in this order), those taken away. */
  keep?: number[]; drop?: number[];
  /** Figures, columns or curves no longer shown; or the only ones shown. */
  hide?: string[]; only?: string[];
  /** Chart. */
  kind?: "line" | "bar";
}

const places = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= 500))] : []);
const names = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" ? [v] : []).filter((s): s is string => typeof s === "string" && !!s.trim()).map((s) => s.trim().slice(0, 60)).slice(0, 12);
const count = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 12 ? v : undefined);

export function sanitizeEdit(raw: unknown): MoCardEdit | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>, s = r.sort as Record<string, unknown> | undefined;
  const by = typeof s?.by === "string" ? s.by.trim().slice(0, 60) : "";
  const [keep, drop, hide, only] = [places(r.keep), places(r.drop), names(r.hide), names(r.only)];
  const out: MoCardEdit = {
    ...(count(r.rows) ? { rows: count(r.rows) } : count(r.cols) ? { cols: count(r.cols) } : {}), ...(by ? { sort: { by, desc: s?.desc === true } } : {}),
    ...(keep.length ? { keep } : {}), ...(drop.length ? { drop } : {}), ...(hide.length ? { hide } : {}), ...(only.length ? { only } : {}),
    ...(r.kind === "line" || r.kind === "bar" ? { kind: r.kind } : {}),
  };
  return Object.keys(out).length ? out : null;
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** « 1 234,50 € », « 3,2 % », « 12.4 » → the number; null when there is none. */
export function figure(v: string | undefined): number | null {
  const m = /-?\d[\d\s  ]*(?:[.,]\d+)?/.exec(v ?? "");
  if (!m) return null;
  const n = Number(m[0].replace(/[\s  ]/g, "").replace(",", "."));
  if (!Number.isFinite(n)) return null;
  const unit = (v ?? "").slice(m.index + m[0].length).trimStart();
  return n * (/^k\b/i.test(unit) ? 1e3 : /^M\b/.test(unit) ? 1e6 : 1);
}
const same = (a: string, b: string) => fold(a) === fold(b);
const named = (all: string[], wanted: string) => all.find((n) => same(n, wanted)) ?? all.find((n) => fold(n).includes(fold(wanted)) && !!fold(wanted));

/** The list put in the order asked, then cut to what is kept. `value` = what it is sorted on. */
function pick<T>(list: T[], e: MoCardEdit, value: (x: T, by: string) => string | undefined): T[] {
  let out = list;
  // « Garde les 3 premières » counts on what is on screen; after a sort asked in the same breath, on the sorted list.
  if (e.sort) {
    const { by, desc } = e.sort;
    out = [...out].sort((a, b) => {
      const x = value(a, by), y = value(b, by), p = figure(x), q = figure(y);
      if (p === null || q === null) return p === q ? String(x ?? "").localeCompare(String(y ?? ""), "fr") * (desc ? -1 : 1) : p === null ? 1 : -1;
      return desc ? q - p : p - q;
    });
  }
  if (e.keep) out = e.keep.map((n) => out[n - 1]).filter((x) => x !== undefined);
  else if (e.drop) out = out.filter((_, i) => !e.drop!.includes(i + 1));
  return out.length ? out : list;
}
const shown = (all: string[], e: MoCardEdit): string[] => {
  const hit = (list: string[]) => new Set(list.map((n) => named(all, n)).filter(Boolean));
  const out = e.only ? all.filter((n) => hit(e.only!).has(n)) : e.hide ? all.filter((n) => !hit(e.hide!).has(n)) : all;
  return out.length || (e.hide && hit(e.hide).size) ? out : all;
};

/** A card of creatives whose visuals are the application's own list (library, variations): only its columns may change. */
const fixed = (c: MoCard) => c.type === "creatives" && (!!c.library || !!c.variations);

/** The card once changed; the same object when nothing in it answers to what is asked. */
export function editedCard(card: MoCard, e: MoCardEdit): MoCard {
  const out = change(card, e);
  return JSON.stringify(out) === JSON.stringify(card) ? card : out;
}
function change(card: MoCard, e: MoCardEdit): MoCard {
  switch (card.type) {
    case "creatives": {
      if (fixed(card)) return card;
      const metrics = [...new Set(card.items.flatMap((i) => Object.keys(i.metrics)))];
      const by = e.sort && named(metrics, e.sort.by);
      let items: MoCreative[] = pick(card.items, by ? e : { ...e, sort: undefined }, (i) => i.metrics[by!]);
      if (e.hide || e.only) { const on = new Set(shown(metrics, e)); items = items.map((i) => ({ ...i, metrics: Object.fromEntries(Object.entries(i.metrics).filter(([k]) => on.has(k))) })); }
      const cols = e.rows ? Math.ceil(items.length / e.rows) : e.cols;
      return { ...card, items, ...(cols ? creativesGrid(items, cols) : {}) };
    }
    case "kpis": {
      const on = new Set(shown(card.items.map((i) => i.label), e));
      return { ...card, items: pick(card.items.filter((i) => on.has(i.label)), e, (i) => (e.sort && named([i.label, i.value], e.sort.by) === i.label ? i.label : i.value)) };
    }
    case "table": {
      // A filter or a colour is bound to places: the lines and columns are only cut when there is none.
      if (card.sheet) return card;
      const on = shown(card.columns, e), at = card.columns.map((c, i) => (on.includes(c) ? i : -1)).filter((i) => i >= 0);
      const by = e.sort && named(card.columns, e.sort.by), col = by ? card.columns.indexOf(by) : -1;
      const rows = pick(card.rows, by ? e : { ...e, sort: undefined }, (r) => r[col]);
      return { ...card, columns: at.map((i) => card.columns[i]), rows: rows.map((r) => at.map((i) => r[i])), ...(card.align ? { align: at.map((i) => card.align![i]) } : {}) };
    }
    case "chart": {
      const on = new Set(shown(card.series.map((s) => s.name), e)), series = card.series.filter((s) => on.has(s.name));
      return { ...card, ...(e.kind ? { kind: e.kind } : {}), series: series.length ? series : card.series };
    }
    default: return card;
  }
}

/** Width a visual is given, whatever their number; narrower only when the card would be too wide. */
const VISUAL_W = 250, GAP = 10, INSIDE = 30, WIDEST = 2400;
export function creativesGrid(items: MoCreative[], wanted: number): { cols: number; w: number } {
  const cols = Math.max(1, Math.min(12, wanted, Math.max(1, items.length)));
  return { cols, w: Math.min(WIDEST, Math.max(320, INSIDE + cols * VISUAL_W + (cols - 1) * GAP)) };
}
/** Side by side in a card: as asked, else by its width. */
export const creativeCols = (w: number, cols?: number): number => cols ?? (w < 420 ? 1 : w < 560 ? 2 : 3);

