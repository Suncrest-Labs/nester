import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "@/context/locale-context";

const state = vi.hoisted(() => ({
    vaults: [] as unknown[],
    prices: { XLM: 0.1, USDC: 1 },
    getMyPosition: vi.fn(),
}));

vi.mock("@/components/wallet-provider", () => ({
    useWallet: () => ({ isConnected: true, address: "GTEST" }),
}));
vi.mock("@/hooks/useRequireWallet", () => ({ useRequireWallet: () => {} }));
vi.mock("@/components/auth-provider", () => ({
    useAuth: () => ({ isAuthenticated: true, userId: "u1", isSigningIn: false, signIn: vi.fn() }),
}));
vi.mock("@/hooks/useVaults", () => ({
    useVaults: () => ({ vaults: state.vaults, isLoading: false }),
}));
vi.mock("@/hooks/useTokenPrices", () => ({
    useTokenPrices: () => ({ prices: state.prices, loading: false }),
}));
vi.mock("@/lib/api/vaults", () => ({ vaultsApi: { getMyPosition: state.getMyPosition } }));
vi.mock("@/hooks/useVaultHistory", () => ({
    useVaultHistory: () => ({ history: [], isLoading: false }),
}));
vi.mock("@/hooks/useOfflineStatus", () => ({
    useOfflineStatus: () => ({ isOffline: false, lastSynced: null }),
}));
vi.mock("@/components/websocket-provider", () => ({
    useWebSocketContext: () => ({ lastUpdatedAt: null }),
}));
vi.mock("@/components/live-value", () => ({
    LiveValue: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/app-shell", () => ({
    AppShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/components/vault-action-modals", () => ({ WithdrawModal: () => null }));
vi.mock("@/components/dashboard/RebalanceSuggestionCard", () => ({
    RebalanceSuggestionCard: () => null,
}));

import Dashboard from "@/app/dashboard/client-page";

function vault(id: string, currency: string, balance: string, yieldEarned: string, apy: number) {
    return {
        id,
        currency,
        current_balance: balance,
        yield_earned: yieldEarned,
        total_deposited: balance,
        contract_address: "CTESTCONTRACT",
        status: "active",
        created_at: "2026-01-01T00:00:00Z",
        performance: { apy_30d: apy },
    };
}

const renderDashboard = () =>
    render(
        <LocaleProvider>
            <Dashboard />
        </LocaleProvider>
    );

const card = (label: string) => within(screen.getByText(label).parentElement!);

describe("dashboard metrics", () => {
    beforeEach(() => {
        state.prices = { XLM: 0.1, USDC: 1 };
        state.vaults = [
            vault("a", "XLM", "5000", "100", 0.1),
            vault("b", "USDC", "500", "1", 0.02),
        ];
        state.getMyPosition.mockReset();
        state.getMyPosition.mockImplementation(async (id: string) =>
            id === "a"
                ? {
                      total_deposited_usdc: "6000.000000",
                      current_value_usdc: "5000.000000",
                      unrealized_pnl_usdc: "-1000.000000",
                  }
                : {
                      total_deposited_usdc: "400.000000",
                      current_value_usdc: "500.000000",
                      unrealized_pnl_usdc: "+100.000000",
                  }
        );
    });

    it("shows token amounts with their symbol and USD value", async () => {
        renderDashboard();
        expect(await screen.findByText("+100.00 XLM")).toBeInTheDocument();
        expect(screen.getByText(/5,000\.00 XLM/)).toBeInTheDocument();
        expect(screen.getAllByText("≈ $500.00")).toHaveLength(2);
    });

    it("converts the totals to USD and weights the APY", async () => {
        renderDashboard();
        expect(await screen.findByText("$1,000.00", { selector: "p" })).toBeInTheDocument();
        expect(card("Total yield earned").getByText("$11.00")).toBeInTheDocument();
        expect(card("Position APY").getByText("6.00%")).toBeInTheDocument();
        expect(screen.queryByText(/unpriced/)).not.toBeInTheDocument();
    });

    it("shows the earnings breakdown from the API's cost basis", async () => {
        renderDashboard();
        expect(await screen.findByText("$0.00 (0.00%)")).toBeInTheDocument();
        expect(card("Deposited").getByText("$1,000.00")).toBeInTheDocument();
        expect(card("Current value").getByText("$1,000.00")).toBeInTheDocument();
    });

    it("shows a loss as negative", async () => {
        state.vaults = [vault("a", "XLM", "5000", "0", 0.1)];
        renderDashboard();
        expect(await screen.findByText("-$100.00 (-16.67%)")).toBeInTheDocument();
    });

    it("warns about an unpriced asset instead of counting it as $0", async () => {
        state.prices = { XLM: 0, USDC: 1 };
        renderDashboard();
        expect(await screen.findByText("+$100.00 (+25.00%)")).toBeInTheDocument();
        expect(screen.getAllByText("1 asset unpriced, total excludes it")).toHaveLength(2);
        expect(screen.getByText("$500.00", { selector: "p" })).toBeInTheDocument();
        expect(screen.getByText("Price unavailable")).toBeInTheDocument();
        expect(screen.getByText("Some positions could not be included in these figures")).toBeInTheDocument();
    });

    it("shows a dash when no position is funded", async () => {
        state.vaults = [vault("a", "USDC", "0", "0", 0.05)];
        renderDashboard();
        expect(await screen.findByText("No funded positions")).toBeInTheDocument();
    });

    it("says earnings are unavailable when positions fail to load", async () => {
        state.getMyPosition.mockRejectedValue(new Error("boom"));
        renderDashboard();
        expect(await screen.findAllByText("Unavailable")).toHaveLength(3);
    });
});
