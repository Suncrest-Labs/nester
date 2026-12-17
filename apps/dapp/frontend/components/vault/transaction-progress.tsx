"use client";

import { AlertCircle, CheckCircle2, Clock3, ExternalLink, Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { TX_STAGES, type TxProgress, type TxStage } from "@/lib/stellar/transaction";

export const TX_STAGE_LABELS: Record<TxStage, string> = {
  simulate: "Simulate",
  sign: "Sign in wallet",
  submit: "Submit to network",
  confirmed: "Confirmed on-chain",
};

type StepStatus = "done" | "active" | "failed" | "pending";

function stepStatus(step: TxStage, progress: TxProgress | null, failed: boolean): StepStatus {
  if (!progress) return "pending";
  const current = TX_STAGES.indexOf(progress.stage);
  const index = TX_STAGES.indexOf(step);
  if (index < current) return "done";
  if (index > current) return "pending";
  if (failed) return "failed";
  return progress.stage === "confirmed" ? "done" : "active";
}

export function TransactionProgress({
  progress,
  failed = false,
  className,
}: {
  progress: TxProgress | null;
  failed?: boolean;
  className?: string;
}) {
  return (
    <div className={className} data-testid="tx-progress">
      <ol className="space-y-2">
        {TX_STAGES.map((step) => {
          const status = stepStatus(step, progress, failed);
          return (
            <li
              key={step}
              data-step={step}
              data-status={status}
              aria-current={status === "active" ? "step" : undefined}
              className="flex items-center gap-3 rounded-2xl border border-border px-4 py-3"
            >
              <span
                className={cn(
                  "flex h-8 w-8 shrink-0 items-center justify-center rounded-full border",
                  status === "done" &&
                    "border-emerald-200 bg-emerald-50 text-emerald-600 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-400",
                  status === "active" &&
                    "border-blue-200 bg-blue-50 text-blue-600 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-400",
                  status === "failed" &&
                    "border-red-200 bg-red-50 text-red-600 dark:border-red-900 dark:bg-red-950/40 dark:text-red-400",
                  status === "pending" && "border-border bg-secondary/40 text-muted-foreground",
                )}
              >
                {status === "active" ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : status === "done" ? (
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                ) : status === "failed" ? (
                  <AlertCircle className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Clock3 className="h-4 w-4" aria-hidden="true" />
                )}
              </span>
              <span className="text-sm text-foreground/80">{TX_STAGE_LABELS[step]}</span>
            </li>
          );
        })}
      </ol>

      {failed && progress && (
        <p role="alert" data-testid="tx-progress-failed" className="mt-3 text-xs font-medium text-destructive">
          Failed at step: {TX_STAGE_LABELS[progress.stage]}
        </p>
      )}

      {progress?.explorerUrl && (
        <a
          href={progress.explorerUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="tx-progress-explorer"
          className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-foreground underline-offset-2 hover:underline"
        >
          View on stellar.expert
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      )}
    </div>
  );
}
