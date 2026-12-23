import type { ApiProtocolComparison } from "@/lib/api/client";
import type { ProtocolApyPoint, ProtocolSnapshot } from "@/components/analytics/YieldComparisonChart";

/** Label of the row that summarises the user's own Nester positions. */
export const NESTER_ROW = "Nester";

export interface WeightedPosition {
    /** APY as a fraction (0.124 = 12.4%), as carried on portfolio positions. */
    apy?: number | null;
    currentValue: number;
}

/**
 * Balance-weighted APY of the given positions, in percent. Positions with no
 * value or no APY don't count. Returns null when nothing is held, so callers
 * never show a made-up rate.
 */
export function balanceWeightedApyPct(positions: WeightedPosition[]): number | null {
    let weighted = 0;
    let total = 0;
    for (const p of positions) {
        if (!(p.currentValue > 0) || p.apy == null || !Number.isFinite(p.apy)) continue;
        weighted += p.apy * p.currentValue;
        total += p.currentValue;
    }
    if (total === 0) return null;
    return (weighted / total) * 100;
}

const round = (n: number, digits: number) => Number(n.toFixed(digits));

function daysBefore(isoDate: string, days: number): string {
    const d = new Date(`${isoDate}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - days);
    return d.toISOString().slice(0, 10);
}

/**
 * Turns the API's per-protocol APY series into the chart's rows and the
 * snapshot table. Every figure comes from the response (or the user's
 * positions for the Nester row); periods are measured back from each
 * series' latest point, so the output is the same on every render.
 */
export function buildProtocolComparison(
    response: ApiProtocolComparison,
    nesterApyPct: number | null,
): { history: ProtocolApyPoint[]; snapshots: ProtocolSnapshot[] } {
    const byDate = new Map<string, ProtocolApyPoint>();
    const snapshots: ProtocolSnapshot[] = [];

    for (const series of response.protocols) {
        const points = series.points
            .filter((p) => Number.isFinite(p.apy))
            .sort((a, b) => a.date.localeCompare(b.date));
        if (points.length === 0) continue;

        for (const point of points) {
            const row = byDate.get(point.date) ?? { date: point.date };
            row[series.protocol] = round(point.apy, 2);
            byDate.set(point.date, row);
        }

        const latest = points[points.length - 1];
        const from30d = daysBefore(latest.date, 29);
        const last30d = points.filter((p) => p.date >= from30d);
        const weekAgo = daysBefore(latest.date, 7);
        const baseline = [...points].reverse().find((p) => p.date <= weekAgo);

        snapshots.push({
            protocol: series.protocol,
            currentApy: round(latest.apy, 1),
            avg30d: round(last30d.reduce((s, p) => s + p.apy, 0) / last30d.length, 1),
            trend7d: baseline ? round(latest.apy - baseline.apy, 1) : null,
        });
    }

    if (nesterApyPct != null) {
        snapshots.push({
            protocol: NESTER_ROW,
            currentApy: round(nesterApyPct, 1),
            avg30d: null,
            trend7d: null,
        });
    }

    const history = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    return { history, snapshots };
}
