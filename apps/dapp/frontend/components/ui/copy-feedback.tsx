"use client";

import type { CopyStatus } from "@/hooks/useCopyToClipboard";
import { cn } from "@/lib/utils";

function selectAll(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}

/**
 * Announces a copy result. On failure it shows the full value already
 * selected, because the address next to a copy button is usually shortened.
 */
export function CopyFeedback({
  status,
  value,
  className,
}: {
  status: CopyStatus;
  value: string;
  className?: string;
}) {
  return (
    <div aria-live="polite">
      {status === "copied" && <span className="sr-only">Address copied</span>}
      {status === "error" && (
        <div className={cn("text-xs text-red-600 dark:text-red-400", className)}>
          <p>Couldn&apos;t copy, select and copy manually</p>
          <input
            ref={selectAll}
            readOnly
            value={value}
            aria-label="Wallet address"
            className="mt-1 w-full rounded border border-border bg-transparent px-2 py-1 font-mono text-foreground"
          />
        </div>
      )}
    </div>
  );
}
