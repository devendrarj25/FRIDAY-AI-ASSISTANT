/** Goes to the setting an address or the search named: scrolls to it, marks it and puts the focus on its control. */
import { useEffect, type RefObject } from "react";
import { settingId } from "@/lib/friday/settings-sections";

const NAMES = "[aria-label], label, legend, summary, h2, h3, p, span, dt, button, a";
const CONTROL = "input, select, textarea, button, a[href], [role=slider]";
const MARK = ["ring-1", "ring-primary/60", "rounded-ctl"];

/** The row of the setting with this id, or null while it is not on the page. */
export function settingRow(root: ParentNode, find: string): HTMLElement | null {
  for (const node of root.querySelectorAll<HTMLElement>(NAMES)) {
    // A label may hold its field and a hint, a button its icon: only the words that are its own are the name.
    const own = [...node.childNodes].filter((child) => child.nodeType === 3);
    const name = node.getAttribute("aria-label") ?? own.map((child) => child.textContent).join(" ");
    if (!name || settingId(name) !== find) continue;
    if (/^(BUTTON|A)$/.test(node.tagName) && node.getAttribute("role") !== "switch") return node;
    if (/^H[23]$/.test(node.tagName)) return node.closest("section") ?? node.parentElement;
    return (
      node.closest("label") ??
      (node.parentElement?.querySelector(CONTROL) ? node.parentElement : null) ??
      node.parentElement?.parentElement ??
      node
    );
  }
  return null;
}

/** `asked` changes with every new request, so the same setting can be looked for twice. */
export function useFoundSetting(
  ref: RefObject<HTMLElement | null>,
  find: string | undefined,
  asked: unknown,
): void {
  useEffect(() => {
    const root = ref.current;
    if (!root || !find) return undefined;
    let marked: HTMLElement | null = null;
    let later = 0;
    const look = (): boolean => {
      const row = settingRow(root, find);
      if (!row) return false;
      marked = row;
      // A row inside a closed group is on the page but cannot be seen: the group opens.
      for (
        let box = row.closest("details");
        box;
        box = box.parentElement?.closest("details") ?? null
      )
        box.open = true;
      row.classList.add(...MARK);
      row.scrollIntoView({ block: "center" });
      const control = row.matches(CONTROL) ? row : row.querySelector<HTMLElement>(CONTROL);
      control?.focus({ preventScroll: true });
      // A slider's handle takes the focus only after it was placed, a moment later.
      if (control && document.activeElement !== control)
        later = window.setTimeout(() => control.focus({ preventScroll: true }), 0);
      return true;
    };
    const clear = () => {
      watch.disconnect();
      window.clearTimeout(later);
      marked?.classList.remove(...MARK);
    };
    // Some rows come after a read from the PC, so the page is watched until the row is there.
    const watch = new MutationObserver(() => {
      if (look()) watch.disconnect();
    });
    if (!look()) watch.observe(root, { childList: true, subtree: true });
    return clear;
  }, [ref, find, asked]);
}
