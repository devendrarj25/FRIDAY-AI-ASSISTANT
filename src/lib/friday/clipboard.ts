/**
 * Copying text must never throw. The async clipboard API is refused when the
 * document is not focused or the permission is denied (which happens inside
 * the packaged desktop shell too), so fall back to a hidden textarea and
 * report success as a boolean instead of an unhandled rejection.
 *
 * An open sheet or dialog keeps the focus inside itself. The textarea therefore
 * stands in the dialog the button was pressed in: outside of it, it would lose
 * the focus at once and nothing would be copied while the copy still "worked".
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof window === "undefined" || !text) return false;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }

  try {
    const before = document.activeElement as HTMLElement | null;
    const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"]');
    const home =
      before?.closest('[role="dialog"], [role="alertdialog"]') ??
      dialogs.item(dialogs.length - 1) ??
      document.body;
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    area.style.pointerEvents = "none";
    home.appendChild(area);
    area.focus({ preventScroll: true });
    area.select();
    const ok = document.activeElement === area && document.execCommand("copy");
    area.remove();
    before?.focus?.({ preventScroll: true });
    return ok;
  } catch {
    return false;
  }
}
