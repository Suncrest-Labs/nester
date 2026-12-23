import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ApiProtocolComparison } from "@/lib/api/client";
import {
    NESTER_ROW,
    balanceWeightedApyPct,
    buildProtocolComparison,
} from "@/lib/protocol-comparison";
import { YieldComparisonChart } from "@/components/analytics/YieldComparisonChart";

const comparison: ApiProtocolComparison = {
    period: "90d",
    protocols: [
        {
            protocol: "Blend",
            points: [
                { date: "2026-12-01", apy: 10 },
                { date: "2026-12-08", apy: 11 },
                { date: "2026-12-15", apy: 12.5 },
            ],
        },
        {
            protocol: "Aquarius",
            points: [{ date: "2026-12-15", apy: 7.25 }],
        },
    ],
};

describe("balanceWeightedApyPct", () => {
    it("weights each position's APY by its balance", () => {
        expect(
            balanceWeightedApyPct([
                { apy: 0.1, currentValue: 300 },
                { apy: 0.2, currentValue: 100 },
            ]),
        ).toBeCloseTo(12.5);
    });

    it("returns null instead of a made-up rate when nothing is held", () => {
        expect(balanceWeightedApyPct([])).toBeNull();
        expect(balanceWeightedApyPct([{ apy: 0.1, currentValue: 0 }])).toBeNull();
    });
});

describe("buildProtocolComparison", () => {
    it("plots the API series exactly", () => {
        const { history } = buildProtocolComparison(comparison, null);
        expect(history).toEqual([
            { date: "2026-12-01", Blend: 10 },
            { date: "2026-12-08", Blend: 11 },
            { date: "2026-12-15", Blend: 12.5, Aquarius: 7.25 },
        ]);
    });

    it("derives current, 30-day average and 7-day trend from the series", () => {
        const { snapshots } = buildProtocolComparison(comparison, 9.876);
        expect(snapshots).toEqual([
            { protocol: "Blend", currentApy: 12.5, avg30d: 11.2, trend7d: 1.5 },
            { protocol: "Aquarius", currentApy: 7.3, avg30d: 7.3, trend7d: null },
            { protocol: NESTER_ROW, currentApy: 9.9, avg30d: null, trend7d: null },
        ]);
    });

    it("gives the same output on every call", () => {
        expect(buildProtocolComparison(comparison, 5)).toEqual(buildProtocolComparison(comparison, 5));
    });

    it("leaves out the Nester row when there are no positions", () => {
        const { snapshots } = buildProtocolComparison(comparison, null);
        expect(snapshots.map((s) => s.protocol)).not.toContain(NESTER_ROW);
    });
});

describe("YieldComparisonChart states", () => {
    it("shows an error with a retry instead of synthetic data", () => {
        const onRetry = vi.fn();
        render(<YieldComparisonChart history={[]} snapshots={[]} error="Couldn't load the protocol comparison." onRetry={onRetry} />);

        expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load the protocol comparison.");
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("says there is not enough history when the API returns none", () => {
        render(<YieldComparisonChart history={[]} snapshots={[]} />);
        expect(screen.getByText("Not enough history yet.")).toBeInTheDocument();
    });

    it("renders a dash for figures the API can't provide", () => {
        render(
            <YieldComparisonChart
                history={[]}
                snapshots={[{ protocol: NESTER_ROW, currentApy: 9.9, avg30d: null, trend7d: null }]}
            />,
        );
        expect(screen.getByText("9.9%")).toBeInTheDocument();
        expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(2);
    });
});
