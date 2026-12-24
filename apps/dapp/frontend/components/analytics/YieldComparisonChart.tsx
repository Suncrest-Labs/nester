"use client";

import { useState, useMemo } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from "recharts";
import { ArrowUpRight, ArrowDownRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { useLocale } from "@/context/locale-context";
import { formatMonthDay, formatShortDate } from "@/lib/i18n/format";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ProtocolApyPoint {
  date: string;
  [protocol: string]: number | string;
}

export interface ProtocolSnapshot {
  protocol: string;
  currentApy: number;
  /** Mean over the last 30 days, or null when there is no history. */
  avg30d: number | null;
  /** Change in percentage points over 7 days, or null without a week of history. */
  trend7d: number | null;
  allocationPct?: number;
}

interface YieldComparisonChartProps {
  history: ProtocolApyPoint[];
  snapshots: ProtocolSnapshot[];
  loading?: boolean;
  /** Message to show instead of the chart when loading the data failed. */
  error?: string | null;
  onRetry?: () => void;
}

// ── Period options ─────────────────────────────────────────────────────────────

// The comparison API serves at most 90 days of history.
const PERIODS = ["30d", "90d"] as const;
type Period = (typeof PERIODS)[number];

const PERIOD_DAYS: Record<Period, number> = { "30d": 30, "90d": 90 };

const PROTOCOL_COLORS: Record<string, string> = {
  Blend: "#6366f1",
  Nester: "#000000",
};

function pickColor(protocol: string, index: number): string {
  if (PROTOCOL_COLORS[protocol]) return PROTOCOL_COLORS[protocol];
  const fallbacks = ["#06b6d4", "#f59e0b", "#10b981", "#ef4444", "#84cc16"];
  return fallbacks[index % fallbacks.length];
}

// ── Skeleton ──────────────────────────────────────────────────────────────────

function ChartSkeleton() {
  return (
    <div className="animate-pulse space-y-4">
      <div className="h-[260px] rounded-2xl bg-black/[0.04] dark:bg-white/[0.04]" />
      <div className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-10 rounded-xl bg-black/[0.04] dark:bg-white/[0.04]" />
        ))}
      </div>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function YieldComparisonChart({
  history,
  snapshots,
  loading = false,
  error = null,
  onRetry,
}: YieldComparisonChartProps) {
  const { locale } = useLocale();
  const [period, setPeriod] = useState<Period>("30d");


  const filteredHistory = useMemo(() => {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - PERIOD_DAYS[period]);
    return history.filter((d) => new Date(d.date) >= cutoff);
  }, [history, period]);

  const protocols = useMemo(() => {
    // A protocol can be missing on some days, so collect keys from every row.
    const keys = [...new Set(history.flatMap((row) => Object.keys(row)))].filter((k) => k !== "date");
    // Put Nester last so its line renders on top
    return [...keys.filter((k) => k !== "Nester"), ...keys.filter((k) => k === "Nester")];
  }, [history]);

  if (loading) return <ChartSkeleton />;

  if (error) {
    return (
      <div
        role="alert"
        className="flex h-[260px] flex-col items-center justify-center gap-3 rounded-2xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#100F0F]"
      >
        <p className="text-sm text-black/55 dark:text-white/55">{error}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="rounded-md bg-black/[0.06] dark:bg-white/[0.06] px-3 py-1 text-[12px] font-medium text-black dark:text-white"
          >
            Retry
          </button>
        )}
      </div>
    );
  }

  const isEmpty = filteredHistory.length === 0 || protocols.length === 0;

  return (
    <div>
      {/* Period toggle */}
      <div className="mb-5 flex items-center gap-1">
        {PERIODS.map((p) => (
          <button
            key={p}
            onClick={() => setPeriod(p)}
            className={cn(
              "rounded-md px-3 py-1 text-[12px] font-medium transition-colors",
              period === p
                ? "bg-black/[0.06] dark:bg-white/[0.06] text-black dark:text-white"
                : "text-black/35 dark:text-white/35 hover:text-black/60 dark:hover:text-white/60"
            )}
          >
            {p}
          </button>
        ))}
      </div>

      {/* Line chart */}
      {isEmpty ? (
        <div className="flex h-[260px] items-center justify-center rounded-2xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#100F0F]">
          <p className="text-sm text-black/35 dark:text-white/35">Not enough history yet.</p>
        </div>
      ) : (
        <div className="rounded-2xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#100F0F] p-4">
          <ResponsiveContainer
            width="100%"
            height={260}
            aria-label="APY history comparison chart showing protocol performance over time"
          >
            <LineChart
              data={filteredHistory}
              margin={{ top: 8, right: 12, left: 0, bottom: 4 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.04)" />
              <XAxis
                dataKey="date"
                tick={{ fontSize: 11, fill: "rgba(0,0,0,0.35)" }}
                tickFormatter={(v) => formatMonthDay(String(v), locale)}
              />
              <YAxis
                tick={{ fontSize: 11, fill: "rgba(0,0,0,0.35)" }}
                tickFormatter={(v) => `${Number(v).toFixed(1)}%`}
                width={42}
              />
              <Tooltip
                formatter={(value, name) => [
                  `${Number(value ?? 0).toFixed(2)}%`,
                  String(name ?? ""),
                ]}
                labelFormatter={(label) =>
                  formatShortDate(String(label ?? ""), locale)
                }
                contentStyle={{
                  borderRadius: "12px",
                  border: "1px solid rgba(0,0,0,0.08)",
                  fontSize: "12px",
                }}
              />
              <Legend
                iconType="plainline"
                wrapperStyle={{ fontSize: "12px", paddingTop: "12px" }}
              />
              {protocols.map((protocol, i) => (
                <Line
                  key={protocol}
                  type="monotone"
                  dataKey={protocol}
                  stroke={pickColor(protocol, i)}
                  strokeWidth={protocol === "Nester" ? 2.5 : 1.5}
                  dot={false}
                  activeDot={{ r: 3 }}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Snapshot table */}
      {snapshots.length > 0 && (
        <div className="mt-5 overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-black/[0.05] dark:border-white/[0.05] text-[11px] text-black/35 dark:text-white/35">
                <th className="pb-3 pr-4 font-medium">Protocol</th>
                <th className="pb-3 pr-4 font-medium text-right">Current APY</th>
                <th className="pb-3 pr-4 font-medium text-right">30d Avg</th>
                <th className="pb-3 pr-4 font-medium text-right">7d Trend</th>
                <th className="pb-3 font-medium text-right">Your Allocation</th>
              </tr>
            </thead>
            <tbody>
              {snapshots.map((row, i) => (
                <tr key={row.protocol} className="border-b border-black/[0.04] dark:border-white/[0.04] last:border-0">
                  <td className="py-3 pr-4">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 rounded-full shrink-0"
                        style={{ background: pickColor(row.protocol, i) }}
                      />
                      <span
                        className={cn(
                          "text-sm",
                          row.protocol === "Nester" ? "font-medium text-black dark:text-white" : "text-black dark:text-white"
                        )}
                      >
                        {row.protocol}
                      </span>
                    </div>
                  </td>
                  <td className="py-3 pr-4 text-right font-mono text-sm text-black dark:text-white">
                    {row.currentApy.toFixed(1)}%
                  </td>
                  <td className="py-3 pr-4 text-right font-mono text-sm text-black/55 dark:text-white/55">
                    {row.avg30d != null ? `${row.avg30d.toFixed(1)}%` : "—"}
                  </td>
                  <td className="py-3 pr-4 text-right">
                    {row.trend7d == null ? (
                      <span className="font-mono text-sm text-black/35 dark:text-white/35">—</span>
                    ) : (
                    <span
                      className={cn(
                        "inline-flex items-center gap-0.5 font-mono text-sm",
                        row.trend7d >= 0 ? "text-emerald-600" : "text-red-500"
                      )}
                    >
                      {row.trend7d >= 0 ? (
                        <ArrowUpRight className="h-3 w-3" />
                      ) : (
                        <ArrowDownRight className="h-3 w-3" />
                      )}
                      {Math.abs(row.trend7d).toFixed(1)}%
                    </span>
                    )}
                  </td>
                  <td className="py-3 text-right text-sm text-black/55 dark:text-white/55">
                    {row.allocationPct != null ? `${row.allocationPct.toFixed(0)}%` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
