"use client";

import { useLocale } from "@/context/locale-context";
import { useProfileTimeZone } from "@/hooks/useProfileTimeZone";
import { useNow } from "@/hooks/useRelativeAge";
import { formatTimestamp } from "@/lib/i18n/format";

const TICK_MS = 60_000;

/** When a notification happened, in the user's time zone and language (#1818). */
export function NotificationTime({ timestamp, className }: { timestamp: string; className?: string }) {
  const { locale } = useLocale();
  const timeZone = useProfileTimeZone();
  const now = useNow(true, TICK_MS);

  const formatted = formatTimestamp(timestamp, { locale, timeZone, now });
  if (!formatted) return <span className={className}>{timestamp}</span>;

  return (
    <time dateTime={formatted.iso} title={formatted.full} className={className}>
      {formatted.label}
    </time>
  );
}
