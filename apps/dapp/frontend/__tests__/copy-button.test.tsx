/** Copy affordance for addresses and hashes (nester #1765). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { copyText } from "@/lib/clipboard";
import { CopyButton } from "@/components/ui/copy-button";

const HASH = "a1b2c3d4e5f6".repeat(5);

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "clipboard");
});

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });
}

describe("copyText", () => {
  it("writes the value and reports success", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    expect(await copyText(HASH)).toBe(true);
    expect(writeText).toHaveBeenCalledWith(HASH);
  });

  it("reports failure when the Clipboard API is missing", async () => {
    setClipboard(undefined);
    expect(await copyText(HASH)).toBe(false);
  });

  it("reports failure when the write is refused", async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error("denied")) });
    expect(await copyText(HASH)).toBe(false);
  });

  it("does nothing for an empty value", async () => {
    const writeText = vi.fn();
    setClipboard({ writeText });
    expect(await copyText("")).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe("CopyButton", () => {
  it("has an accessible name and announces success", async () => {
    setClipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
    render(<CopyButton value={HASH} label="Copy transaction hash" />);

    const button = screen.getByRole("button", { name: "Copy transaction hash" });
    fireEvent.click(button);

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Copied"));
  });

  it("announces a failure instead of claiming success", async () => {
    setClipboard(undefined);
    render(<CopyButton value={HASH} label="Copy wallet address" />);

    fireEvent.click(screen.getByRole("button", { name: "Copy wallet address" }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/Copy failed/));
  });
});
