import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import AnalyticsPage from "@/app/dashboard/analytics/client-page";
import type { ApiUserAnalytics } from "@/lib/api/client";

const mockUseWallet = vi.fn();
const mockGetMine = vi.fn();

vi.mock("@/components/wallet-provider", () => ({
  useWallet: () => mockUseWallet(),
}));

vi.mock("@/lib/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      analytics: {
        ...actual.api.analytics,
        getMine: (...args: unknown[]) => mockGetMine(...args),
      },
    },
  };
});

const sampleAnalytics: ApiUserAnalytics = {
  daily_snapshots: [
    { date: "2026-12-01", total_balance_usd: "1000.00", yield_earned_usd: "10.00" },
    { date: "2026-12-02", total_balance_usd: "1100.50", yield_earned_usd: "12.25" },
  ],
  vault_monthly_yield: [
    { vault_id: "v1", vault_name: "Blend Vault", month: "2026-12", yield_usd: "22.25" },
  ],
  current_allocation: [
    { protocol: "Blend", allocation_pct: 100, balance_usd: "1100.50", apy: 8.5 },
  ],
  performance_metrics: {
    total_yield_earned: "22.25",
    yield_change_pct: 4.2,
    best_vault_name: "Blend Vault",
    best_vault_apy: 8.5,
    average_apy: 8.5,
    total_deposited: "1000.00",
    total_withdrawn: "0.00",
    net_position: "1100.50",
  },
  vaults: [
    {
      id: "v1",
      name: "Blend Vault",
      balance_usd: "1100.50",
      apy: 8.5,
      yield_earned: "22.25",
      lock_period_days: 30,
    },
  ],
};

const emptyAnalytics: ApiUserAnalytics = {
  daily_snapshots: [],
  vault_monthly_yield: [],
  current_allocation: [],
  performance_metrics: {
    total_yield_earned: "0",
    yield_change_pct: 0,
    best_vault_name: "",
    best_vault_apy: 0,
    average_apy: 0,
    total_deposited: "0",
    total_withdrawn: "0",
    net_position: "0",
  },
  vaults: [],
};

describe("AnalyticsPage", () => {
  beforeEach(() => {
    mockUseWallet.mockReset();
    mockGetMine.mockReset();
    mockUseWallet.mockReturnValue({
      address: "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGZP1WKU56V25HXQOPJFHM",
    });
  });

  it("renders the connected user's analytics fetched through the API client", async () => {
    mockGetMine.mockResolvedValue(sampleAnalytics);

    render(<AnalyticsPage />);

    expect(await screen.findByText("Total Yield Earned")).toBeInTheDocument();
    // Fetched via the shared client with a date range, not a raw fetch to a
    // user-id path.
    expect(mockGetMine).toHaveBeenCalledTimes(1);
    const params = mockGetMine.mock.calls[0][0] as { from?: string; to?: string };
    expect(params.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(params.to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("shows the empty state when the API returns no snapshots", async () => {
    mockGetMine.mockResolvedValue(emptyAnalytics);

    render(<AnalyticsPage />);

    expect(await screen.findByTestId("analytics-empty-state")).toBeInTheDocument();
  });

  it("shows an error state with a retry when the request fails", async () => {
    mockGetMine.mockRejectedValue(new Error("Failed to fetch analytics"));

    render(<AnalyticsPage />);

    expect(await screen.findByTestId("analytics-error-state")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});
