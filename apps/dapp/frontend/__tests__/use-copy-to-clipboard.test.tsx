/** "Copied" only shows when the address reached the clipboard (nester #1820). */
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Navbar } from "@/components/navbar";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";

const ADDRESS = "GBAJABFE3AP4CIZBJB2ZVMFBHNRSOHTAGYS5ODM3MAHNFRMZOWQKMXUH";

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));
vi.mock("@/components/wallet-provider", () => ({
  useWallet: () => ({ address: ADDRESS, isConnected: true, disconnect: vi.fn() }),
}));
vi.mock("@/hooks/useNetwork", () => ({ useNetwork: () => ({ currentNetwork: { name: "Testnet" } }) }));
vi.mock("@/components/notification-bell", () => ({ NotificationBell: () => null }));
vi.mock("@/components/connection-status-badge", () => ({ ConnectionStatusBadge: () => null }));

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });
}

function setExecCommand(value: unknown) {
  Object.defineProperty(document, "execCommand", { value, configurable: true });
}

const rejecting = () => ({ writeText: vi.fn().mockRejectedValue(new Error("denied")) });

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(document, "execCommand");
});

describe("useCopyToClipboard", () => {
  it("reports an error when the write is refused", async () => {
    setClipboard(rejecting());
    const { result } = renderHook(() => useCopyToClipboard());

    await act(async () => expect(await result.current.copy(ADDRESS)).toBe(false));
    expect(result.current.status).toBe("error");
  });

  it("falls back to execCommand when the Clipboard API is missing", async () => {
    setClipboard(undefined);
    let copied = "";
    setExecCommand(() => {
      copied = (document.activeElement as HTMLTextAreaElement).value;
      return true;
    });
    const { result } = renderHook(() => useCopyToClipboard());

    await act(async () => expect(await result.current.copy(ADDRESS)).toBe(true));
    expect(copied).toBe(ADDRESS);
    expect(result.current.status).toBe("copied");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("resets after a success, and leaves no timer behind on unmount", async () => {
    vi.useFakeTimers();
    setClipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
    const { result, unmount } = renderHook(() => useCopyToClipboard());

    await act(async () => void (await result.current.copy(ADDRESS)));
    expect(result.current.status).toBe("copied");
    act(() => void vi.advanceTimersByTime(2000));
    expect(result.current.status).toBe("idle");

    await act(async () => void (await result.current.copy(ADDRESS)));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Navbar copy address", () => {
  async function clickCopy() {
    render(<Navbar />);
    fireEvent.click(screen.getByRole("button", { name: /GBAJA/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Copy Address" }));
  }

  it("shows the full address, selected, instead of Copied when the copy fails", async () => {
    setClipboard(rejecting());
    await clickCopy();

    expect(await screen.findByText("Couldn't copy, select and copy manually")).toBeInTheDocument();
    const field = screen.getByLabelText<HTMLInputElement>("Wallet address");
    expect(field).toHaveFocus();
    expect(field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)).toBe(ADDRESS);
    expect(screen.queryByText("Copied!")).not.toBeInTheDocument();
  });

  it("shows Copied when the copy succeeds", async () => {
    setClipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
    await clickCopy();
    await waitFor(() => expect(screen.getByText("Copied!")).toBeInTheDocument());
  });
});
