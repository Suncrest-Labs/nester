/** Notification times use the user's time zone and language (nester #1818). */
import type React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationTime } from "@/components/notification-time";
import { LocaleProvider } from "@/context/locale-context";
import { useProfileTimeZone } from "@/hooks/useProfileTimeZone";
import { profileApi } from "@/lib/api/profile";
import { formatTimestamp } from "@/lib/i18n/format";

vi.mock("@/components/auth-provider", () => ({
  useAuth: () => ({ userId: "user-1", isAuthenticated: true }),
}));
vi.mock("@/lib/api/profile", () => ({ profileApi: { get: vi.fn() } }));

const EVENT = "2026-12-22T02:00:00Z";
const at = (iso: string) => new Date(iso).getTime();
const WEEK_LATER = at("2026-12-29T02:00:00Z");
// Newer ICU versions put a narrow no-break space before AM/PM.
const plain = (text: string | null | undefined) => text?.replace(/\u202f/g, " ");

describe("formatTimestamp", () => {
  it("shows the same moment in each time zone", () => {
    const label = (timeZone: string) =>
      plain(formatTimestamp(EVENT, { timeZone, now: WEEK_LATER })?.label);
    expect(label("America/New_York")).toBe("Dec 21, 9:00 PM");
    expect(label("Africa/Lagos")).toBe("Dec 22, 3:00 AM");
  });

  it("follows the active locale", () => {
    const options = { locale: "fr", timeZone: "Africa/Lagos" } as const;
    expect(formatTimestamp(EVENT, { ...options, now: WEEK_LATER })?.label).toMatch(
      /^22 déc\.,? 0?3:00$/,
    );
    expect(formatTimestamp(EVENT, { ...options, now: at("2026-12-22T02:05:00Z") })?.label).toBe(
      "il y a 5 minutes",
    );
  });

  it.each([
    ["2026-12-22T01:59:30Z", "now"],
    ["2026-12-22T02:00:59Z", "now"],
    ["2026-12-22T02:05:00Z", "5 minutes ago"],
    ["2026-12-22T05:59:00Z", "3 hours ago"],
    ["2026-12-23T01:59:00Z", "23 hours ago"],
    ["2026-12-23T02:00:00Z", "Dec 21, 9:00 PM"],
    ["2026-12-21T02:00:00Z", "Dec 21, 9:00 PM"],
  ])("seen at %s reads %s", (now, expected) => {
    const result = formatTimestamp(EVENT, { timeZone: "America/New_York", now: at(now) });
    expect(plain(result?.label)).toBe(expected);
  });

  it("keeps the full date and zone for the tooltip", () => {
    const result = formatTimestamp(EVENT, { timeZone: "America/New_York", now: at(EVENT) });
    expect(plain(result?.full)).toBe("Dec 21, 2026, 9:00 PM EST");
    expect(result?.iso).toBe("2026-12-22T02:00:00.000Z");
  });

  it("ignores an unknown time zone and rejects an invalid date", () => {
    expect(formatTimestamp(EVENT, { timeZone: "Mars/Base", now: WEEK_LATER })).not.toBeNull();
    expect(formatTimestamp("not a date", { now: WEEK_LATER })).toBeNull();
  });
});

const queryClient = new QueryClient();

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <LocaleProvider>{children}</LocaleProvider>
    </QueryClientProvider>
  );
}

describe("NotificationTime", () => {
  beforeEach(() => queryClient.clear());

  it("uses the profile time zone and marks up the moment", async () => {
    vi.mocked(profileApi.get).mockResolvedValue({ timezone: "America/New_York" } as never);
    render(<NotificationTime timestamp="2020-12-22T02:00:00Z" />, { wrapper });
    const time = screen.getByText(/Dec/);
    await waitFor(() => expect(plain(time.textContent)).toBe("Dec 21, 9:00 PM"));
    expect(time.tagName).toBe("TIME");
    expect(time).toHaveAttribute("datetime", "2020-12-22T02:00:00.000Z");
    expect(plain(time.title)).toBe("Dec 21, 2020, 9:00 PM EST");
  });

  it("leaves the time zone to the browser when the profile only has the UTC default", async () => {
    const get = vi.mocked(profileApi.get).mockResolvedValue({ timezone: "UTC" } as never);
    get.mockClear();
    const { result } = renderHook(() => useProfileTimeZone(), { wrapper });
    await waitFor(() => expect(get).toHaveBeenCalled());
    await act(async () => {});
    expect(result.current).toBeUndefined();
  });
});
