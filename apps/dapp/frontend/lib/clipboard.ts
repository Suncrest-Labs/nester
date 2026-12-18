/**
 * Copy text to the clipboard. Resolves to false when the Clipboard API is
 * missing or refuses the write, so callers can show a failure instead of
 * claiming success. Call this from a user gesture (for example a click
 * handler): mobile Safari only allows clipboard writes inside one.
 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== "function") return false;
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
