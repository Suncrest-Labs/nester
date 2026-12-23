"use client";

import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useState,
    type ReactNode,
} from "react";
import { getInstallUrl } from "@/lib/wallet-install-urls";
import { config } from "@/lib/config";
import { useNetwork } from "@/hooks/useNetwork";
import { isWalletNetworkMismatch, readWalletPassphrase } from "@/lib/stellar/wallet-network";

export interface WalletInfo {
    id: string;
    name: string;
    icon: string;
    url: string;
    installUrl: string;
    isAvailable: boolean;
}

/**
 * - `restoring`: a saved session may still be reconnecting; don't treat the
 *   user as signed out yet.
 * - `connected`: a wallet address is available.
 * - `disconnected`: restore has finished (or there was nothing to restore)
 *   and no wallet is connected.
 */
export type WalletStatus = "restoring" | "connected" | "disconnected";

export interface WalletUser {
    address: string | null;
    name?: string | null;
}

interface WalletState {
    address: string | null;
    user: WalletUser | null;
    isConnected: boolean;
    /** Lifecycle of the wallet session, including the restore on page load. */
    status: WalletStatus;
    isConnecting: boolean;
    wallets: WalletInfo[];
    walletsLoaded: boolean;
    selectedWalletId: string | null;
    connect: (walletId: string) => Promise<void>;
    disconnect: () => void;
    /** Passphrase the wallet reports, or null when unknown. */
    walletPassphrase: string | null;
    /** True when the wallet definitely reports a different network than the app. */
    networkMismatch: boolean;
    /** Re-read the wallet's network, for example after the user switched it. */
    recheckWalletNetwork: () => void;
}

const WalletContext = createContext<WalletState>({
    address: null,
    user: null,
    isConnected: false,
    status: "disconnected",
    isConnecting: false,
    wallets: [],
    walletsLoaded: false,
    selectedWalletId: null,
    connect: async () => { },
    disconnect: () => { },
    walletPassphrase: null,
    networkMismatch: false,
    recheckWalletNetwork: () => { },
});

export function useWallet() {
    return useContext(WalletContext);
}

function extractErrorMessage(err: unknown): string {
    if (err instanceof Error) return err.message;
    if (typeof err === "string") return err;
    if (err && typeof err === "object") {
        const e = err as Record<string, unknown>;
        if (typeof e.message === "string") return e.message;
        if (typeof e.error === "object" && e.error !== null) {
            const inner = e.error as Record<string, unknown>;
            if (typeof inner.message === "string") return inner.message;
        }
    }
    return "Connection was rejected or timed out";
}

