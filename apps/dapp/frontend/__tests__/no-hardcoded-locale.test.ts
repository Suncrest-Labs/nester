/**
 * Guard against hard-coded `"en-US"` locale literals in user-facing code
 * (nester #1812). Every number, currency, and date shown to the user must go
 * through `@/lib/i18n/format` with the active locale from `useLocale()`.
 *
 * Machine-facing exceptions (if ever needed) must be explicitly documented on
 * the same line with `// locale-invariant:`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const SCAN_DIRS = ["app", "components", "context", "hooks", "lib"];
const ALLOWED_PATH_PREFIXES = ["lib/i18n/"];
const HARDCODED_LOCALE_RE = /(["'`])en-US\1/;
const EXCEPTION_MARKER = "locale-invariant:";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "node_modules" || name === "__tests__") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

export function findHardcodedEnUsViolations(source: string): number[] {
  const lines = source.split(/\r?\n/);
  const hits: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (HARDCODED_LOCALE_RE.test(line) && !line.includes(EXCEPTION_MARKER)) {
      hits.push(i + 1);
    }
  }
  return hits;
}

describe("no hard-coded en-US locale literals", () => {
  it("finds no undocumented en-US literals under app/, components/, context/, hooks/, or non-i18n lib/", () => {
    const violations: string[] = [];

    for (const dir of SCAN_DIRS) {
      for (const file of walk(join(ROOT, dir))) {
        const rel = relative(ROOT, file).replace(/\\/g, "/");
        if (ALLOWED_PATH_PREFIXES.some((prefix) => rel.startsWith(prefix))) {
          continue;
        }
        const content = readFileSync(file, "utf-8");
        const lineNumbers = findHardcodedEnUsViolations(content);
        for (const line of lineNumbers) {
          violations.push(`${rel}:${line}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("flags newly introduced en-US literals unless explicitly marked locale-invariant", () => {
    expect(
      findHardcodedEnUsViolations('const x = n.toLocaleString("en-US");')
    ).toEqual([1]);
    expect(
      findHardcodedEnUsViolations("const d = new Intl.DateTimeFormat('en-US');")
    ).toEqual([1]);
    expect(
      findHardcodedEnUsViolations("const t = `en-US`;")
    ).toEqual([1]);
    expect(
      findHardcodedEnUsViolations(
        'const ok = new Intl.DateTimeFormat("en-US", { timeZone }); // locale-invariant: tz check'
      )
    ).toEqual([]);
  });
});
