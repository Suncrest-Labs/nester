"use client";

import React, { useState, useEffect, useMemo } from "react";
import { cn } from "@/lib/utils";
import FilterBar, { FilterState } from "@/components/history/FilterBar";
import TransactionTable from "@/components/history/TransactionTable";
import { exportActivityCsv, type ActivityExportRow } from "@/lib/export/csv";
import { exportPdf } from "@/lib/export/pdf";
import { useWallet } from "@/components/wallet-provider";
import { useRequireWallet } from "@/hooks/useRequireWallet";
import { useAuth } from "@/components/auth-provider";
import { useLocale } from "@/context/locale-context";
import { useActivitySummary } from "@/hooks/useActivitySummary";
import { useVaults } from "@/hooks/useVaults";
import { formatAssetTotals, formatStatementPeriod } from "@/lib/activity-totals";
import { ApiError } from "@/lib/api/client";
import {
  listActivity,
  type ActivityListResponse,
  type ActivityTransaction as Transaction,
} from "@/lib/api/activity";
import { AppShell } from "@/components/app-shell";
import { motion } from "framer-motion";

const SUMMARY_CARDS = [
  { label: "Total Deposited", field: "deposited" },
  { label: "Total Withdrawn", field: "withdrawn" },
  { label: "Total Yield Earned", field: "yield" },
] as const;

export default function HistoryPage() {
  const { isConnected, user } = useWallet();
  useRequireWallet();
  const { userId } = useAuth();
  const { locale } = useLocale();
  const { vaults } = useVaults(userId ?? undefined);

  const vaultOptions = useMemo(
    () => vaults.map((v) => ({ id: v.id, name: `${v.currency} Vault` })),
    [vaults]
  );


  const [filters, setFilters] = useState<FilterState>({
    types: {},
    status: "All",
    searchTerm: "",
  });

  const [cursor, setCursor] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [prevCursor, setPrevCursor] = useState<string | null>(null);

  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [errorRequestId, setErrorRequestId] = useState<string | null>(null);

  const filterParams = () => {
    const params = new URLSearchParams();
    const activeTypes = Object.keys(filters.types).filter((k) => filters.types[k]);
    if (activeTypes.length) params.append("type", activeTypes.join(","));
    if (filters.fromDate) params.append("from", filters.fromDate);
    if (filters.toDate) params.append("to", filters.toDate);
    if (filters.vaultId) params.append("vault", filters.vaultId);
    if (filters.status && filters.status !== "All") params.append("status", filters.status);
    if (filters.searchTerm) params.append("q", filters.searchTerm);
    return params;
  };

  const { data: summary, isError: summaryFailed } = useActivitySummary(filterParams().toString());

  const buildQuery = () => {
    const params = filterParams();
    if (user?.address) params.append("userId", user.address);
    if (cursor) params.append("cursor", cursor);
    params.append("limit", "25");
    return params.toString();
  };

  useEffect(() => {
    if (!isConnected) return;
    const controller = new AbortController();
    const fetchData = async () => {
      setLoading(true);
      setError(null);
      setErrorRequestId(null);
      try {
        const query = buildQuery();
        const json: ActivityListResponse = await listActivity(query, {
          signal: controller.signal,
        });
        setTransactions(json.data ?? []);
        setNextCursor(json.nextCursor ?? null);
        setPrevCursor(json.prevCursor ?? null);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError("Couldn't load your history. Retry");
        // Use the ID of this failed response, not the global last-seen ID:
        // the summary request runs concurrently and can overwrite it.
        setErrorRequestId(err instanceof ApiError ? err.requestId ?? null : null);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void fetchData();
    return () => controller.abort();
  }, [isConnected, filters, cursor]);

  const filteredTransactions = useMemo(() => {
    if (!filters.searchTerm) return transactions;
    const term = filters.searchTerm.toLowerCase();
    return transactions.filter((tx) => {
      const hashMatch = tx.txHash?.toLowerCase().includes(term) ?? false;
      const amountMatch = tx.amount.includes(term);
      return hashMatch || amountMatch;
    });
  }, [transactions, filters.searchTerm]);

  // Exact API amounts, not the 2dp display string, so records reconcile.
  const toExportRows = (txs: typeof filteredTransactions): ActivityExportRow[] =>
    txs.map((tx) => ({
      date: tx.timestamp,
      type: tx.type,
      usdcAmount: tx.amount,
      shares: tx.shares,
      sharePrice: tx.sharePrice,
      txHash: tx.txHash,
    }));

  const toExportTx = (txs: typeof filteredTransactions) =>
    txs.map((tx) => ({
      date: tx.timestamp,
      type: tx.type,
      vault: tx.vaultName,
      amount: Number(tx.amount).toFixed(2),
      status: tx.status,
      txHash: tx.txHash,
    }));

  const handleCsvExport = () => {
    exportActivityCsv(toExportRows(filteredTransactions), "nester-activity.csv");
  };
  const handlePdfExport = () => {
    if (!summary) return;
    exportPdf({
      transactions: toExportTx(filteredTransactions),
      // The rest of the statement is in English, so its numbers are too.
      summary: {
        totalDeposited: formatAssetTotals(summary, "deposited"),
        totalWithdrawn: formatAssetTotals(summary, "withdrawn"),
        totalYield: formatAssetTotals(summary, "yield"),
      },
      period: formatStatementPeriod(filters.fromDate, filters.toDate),
      title: "Nester Transaction Statement",
    });
  };

  const goNext = () => setCursor(nextCursor);
  const goPrev = () => setCursor(prevCursor);

  if (!isConnected) return null;

  return (
    <AppShell>
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
        className="my-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between"
      >
        <div className="text-[28px] font-semibold text-black dark:text-white">Transaction History</div>
      </motion.div>

      {/* Totals over the whole filtered range */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3 mb-6">
        {SUMMARY_CARDS.map(({ label, field }) => (
          <div key={field} className="rounded-xl border p-4 bg-white dark:bg-[#100F0F]">
            <p className="text-sm text-gray-500">{label}</p>
            <p className="mt-1 text-lg font-medium text-black dark:text-white">
              {summary ? formatAssetTotals(summary, field, locale) : summaryFailed ? "Unavailable" : "—"}
            </p>
          </div>
        ))}
      </div>

      <FilterBar vaultOptions={vaultOptions} onChange={setFilters} />

      <TransactionTable
        transactions={filteredTransactions}
        loading={loading}
        error={error ?? undefined}
        errorRequestId={errorRequestId ?? undefined}
        onExportCsv={handleCsvExport}
        onExportPdf={handlePdfExport}
        pdfDisabled={!summary}
      />

      {/* Pagination Controls */}
      <div className="mt-6 flex justify-center gap-4">
        <button
          onClick={goPrev}
          disabled={!prevCursor}
          className={cn(
            "rounded-md px-4 py-2 border",
            prevCursor ? "bg-white dark:bg-[#100F0F] hover:bg-gray-100" : "bg-gray-100 text-gray-400 cursor-not-allowed"
          )}
        >
          Previous
        </button>
        <button
          onClick={goNext}
          disabled={!nextCursor}
          className={cn(
            "rounded-md px-4 py-2 border",
            nextCursor ? "bg-white dark:bg-[#100F0F] hover:bg-gray-100" : "bg-gray-100 text-gray-400 cursor-not-allowed"
          )}
        >
          Next
        </button>
      </div>
    </AppShell>
  );
}
