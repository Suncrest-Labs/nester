/** History totals come from the API for the whole range, per asset (nester #1821). */
import type React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import HistoryPage from "@/app/dashboard/history/client-page";
import { LocaleProvider } from "@/context/locale-context";
import { formatAssetTotals, formatStatementPeriod } from "@/lib/activity-totals";
import { activityApi } from "@/lib/api/activity";
import { exportPdf } from "@/lib/export/pdf";
import { getLastRequestId, setLastRequestId } from "@/lib/observability/request-id";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/dashboard/history",
}));
vi.mock("@/components/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/wallet-provider", () => ({
  useWallet: () => ({ isConnected: true, user: { address: "GTEST" } }),
}));
vi.mock("@/components/auth-provider", () => ({
  useAuth: () => ({ userId: "user-1", isAuthenticated: true }),
}));
vi.mock("@/hooks/useVaults", () => ({ useVaults: () => ({ vaults: [] }) }));
vi.mock("@/lib/export/pdf", () => ({ exportPdf: vi.fn() }));
vi.mock("@/lib/api/activity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/activity")>();
  return {
    ...actual,
    activityApi: { ...actual.activityApi, summary: vi.fn() },
  };
});

const SUMMARY = [
  { asset: "USDC", deposited: "1250.0000000", withdrawn: "40.5", yield: "0" },
  { asset: "XLM", deposited: "300", withdrawn: "0", yield: "0.0000001" },
];
const DEPOSITED = "1,250.00 USDC · 300.00 XLM";

function row(id: string, amount: string) {
  return {
    id,
    timestamp: "2026-01-15T12:00:00Z",
    type: "Deposit",
    vaultName: "USDC Vault",
    amount,
    asset: "USDC",
    status: "Confirmed",
  };
}

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LocaleProvider>
        <HistoryPage />
      </LocaleProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(exportPdf).mockClear();
  vi.mocked(activityApi.summary).mockReset().mockResolvedValue(SUMMARY);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const secondPage = url.includes("cursor=page-2");
      return Response.json(
        secondPage
          ? { data: [row("b", "7")], prevCursor: "page-1" }
          : { data: [row("a", "5")], nextCursor: "page-2" },
      );
    }),
  );
});

describe("history totals", () => {
  it("shows per-asset totals that do not change with the page", async () => {
    renderPage();
    expect(await screen.findByText(DEPOSITED)).toBeInTheDocument();
    expect(screen.getByText("40.50 USDC")).toBeInTheDocument();
    expect(screen.getByText("0.0000001 XLM")).toBeInTheDocument();

    await screen.findByText("5.00 USDC");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("7.00 USDC");

    expect(screen.getByText(DEPOSITED)).toBeInTheDocument();
    expect(activityApi.summary).toHaveBeenCalledTimes(1);
  });

  it("requests totals for the active filters and prints them with the period on the PDF", async () => {
    renderPage();
    await screen.findByText(DEPOSITED);
    fireEvent.click(screen.getByLabelText("Deposit"));
    const [from] = document.querySelectorAll<HTMLInputElement>('input[type="date"]');
    fireEvent.change(from, { target: { value: "2026-01-01" } });
    await waitFor(() =>
      expect(activityApi.summary).toHaveBeenLastCalledWith("type=Deposit&from=2026-01-01"),
    );

    const pdf = await screen.findByRole("button", { name: "PDF" });
    await waitFor(() => expect(pdf).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "PDF" }));
    expect(exportPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        period: "From 2026-01-01",
        summary: {
          totalDeposited: DEPOSITED,
          totalWithdrawn: "40.50 USDC",
          totalYield: "0.0000001 XLM",
        },
      }),
    );
  });

  it("does not show or export totals it could not load", async () => {
    vi.mocked(activityApi.summary).mockRejectedValue(new Error("down"));
    renderPage();
    expect(await screen.findAllByText("Unavailable")).toHaveLength(3);
    expect(await screen.findByRole("button", { name: "PDF" })).toBeDisabled();
  });
});

describe("statement text", () => {
  it("shows a plain zero when there is nothing to total", () => {
    expect(formatAssetTotals([], "deposited")).toBe("0.00");
  });

  it("describes the date range", () => {
    expect(formatStatementPeriod("2026-01-01", "2026-01-31")).toBe("2026-01-01 to 2026-01-31");
    expect(formatStatementPeriod(undefined, "2026-01-31")).toBe("Up to 2026-01-31");
    expect(formatStatementPeriod("", "")).toBe("All dates");
  });
});

describe("history error request ID", () => {
  it("shows the failed activity request's own ID, not the last global one", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        // Hold the body pending so the mock can record the summary's ID after
        // apiFetch has already captured the activity response headers.
        const encoder = new TextEncoder();
        return new Response(
          new ReadableStream({
            start(controller) {
              setTimeout(() => {
                setLastRequestId("summary-id");
                controller.enqueue(encoder.encode("down"));
                controller.close();
              }, 0);
            },
          }),
          {
            status: 500,
            headers: { "Content-Type": "text/plain", "X-Request-ID": "activity-id" },
          },
        );
      }),
    );

    renderPage();

    expect(await screen.findByText("Request ID: activity-id")).toBeInTheDocument();
    expect(screen.queryByText("Request ID: summary-id")).not.toBeInTheDocument();
    expect(getLastRequestId()).toBe("summary-id");
  });
});
