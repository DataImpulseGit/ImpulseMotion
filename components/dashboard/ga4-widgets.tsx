"use client";

/** Renderers of the Google Analytics 4 widgets (site figures) of /d/[id]. */

import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid } from "recharts";
import type { ResolvedWidget } from "@/lib/dashboard-types";
import { fmtMoney, fmtNumber, fmtPct } from "@/components/portfolio/format";
import {
  GA4_DIMENSION_INFO, GA4_METRIC_INFO, GA4_TABLE_METRICS,
  type Ga4KpiData, type Ga4MetricId, type Ga4TableData, type Ga4TimeseriesData,
} from "@/lib/ga4-metrics";

export function fmtGa4(metric: Ga4MetricId, value: number, currency?: string | null): string {
  switch (GA4_METRIC_INFO[metric].unit) {
    case "percent": return fmtPct(value, 1);
    case "money": return fmtMoney(value, currency ?? undefined, { digits: 0 });
    case "seconds": {
      const s = Math.round(value);
      return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s` : `${s} s`;
    }
    default: return fmtNumber(value);
  }
}

function compareLabel(d: Ga4KpiData): string {
  if (d.compareKind === "year") return "vs année préc.";
  if (d.compareKind === "custom") return "vs période comparée";
  return "vs période préc.";
}

export function Ga4KpiWidget({ widget }: { widget: ResolvedWidget }) {
  const d = widget.data as Ga4KpiData;
  const up = typeof d.deltaPct === "number" && d.deltaPct >= 0;
  return (
    <div className="py-1">
      <div className="text-3xl font-medium leading-none tabular-nums text-ui-fg">{fmtGa4(d.metric, d.value, d.currency)}</div>
      <div className="text-xs text-ui-muted mt-1 flex items-center gap-2 flex-wrap">
        <span>{GA4_METRIC_INFO[d.metric].label} · GA4</span>
        {typeof d.deltaPct === "number" && (
          <span className={`font-medium tabular-nums ${up ? "text-ui-pos" : "text-ui-neg"}`}>
            {up ? "▲" : "▼"} {Math.abs(d.deltaPct).toLocaleString("fr-FR")}%
            <span className="text-ui-muted font-normal"> {compareLabel(d)}</span>
          </span>
        )}
      </div>
    </div>
  );
}

export function Ga4TimeseriesWidget({ widget }: { widget: ResolvedWidget }) {
  const d = widget.data as Ga4TimeseriesData;
  if (!d.points?.length) return <div className="text-sm text-ui-muted py-4">Aucune donnée GA4 sur la période.</div>;
  return (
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
          <XAxis
            dataKey="date" tickFormatter={(v: string) => v?.slice(5)} axisLine={false} tickLine={false}
            tick={{ fill: "var(--ui-muted)", fontSize: 11, fontFamily: "var(--font-geist-mono)" }}
          />
          <YAxis
            tickFormatter={(v: number) => fmtGa4(d.metric, v, d.currency)} axisLine={false} tickLine={false} width={56}
            tick={{ fill: "var(--ui-muted)", fontSize: 11, fontFamily: "var(--font-geist-mono)" }}
          />
          <Tooltip
            contentStyle={{ background: "var(--ui-card)", border: "1px solid var(--ui-line-strong)", borderRadius: 8, fontSize: 12, color: "var(--ui-fg)" }}
            labelStyle={{ color: "var(--ui-fg2)" }} itemStyle={{ color: "var(--ui-fg)" }}
            formatter={(value) => [fmtGa4(d.metric, Number(value ?? 0), d.currency), GA4_METRIC_INFO[d.metric].label]}
          />
          <Area type="monotone" dataKey="value" stroke="var(--ui-accent)" strokeWidth={2} fill={`url(#grad-${widget.id})`} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function Ga4TableWidget({ widget }: { widget: ResolvedWidget }) {
  const d = widget.data as Ga4TableData;
  if (!d.rows?.length) return <div className="text-sm text-ui-muted py-4">Aucune donnée GA4 sur la période.</div>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-ui-muted text-left">
            <th className="font-normal py-2 pr-3">{GA4_DIMENSION_INFO[d.dimension].label}</th>
            {GA4_TABLE_METRICS.map((m) => <th key={m} className="font-normal py-2 pl-3 text-right whitespace-nowrap">{GA4_METRIC_INFO[m].label}</th>)}
          </tr>
        </thead>
        <tbody>
          {d.rows.map((r, i) => (
            <tr key={`${r.label}-${i}`} className="border-t border-ui-line">
              <td className="py-2 pr-3 text-ui-fg max-w-[22rem] truncate" title={r.label}>{r.label}</td>
              {GA4_TABLE_METRICS.map((m) => (
                <td key={m} className="py-2 pl-3 text-right tabular-nums text-ui-fg2">{fmtGa4(m, r[m] ?? 0, d.currency)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {d.total > d.rows.length && (
        <div className="text-[11px] text-ui-muted mt-2">{d.rows.length} lignes affichées sur {fmtNumber(d.total)}, triées par sessions.</div>
      )}
    </div>
  );
}
