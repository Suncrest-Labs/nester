"use client";

import React, { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

export interface CopyButtonProps {
  /** Text to copy, such as a wallet address or transaction hash. */
  value: string;
  /** Accessible name, for example "Copy transaction hash". */
  label: string;
  className?: string;
  /** How long the "Copied" state stays visible, in ms. */
  resetAfterMs?: number;
}

/**
 * Icon button that copies a value and confirms it. The confirmation is
 * announced through a polite live region, so it does not need a toast
 * provider and works on any page.
 */
export function CopyButton({ value, label, className, resetAfterMs = 2000 }: CopyButtonProps) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (status === "idle") return;
    const timer = setTimeout(() => setStatus("idle"), resetAfterMs);
    return () => clearTimeout(timer);
  }, [status, resetAfterMs]);

  const onClick = async (event: React.MouseEvent) => {
    event.stopPropagation();
    const ok = await copyText(value);
    setStatus(ok ? "copied" : "failed");
  };

  return (
    <>
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        title={label}
        className={cn(
          "inline-flex h-7 w-7 items-center justify-center rounded text-gray-500 hover:text-gray-800 focus-visible:outline focus-visible:outline-2 dark:text-gray-400 dark:hover:text-gray-100",
          className,
        )}
      >
        {status === "copied" ? <Check className="h-4 w-4 text-emerald-600" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
      </button>
      <span role="status" aria-live="polite" className="sr-only">
        {status === "copied" ? "Copied" : status === "failed" ? "Copy failed. Select the text and copy it manually." : ""}
      </span>
    </>
  );
}
