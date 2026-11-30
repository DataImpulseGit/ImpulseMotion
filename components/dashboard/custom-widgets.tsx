"use client";

/** Renderer of the custom KPI (a metric or a ratio of the dashboard's own definitions). */

import { Pill } from "@/components/ui/surface";
import type { ResolvedWidget } from "@/lib/dashboard-types";
import { fmtMoney, fmtNumber, fmtPct } from "@/components/portfolio/format";

export interface CustomKpiData {
  metric: string; name: string; unit: "number" | "money" | "percent";
  value: number; previous: number | null; deltaPct: number | null;
  compareKind: string | null; currency?: string; platforms: string[];
  partial?: boolean; errors?: string[];
}

const PLATFORM_NAME: Record<string, string> = { meta: "Meta", google: "Google", tiktok: "TikTok" };
/** A cost per result going down is good; a count or a rate going up is good. */
const goodWhenDown = (d: CustomKpiData) => d.unit === "money" && /^(cp|co[uû]t par|cpa|cpl|cpc|cpm|cpe|cpv)/i.test(d.name);

export function fmtCustom(d: Pick<CustomKpiData, "unit" | "currency">, value: number): string {
  if (d.unit === "money") return fmtMoney(value, d.currency, { digits: value >= 1000 ? 0 : 2 });
  if (d.unit === "percent") return fmtPct(value, 2);
  return fmtNumber(value, Number.isInteger(value) ? 0 : 1);
}

export function CustomKpiWidget({ widget }: { widget: ResolvedWidget }) {
  const d = widget.data as CustomKpiData;
  const up = typeof d.deltaPct === "number" && d.deltaPct >= 0;
  const good = typeof d.deltaPct === "number" ? (goodWhenDown(d) ? !up : up) : null;
  const compare = d.compareKind === "year" ? "vs année préc." : d.compareKind === "custom" ? "vs période comparée" : "vs période préc.";
  return (
    <div className="py-1">
      <div className="flex items-baseline gap-2">
        <span className="text-3xl font-medium leading-none tabular-nums text-ui-fg">{fmtCustom(d, d.value)}</span>
        {d.partial && <Pill tone="amber">partiel</Pill>}
      </div>
      {d.partial && d.errors?.length ? <div className="text-xs text-ui-warn/90 mt-1">{d.errors.join(" · ")}</div> : null}
      <div className="text-xs text-ui-muted mt-1 flex items-center gap-2 flex-wrap">
        <span>{d.name}{d.platforms.length ? ` · ${d.platforms.map((p) => PLATFORM_NAME[p] ?? p).join(" + ")}` : ""}</span>
        {typeof d.deltaPct === "number" && (
          <span className={`font-medium tabular-nums ${good ? "text-ui-pos" : "text-ui-neg"}`}>
            {up ? "▲" : "▼"} {Math.abs(d.deltaPct).toLocaleString("fr-FR")}%
            <span className="text-ui-muted font-normal"> {compare}</span>
          </span>
        )}
      </div>
    </div>
  );
}