export function WalletProvider({ children }: { children: ReactNode }) {
    const { currentNetwork } = useNetwork();
    const [address, setAddress] = useState<string | null>(null);
    const [isConnecting, setIsConnecting] = useState(false);
    const [wallets, setWallets] = useState<WalletInfo[]>([]);
    const [walletsLoaded, setWalletsLoaded] = useState(false);
    const [selectedWalletId, setSelectedWalletId] = useState<string | null>(
        null
    );
    const [kitReady, setKitReady] = useState(false);
    // True until the saved-session restore below has finished, successfully
    // or not. Pages must not redirect a signed-out user before then.
    const [isRestoring, setIsRestoring] = useState(true);
    const [walletPassphrase, setWalletPassphrase] = useState<string | null>(null);
    const [networkCheckTick, setNetworkCheckTick] = useState(0);
    const recheckWalletNetwork = useCallback(() => setNetworkCheckTick((t) => t + 1), []);

    // Read the wallet's network on connect, when the app network changes, and
    // when the tab regains focus (the user may have switched networks in the
    // extension meanwhile). Unknown results leave the flag off.
    useEffect(() => {
        if (!address) {
            setWalletPassphrase(null);
            return;
        }
        let cancelled = false;
        readWalletPassphrase().then((passphrase) => {
            if (!cancelled) setWalletPassphrase(passphrase);
        });
        return () => {
            cancelled = true;
        };
    }, [address, currentNetwork.networkPassphrase, networkCheckTick]);

    useEffect(() => {
        if (!address) return;
        const onFocus = () => recheckWalletNetwork();
        window.addEventListener("focus", onFocus);
        return () => window.removeEventListener("focus", onFocus);
    }, [address, recheckWalletNetwork]);

    const networkMismatch = isWalletNetworkMismatch(walletPassphrase, currentNetwork.networkPassphrase);

    useEffect(() => {
        if (typeof window === "undefined") return;

        const initKit = async () => {
            try {
                const { StellarWalletsKit } = await import(
                    "@creit.tech/stellar-wallets-kit"
                );
                const { defaultModules } = await import(
                    "@creit.tech/stellar-wallets-kit/modules/utils"
                );

                StellarWalletsKit.init({
                    modules: defaultModules(),
                    network: currentNetwork.networkPassphrase as never,
                });

                setKitReady(true);

                const supported =
                    await StellarWalletsKit.refreshSupportedWallets();
                const walletList: WalletInfo[] = supported.map(
                    (w: {
                        id: string;
                        name: string;
                        icon: string;
                        url: string;
                        isAvailable: boolean;
                    }) => ({
                        id: w.id,
                        name: w.name,
                        icon: w.icon,
                        url: w.url,
                        installUrl: getInstallUrl(w.id, w.url),
                        isAvailable: w.isAvailable,
                    })
                );
                setWallets(walletList);
                setWalletsLoaded(true);

                // Check if there's a previously saved session
                const savedWalletId =
                    localStorage.getItem("nester_wallet_id");
                const savedAddress =
                    localStorage.getItem("nester_wallet_addr");
                if (savedWalletId && savedAddress) {
                    const savedWallet = walletList.find(
                        (w) => w.id === savedWalletId && w.isAvailable
                    );
                    if (savedWallet) {
                        try {
                            StellarWalletsKit.setWallet(savedWalletId);
                            // Use the module directly to request the address
                            const walletModule = StellarWalletsKit.selectedModule;
                            const { address: addr } =
                                await walletModule.getAddress();
                            if (addr) {
                                // Update the kit's internal state
                                const { activeAddress } = await import(
                                    "@creit.tech/stellar-wallets-kit/state"
                                );
                                activeAddress.value = addr;
                                setAddress(addr);
                                setSelectedWalletId(savedWalletId);
                            }
                        } catch {
                            localStorage.removeItem("nester_wallet_id");
                            localStorage.removeItem("nester_wallet_addr");
                        }
                    }
                }
            } catch (err) {
                console.error("Failed to initialize wallet kit:", err);
                setWalletsLoaded(true);
            } finally {
                setIsRestoring(false);
            }
        };

        initKit();
    }, [currentNetwork.networkPassphrase]);

    const connect = useCallback(
        async (walletId: string) => {
            if (typeof window === "undefined" || !kitReady) return;
            setIsConnecting(true);

            try {
                const wallet = wallets.find((w) => w.id === walletId);
                if (!wallet) {
                    throw new Error("Wallet not found");
                }

                // Not installed → open Chrome Web Store / install page
                if (!wallet.isAvailable) {
                    window.open(wallet.installUrl, "_blank");
                    setIsConnecting(false);
                    return;
                }

                const { StellarWalletsKit } = await import(
                    "@creit.tech/stellar-wallets-kit"
                );

                // Set the wallet as active module
                StellarWalletsKit.setWallet(walletId);

                // Call the module directly to request the address from the wallet extension
                const walletModule = StellarWalletsKit.selectedModule;
                const { address: addr } = await walletModule.getAddress();

                if (addr) {
                    // Update the kit's internal state signal
                    const { activeAddress } = await import(
                        "@creit.tech/stellar-wallets-kit/state"
                    );
                    activeAddress.value = addr;

                    setAddress(addr);
                    setSelectedWalletId(walletId);
                    localStorage.setItem("nester_wallet_id", walletId);
                    localStorage.setItem("nester_wallet_addr", addr);
                }
            } catch (err) {
                const message = extractErrorMessage(err);
                console.error("Wallet connection failed:", message);
                throw new Error(message);
            } finally {
                setIsConnecting(false);
            }
        },
        [kitReady, wallets]
    );

    const disconnect = useCallback(async () => {
        try {
            const { StellarWalletsKit } = await import(
                "@creit.tech/stellar-wallets-kit"
            );
            await StellarWalletsKit.disconnect();
        } catch {
            // Disconnect may not be supported by all wallets
        }
        setAddress(null);
        setSelectedWalletId(null);
        localStorage.removeItem("nester_wallet_id");
        localStorage.removeItem("nester_wallet_addr");
    }, []);

    return (
        <WalletContext.Provider
            value={{
                address,
                user: address ? { address } : null,
                isConnected: !!address,
                status: address ? "connected" : isRestoring ? "restoring" : "disconnected",
                isConnecting,
                wallets,
                walletsLoaded,
                selectedWalletId,
                connect,
                disconnect,
                walletPassphrase,
                networkMismatch,
                recheckWalletNetwork,
            }}
        >
            {children}
        </WalletContext.Provider>
    );
}
