/**
 * Tracking monitor — the one Slack message of a night (pure).
 * Only breaks that opened this run, ten lines at most; the same break on more
 * than five clients at once is one fact (the platform, or the robot), said once.
 */

import type { Finding } from "@/lib/tracking/types";

const SEVERITY_MARK = { critical: "🔴", warning: "🟠", info: "·" } as const;

/** The Slack text of a run, or null when nothing opened. Pure. */
export function composeDigest(results: Array<{ name: string; opened: Finding[] }>, appUrl: string): string | null {
  const lines: Array<{ client: string; f: Finding }> = [];
  for (const r of results) for (const f of r.opened) if (f.severity === "critical") lines.push({ client: r.name, f });
  if (!lines.length) return null;
  // Avalanche: the same kind of break on more than five clients in one night is one fact, not many.
  const byKind = new Map<string, Array<{ client: string; f: Finding }>>();
  for (const l of lines) { const list = byKind.get(l.f.kind) ?? []; list.push(l); byKind.set(l.f.kind, list); }
  const out: string[] = [];
  for (const group of byKind.values()) {
    const clients = Array.from(new Set(group.map((l) => l.client)));
    if (clients.length > 5) out.push(`${SEVERITY_MARK.critical} *${clients.length} clients* — ${group[0].f.title.replace(/«[^»]*»/g, "").replace(/\s+/g, " ").trim()} (même rupture partout : plateforme ou robot à vérifier avant tout) : ${clients.slice(0, 8).join(", ")}${clients.length > 8 ? "…" : ""}`);
    else for (const l of group) out.push(`${SEVERITY_MARK.critical} *${l.client}* — ${l.f.title}\n      ${l.f.detail}`);
  }
  const shown = out.slice(0, 10);
  const more = out.length - shown.length;
  return [`*Tracking — ${lines.length} rupture${lines.length > 1 ? "s" : ""} détectée${lines.length > 1 ? "s" : ""} cette nuit*`, ...shown, more > 0 ? `… et ${more} autre${more > 1 ? "s" : ""}.` : "", `Détail et historique : ${appUrl}/tracking`].filter(Boolean).join("\n");
}
