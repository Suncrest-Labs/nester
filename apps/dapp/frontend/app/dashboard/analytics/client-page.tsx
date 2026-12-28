"use client";

import { useWallet } from "@/components/wallet-provider";
import { useState, useEffect } from "react";
import { api, type ApiUserAnalytics } from "@/lib/api/client";
import PortfolioChart from "@/components/analytics/PortfolioChart";
import { VaultComparison } from "@/components/analytics/VaultComparison";
import { AllocationPieChart } from "@/components/analytics/AllocationPieChart";
import { YieldBreakdownChart } from "@/components/analytics/YieldBreakdownChart";
import { PerformanceMetricsCards } from "@/components/analytics/PerformanceMetricsCards";
import { AnalyticsSkeleton } from "@/components/skeletons/page-skeletons";
import { EmptyState } from "@/components/ui/empty-state/empty-state";
import { AlertTriangle, BarChart3 } from "lucide-react";

const TIME_RANGES = [
  { value: "7", label: "7D" },
  { value: "30", label: "1M" },
  { value: "90", label: "3M" },
  { value: "365", label: "1Y" },
  { value: "all", label: "All" },
] as const;

const toDateParam = (date: Date) => date.toISOString().split("T")[0];

export default function AnalyticsPage() {
  const { address } = useWallet();
  const [analyticsData, setAnalyticsData] = useState<ApiUserAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [timeRange, setTimeRange] = useState<string>("30"); // default 30 days
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!address) return;
    let cancelled = false;

    const fetchData = async () => {
      setLoading(true);
      setError(null);
      try {
        // "All" has no lower bound, so `from` is omitted and the backend
        // applies its own default range.
        const params: { from?: string; to?: string } = { to: toDateParam(new Date()) };
        if (timeRange !== "all") {
          const from = new Date();
          from.setDate(from.getDate() - parseInt(timeRange, 10));
          params.from = toDateParam(from);
        }
        const data = await api.analytics.getMine(params);
        if (cancelled) return;
        setAnalyticsData(data);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load analytics");
        setAnalyticsData(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchData();
    return () => {
      cancelled = true;
    };
  }, [address, timeRange, reloadKey]);

  // Loading, error and empty are three distinct states: a skeleton while the
  // request is in flight, an inline error with a retry, and an empty state only
  // once we know the response carried no snapshots.
  if (loading) return <AnalyticsSkeleton />;

  if (error) {
    return (
      <div data-testid="analytics-error-state" className="p-6">
        <EmptyState
          icon={AlertTriangle}
          title="Couldn't load analytics"
          description={error}
          size="lg"
          action={{ label: "Retry", onClick: () => setReloadKey((key) => key + 1) }}
        />
      </div>
    );
  }

  if (!analyticsData || analyticsData.daily_snapshots.length === 0) {
    return (
      <div data-testid="analytics-empty-state" className="p-6">
        <EmptyState
          icon={BarChart3}
          title="No analytics yet"
          description="Once you supply assets to a market we will chart your performance here."
          size="lg"
        />
      </div>
    );
  }

  // Monetary fields arrive as decimal strings; convert once at the edge so the
  // chart components keep their numeric props.
  const portfolioSnapshots = analyticsData.daily_snapshots.map((snapshot) => ({
    date: snapshot.date,
    total_balance_usd: Number(snapshot.total_balance_usd),
    yield_earned_usd: Number(snapshot.yield_earned_usd),
  }));
  const yieldBreakdownData = analyticsData.vault_monthly_yield.map((item) => ({
    vault_id: item.vault_id,
    vault_name: item.vault_name,
    month: item.month,
    yield_usd: Number(item.yield_usd),
  }));
  const allocationData = analyticsData.current_allocation.map((item) => ({
    protocol: item.protocol,
    allocation_pct: item.allocation_pct,
    balance_usd: Number(item.balance_usd),
    apy: item.apy,
  }));
  const metrics = analyticsData.performance_metrics;
  const performanceData = {
    total_yield_earned: Number(metrics.total_yield_earned),
    yield_change_pct: metrics.yield_change_pct,
    best_vault_name: metrics.best_vault_name,
    best_vault_apy: metrics.best_vault_apy,
    average_apy: metrics.average_apy,
    total_deposited: Number(metrics.total_deposited),
    total_withdrawn: Number(metrics.total_withdrawn),
    net_position: Number(metrics.net_position),
  };
  const vaultComparisonData = analyticsData.vaults.map((vault) => ({
    id: vault.id,
    name: vault.name,
    balance_usd: Number(vault.balance_usd),
    apy: vault.apy,
    yield_earned: Number(vault.yield_earned),
    lock_period_days: vault.lock_period_days,
  }));

  return (
    <div className="space-y-8 p-6">
      <div className="flex flex-wrap gap-4 mb-4">
        {TIME_RANGES.map((range) => (
          <button
            key={range.value}
            onClick={() => setTimeRange(range.value)}
            className={`px-3 py-1 rounded text-sm font-medium ${timeRange === range.value ? "bg-blue-600 text-white" : "bg-gray-200 hover:bg-gray-300"}`}
          >
            {range.label}
          </button>
        ))}
      </div>

      {/* Section 1: PortfolioChart */}
      <PortfolioChart data={portfolioSnapshots} />

      {/* Section 2: Yield Breakdown */}
      <YieldBreakdownChart data={yieldBreakdownData} />

      {/* Section 3: Allocation Pie Chart */}
      <AllocationPieChart data={allocationData} />

      {/* Section 4: Performance Metrics Cards */}
      <PerformanceMetricsCards data={performanceData} />

      {/* Section 5: Vault Comparison */}
      <VaultComparison vaults={vaultComparisonData} />

      {/* Section 6: Benchmark Card — external comparison rates (DeFi average,
          Nigerian bank rate, Nigerian inflation) have no live data source
          wired up yet. Rather than show fabricated numbers next to the
          user's real APY, this section is omitted until a real source is
          integrated (nester#1125). */}
    </div>
  );
}
