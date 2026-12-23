import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useWalletAssets } from "@/hooks/useWalletAssets";
import { reportError } from "@/lib/observability/report-error";

vi.mock("@/lib/observability/report-error", () => ({
    reportError: vi.fn(),
}));

const ADDRESS = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";

const horizonAccount = {
    balances: [
        { asset_type: "native", balance: "150.5000000" },
        { asset_type: "credit_alphanum4", asset_code: "USDC", balance: "42.0000000" },
    ],
};

function wrapper() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return function QueryWrapper({ children }: { children: ReactNode }) {
        return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };
}

function jsonResponse(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("useWalletAssets", () => {
    const fetchMock = vi.fn();

    beforeEach(() => {
        fetchMock.mockReset();
        vi.mocked(reportError).mockReset();
        vi.stubGlobal("fetch", fetchMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("reports a failed load as an error, not an empty wallet", async () => {
        fetchMock.mockResolvedValue(jsonResponse({}, 503));
        const { result } = renderHook(() => useWalletAssets(ADDRESS, "testnet"), { wrapper: wrapper() });

        await waitFor(() => expect(result.current.error).toBe("Couldn't load wallet balances."));
        expect(result.current.assets).toEqual([]);
        expect(reportError).toHaveBeenCalledWith(
            expect.objectContaining({ boundary: "portfolio-wallet-assets" }),
        );
    });

    it("keeps the last loaded assets visible when a refresh fails, and recovers on retry", async () => {
        fetchMock.mockResolvedValueOnce(jsonResponse(horizonAccount));
        const { result } = renderHook(() => useWalletAssets(ADDRESS, "testnet"), { wrapper: wrapper() });
        await waitFor(() => expect(result.current.assets).toHaveLength(2));

        fetchMock.mockResolvedValueOnce(jsonResponse({}, 503));
        await act(async () => {
            await result.current.refetch();
        });
        await waitFor(() => expect(result.current.error).toBe("Couldn't load wallet balances."));
        expect(result.current.assets.map((a) => a.code)).toEqual(["XLM", "USDC"]);

        fetchMock.mockResolvedValueOnce(jsonResponse(horizonAccount));
        await act(async () => {
            await result.current.refetch();
        });
        await waitFor(() => expect(result.current.error).toBeNull());
        expect(result.current.assets).toHaveLength(2);
    });

    it("treats an unfunded account (404) as an empty wallet without an error", async () => {
        fetchMock.mockResolvedValue(jsonResponse({}, 404));
        const { result } = renderHook(() => useWalletAssets(ADDRESS, "testnet"), { wrapper: wrapper() });

        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        await waitFor(() => expect(result.current.isFetching).toBe(false));
        expect(result.current.error).toBeNull();
        expect(result.current.assets).toEqual([]);
    });
});
