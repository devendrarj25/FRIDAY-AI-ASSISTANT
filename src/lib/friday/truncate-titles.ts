/**
 * Text that is cut with an ellipsis gets its full text as a tooltip.
 *
 * Pages mark such text with `truncate`; this fills in a `title` for it when it
 * is really cut off, so nothing is clipped without a way to read it. It runs
 * once after a page appears and again when the pointer moves over a cut label
 * (content that arrives later). It never overwrites a title or aria-label the
 * page set itself.
 *
 * The pass is cheap on purpose: it runs in an idle slot, only while the window is on screen, and looks at about
 * TITLE_PASS_LIMIT cut-prone elements at most (each needs a layout read). The hover handler covers the rest.
 */

import { isUiVisible } from "./visibility-store";

type El = {
  title: string;
  textContent: string | null;
  scrollWidth: number;
  clientWidth: number;
  closest(selector: string): unknown;
};

/** True when the element shows an ellipsis because its text does not fit. */
export function isCut(el: Pick<El, "scrollWidth" | "clientWidth">): boolean {
  return el.scrollWidth > el.clientWidth + 1;
}

/** Give a cut label its tooltip. Returns true when a title was added. */
export function titleIfCut(el: El): boolean {
  // The cheap check comes first: an element that already has a name needs no layout read.
  if (el.closest("[title],[aria-label]")) return false;
  if (!isCut(el)) return false;
  const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
  if (!text) return false;
  el.title = text;
  return true;
}

const SELECTOR = ".truncate, [class*='line-clamp']";

/** How many elements one pass measures. Elements that already have a name do not count. */
export const TITLE_PASS_LIMIT = 300;

export function titleCutLabels(
  root: ParentNode = document.body,
  limit: number = TITLE_PASS_LIMIT,
): number {
  let titled = 0;
  let measured = 0;
  for (const el of root.querySelectorAll<HTMLElement>(SELECTOR)) {
    if (el.closest("[title],[aria-label]")) continue;
    if (measured >= limit) break;
    measured += 1;
    if (titleIfCut(el)) titled += 1;
  }
  return titled;
}

/** Runs one pass for a new page: after `delayMs`, in an idle slot, and not while the window is hidden. */
export function scheduleTitleCut(
  delayMs = 600,
  run: () => unknown = () => titleCutLabels(),
): () => void {
  const host = globalThis as {
    requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  let idle: number | null = null;
  const pass = () => {
    idle = null;
    if (isUiVisible()) run();
  };
  const timer = setTimeout(() => {
    if (host.requestIdleCallback) idle = host.requestIdleCallback(pass, { timeout: 2000 });
    else pass();
  }, delayMs);
  return () => {
    clearTimeout(timer);
    if (idle !== null) host.cancelIdleCallback?.(idle);
  };
}

export function installTruncateTitles(): () => void {
  if (typeof document === "undefined") return () => undefined;
  const onOver = (event: Event) => {
    const el = (event.target as Element | null)?.closest?.(SELECTOR) as HTMLElement | null;
    if (el) titleIfCut(el);
  };
  document.addEventListener("mouseover", onOver, true);
  return () => document.removeEventListener("mouseover", onOver, true);
}
