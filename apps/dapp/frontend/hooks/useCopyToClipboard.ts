"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { copyText } from "@/lib/clipboard";

export type CopyStatus = "idle" | "copied" | "error";

const RESET_AFTER_MS = 2000;

/**
 * Copies text and reports whether it really reached the clipboard (#1820).
 * "copied" resets on its own. "error" stays until the next attempt, so the
 * manual-copy text does not disappear while the user is selecting it.
 */
export function useCopyToClipboard() {
  const [status, setStatus] = useState<CopyStatus>("idle");

  useEffect(() => {
    if (status !== "copied") return;
    const timer = setTimeout(() => setStatus("idle"), RESET_AFTER_MS);
    return () => clearTimeout(timer);
  }, [status]);

  const attempt = useRef(0);
  const copy = useCallback(async (text: string): Promise<boolean> => {
    const current = ++attempt.current;
    setStatus("idle");
    const ok = await copyText(text);
    if (current === attempt.current) setStatus(ok ? "copied" : "error");
    return ok;
  }, []);

  return { copy, status };
}
