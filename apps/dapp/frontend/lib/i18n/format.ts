import { DEFAULT_LOCALE, LOCALE_TAGS, type Locale } from "./config";

function resolveTag(locale: Locale): string {
    return LOCALE_TAGS[locale] ?? LOCALE_TAGS[DEFAULT_LOCALE];
}

/**
 * Locale-aware currency formatter. Replaces ad-hoc `$${n.toFixed(2)}` and
 * hard-coded locale calls across the dApp so every screen formats money the
 * same way for the user's chosen locale + currency.
 */
export function formatCurrency(
    amount: number,
    currency: string,
    locale: Locale = "en",
    options?: Intl.NumberFormatOptions
): string {
    const hasMin = options?.minimumFractionDigits !== undefined;
    const hasMax = options?.maximumFractionDigits !== undefined;
    const minimumFractionDigits = hasMin
        ? options.minimumFractionDigits
        : hasMax
          ? Math.min(2, options.maximumFractionDigits!)
          : 2;
    const maximumFractionDigits = hasMax
        ? options.maximumFractionDigits
        : hasMin
          ? Math.max(2, options.minimumFractionDigits!)
          : 2;
    const resolvedOptions: Intl.NumberFormatOptions = {
        ...options,
        minimumFractionDigits,
        maximumFractionDigits,
    };
    try {
        return new Intl.NumberFormat(resolveTag(locale), {
            style: "currency",
            currency,
            ...resolvedOptions,
        }).format(amount);
    } catch {
        // Intl throws on an unknown ISO 4217 code (e.g. a crypto ticker like
        // "XLM"). Fall back to a plain number plus the raw currency code.
        return `${formatNumber(amount, locale, resolvedOptions)} ${currency}`;
    }
}

export function formatNumber(
    value: number,
    locale: Locale = "en",
    options?: Intl.NumberFormatOptions
): string {
    return new Intl.NumberFormat(resolveTag(locale), options).format(value);
}

/**
 * Compact number formatter (e.g. `1.2K` in `en`, `1,2 k` in `fr`).
 */
export function formatCompactNumber(
    value: number,
    locale: Locale = "en",
    options?: Intl.NumberFormatOptions
): string {
    return formatNumber(value, locale, { notation: "compact", ...options });
}

export function formatDate(
    value: Date | string | number,
    locale: Locale = "en",
    options?: Intl.DateTimeFormatOptions
): string {
    const date = value instanceof Date ? value : new Date(value);
    return new Intl.DateTimeFormat(resolveTag(locale), options).format(date);
}

/**
 * Month + day only (e.g. `Jun 15` in `en`, `15 juin` in `fr`) for chart axes
 * and compact activity rows.
 */
export function formatMonthDay(
    value: Date | string | number,
    locale: Locale = "en",
    options?: Intl.DateTimeFormatOptions
): string {
    return formatDate(value, locale, { month: "short", day: "numeric", ...options });
}

/**
 * Short calendar date (e.g. `Dec 22, 2026` in `en`, `22 déc. 2026` in `fr`).
 */
export function formatShortDate(
    value: Date | string | number,
    locale: Locale = "en",
    options?: Intl.DateTimeFormatOptions
): string {
    return formatDate(value, locale, {
        month: "short",
        day: "numeric",
        year: "numeric",
        ...options,
    });
}

/**
 * Full calendar date (e.g. `December 22, 2026` in `en`, `22 décembre 2026` in `fr`).
 */
export function formatLongDate(
    value: Date | string | number,
    locale: Locale = "en",
    options?: Intl.DateTimeFormatOptions
): string {
    return formatDate(value, locale, {
        month: "long",
        day: "numeric",
        year: "numeric",
        ...options,
    });
}

/**
 * Date + clock time (e.g. `Dec 22, 2026, 02:30 PM` in `en`, `22 déc. 2026, 14:30` in `fr`).
 */
export function formatDateTime(
    value: Date | string | number,
    locale: Locale = "en",
    options?: Intl.DateTimeFormatOptions
): string {
    return formatDate(value, locale, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        ...options,
    });
}

/**
 * USDC in summaries: always 2 decimals, so totals read the same on every
 * screen (nester #1772).
 */
export function formatUsdcSummary(value: number | string, locale: Locale = "en"): string {
    return formatNumber(Number(value), locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * USDC in details (activity rows, modals): 2 to 7 decimals, the precision
 * the ledger stores. Trailing zeros beyond 2 are dropped.
 */
export function formatUsdcDetail(value: number | string, locale: Locale = "en"): string {
    return formatNumber(Number(value), locale, { minimumFractionDigits: 2, maximumFractionDigits: 7 });
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function isTimeZone(timeZone: string): boolean {
    try {
        // Machine-facing IANA timeZone validation only; formatted output is discarded.
        new Intl.DateTimeFormat(LOCALE_TAGS[DEFAULT_LOCALE], { timeZone });
        return true;
    } catch {
        return false;
    }
}

/**
 * Formats an event time: relative under 24 hours old, a date and time after
 * that. `full` always carries the complete date and zone, for a tooltip.
 * Omit `timeZone` to use the browser's. Returns null for an invalid date.
 */
export function formatTimestamp(
    value: string,
    { locale = "en", timeZone, now }: { locale?: Locale; timeZone?: string; now: number }
): { label: string; full: string; iso: string } | null {
    const date = new Date(value);
    const time = date.getTime();
    if (Number.isNaN(time)) return null;

    const zone = timeZone && isTimeZone(timeZone) ? timeZone : undefined;
    const clock: Intl.DateTimeFormatOptions = {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: zone,
    };
    const age = now - time;
    let label: string;
    // A minute of clock drift between server and browser still reads as "now".
    if (age < -MINUTE_MS || age >= DAY_MS) {
        label = formatDate(date, locale, clock);
    } else {
        const relative = new Intl.RelativeTimeFormat(resolveTag(locale), { numeric: "auto" });
        if (age < MINUTE_MS) label = relative.format(0, "second");
        else if (age < HOUR_MS) label = relative.format(-Math.floor(age / MINUTE_MS), "minute");
        else label = relative.format(-Math.floor(age / HOUR_MS), "hour");
    }

    return {
        label,
        full: formatDate(date, locale, { ...clock, year: "numeric", timeZoneName: "short" }),
        iso: date.toISOString(),
    };
}
