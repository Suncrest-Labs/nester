/** Older API that also works on plain-HTTP pages, where the Clipboard API is missing. */
function copyWithExecCommand(text: string): boolean {
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  const previousFocus = document.activeElement;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.readOnly = true;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (previousFocus instanceof HTMLElement) previousFocus.focus();
  }
}

/**
 * Copy text to the clipboard. Resolves to false when every method is missing
 * or refuses the write, so callers can show a failure instead of claiming
 * success. Call this from a user gesture (for example a click handler):
 * mobile Safari only allows clipboard writes inside one.
 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== "function") return copyWithExecCommand(text);
    await clipboard.writeText(text);
    return true;
  } catch {
    return copyWithExecCommand(text);
  }
}
