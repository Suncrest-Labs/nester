import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Issue #1732: every route must have a distinct "<Page> · Nester" tab title.
// Client components cannot export `metadata`, so each page.tsx has to stay a
// server component that sets its own title; the root layout's template adds
// the " · Nester" suffix.

const APP_DIR = path.resolve(__dirname, "../app");

function findPages(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return findPages(full);
    return entry === "page.tsx" ? [full] : [];
  });
}

function titleOf(source: string): string | undefined {
  return source.match(/export const metadata[\s\S]*?title:\s*"([^"]+)"/)?.[1];
}

describe("route page titles", () => {
  const pages = findPages(APP_DIR);

  it("finds the app routes", () => {
    expect(pages.length).toBeGreaterThan(10);
  });

  it.each(pages.map((p) => [path.relative(APP_DIR, p), p]))(
    "%s is a server component that exports a title",
    (_rel, file) => {
      const source = readFileSync(file, "utf8");
      expect(source.trimStart().startsWith('"use client"')).toBe(false);
      expect(titleOf(source)).toBeTruthy();
      expect(titleOf(source)).not.toMatch(/nester/i);
    },
  );

  it("gives every route a distinct title", () => {
    const titles = pages.map((p) => titleOf(readFileSync(p, "utf8")));
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("renders titles as '<Page> · Nester' via the layout templates", () => {
    for (const layout of ["layout.tsx", "dashboard/layout.tsx"]) {
      const source = readFileSync(path.join(APP_DIR, layout), "utf8");
      expect(source).toContain('template: "%s · Nester"');
    }
  });
});
