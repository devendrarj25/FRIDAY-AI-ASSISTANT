import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { useRouter } from "@tanstack/react-router";

/**
 * The sidebar highlight that slides to the active page. One absolutely
 * positioned pill moves by transform only; the first placement is instant
 * (no slide on load) and Classic hides the pill in CSS. The pill follows the
 * active link when the rail collapses, the window resizes or the list scrolls
 * into a new layout, and fades out when the page has no sidebar entry.
 */
export function useNavThumb(
  navRef: RefObject<HTMLElement | null>,
  watch: ReadonlyArray<unknown>,
): RefObject<HTMLSpanElement | null> {
  const thumbRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    const thumb = thumbRef.current;
    if (!nav || !thumb) return;
    const place = () => {
      const link = nav.querySelector<HTMLElement>('a[aria-current="page"]');
      if (!link) {
        thumb.dataset["on"] = "false";
        return;
      }
      // Read every size first, then write: a read after a write made the browser lay the page out again for each one.
      const { offsetWidth, offsetHeight, offsetLeft, offsetTop } = link;
      thumb.style.width = `${offsetWidth}px`;
      thumb.style.height = `${offsetHeight}px`;
      thumb.style.transform = `translate(${offsetLeft}px, ${offsetTop}px)`;
      thumb.dataset["on"] = "true";
    };
    place();
    // After the first placement, later moves may animate.
    const arm = requestAnimationFrame(() => {
      thumb.dataset["ready"] = "true";
    });
    if (typeof ResizeObserver === "undefined") return () => cancelAnimationFrame(arm);
    const observer = new ResizeObserver(place);
    observer.observe(nav);
    return () => {
      cancelAnimationFrame(arm);
      observer.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-place when the caller's inputs change
  }, watch);
  return thumbRef;
}

/**
 * Keeps the row of the open page in view, also when a link, Back or FRIDAY opened it. On a new page it runs after the
 * router has put its remembered scroll places back: that is what moved the sidebar away from the row again.
 */
export function useRevealOpenRow(
  navRef: RefObject<HTMLElement | null>,
  watch: ReadonlyArray<unknown>,
): void {
  const router = useRouter();
  useEffect(() => {
    const reveal = () =>
      navRef.current
        ?.querySelector('a[aria-current="page"]')
        ?.scrollIntoView?.({ block: "nearest" });
    reveal();
    return router.subscribe("onRendered", (event) => {
      if (event.pathChanged) reveal();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller names what else re-places the rows
  }, [router, ...watch]);
}
