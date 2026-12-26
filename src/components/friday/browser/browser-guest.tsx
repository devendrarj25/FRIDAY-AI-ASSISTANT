/** The live page of a tab: an isolated Electron webview, and the small waits around it. */
import { BROWSER_PARTITION } from "@/lib/friday/browser-engine";

export type Tab = {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  zoom: number;
  /** Why the page could not be opened; it stays until the next try. */
  error?: string | undefined;
};

export type WebviewEl = HTMLElement & {
  src: string;
  loadURL: (url: string) => Promise<void>;
  getURL: () => string;
  getTitle: () => string;
  goBack: () => void;
  goForward: () => void;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  reload: () => void;
  stop: () => void;
  setZoomFactor: (factor: number) => void;
  findInPage: (text: string, options?: Record<string, unknown>) => void;
  stopFindInPage: (action: string) => void;
  isLoading: () => boolean;
  openDevTools: () => void;
  closeDevTools: () => void;
  isDevToolsOpened: () => boolean;
  executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>;
  copy: () => void;
  paste: () => void;
  selectAll: () => void;
  downloadURL: (url: string) => void;
};

export const newId = () =>
  `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** Guest preferences for a live Electron webview. Isolation and the sandbox stay on. */
export const LIVE_GUEST_WEBPREFERENCES =
  "contextIsolation=yes,sandbox=yes,javascript=yes,backgroundThrottling=no";

export function LiveGuest({
  tab,
  active,
  blockPopups,
  onAttach,
}: {
  tab: Tab;
  active: boolean;
  blockPopups: boolean;
  onAttach: (id: string, node: WebviewEl | null) => void;
}) {
  return (
    <webview
      ref={(node) => onAttach(tab.id, node as WebviewEl | null)}
      src={tab.url}
      partition={BROWSER_PARTITION}
      {...(blockPopups ? {} : { allowpopups: true })}
      webpreferences={LIVE_GUEST_WEBPREFERENCES}
      className="absolute inset-0"
      style={{
        display: "inline-flex",
        width: "100%",
        height: "100%",
        visibility: active ? "visible" : "hidden",
        zIndex: active ? 1 : 0,
        pointerEvents: active ? "auto" : "none",
      }}
    />
  );
}

/** Keep at most this many live <webview> guests so background tabs cannot freeze Chromium. */
export const LIVE_TAB_CAP = 4;

export const EXTRACT_SEARCH_JS = `(() => {
  const out = [];
  const seen = new Set();
  const skip = /duckduckgo\\.com|google\\.[^/]+|bing\\.com|search\\.brave\\.com|startpage\\.com|ecosia\\.org|search\\.yahoo\\.com/;
  for (const a of document.querySelectorAll("a[href]")) {
    const href = a.href || "";
    if (!/^https?:/i.test(href) || seen.has(href) || skip.test(href)) continue;
    const title = (a.innerText || "").replace(/\\s+/g, " ").trim();
    if (title.length < 8) continue;
    seen.add(href);
    out.push({ title: title.slice(0, 200), url: href, snippet: "" });
    if (out.length >= 8) break;
  }
  return out;
})()`;

export function waitStopped(el: WebviewEl | null, ms = 12000): Promise<void> {
  if (!el) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      el.removeEventListener("did-stop-loading", finish);
      resolve();
    };
    el.addEventListener("did-stop-loading", finish);
    window.setTimeout(() => {
      try {
        const loading =
          typeof (el as WebviewEl & { isLoading?: () => boolean }).isLoading === "function"
            ? (el as WebviewEl & { isLoading: () => boolean }).isLoading()
            : true;
        if (!loading) finish();
      } catch {
        finish();
      }
    }, 50);
    window.setTimeout(finish, ms);
  });
}

export function waitForView(
  map: Map<string, WebviewEl>,
  id: string | null,
  ms = 5000,
): Promise<WebviewEl | null> {
  if (!id) return Promise.resolve(null);
  const hit = map.get(id);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve) => {
    const start = Date.now();
    const tick = () => {
      const el = map.get(id);
      if (el) {
        resolve(el);
        return;
      }
      if (Date.now() - start >= ms) {
        resolve(null);
        return;
      }
      window.setTimeout(tick, 40);
    };
    tick();
  });
}
