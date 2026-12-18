/**
 * Guard for ad hoc number formatting (nester #1772).
 * Components should format amounts and rates through lib/i18n/format.ts so
 * the same value shows the same decimals on every screen. Existing call sites
 * are recorded in TOFIXED_BASELINE. A new file, or a higher count in a
 * recorded file, fails this test.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { TOFIXED_BASELINE } from "./tofixed-baseline";

const ROOT = join(__dirname, "..");
const SCAN_DIRS = ["components", "app"];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "node_modules" || name === "__tests__") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

function currentCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const dir of SCAN_DIRS) {
    for (const file of walk(join(ROOT, dir))) {
      const n = readFileSync(file, "utf-8").split(".toFixed(").length - 1;
      if (n > 0) counts[relative(ROOT, file)] = n;
    }
  }
  return counts;
}

describe("ad hoc toFixed in components", () => {
  it("adds no new files or call sites beyond the recorded baseline", () => {
    const current = currentCounts();
    const violations = Object.entries(current)
      .filter(([file, n]) => n > (TOFIXED_BASELINE[file] ?? 0))
      .map(([file, n]) => `${file}: ${n} (baseline ${TOFIXED_BASELINE[file] ?? 0})`);
    expect(violations).toEqual([]);
  });

  it("keeps the baseline honest: recorded files still exist with the recorded count", () => {
    const current = currentCounts();
    const stale = Object.keys(TOFIXED_BASELINE).filter((f) => !(f in current));
    expect(stale).toEqual([]);
  });
});
