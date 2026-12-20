import { cn } from "@/lib/utils";

export interface AmountTextProps {
  /** The full, exact text. It is shown in the tooltip when the layout truncates it. */
  value: string;
  className?: string;
}

/**
 * A number or amount that stays on one line. On narrow screens a long
 * balance is cut with an ellipsis instead of pushing the action button off
 * the screen, and the full value is kept in the tooltip (nester #1761).
 */
export function AmountText({ value, className }: AmountTextProps) {
  return (
    <span title={value} className={cn("block min-w-0 max-w-full truncate tabular-nums", className)}>
      {value}
    </span>
  );
}
