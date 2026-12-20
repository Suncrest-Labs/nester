/**
 * The dashboard placeholder reserves the loaded page's spacing and chart
 * height, so the content does not shift when it arrives (nester #1760).
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { DashboardSkeleton } from "@/components/skeletons/dashboard-skeleton";

describe("DashboardSkeleton layout", () => {
  it("does not render a section the loaded dashboard lacks", () => {
    const { container } = render(<DashboardSkeleton />);
    expect(container.textContent ?? "").not.toMatch(/recent activity/i);
  });

  it("uses the loaded page's spacing between the balance card and what follows", () => {
    render(<DashboardSkeleton />);
    expect(screen.getByTestId("dashboard-skeleton-balance").className).toMatch(/\bmb-10\b/);
  });

  it("reserves the chart's final height", () => {
    render(<DashboardSkeleton />);
    expect(screen.getByTestId("dashboard-skeleton-chart").className).toMatch(/min-h-\[160px\]/);
  });
});
