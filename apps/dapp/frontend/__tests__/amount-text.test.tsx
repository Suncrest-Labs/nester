/** Long amounts truncate on narrow screens and keep the full value (nester #1761). */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { AmountText } from "@/components/ui/amount-text";

describe("AmountText", () => {
  it("keeps the full value in the tooltip so a truncated amount can be read", () => {
    const full = "123,456,789.1234567 USDC";
    render(<AmountText value={full} />);
    const el = screen.getByText(full);
    expect(el).toHaveAttribute("title", full);
  });

  it("is cut with an ellipsis rather than wrapping, so the layout stays fixed", () => {
    render(<AmountText value="1.00 USDC" className="text-right" />);
    const el = screen.getByText("1.00 USDC");
    expect(el.className).toMatch(/truncate/);
    expect(el.className).toMatch(/min-w-0/);
    expect(el.className).toMatch(/text-right/);
  });
});
