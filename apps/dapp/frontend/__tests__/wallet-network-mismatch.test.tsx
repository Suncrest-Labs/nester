/** Wallet vs app network check (nester #1773). */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { NETWORKS } from "@/lib/networks";
import { isWalletNetworkMismatch, networkNameForPassphrase } from "@/lib/stellar/wallet-network";

const TESTNET = NETWORKS.testnet.networkPassphrase;
const MAINNET = NETWORKS.mainnet.networkPassphrase;

describe("isWalletNetworkMismatch", () => {
  it("flags a definite mismatch", () => {
    expect(isWalletNetworkMismatch(MAINNET, TESTNET)).toBe(true);
    expect(isWalletNetworkMismatch(TESTNET, MAINNET)).toBe(true);
  });

  it("does not flag matching networks", () => {
    expect(isWalletNetworkMismatch(TESTNET, TESTNET)).toBe(false);
  });

  it("treats an unknown wallet network as not a mismatch", () => {
    expect(isWalletNetworkMismatch(null, TESTNET)).toBe(false);
    expect(isWalletNetworkMismatch(undefined, TESTNET)).toBe(false);
    expect(isWalletNetworkMismatch("", TESTNET)).toBe(false);
  });
});

describe("networkNameForPassphrase", () => {
  it("names known networks and falls back for custom passphrases", () => {
    expect(networkNameForPassphrase(MAINNET)).toBe("Mainnet");
    expect(networkNameForPassphrase("Some Private Network")).toBe("a different network");
  });
});

const walletState = {
  networkMismatch: false,
  walletPassphrase: null as string | null,
  recheckWalletNetwork: vi.fn(),
};
vi.mock("@/components/wallet-provider", () => ({
  useWallet: () => walletState,
}));
vi.mock("@/hooks/useNetwork", () => ({
  useNetwork: () => ({ currentNetwork: { name: "Testnet", networkPassphrase: TESTNET } }),
}));

import { WalletNetworkBanner } from "@/components/wallet-network-banner";

describe("WalletNetworkBanner", () => {
  beforeEach(() => {
    walletState.networkMismatch = false;
    walletState.walletPassphrase = null;
    walletState.recheckWalletNetwork.mockClear();
  });

  it("renders nothing when the networks match or are unknown", () => {
    const { container } = render(<WalletNetworkBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows a blocking alert naming both networks when they differ", () => {
    walletState.networkMismatch = true;
    walletState.walletPassphrase = MAINNET;
    render(<WalletNetworkBanner />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Mainnet");
    expect(alert).toHaveTextContent("Testnet");
    expect(alert).toHaveTextContent(/Deposits and withdrawals are disabled/);
  });

  it("lets the user re-check after switching networks", () => {
    walletState.networkMismatch = true;
    walletState.walletPassphrase = MAINNET;
    render(<WalletNetworkBanner />);

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(walletState.recheckWalletNetwork).toHaveBeenCalledTimes(1);
  });
});
