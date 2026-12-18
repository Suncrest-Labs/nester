/**
Baseline of `.toFixed(` calls in components/ and app/ (nester #1772).
Counts are the state when the guard landed. New files and increases fail the
guard test; reducing a count is always fine, so lower it when a site moves
to lib/i18n/format.ts.
*/
export const TOFIXED_BASELINE: Record<string, number> = {
  "app/dashboard/client-page.tsx": 3,
  "app/dashboard/history/client-page.tsx": 1,
  "app/portfolio/client-page.tsx": 8,
  "app/savings/page.tsx": 5,
  "app/savings/shared/[token]/client-page.tsx": 1,
  "app/stocks/client-page.tsx": 14,
  "app/vaults/[id]/client-page.tsx": 1,
  "app/vaults/client-page.tsx": 8,
  "app/yields/client-page.tsx": 5,
  "components/analytics/AllocationPieChart.tsx": 1,
  "components/analytics/PerformanceMetricsCards.tsx": 3,
  "components/analytics/VaultComparison.tsx": 1,
  "components/analytics/YieldComparisonChart.tsx": 6,
  "components/compound-interest/savings-calculator.tsx": 5,
  "components/dashboard/RebalanceSuggestionCard.tsx": 5,
  "components/portfolio-provider.tsx": 4,
  "components/position-cards.tsx": 4,
  "components/savings/ProgressVisualization.tsx": 5,
  "components/savings/ProjectionBand.tsx": 1,
  "components/savings/SavingsGoalsSection.tsx": 1,
  "components/savings/SavingsOnboardingWizard.tsx": 2,
  "components/stellar/NetworkFeeEstimate.tsx": 2,
  "components/vault-action-modals.tsx": 2,
  "components/vault/AllocationBuilder.tsx": 5,
  "components/vault/CreateVaultWizard.tsx": 3,
  "components/vault/depositModal.tsx": 1,
  "components/vault/withdrawModal.tsx": 1,
  "components/vaults/allocation-donut.tsx": 2,
  "components/vaults/apy-chart.tsx": 1,
  "components/vaults/risk-components.tsx": 2,
  "components/vaults/vault-metrics.tsx": 2,
  "components/websocket-provider.tsx": 2,
  "components/yields/AllocationComposer.tsx": 8,
};
