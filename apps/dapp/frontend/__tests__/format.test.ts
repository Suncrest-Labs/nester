import { describe, it, expect } from "vitest";
import {
    formatCompactNumber,
    formatCurrency,
    formatDate,
    formatDateTime,
    formatLongDate,
    formatMonthDay,
    formatNumber,
    formatShortDate,
} from "@/lib/i18n/format";

const normalizeSpaces = (value: string) => value.replace(/\u202f|\u00a0/g, " ");

describe("formatCurrency", () => {
    it("formats USD for the en locale", () => {
        expect(formatCurrency(1234.5, "USD", "en")).toBe("$1,234.50");
    });

    it("formats USD for the fr locale using French grouping/decimal marks", () => {
        const result = normalizeSpaces(formatCurrency(1234.5, "USD", "fr"));
        expect(result).toBe("1 234,50 $US");
    });

    it("formats EUR for the fr locale using French grouping/decimal marks", () => {
        const result = normalizeSpaces(formatCurrency(1234.5, "EUR", "fr"));
        // fr-FR uses non-breaking spaces as the thousands separator and a
        // comma decimal mark; normalize whitespace before comparing.
        expect(result).toBe("1 234,50 €");
    });

    it("supports optional Intl.NumberFormatOptions overrides", () => {
        expect(
            formatCurrency(1234, "USD", "en", {
                minimumFractionDigits: 0,
                maximumFractionDigits: 0,
            })
        ).toBe("$1,234");
        expect(
            normalizeSpaces(
                formatCurrency(1234, "USD", "fr", {
                    minimumFractionDigits: 0,
                    maximumFractionDigits: 0,
                })
            )
        ).toBe("1 234 $US");
    });

    it("derives a valid opposite fraction-digit bound for one-sided overrides", () => {
        expect(formatCurrency(1234.567, "USD", "en", { maximumFractionDigits: 0 })).toBe("$1,235");
        expect(formatCurrency(1234.567, "USD", "en", { minimumFractionDigits: 4 })).toBe(
            "$1,234.5670"
        );
        expect(formatCurrency(1234.567, "USDC", "en", { maximumFractionDigits: 0 })).toBe(
            "1,235 USDC"
        );
        expect(formatCurrency(1234.567, "USDC", "en", { minimumFractionDigits: 4 })).toBe(
            "1,234.5670 USDC"
        );
    });

    it("rounds to 2 decimal places regardless of input precision", () => {
        expect(formatCurrency(10, "USD", "en")).toBe("$10.00");
        expect(formatCurrency(10.999, "USD", "en")).toBe("$11.00");
    });

    it("falls back to a plain number + currency code for a non-ISO currency", () => {
        const result = formatCurrency(100, "XLM", "en");
        expect(result).toContain("100.00");
        expect(result).toContain("XLM");
    });

    it("defaults to the en locale when none is passed", () => {
        expect(formatCurrency(5, "USD")).toBe("$5.00");
    });
});

describe("formatNumber", () => {
    it("formats a number using locale grouping", () => {
        expect(formatNumber(1234567, "en")).toBe("1,234,567");
        expect(
            normalizeSpaces(
                formatNumber(1234.56, "fr", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                })
            )
        ).toBe("1 234,56");
    });
});

describe("formatCompactNumber", () => {
    it("formats compact notation per locale", () => {
        expect(formatCompactNumber(12500, "en", { maximumFractionDigits: 1 })).toBe("12.5K");
        expect(
            normalizeSpaces(formatCompactNumber(12500, "fr", { maximumFractionDigits: 1 }))
        ).toBe("12,5 k");
    });
});

describe("formatDate helpers", () => {
    const sampleIso = "2026-12-22T14:30:00Z";

    it("formats a date deterministically for a fixed locale", () => {
        const result = formatDate("2026-01-15T00:00:00Z", "en", {
            year: "numeric",
            month: "short",
            day: "numeric",
            timeZone: "UTC",
        });
        expect(result).toBe("Jan 15, 2026");
    });

    it("formats month + day dates in en and fr", () => {
        expect(formatMonthDay(sampleIso, "en", { timeZone: "UTC" })).toBe("Dec 22");
        expect(formatMonthDay(sampleIso, "fr", { timeZone: "UTC" })).toBe("22 déc.");
    });

    it("formats short dates in en and fr", () => {
        expect(formatShortDate(sampleIso, "en", { timeZone: "UTC" })).toBe("Dec 22, 2026");
        expect(formatShortDate(sampleIso, "fr", { timeZone: "UTC" })).toBe("22 déc. 2026");
    });

    it("formats long dates in en and fr", () => {
        expect(formatLongDate(sampleIso, "en", { timeZone: "UTC" })).toBe("December 22, 2026");
        expect(formatLongDate(sampleIso, "fr", { timeZone: "UTC" })).toBe("22 décembre 2026");
    });

    it("formats date + time in en and fr", () => {
        const en = normalizeSpaces(formatDateTime(sampleIso, "en", { timeZone: "UTC" }));
        const fr = normalizeSpaces(formatDateTime(sampleIso, "fr", { timeZone: "UTC" }));
        expect(en).toBe("Dec 22, 2026, 02:30 PM");
        expect(fr).toMatch(/^22 déc\. 2026,? 14:30$/);
    });
});
