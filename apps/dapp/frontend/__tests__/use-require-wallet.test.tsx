import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { useRequireWallet } from "@/hooks/useRequireWallet";
import { ProtectedRoute } from "@/components/protected-route";
import { useWallet, type WalletStatus } from "@/components/wallet-provider";

const replace = vi.fn();
const push = vi.fn();

vi.mock("next/navigation", () => ({
    useRouter: () => ({ replace, push }),
    usePathname: () => "/vaults/abc",
}));

vi.mock("@/components/wallet-provider", () => ({
    useWallet: vi.fn(),
}));

function setWallet(status: WalletStatus) {
    vi.mocked(useWallet).mockReturnValue({
        isConnected: status === "connected",
        status,
    } as unknown as ReturnType<typeof useWallet>);
}

function Guarded() {
    const { isConnected } = useRequireWallet();
    return <p>{isConnected ? "protected content" : "waiting"}</p>;
}

describe("useRequireWallet", () => {
    beforeEach(() => {
        replace.mockReset();
        push.mockReset();
        window.history.replaceState(null, "", "/vaults/abc?tab=history");
    });

    afterEach(() => {
        window.history.replaceState(null, "", "/");
    });

    it("does not redirect while the saved session is still restoring", () => {
        setWallet("restoring");
        render(<Guarded />);

        expect(replace).not.toHaveBeenCalled();
        expect(push).not.toHaveBeenCalled();
        expect(screen.getByText("waiting")).toBeInTheDocument();
    });

    it("keeps the user on the page once the restore reconnects the wallet", () => {
        setWallet("restoring");
        const { rerender } = render(<Guarded />);

        setWallet("connected");
        rerender(<Guarded />);

        expect(replace).not.toHaveBeenCalled();
        expect(screen.getByText("protected content")).toBeInTheDocument();
    });

    it("replaces the entry with the landing page and remembers the path and query", () => {
        setWallet("restoring");
        const { rerender } = render(<Guarded />);

        setWallet("disconnected");
        rerender(<Guarded />);

        expect(replace).toHaveBeenCalledTimes(1);
        expect(replace).toHaveBeenCalledWith("/?returnTo=%2Fvaults%2Fabc%3Ftab%3Dhistory");
        expect(push).not.toHaveBeenCalled();
    });

    it("guards ProtectedRoute children the same way", () => {
        setWallet("restoring");
        const { rerender } = render(
            <ProtectedRoute fallback={<p>loading</p>}>
                <p>protected content</p>
            </ProtectedRoute>,
        );
        expect(screen.getByText("loading")).toBeInTheDocument();
        expect(replace).not.toHaveBeenCalled();

        setWallet("connected");
        rerender(
            <ProtectedRoute fallback={<p>loading</p>}>
                <p>protected content</p>
            </ProtectedRoute>,
        );
        expect(screen.getByText("protected content")).toBeInTheDocument();
        expect(replace).not.toHaveBeenCalled();
    });
});
