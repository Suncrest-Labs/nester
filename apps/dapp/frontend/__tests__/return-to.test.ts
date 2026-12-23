import { describe, expect, it } from "vitest";
import {
    DEFAULT_POST_CONNECT_PATH,
    buildReturnToHref,
    resolvePostConnectPath,
    sanitizeReturnTo,
} from "@/lib/return-to";

describe("sanitizeReturnTo", () => {
    it.each([
        ["/vaults/abc", "/vaults/abc"],
        ["/savings/goal-1?tab=history", "/savings/goal-1?tab=history"],
        ["/dashboard/history#latest", "/dashboard/history#latest"],
    ])("accepts the same-origin path %s", (input, expected) => {
        expect(sanitizeReturnTo(input)).toBe(expected);
    });

    it.each([
        "https://evil.com",
        "//evil.com",
        "/\\evil.com",
        "javascript:alert(1)",
        "evil.com/vaults",
        "/vaults\n/abc",
        "/",
        "",
        null,
        undefined,
    ])("rejects %s", (input) => {
        expect(sanitizeReturnTo(input)).toBeNull();
    });
});

describe("buildReturnToHref", () => {
    it("encodes the path and query into the landing page URL", () => {
        expect(buildReturnToHref("/vaults/abc?tab=x")).toBe("/?returnTo=%2Fvaults%2Fabc%3Ftab%3Dx");
    });

    it("falls back to the bare landing page for unsafe paths", () => {
        expect(buildReturnToHref("//evil.com")).toBe("/");
    });
});

describe("resolvePostConnectPath", () => {
    it("returns the validated returnTo path", () => {
        expect(resolvePostConnectPath("?returnTo=%2Fvaults%2Fabc")).toBe("/vaults/abc");
    });

    it.each(["?returnTo=https%3A%2F%2Fevil.com", "?returnTo=%2F%2Fevil.com", "", "?other=1"])(
        "uses the dashboard for %s",
        (search) => {
            expect(resolvePostConnectPath(search)).toBe(DEFAULT_POST_CONNECT_PATH);
        },
    );
});
