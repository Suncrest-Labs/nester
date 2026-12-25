import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ConnectWallet } from "@/components/connect-wallet";
import { formatCurrency, formatNumber } from "@/lib/i18n/format";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const mockConnect = vi.fn();
const mockDisconnect = vi.fn();

vi.mock("@/components/wallet-provider", () => ({
  useWallet: vi.fn(),
}));

const mockUsePortfolio = vi.fn();
vi.mock("@/components/portfolio-provider", () => ({
  usePortfolio: () => mockUsePortfolio(),
}));

const mockUseTokenPrices = vi.fn();
vi.mock("@/hooks/useTokenPrices", () => ({
  useTokenPrices: () => mockUseTokenPrices(),
}));

vi.mock("@/context/locale-context", () => ({
  useLocale: () => ({
    locale: "en",
    setLocale: vi.fn(),
    t: (key: string) => key,
    formatCurrency: (amount: number, currency: string) => formatCurrency(amount, currency, "en"),
    formatNumber: (value: number, options?: Intl.NumberFormatOptions) => formatNumber(value, "en", options),
    formatDate: vi.fn(),
  }),
}));

vi.mock("@/components/notifications-provider", () => ({
  useNotifications: () => ({ addNotification: vi.fn() }),
}));

vi.mock("@/hooks/useNetwork", () => ({
  useNetwork: () => ({ currentNetwork: { id: "testnet" } }),
}));

describe("ConnectWallet", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { useWallet } = await import("@/components/wallet-provider");
    vi.mocked(useWallet).mockReturnValue({
      connect: mockConnect,
      disconnect: mockDisconnect,
      isConnecting: false,
      wallets: [{ id: "freighter", name: "Freighter", icon: null }],
      walletsLoaded: true,
      isConnected: false,
      address: null,
      selectedWalletId: null,
    } as unknown as ReturnType<typeof useWallet>);
    mockUsePortfolio.mockReturnValue({
      balances: { USDC: 0, XLM: 0, USDT: 0 },
      applyBalanceUpdate: vi.fn(),
    });
    mockUseTokenPrices.mockReturnValue({
      prices: { XLM: 0.1, USDC: 1.0 },
      loading: false,
    });
  });

  // The disconnected screen deliberately shows one Connect button and no
  // wallet list: a first-time visitor should not be handed a grid of wallets
  // they may not have installed. The list is one click away.
  it("shows a single connect action when disconnected", () => {
    render(<ConnectWallet />);
    expect(screen.getByRole("button", { name: /^Connect$/ })).toBeInTheDocument();
    expect(screen.queryByText("Freighter")).not.toBeInTheDocument();
  });

  it("reveals the wallet list after the connect action is used", () => {
    render(<ConnectWallet />);
    fireEvent.click(screen.getByRole("button", { name: /^Connect$/ }));
    expect(screen.getByText("Freighter")).toBeInTheDocument();
  });

  it("calls connect when wallet is selected", async () => {
    mockConnect.mockResolvedValue(undefined);
    render(<ConnectWallet />);
    fireEvent.click(screen.getByRole("button", { name: /^Connect$/ }));
    fireEvent.click(screen.getByText("Freighter"));
    expect(mockConnect).toHaveBeenCalledWith("freighter");
  });

  it("shows connected state when wallet is linked", async () => {
    const { useWallet } = await import("@/components/wallet-provider");
    vi.mocked(useWallet).mockReturnValue({
      connect: mockConnect,
      disconnect: mockDisconnect,
      isConnecting: false,
      wallets: [],
      walletsLoaded: true,
      isConnected: true,
      address: "GABC1234567890",
      user: { address: "GABC1234567890" },
      selectedWalletId: "freighter",
    } as unknown as ReturnType<typeof useWallet>);

    render(<ConnectWallet />);
    expect(screen.getByText(/wallet connected/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /fund with friendbot/i })).toBeInTheDocument();
  });

  it("displays 10,000 XLM at $0.10 as $1,000.00 total with per-asset breakdown", async () => {
    const { useWallet } = await import("@/components/wallet-provider");
    vi.mocked(useWallet).mockReturnValue({
      connect: mockConnect,
      disconnect: mockDisconnect,
      isConnecting: false,
      wallets: [],
      walletsLoaded: true,
      isConnected: true,
      address: "GABC1234567890",
      selectedWalletId: "freighter",
    } as unknown as ReturnType<typeof useWallet>);
    mockUsePortfolio.mockReturnValue({
      balances: { USDC: 0, XLM: 10_000, USDT: 0 },
      applyBalanceUpdate: vi.fn(),
    });
    mockUseTokenPrices.mockReturnValue({
      prices: { XLM: 0.1, USDC: 1.0 },
      loading: false,
    });

    render(<ConnectWallet />);
    expect(screen.getByTestId("wallet-total-usd")).toHaveTextContent("$1,000.00");
    expect(screen.getByTestId("wallet-asset-balances")).toHaveTextContent("10,000 XLM");
    expect(screen.queryByRole("button", { name: /fund with friendbot/i })).not.toBeInTheDocument();
  });

  it("excludes unpriced assets from USD total and keeps empty-wallet check on raw balances", async () => {
    const { useWallet } = await import("@/components/wallet-provider");
    vi.mocked(useWallet).mockReturnValue({
      connect: mockConnect,
      disconnect: mockDisconnect,
      isConnecting: false,
      wallets: [],
      walletsLoaded: true,
      isConnected: true,
      address: "GABC1234567890",
      selectedWalletId: "freighter",
    } as unknown as ReturnType<typeof useWallet>);
    mockUsePortfolio.mockReturnValue({
      balances: { USDC: 0, XLM: 10_000, USDT: 50 },
      applyBalanceUpdate: vi.fn(),
    });
    mockUseTokenPrices.mockReturnValue({
      prices: { XLM: 0, USDC: 1.0 },
      loading: false,
    });

    render(<ConnectWallet />);
    expect(screen.getByTestId("wallet-total-usd")).toHaveTextContent("$0.00");
    expect(screen.getByTestId("unpriced-assets-notice")).toHaveTextContent("Excludes unpriced assets: XLM, USDT");
    expect(screen.queryByRole("button", { name: /fund with friendbot/i })).not.toBeInTheDocument();
  });

  it("distinguishes pending prices from unavailable prices while loading", async () => {
    const { useWallet } = await import("@/components/wallet-provider");
    vi.mocked(useWallet).mockReturnValue({
      connect: mockConnect,
      disconnect: mockDisconnect,
      isConnecting: false,
      wallets: [],
      walletsLoaded: true,
      isConnected: true,
      address: "GABC1234567890",
      selectedWalletId: "freighter",
    } as unknown as ReturnType<typeof useWallet>);
    mockUsePortfolio.mockReturnValue({
      balances: { USDC: 0, XLM: 10_000, USDT: 0 },
      applyBalanceUpdate: vi.fn(),
    });
    mockUseTokenPrices.mockReturnValue({
      prices: { XLM: 0, USDC: 1.0 },
      loading: true,
    });

    render(<ConnectWallet />);
    expect(screen.getByTestId("wallet-total-usd")).toHaveTextContent("Loading...");
    expect(screen.queryByTestId("unpriced-assets-notice")).not.toBeInTheDocument();
    expect(screen.getByTestId("wallet-asset-balances")).toHaveTextContent("10,000 XLM");
    expect(screen.queryByText("Price unavailable")).not.toBeInTheDocument();
  });
});
