import type { CSSProperties } from "react";

/**
 * Invisible window controls for the pages that cover the whole window (the boot screen and the root error page),
 * where the title strip is hidden underneath. It draws nothing: no background, border or colour. Its top band
 * carries the window drag, and two no-drag hit areas sit exactly where the strip's Minimize and Close buttons are,
 * so the frameless window can still be moved, minimised and closed. Both go through the same window handlers as
 * the strip (Close follows the window's own close policy in the main process).
 *
 * The hit areas are out of the Tab order on purpose: a keyboard owner has Alt+F4, and a focus ring here would be a
 * visible change. A screen reader still finds them by name.
 */
const DRAG = { WebkitAppRegion: "drag" } as CSSProperties;
const NO_DRAG = { WebkitAppRegion: "no-drag" } as CSSProperties;

function windowApi(): { minimizeWindow?: () => void; closeWindow?: () => void } | undefined {
  return typeof window === "undefined"
    ? undefined
    : (window as unknown as { friday?: { minimizeWindow?: () => void; closeWindow?: () => void } })
        .friday;
}

export function WindowHitAreas() {
  return (
    <div data-window-hit-areas="" className="fixed inset-x-0 top-0 z-[60] h-9" style={DRAG}>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Minimize FRIDAY"
        data-hit="minimize"
        onClick={() => windowApi()?.minimizeWindow?.()}
        className="absolute top-1.5 right-10 size-6 cursor-default bg-transparent"
        style={NO_DRAG}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close FRIDAY"
        data-hit="close"
        onClick={() => windowApi()?.closeWindow?.()}
        className="absolute top-1.5 right-3 size-6 cursor-default bg-transparent"
        style={NO_DRAG}
      />
    </div>
  );
}
