/**
 * Helpers for sending a user back to the page they were on after they
 * connect a wallet (or sign in again).
 *
 * The target travels in the `returnTo` query parameter of the landing page,
 * so it is attacker-controllable: only same-origin relative paths are ever
 * accepted, which keeps it from becoming an open redirect.
 */

export const RETURN_TO_PARAM = "returnTo";

/** Where a freshly connected user goes when there is no valid `returnTo`. */
export const DEFAULT_POST_CONNECT_PATH = "/dashboard";

const PLACEHOLDER_ORIGIN = "https://nester.invalid";

/**
 * Returns `value` when it is a safe same-origin path ("/vaults/abc?tab=x"),
 * otherwise null. Rejects protocol-relative ("//evil.com", "/\\evil.com")
 * and absolute ("https://evil.com", "javascript:...") values, and anything
 * with control characters.
 */
export function sanitizeReturnTo(value: string | null | undefined): string | null {
    if (!value) return null;
    if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return null;
    if (/[\u0000-\u001f\u007f]/.test(value)) return null;

    let url: URL;
    try {
        url = new URL(value, PLACEHOLDER_ORIGIN);
    } catch {
        return null;
    }
    if (url.origin !== PLACEHOLDER_ORIGIN) return null;
    // Sending a user "back" to the landing page would just loop.
    if (url.pathname === "/") return null;

    return `${url.pathname}${url.search}${url.hash}`;
}

/** Landing-page URL that remembers `path` (pathname plus query) as the place to return to. */
export function buildReturnToHref(path: string): string {
    const safe = sanitizeReturnTo(path);
    if (!safe) return "/";
    return `/?${RETURN_TO_PARAM}=${encodeURIComponent(safe)}`;
}

/** Path to open after a successful connect, read from a `?returnTo=` query string. */
export function resolvePostConnectPath(search: string): string {
    const params = new URLSearchParams(search);
    return sanitizeReturnTo(params.get(RETURN_TO_PARAM)) ?? DEFAULT_POST_CONNECT_PATH;
}
