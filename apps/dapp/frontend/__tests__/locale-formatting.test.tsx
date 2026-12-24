/**
 * Integration tests confirming user-facing numbers, currencies, and dates
 * reformat when the active locale switches between `en` and `fr` (nester #1812).
 */
import type React from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider, useLocale } from "@/context/locale-context";
import { AnimatedBalance } from "@/components/animated-balance";
import { DeadlineBadge } from "@/components/savings/DeadlineBadge";
import { formatFullDeadline } from "@/lib/savings/deadline";
import { formatProjectionAmount } from "@/lib/api/projection";
import { useSavingsChartData } from "@/hooks/useSavingsChartData";
import { vaultsApi } from "@/lib/api/vaults";
import { DepositModal } from "@/components/vault/depositModal";
import type { Vault as VaultType } from "@/lib/types/vault";

vi.mock("@/lib/api/vaults", () => ({
  vaultsApi: { getApyHistory: vi.fn() },
}));

vi.mock("@/components/wallet-provider", () => ({
  useWallet: () => ({
    address: "GABC1234567890123456789012345678901234567890123456789012345678",
    networkMismatch: false,
  }),
}));

vi.mock("@/components/portfolio-provider", () => ({
  usePortfolio: () => ({
    getAvailableBalance: () => 1234.56,
    recordPendingDeposit: vi.fn(),
    confirmPendingDeposit: vi.fn(),
    failPendingDeposit: vi.fn(),
    refreshBalances: vi.fn(),
  }),
}));

vi.mock("@/hooks/useDepositPreflight", () => ({
  useDepositPreflight: () => ({
    result: null,
    refresh: vi.fn(),
    horizonUrl: "https://horizon-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
  }),
}));

vi.mock("@/lib/stellar/transaction", () => ({
  TX_STAGES: ["simulate", "sign", "submit", "confirmed"],
  executeVaultDeposit: vi.fn(),
  assertWalletOnDappNetwork: vi.fn(),
  resolveDepositMinSharesOut: vi.fn(),
  previewDeposit: vi
    .fn()
    .mockResolvedValue({ sharesExpected: BigInt(0), available: false }),
  truncateTxHash: (h: string) => h.slice(0, 8),
}));

const normalizeSpaces = (value: string | null | undefined) =>
  (value ?? "").replace(/\u202f|\u00a0/g, " ");

const mockVault: VaultType = {
  id: "usdc",
  name: "USDC Market",
  description: "Test market",
  marketType: "single",
  tokens: ["USDC"],
  currentApy: 10,
  apyRange: "8-12%",
  tvl: 1000000,
  utilization: 80,
  allocations: [],
  supportedAssets: ["USDC"],
  maturityTerms: "Flexible",
  earlyWithdrawalPenalty: "None",
  apyHistory: [],
  strategies: [],
};

function renderWithFrenchLocale(ui: React.ReactElement) {
  return render(<LocaleProvider initialLocale="fr">{ui}</LocaleProvider>);
}

function GreetingProbe() {
  const { t } = useLocale();
  return (
    <div>
      <span data-testid="morning">{t("dashboard.greeting.morning")}</span>
      <span data-testid="afternoon">{t("dashboard.greeting.afternoon")}</span>
      <span data-testid="evening">{t("dashboard.greeting.evening")}</span>
    </div>
  );
}

describe("locale-aware formatting across components and helpers", () => {
  const previousTz = process.env.TZ;

  beforeAll(() => {
    process.env.TZ = "UTC";
  });

  afterAll(() => {
    if (previousTz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = previousTz;
    }
  });

  it("formats savings deadline dates in English and French", () => {
    expect(formatFullDeadline("2026-12-22T12:00:00Z", "en")).toBe("December 22, 2026");
    expect(formatFullDeadline("2026-12-22T12:00:00Z", "fr")).toBe("22 décembre 2026");
  });

  it("renders DeadlineBadge tooltip in French when fr locale is active", async () => {
    renderWithFrenchLocale(
      <DeadlineBadge deadline="2026-12-22T12:00:00Z" status="active" />
    );
    fireEvent.focus(screen.getByRole("status"));
    await waitFor(() => {
      expect(screen.getByRole("tooltip").textContent).toContain("22 décembre 2026");
    });
  });

  it("formats projection amounts in English and French", () => {
    expect(formatProjectionAmount("1234.56", "en")).toBe("1,234.56");
    expect(normalizeSpaces(formatProjectionAmount("1234.56", "fr"))).toBe("1 234,56");
  });

  it("renders AnimatedBalance in French USD format when fr locale is active", async () => {
    const { container } = renderWithFrenchLocale(<AnimatedBalance value={1234.56} />);
    await waitFor(() => {
      expect(normalizeSpaces(container.textContent)).toBe("1 234,56 $US");
    });
  });

  it("renders DepositModal available balance in French format when fr locale is active", async () => {
    renderWithFrenchLocale(<DepositModal open vault={mockVault} onClose={() => {}} />);
    await waitFor(() => {
      expect(normalizeSpaces(document.body.textContent)).toContain("1 234,56 USDC");
    });
  });

  it("formats savings chart dates in French when fr locale is active", async () => {
    vi.mocked(vaultsApi.getApyHistory).mockResolvedValue({
      vault_id: "v1",
      period: "30d",
      points: [{ timestamp: "2026-12-22T12:00:00Z", apy: 0.085 }],
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>
        <LocaleProvider initialLocale="fr">{children}</LocaleProvider>
      </QueryClientProvider>
    );

    const { result } = renderHook(() => useSavingsChartData("v1", "30d"), { wrapper });
    await waitFor(() => expect(result.current.data?.[0]?.date).toBe("22 déc."));
  });

  it("translates dashboard greetings for en and fr locales", async () => {
    const { unmount } = render(
      <LocaleProvider>
        <GreetingProbe />
      </LocaleProvider>
    );
    expect(screen.getByTestId("morning").textContent).toBe("Good morning.");
    expect(screen.getByTestId("afternoon").textContent).toBe("Good afternoon.");
    expect(screen.getByTestId("evening").textContent).toBe("Good evening.");
    unmount();

    renderWithFrenchLocale(<GreetingProbe />);
    await waitFor(() => {
      expect(screen.getByTestId("morning").textContent).toBe("Bonjour.");
      expect(screen.getByTestId("afternoon").textContent).toBe("Bon après-midi.");
      expect(screen.getByTestId("evening").textContent).toBe("Bonsoir.");
    });
  });
});
