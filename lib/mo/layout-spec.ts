/** The « layout » of an answer of Mo, read and bounded: which cards go where (carried out by lib/mo/board-layout.ts). No import: lib/mo/model.ts reads it. */

/** `arrange`: everything, in one shape. `rows`: lines from top to bottom, cells from left to right, a cell = one card or a pile. `resize`: how much bigger or smaller. */
export interface MoLayout { arrange?: "row" | "column" | "grid"; rows?: string[][][]; resize?: Record<string, number>; /** The cards to look at, close up. */ focus?: string[] }

const ID = /^[a-z0-9]{3,24}$/i;
export function sanitizeLayout(raw: unknown): MoLayout | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const seen = new Set<string>();
  const ids = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string" && ID.test(x) && !seen.has(x) && !!seen.add(x));
  const rows = (Array.isArray(r.rows) ? r.rows : []).slice(0, 24).map((row) => (Array.isArray(row) ? row : [row]).slice(0, 24).map(ids).filter((c) => c.length)).filter((row) => row.length);
  const resize = Object.fromEntries(Object.entries(r.resize && typeof r.resize === "object" ? r.resize : {}).filter(([id, f]) => ID.test(id) && typeof f === "number" && Number.isFinite(f) && f > 0 && f !== 1).slice(0, 40).map(([id, f]) => [id, Math.min(3, Math.max(0.3, f as number))]));
  const arrange = r.arrange === "row" || r.arrange === "column" || r.arrange === "grid" ? r.arrange : undefined;
  const focus = [...new Set((Array.isArray(r.focus) ? r.focus : [r.focus]).filter((x): x is string => typeof x === "string" && ID.test(x)))].slice(0, 12);
  const out: MoLayout = { ...(rows.length ? { rows } : arrange ? { arrange } : {}), ...(Object.keys(resize).length ? { resize } : {}), ...(focus.length ? { focus } : {}) };
  return Object.keys(out).length ? out : null;
}
