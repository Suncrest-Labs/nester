import { afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { DepositModal } from "@/components/vault/depositModal";
import type { Vault as VaultType } from "@/lib/types/vault";

vi.mock("@/components/wallet-provider", () => ({
  useWallet: () => ({
    address: "GABC1234567890123456789012345678901234567890123456789012345678",
  }),
}));

const balanceMock = vi.hoisted(() => ({ value: 1000 }));
vi.mock("@/components/portfolio-provider", () => ({
  usePortfolio: () => ({
    getAvailableBalance: () => balanceMock.value,
    recordDeposit: vi.fn(),
    refreshBalances: vi.fn(),
  }),
}));

const preflightMock = vi.hoisted(() => ({ result: null as unknown }));
vi.mock("@/hooks/useDepositPreflight", () => ({
  useDepositPreflight: () => ({
    result: preflightMock.result,
    refresh: vi.fn(),
    horizonUrl: "https://horizon-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
  }),
}));

vi.mock("@/lib/stellar/preflight", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/stellar/preflight")
  >("@/lib/stellar/preflight");
  return { ...actual, addUsdcTrustline: vi.fn() };
});

vi.mock("@/lib/stellar/transaction", () => ({
  TX_STAGES: ["simulate", "sign", "submit", "confirmed"],
  executeVaultDeposit: vi.fn(),
  resolveDepositMinSharesOut: vi.fn(),
  previewDeposit: vi
    .fn()
    .mockResolvedValue({ sharesExpected: BigInt(0), available: false }),
  UserRejectedError: class UserRejectedError extends Error {},
  TransactionFailedError: class TransactionFailedError extends Error {},
  TransactionTimeoutError: class TransactionTimeoutError extends Error {},
  truncateTxHash: (h: string) => h.slice(0, 8),
}));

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

const mockVaultWithCap: VaultType = {
  ...mockVault,
  depositCap: 10000,
  currentBalance: 2000,
};

const mockVaultNearlyFull: VaultType = {
  ...mockVault,
  depositCap: 10000,
  currentBalance: 8500,
};

const mockVaultFull: VaultType = {
  ...mockVault,
  depositCap: 10000,
  currentBalance: 10000,
};

