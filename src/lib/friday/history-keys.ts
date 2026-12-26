/**
 * Back and forward between the pages and tabs of FRIDAY. The desktop window has no address bar and keeps its history in
 * memory, so the usual ways are bound here: Alt+Left and Alt+Right, the browser keys, and the side buttons of a mouse.
 */
type PageHistory = { back: () => void; forward: () => void };

/** Which way a key goes, or null. Pure. */
export function historyStepOfKey(event: {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): keyof PageHistory | null {
  if (event.ctrlKey || event.metaKey || event.shiftKey) return null;
  if (event.key === "BrowserBack" || (event.altKey && event.key === "ArrowLeft")) return "back";
  if (event.key === "BrowserForward" || (event.altKey && event.key === "ArrowRight"))
    return "forward";
  return null;
}

/** The side buttons of a mouse. Pure. */
export const historyStepOfButton = (button: number): keyof PageHistory | null =>
  button === 3 ? "back" : button === 4 ? "forward" : null;

/** An open dialog or sheet covers the page: changing the page under it would leave a question about nothing. */
const covered = () =>
  document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"]') !== null;

/** Binds them; returns the way out. */
export function bindHistoryKeys(history: PageHistory): () => void {
  const go = (event: Event, step: keyof PageHistory | null) => {
    if (!step || event.defaultPrevented || covered()) return;
    event.preventDefault();
    history[step]();
  };
  const onKey = (event: KeyboardEvent) => go(event, historyStepOfKey(event));
  const onMouse = (event: MouseEvent) => go(event, historyStepOfButton(event.button));
  window.addEventListener("keydown", onKey);
  window.addEventListener("mouseup", onMouse);
  return () => {
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("mouseup", onMouse);
  };
}
