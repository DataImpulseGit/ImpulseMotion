"use client";

/** Renderers of the custom KPI and of the custom curve (a metric or a ratio of the dashboard's own definitions). */

import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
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

export interface CustomTimeseriesData {
  metric: string; name: string; unit: "number" | "money" | "percent";
  by: "day" | "week"; weeks: number | null; since: string; until: string;
  points: Array<{ date: string; value: number }>;
  currency?: string; platforms: string[];
  partial?: boolean; errors?: string[];
}

const COMPACT = new Intl.NumberFormat("fr-FR", { notation: "compact", maximumFractionDigits: 1 });
const shortDay = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const axisTick = { fill: "var(--ui-muted)", fontSize: 11, fontFamily: "var(--font-geist-mono)" };

/** A custom metric over time: one point per day, or per week (dated by its Monday). */
export function CustomTimeseriesWidget({ widget }: { widget: ResolvedWidget }) {
  const d = widget.data as CustomTimeseriesData;
  if (!d.points?.length) return <div className="text-sm text-ui-muted py-4">Aucune donnée sur cette période.</div>;
  // Short graduations (« 40 k ») — the unit and the currency are in the caption and the tooltip.
  const axis = (v: number) => (d.unit === "percent" ? `${v.toLocaleString("fr-FR")} %` : COMPACT.format(v));
  const label = (iso: string) => (d.by === "week" ? `Semaine du ${shortDay(iso)}` : shortDay(iso));
  return (
    <div>
      <div className="text-xs text-ui-muted mb-2 flex items-center gap-2 flex-wrap">
        <span>
          {d.name}
          {d.unit === "money" && d.currency ? ` (${d.currency})` : ""}
          {d.by === "week" ? ` · par semaine, ${d.weeks} dernières semaines` : " · par jour"}
          {d.platforms.length ? ` · ${d.platforms.map((p) => PLATFORM_NAME[p] ?? p).join(" + ")}` : ""}
        </span>
        {d.partial && <Pill tone="amber">partiel</Pill>}
      </div>
      {d.partial && d.errors?.length ? <div className="text-xs text-ui-warn/90 mb-2">{d.errors.join(" · ")}</div> : null}
      <div className="h-56">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={d.points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id={`grad-${widget.id}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--ui-accent)" stopOpacity={0.22} />
                <stop offset="100%" stopColor="var(--ui-accent)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="var(--ui-line)" vertical={false} />
            <XAxis dataKey="date" tick={axisTick} tickFormatter={shortDay} axisLine={false} tickLine={false} />
            <YAxis tick={axisTick} tickFormatter={axis} axisLine={false} tickLine={false} width={48} />
            <Tooltip
              contentStyle={{ background: "var(--ui-card)", border: "1px solid var(--ui-line-strong)", borderRadius: 8, fontSize: 12, color: "var(--ui-fg)" }}
              labelStyle={{ color: "var(--ui-fg2)" }}
              itemStyle={{ color: "var(--ui-fg)" }}
              labelFormatter={(v) => label(String(v))}
              formatter={(value) => [fmtCustom(d, Number(value ?? 0)), d.name]}
            />
            <Area type="monotone" dataKey="value" stroke="var(--ui-accent)" strokeWidth={2} fill={`url(#grad-${widget.id})`} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