describe("DepositModal", () => {
  it("validates amount input", () => {
    render(<DepositModal open vault={mockVault} onClose={() => {}} />);
    const input = screen.getByPlaceholderText("0.00");
    fireEvent.change(input, { target: { value: "0" } });
    expect(input).toHaveValue("0");
  });

  it("shows amount preview when valid value entered", () => {
    render(<DepositModal open vault={mockVault} onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "100" },
    });
    expect(screen.getByText(/estimated annual yield/i)).toBeInTheDocument();
  });

  it("displays error for insufficient balance", () => {
    render(<DepositModal open vault={mockVault} onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "5000" },
    });
    expect(screen.getByText(/insufficient balance/i)).toBeInTheDocument();
  });

  describe("preflight states", () => {
    const fillAmount = () =>
      fireEvent.change(screen.getByPlaceholderText("0.00"), {
        target: { value: "100" },
      });
    const confirm = () =>
      screen.getByRole("button", { name: /confirm deposit/i });

    it("enables Confirm Deposit when preflight is ready", () => {
      preflightMock.result = { status: "ready" };
      render(<DepositModal open vault={mockVault} onClose={() => {}} />);
      fillAmount();
      expect(confirm()).toBeEnabled();
      expect(screen.queryByTestId("preflight-banner")).toBeNull();
    });

    it("enables Confirm Deposit while preflight is unavailable", () => {
      preflightMock.result = null;
      render(<DepositModal open vault={mockVault} onClose={() => {}} />);
      fillAmount();
      expect(confirm()).toBeEnabled();
    });

    it("blocks and offers a trustline button when the USDC trustline is missing", () => {
      preflightMock.result = { status: "no_trustline" };
      render(<DepositModal open vault={mockVault} onClose={() => {}} />);
      fillAmount();
      expect(confirm()).toBeDisabled();
      expect(screen.getByTestId("preflight-banner")).toHaveTextContent(
        /no USDC trustline/i,
      );
      expect(
        screen.getByRole("button", { name: /add usdc trustline/i }),
      ).toBeInTheDocument();
    });

    it("blocks with copy when USDC on the trustline is insufficient", () => {
      preflightMock.result = {
        status: "insufficient_usdc",
        balance: 5,
        required: 100,
      };
      render(<DepositModal open vault={mockVault} onClose={() => {}} />);
      fillAmount();
      expect(confirm()).toBeDisabled();
      expect(screen.getByTestId("preflight-banner")).toHaveTextContent(
        /5\.00 USDC.*100\.00 USDC/,
      );
      expect(
        screen.queryByRole("button", { name: /add usdc trustline/i }),
      ).toBeNull();
    });

    it("blocks with copy explaining how much XLM is needed", () => {
      preflightMock.result = {
        status: "insufficient_xlm",
        requiredXlm: 0.6,
        availableXlm: 0.1,
      };
      render(<DepositModal open vault={mockVault} onClose={() => {}} />);
      fillAmount();
      expect(confirm()).toBeDisabled();
      expect(screen.getByTestId("preflight-banner")).toHaveTextContent(
        /0\.60 XLM.*0\.10 XLM/,
      );
    });

    it("blocks with copy when the account is not funded", () => {
      preflightMock.result = { status: "no_account" };
      render(<DepositModal open vault={mockVault} onClose={() => {}} />);
      fillAmount();
      expect(confirm()).toBeDisabled();
      expect(screen.getByTestId("preflight-banner")).toHaveTextContent(
        /not funded/i,
      );
    });
  });

  describe("vault capacity", () => {
    it("shows capacity status for a vault with open capacity", () => {
      render(<DepositModal open vault={mockVaultWithCap} onClose={() => {}} />);
      expect(screen.getByText(/vault capacity/i)).toBeInTheDocument();
      expect(
        screen.getByText(/2,000\.00 of 10,000\.00 USDC filled/i),
      ).toBeInTheDocument();
    });

    it("clamps max button to remaining capacity", () => {
      render(<DepositModal open vault={mockVaultWithCap} onClose={() => {}} />);
      const maxButton = screen.getByRole("button", { name: /max/i });
      fireEvent.click(maxButton);
      const input = screen.getByPlaceholderText("0.00") as HTMLInputElement;
      // remaining capacity is 10000 - 2000 = 8000, which is less than wallet balance of 1000, so it should be 1000
      expect(input.value).toBe("1000");
    });

    it("shows warning when vault is nearly full (80%+ utilized)", () => {
      render(
        <DepositModal open vault={mockVaultNearlyFull} onClose={() => {}} />,
      );
      expect(screen.getByText(/nearly full/i)).toBeInTheDocument();
      expect(screen.getByText(/1,500\.00 USDC remaining/i)).toBeInTheDocument();
    });

    it("shows full message and disables deposit when vault is at capacity", () => {
      render(<DepositModal open vault={mockVaultFull} onClose={() => {}} />);
      expect(
        screen.getByText(/vault has reached its capacity/i),
      ).toBeInTheDocument();

      fireEvent.change(screen.getByPlaceholderText("0.00"), {
        target: { value: "100" },
      });
      expect(
        screen.getByText(/amount exceeds vault capacity/i),
      ).toBeInTheDocument();

      const confirmButton = screen.getByRole("button", {
        name: /confirm deposit/i,
      });
      expect(confirmButton).toBeDisabled();
    });

    it("does not show capacity status for a vault without deposit cap", () => {
      render(<DepositModal open vault={mockVault} onClose={() => {}} />);
      expect(screen.queryByText(/vault capacity/i)).not.toBeInTheDocument();
    });

    it("respects max button when at nearly full capacity", () => {
      render(
        <DepositModal open vault={mockVaultNearlyFull} onClose={() => {}} />,
      );
      const maxButton = screen.getByRole("button", { name: /max/i });
      fireEvent.click(maxButton);
      const input = screen.getByPlaceholderText("0.00") as HTMLInputElement;
      // remaining capacity is 10000 - 8500 = 1500, wallet balance is 1000, so max should be 1000
      expect(input.value).toBe("1000");
    });
  });

  describe("Max button (#1819)", () => {
    const xlmVault: VaultType = { ...mockVault, supportedAssets: ["XLM"] };
    const maxButton = () => screen.getByRole("button", { name: "Max" });

    afterEach(() => {
      balanceMock.value = 1000;
    });

    it("fills the exact balance without an over-balance error", () => {
      balanceMock.value = 10.0051234;
      render(<DepositModal open vault={mockVault} onClose={() => {}} />);
      fireEvent.click(maxButton());
      expect(screen.getByPlaceholderText("0.00")).toHaveValue("10.0051234");
      expect(screen.queryByText(/insufficient balance/i)).toBeNull();
    });

    it("keeps the XLM reserve and fee back, and says so", () => {
      balanceMock.value = 10;
      render(<DepositModal open vault={xlmVault} onClose={() => {}} />);
      expect(screen.getByText(/1 XLM kept for network reserve/)).toBeInTheDocument();
      fireEvent.click(maxButton());
      expect(screen.getByPlaceholderText("0.00")).toHaveValue("8.9");
    });

    it("is disabled with a reason when nothing can be deposited", () => {
      balanceMock.value = 1;
      const { unmount } = render(<DepositModal open vault={xlmVault} onClose={() => {}} />);
      expect(maxButton()).toBeDisabled();
      expect(maxButton()).toHaveAccessibleDescription(/no XLM left to deposit/);
      unmount();

      balanceMock.value = 0;
      render(<DepositModal open vault={mockVault} onClose={() => {}} />);
      expect(maxButton()).toBeDisabled();
      expect(maxButton()).toHaveAccessibleDescription(/you have no USDC to deposit/);
    });
  });
});
