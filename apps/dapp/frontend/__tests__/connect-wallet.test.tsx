import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ConnectWallet } from "@/components/connect-wallet";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const mockConnect = vi.fn();
const mockDisconnect = vi.fn();
const mockRefreshBalances = vi.fn();
const mockApplyBalanceUpdate = vi.fn();
const mockAddNotification = vi.fn();
const mockRefreshPreflight = vi.fn();
const mockAddUsdcTrustline = vi.fn();

vi.mock("@/components/wallet-provider", () => ({
  useWallet: vi.fn(),
}));

const mockUsePortfolio = vi.fn();
vi.mock("@/components/portfolio-provider", () => ({
  usePortfolio: () => mockUsePortfolio(),
}));

vi.mock("@/components/notifications-provider", () => ({
  useNotifications: () => ({ addNotification: mockAddNotification }),
}));

const mockUseNetwork = vi.fn();
vi.mock("@/hooks/useNetwork", () => ({
  useNetwork: () => mockUseNetwork(),
}));

const mockUseDepositPreflight = vi.fn();
vi.mock("@/hooks/useDepositPreflight", () => ({
  useDepositPreflight: (...args: unknown[]) => mockUseDepositPreflight(...args),
}));

vi.mock("@/lib/stellar/preflight", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stellar/preflight")>();
  return {
    ...actual,
    addUsdcTrustline: (...args: unknown[]) => mockAddUsdcTrustline(...args),
  };
});

describe("ConnectWallet", () => {
  const originalFetch = global.fetch;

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
      applyBalanceUpdate: mockApplyBalanceUpdate,
      refreshBalances: mockRefreshBalances,
    });
    mockUseNetwork.mockReturnValue({
      currentNetwork: {
        id: "testnet",
        friendbotUrl: "https://friendbot.stellar.org",
        horizonUrl: "https://horizon-testnet.stellar.org",
        networkPassphrase: "Test SDF Network ; September 2015",
      },
    });
    mockUseDepositPreflight.mockReturnValue({
      result: null,
      refresh: mockRefreshPreflight,
      horizonUrl: "https://horizon-testnet.stellar.org",
      networkPassphrase: "Test SDF Network ; September 2015",
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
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
  });

  it("refreshes balances from Horizon instead of inventing fake USDC after Friendbot succeeds", async () => {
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
    mockRefreshBalances.mockResolvedValue(undefined);
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => "{}",
    } as unknown as Response);

    render(<ConnectWallet />);
    fireEvent.click(screen.getByRole("button", { name: /fund with friendbot/i }));

    await waitFor(() => {
      expect(mockRefreshBalances).toHaveBeenCalledTimes(1);
    });
    expect(mockApplyBalanceUpdate).not.toHaveBeenCalled();
    expect(mockRefreshPreflight).toHaveBeenCalledTimes(1);
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Account Funded",
        type: "account_funded",
      })
    );
  });

  it("surfaces Friendbot failure detail with system_error notification", async () => {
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
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ detail: "createAccountAlreadyExist" }),
    } as unknown as Response);

    render(<ConnectWallet />);
    fireEvent.click(screen.getByRole("button", { name: /fund with friendbot/i }));

    await waitFor(() => {
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Funding Failed",
          type: "system_error",
          message: expect.stringMatching(/already funded/i),
        })
      );
    });
    expect(mockRefreshBalances).not.toHaveBeenCalled();
  });

  it("offers Add USDC trustline and testnet faucet link when account lacks USDC trustline", async () => {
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
      balances: { USDC: 0, XLM: 10000, USDT: 0 },
      applyBalanceUpdate: mockApplyBalanceUpdate,
      refreshBalances: mockRefreshBalances,
    });
    mockUseDepositPreflight.mockReturnValue({
      result: { status: "no_trustline" },
      refresh: mockRefreshPreflight,
      horizonUrl: "https://horizon-testnet.stellar.org",
      networkPassphrase: "Test SDF Network ; September 2015",
    });
    mockAddUsdcTrustline.mockResolvedValue(undefined);
    mockRefreshBalances.mockResolvedValue(undefined);

    render(<ConnectWallet />);
    expect(screen.getByTestId("testnet-usdc-onboarding")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /get testnet usdc/i })).toHaveAttribute(
      "href",
      "https://faucet.circle.com/"
    );

    fireEvent.click(screen.getByRole("button", { name: /add usdc trustline/i }));
    await waitFor(() => {
      expect(mockAddUsdcTrustline).toHaveBeenCalledWith({
        horizonUrl: "https://horizon-testnet.stellar.org",
        networkPassphrase: "Test SDF Network ; September 2015",
        address: "GABC1234567890",
      });
    });
    expect(mockRefreshPreflight).toHaveBeenCalled();
    expect(mockRefreshBalances).toHaveBeenCalled();
  });

  it("hides Friendbot button and testnet USDC onboarding on mainnet", async () => {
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
    mockUseNetwork.mockReturnValue({
      currentNetwork: {
        id: "mainnet",
        horizonUrl: "https://horizon.stellar.org",
        networkPassphrase: "Public Global Stellar Network ; September 2015",
      },
    });
    mockUseDepositPreflight.mockReturnValue({
      result: { status: "no_trustline" },
      refresh: mockRefreshPreflight,
      horizonUrl: "https://horizon.stellar.org",
      networkPassphrase: "Public Global Stellar Network ; September 2015",
    });

    render(<ConnectWallet />);
    expect(screen.queryByRole("button", { name: /fund with friendbot/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId("testnet-usdc-onboarding")).not.toBeInTheDocument();
  });
});
