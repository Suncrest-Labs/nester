import type { ActivityAssetSummary } from "@/lib/api/activity";
import type { Locale } from "@/lib/i18n/config";
import { formatUsdcDetail } from "@/lib/i18n/format";

/** One total with its units, e.g. "1,250.00 USDC · 300.00 XLM". Assets are never added together. */
export function formatAssetTotals(
  summary: ActivityAssetSummary[],
  field: "deposited" | "withdrawn" | "yield",
  locale?: Locale,
): string {
  const totals = summary
    .filter((row) => Number(row[field]) !== 0)
    .map((row) => `${formatUsdcDetail(row[field], locale)} ${row.asset}`);
  return totals.length > 0 ? totals.join(" · ") : formatUsdcDetail(0, locale);
}

/** The date range printed on a statement. */
export function formatStatementPeriod(from?: string, to?: string): string {
  if (from && to) return `${from} to ${to}`;
  if (from) return `From ${from}`;
  if (to) return `Up to ${to}`;
  return "All dates";
}
