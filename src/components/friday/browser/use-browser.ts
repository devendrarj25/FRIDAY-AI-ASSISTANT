/**
 * The FRIDAY Browser's one session: its tabs, the live pages behind them, bookmarks, history, downloads and settings, and
 * the commands FRIDAY's own web tools send to it. The page draws what this gives; nothing here draws.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { brain } from "@/lib/friday/brain-engine";
import {
  formatBrowserExtra,
  publishBrowserSession,
  registerBrowserAsk,
} from "@/lib/friday/browser-awareness";
import { crashReloadTarget, popupDecision } from "@/lib/friday/browser-engine";
import {
  DEFAULT_SETTINGS,
  addBookmark,
  cookieCount,
  liveBrowserAvailable,
  loadBookmarks,
  loadDownloads,
  loadSettings,
  loadTabs,
  loadVisits,
  onDownload,
  onGuestGone,
  onPopup,
  publishState,
  recordVisit,
  registerCommandHost,
  removeBookmark,
  saveSettings,
  saveTabs,
  setActiveGuest,
  toUrl,
  type BrowserBookmark,
  type BrowserCommand,
  type BrowserCommandResult,
  type BrowserDownload,
  type BrowserSettings,
  type BrowserVisit,
} from "@/lib/friday/live-browser";
import {
  EXTRACT_SEARCH_JS,
  LIVE_TAB_CAP,
  newId,
  waitForView,
  waitStopped,
  type Tab,
  type WebviewEl,
} from "./browser-guest";

export function useBrowser() {
  const [desktop] = useState(() => liveBrowserAvailable());
  const [settings, setSettings] = useState<BrowserSettings>(DEFAULT_SETTINGS);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [liveIds, setLiveIds] = useState<string[]>([]);
  const [address, setAddress] = useState("");
  const [bookmarks, setBookmarks] = useState<BrowserBookmark[]>([]);
  const [visits, setVisits] = useState<BrowserVisit[]>([]);
  const [downloads, setDownloads] = useState<BrowserDownload[]>([]);
  const [cookies, setCookies] = useState(0);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState("");
  const [findMatches, setFindMatches] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  const [viewNonce, setViewNonce] = useState<Record<string, number>>({});

  const views = useRef(new Map<string, WebviewEl>());
  const stageRef = useRef<HTMLDivElement | null>(null);
  const tabsRef = useRef<Tab[]>([]);
  /** The addresses of closed tabs, newest last: Reopen brings them back. */
  const closedRef = useRef<string[]>([]);
  const [closed, setClosed] = useState(0);
  const activeRef = useRef<string | null>(null);
  const actionsRef = useRef<{
    openTab: (url?: string) => string;
    toggleBookmark: () => Promise<void>;
    reopenTab: () => void;
    zoomBy: (delta: number) => void;
    setZoom: (factor: number) => void;
  }>({
    openTab: () => "",
    toggleBookmark: () => Promise.resolve(),
    reopenTab: () => undefined,
    zoomBy: () => undefined,
    setZoom: () => undefined,
  });
  useEffect(() => {
    tabsRef.current = tabs;
    activeRef.current = activeId;
  });

  const active = useMemo(() => tabs.find((t) => t.id === activeId) ?? null, [tabs, activeId]);
  const view = (id?: string | null) => (id ? (views.current.get(id) ?? null) : null);

  const patch = useCallback((id: string, next: Partial<Tab>) => {
    setTabs((list) => list.map((t) => (t.id === id ? { ...t, ...next } : t)));
  }, []);

  // ---- initial state ------------------------------------------------------
  useEffect(() => {
    let alive = true;
    void (async () => {
      // A read that fails answers as an empty one does, so the page opens with its defaults and a New tab.
      const [loaded, saved, marks, seen, dls, count] = await Promise.all([
        loadSettings().catch(() => DEFAULT_SETTINGS),
        loadTabs().catch(() => ({ tabs: [], activeId: null })),
        loadBookmarks().catch(() => []),
        loadVisits(150).catch(() => []),
        loadDownloads().catch(() => []),
        cookieCount().catch(() => 0),
      ]);
      if (!alive) return;
      setSettings(loaded);
      setBookmarks(marks);
      setVisits(seen);
      setDownloads(dls);
      setCookies(count);
      const restored: Tab[] = (saved.tabs ?? []).map((t) => ({
        id: t.id || newId(),
        url: t.url,
        title: t.title || t.url,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        zoom: loaded.defaultZoom || 1,
      }));
      const list = restored.length
        ? restored
        : [
            {
              id: newId(),
              url: loaded.homepage,
              title: "New tab",
              loading: true,
              canGoBack: false,
              canGoForward: false,
              zoom: loaded.defaultZoom || 1,
            },
          ];
      setTabs(list);
      const nextActive = list.find((t) => t.id === saved.activeId)?.id ?? list[0]!.id;
      setActiveId(nextActive);
      setLiveIds([nextActive]);
      setAddress(list.find((t) => t.id === nextActive)?.url ?? "");
      publishBrowserSession({
        desktop: liveBrowserAvailable(),
        mounted: true,
        tabs: list.map((t) => ({ id: t.id, url: t.url, title: t.title })),
        activeId: nextActive,
        engine: loaded.searchEngine,
        proxyMode: loaded.proxyMode,
      });
    })();
    return () => {
      alive = false;
    };
  }, []);

  // ---- persist + publish live state (debounced so loading flicker cannot freeze disk) ----
  useEffect(() => {
    if (!tabs.length) return;
    const timer = window.setTimeout(() => {
      saveTabs(
        tabs.map((t) => ({ id: t.id, url: t.url, title: t.title })),
        activeId,
      ).catch(() => undefined);
      publishState({ tabs, activeId, mounted: true }).catch(() => undefined);
      publishBrowserSession({
        desktop,
        mounted: true,
        tabs: tabs.map((t) => ({ id: t.id, url: t.url, title: t.title })),
        activeId,
        engine: settings.searchEngine,
        proxyMode: settings.proxyMode,
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [tabs, activeId, desktop, settings.searchEngine, settings.proxyMode]);

  useEffect(
    () => () => {
      publishState({
        tabs: tabsRef.current,
        activeId: activeRef.current,
        mounted: false,
      }).catch(() => undefined);
      publishBrowserSession({ mounted: false });
    },
    [],
  );

  useEffect(() => {
    for (const id of [...views.current.keys()]) {
      if (!liveIds.includes(id)) views.current.delete(id);
    }
  }, [liveIds]);

  // ---- downloads + popups --------------------------------------------------
  useEffect(() => {
    const offDownload = onDownload((item) => {
      setDownloads((list) => [item, ...list.filter((d) => d.id !== item.id)].slice(0, 100));
      setStatus(
        item.state === "completed"
          ? `Downloaded ${item.name}`
          : `Downloading ${item.name} — ${Math.round((item.received / Math.max(item.total, 1)) * 100)}%`,
      );
    });
    const offPopup = onPopup(({ url }) => {
      const decision = popupDecision(url, settings.blockPopups);
      if (!decision.openTab) {
        setStatus(decision.status);
        return;
      }
      actionsRef.current.openTab(url);
    });
    const offGone = onGuestGone((payload) => {
      const decision = crashReloadTarget(tabsRef.current, activeRef.current, payload);
      setStatus(decision.status);
      if (!decision.id) return;
      const id = decision.id;
      setViewNonce((map) => ({ ...map, [id]: (map[id] || 0) + 1 }));
      patch(id, { loading: true });
    });
    return () => {
      offDownload();
      offPopup();
      offGone();
    };
  }, [patch, settings.blockPopups]);

  // ---- tab operations ------------------------------------------------------
  const keepLive = useCallback((id: string) => {
    setLiveIds((list) => {
      const next = [id, ...list.filter((row) => row !== id)];
      return next.slice(0, LIVE_TAB_CAP);
    });
  }, []);

  const activateTab = useCallback(
    (id: string) => {
      setActiveId(id);
      keepLive(id);
      const tab = tabsRef.current.find((row) => row.id === id);
      if (tab) setAddress(tab.url);
      const el = views.current.get(id);
      const guestId =
        el &&
        typeof (el as WebviewEl & { getWebContentsId?: () => number }).getWebContentsId ===
          "function"
          ? (el as WebviewEl & { getWebContentsId: () => number }).getWebContentsId()
          : 0;
      if (guestId) void setActiveGuest(guestId);
    },
    [keepLive],
  );

  const openTab = useCallback(
    (url?: string) => {
      const id = newId();
      const target = url ? toUrl(url, settings.searchEngine) : settings.homepage;
      setTabs((list) => [
        ...list,
        {
          id,
          url: target,
          title: "New tab",
          loading: true,
          canGoBack: false,
          canGoForward: false,
          zoom: settings.defaultZoom || 1,
        },
      ]);
      setActiveId(id);
      keepLive(id);
      setAddress(target);
      return id;
    },
    [keepLive, settings.homepage, settings.searchEngine, settings.defaultZoom],
  );

  const closeTab = useCallback(
    (id: string) => {
      views.current.delete(id);
      const gone = tabsRef.current.find((t) => t.id === id);
      if (gone) closedRef.current = [...closedRef.current, gone.url].slice(-20);
      setClosed(closedRef.current.length);
      setTabs((list) => {
        let next = list.filter((t) => t.id !== id);
        if (!next.length) {
          next = [
            {
              id: newId(),
              url: settings.homepage,
              title: "New tab",
              loading: true,
              canGoBack: false,
              canGoForward: false,
              zoom: settings.defaultZoom || 1,
            },
          ];
        }
        const nextActive =
          activeRef.current === id ? (next[next.length - 1]?.id ?? null) : activeRef.current;
        setActiveId(nextActive);
        setLiveIds((live) => {
          const without = live.filter((row) => row !== id);
          if (!nextActive) return without.slice(0, LIVE_TAB_CAP);
          return [nextActive, ...without.filter((row) => row !== nextActive)].slice(
            0,
            LIVE_TAB_CAP,
          );
        });
        const tab = next.find((row) => row.id === nextActive);
        if (tab) setAddress(tab.url);
        return next;
      });
    },
    [settings.homepage, settings.defaultZoom],
  );

  const reopenTab = useCallback(() => {
    const url = closedRef.current.pop();
    setClosed(closedRef.current.length);
    if (url) openTab(url);
  }, [openTab]);

  const navigate = useCallback(
    (value: string, id = activeRef.current) => {
      const target = toUrl(value, settings.searchEngine);
      const tabId = id ?? openTab(target);
      keepLive(tabId);
      const el = view(tabId);
      if (el) {
        if (typeof el.loadURL === "function") {
          void el.loadURL(target).catch(() => undefined);
        } else {
          el.src = target;
        }
      }
      patch(tabId, { url: target, loading: true, error: undefined });
      setAddress(target);
      return tabId;
    },
    [keepLive, openTab, patch, settings.searchEngine],
  );

  // ---- webview wiring ------------------------------------------------------
  const attach = useCallback(
    (id: string, el: WebviewEl | null) => {
      if (!el || views.current.get(id) === el) return;
      views.current.set(id, el);
      if (activeRef.current === id) {
        const guestId =
          typeof (el as WebviewEl & { getWebContentsId?: () => number }).getWebContentsId ===
          "function"
            ? (el as WebviewEl & { getWebContentsId: () => number }).getWebContentsId()
            : 0;
        if (guestId) void setActiveGuest(guestId);
      }
      const sync = () => {
        patch(id, {
          url: el.getURL(),
          title: el.getTitle() || el.getURL(),
          canGoBack: el.canGoBack(),
          canGoForward: el.canGoForward(),
        });
        if (activeRef.current === id) setAddress(el.getURL());
      };
      el.addEventListener("did-start-loading", () =>
        patch(id, { loading: true, error: undefined }),
      );
      el.addEventListener("did-stop-loading", () => {
        patch(id, { loading: false });
        sync();
        if (activeRef.current === id) {
          const guestId =
            typeof (el as WebviewEl & { getWebContentsId?: () => number }).getWebContentsId ===
            "function"
              ? (el as WebviewEl & { getWebContentsId: () => number }).getWebContentsId()
              : 0;
          if (guestId) void setActiveGuest(guestId);
        }
      });
      el.addEventListener("did-navigate", () => {
        sync();
        void recordVisit(el.getURL(), el.getTitle());
        void loadVisits(150).then(setVisits);
      });
      el.addEventListener("did-navigate-in-page", sync);
      el.addEventListener("page-title-updated", sync);
      el.addEventListener("did-fail-load", (event) => {
        const detail = event as unknown as {
          errorCode: number;
          errorDescription: string;
          validatedURL: string;
          isMainFrame?: boolean;
        };
        if (detail.errorCode === -3) return;
        setStatus(`${detail.errorDescription} (${detail.errorCode}) — ${detail.validatedURL}`);
        patch(id, {
          loading: false,
          // A picture or a frame that failed leaves the page itself standing.
          ...(detail.isMainFrame === false ? {} : { error: detail.errorDescription }),
        });
      });
      el.addEventListener("found-in-page", (event) => {
        const detail = (event as unknown as { result?: { matches: number } }).result;
        setFindMatches(detail?.matches ?? 0);
      });
      el.addEventListener("enter-html-full-screen", () =>
        setStatus("Page is fullscreen — press Esc to exit"),
      );
      el.addEventListener("leave-html-full-screen", () => setStatus(""));
    },
    [patch],
  );

  // ---- FRIDAY command host -------------------------------------------------
  useEffect(() => {
    return registerCommandHost(async (command: BrowserCommand): Promise<BrowserCommandResult> => {
      const snapshot = () => ({
        tabs: tabsRef.current,
        activeId: activeRef.current,
      });
      const current = () => view(activeRef.current);
      switch (command.action) {
        case "state":
          return { ok: true, ...snapshot() };
        case "newTab": {
          const id = openTab(command.url);
          return { ok: true, url: command.url ?? settings.homepage, activeId: id };
        }
        case "closeTab":
          if (command.tabId) closeTab(command.tabId);
          return { ok: true, ...snapshot() };
        case "activate":
          if (command.tabId) activateTab(command.tabId);
          return { ok: true, activeId: command.tabId ?? activeRef.current };
        case "navigate": {
          const id = navigate(command.url ?? "", command.tabId ?? activeRef.current);
          const ready = await waitForView(views.current, id);
          if (ready) await waitStopped(ready);
          const el = view(id);
          const currentUrl = el
            ? typeof el.getURL === "function"
              ? el.getURL()
              : el.src
            : (command.url ?? "");
          const currentTitle = el
            ? typeof el.getTitle === "function"
              ? el.getTitle()
              : currentUrl
            : currentUrl;
          return { ok: true, url: currentUrl, title: currentTitle };
        }
        case "search": {
          const query = String(command.text || command.url || "").trim();
          if (!query) return { ok: false, error: "A search query is required." };
          const id = navigate(query, command.tabId ?? activeRef.current);
          const ready = await waitForView(views.current, id);
          if (ready) await waitStopped(ready);
          const el = view(id);
          let results: { title: string; url: string; snippet: string }[];
          try {
            results = ((await el?.executeJavaScript?.(EXTRACT_SEARCH_JS, false)) || []) as {
              title: string;
              url: string;
              snippet: string;
            }[];
          } catch {
            results = [];
          }
          const currentUrl = el ? (typeof el.getURL === "function" ? el.getURL() : el.src) : "";
          const currentTitle = el
            ? typeof el.getTitle === "function"
              ? el.getTitle()
              : currentUrl
            : currentUrl;
          return {
            ok: true,
            url: currentUrl,
            title: currentTitle,
            results,
          };
        }
        case "back":
          current()?.goBack?.();
          return { ok: true };
        case "forward":
          current()?.goForward?.();
          return { ok: true };
        case "reload":
          current()?.reload?.();
          return { ok: true };
        case "stop":
          current()?.stop?.();
          return { ok: true };
        case "read": {
          const el = current();
          if (!el) return { ok: false, error: "No open tab." };
          let text: string;
          try {
            text = (await el.executeJavaScript?.(
              "document.body ? document.body.innerText.slice(0, 20000) : ''",
              false,
            )) as string;
          } catch (err: unknown) {
            return {
              ok: false,
              error: `Failed to read tab: ${err instanceof Error ? err.message : String(err)}`,
            };
          }
          const currentUrl = typeof el.getURL === "function" ? el.getURL() : el.src;
          const currentTitle = typeof el.getTitle === "function" ? el.getTitle() : currentUrl;
          return { ok: true, url: currentUrl, title: currentTitle, text: text || "" };
        }
        case "click": {
          const el = current();
          if (!el || !command.selector) return { ok: false, error: "A selector is required." };
          try {
            const done = await el.executeJavaScript?.(
              `(() => { const n = document.querySelector(${JSON.stringify(command.selector)}); if (!n) return false; n.click(); return true; })()`,
              true,
            );
            return done ? { ok: true } : { ok: false, error: "Element not found." };
          } catch (err: unknown) {
            return {
              ok: false,
              error: `Click failed: ${err instanceof Error ? err.message : String(err)}`,
            };
          }
        }
        case "type": {
          const el = current();
          if (!el || !command.selector) return { ok: false, error: "A selector is required." };
          try {
            const done = await el.executeJavaScript?.(
              `(() => { const n = document.querySelector(${JSON.stringify(command.selector)}); if (!n) return false; n.focus(); n.value = ${JSON.stringify(command.text ?? "")}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`,
              true,
            );
            return done ? { ok: true } : { ok: false, error: "Element not found." };
          } catch (err: unknown) {
            return {
              ok: false,
              error: `Type failed: ${err instanceof Error ? err.message : String(err)}`,
            };
          }
        }
        case "scroll": {
          const el = current();
          if (!el) return { ok: false, error: "No open tab." };
          try {
            await el.executeJavaScript?.(
              `window.scrollBy(0, ${Number(command.value) || 600})`,
              true,
            );
            return { ok: true };
          } catch (err: unknown) {
            return {
              ok: false,
              error: `Scroll failed: ${err instanceof Error ? err.message : String(err)}`,
            };
          }
        }
        case "zoom": {
          const el = current();
          const factor = Math.min(3, Math.max(0.25, Number(command.value) || 1));
          el?.setZoomFactor?.(factor);
          if (activeRef.current) patch(activeRef.current, { zoom: factor });
          return { ok: true };
        }
        case "find": {
          const el = current();
          if (!el || !command.text) return { ok: false, error: "Text is required." };
          el?.findInPage?.(command.text);
          return { ok: true };
        }
        default:
          return { ok: false, error: `Unsupported browser action: ${command.action}` };
      }
    });
  }, [activateTab, closeTab, navigate, openTab, patch, settings.homepage]);

  useEffect(() => {
    registerBrowserAsk((prompt) => {
      const result = brain.send(prompt, { extra: formatBrowserExtra(), promptOrigin: "typed" });
      if (!result.accepted) setStatus(result.message || "FRIDAY is busy.");
    });
    return () => registerBrowserAsk(null);
  }, []);

  // ---- keyboard shortcuts --------------------------------------------------
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      if (key === "t") {
        event.preventDefault();
        if (event.shiftKey) actionsRef.current.reopenTab();
        else actionsRef.current.openTab();
      } else if (key === "w") {
        event.preventDefault();
        if (activeRef.current) closeTab(activeRef.current);
      } else if (key === "r") {
        event.preventDefault();
        view(activeRef.current)?.reload();
      } else if (key === "f") {
        event.preventDefault();
        setFindOpen(true);
      } else if (key === "l") {
        event.preventDefault();
        document.getElementById("friday-browser-address")?.focus();
      } else if (key === "d") {
        event.preventDefault();
        void actionsRef.current.toggleBookmark();
      } else if (key === "=" || key === "+") {
        event.preventDefault();
        actionsRef.current.zoomBy(0.1);
      } else if (key === "-") {
        event.preventDefault();
        actionsRef.current.zoomBy(-0.1);
      } else if (key === "0") {
        event.preventDefault();
        actionsRef.current.setZoom(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeTab]);

  const setZoom = (factor: number) => {
    const clamped = Math.min(3, Math.max(0.25, factor));
    view(activeId)?.setZoomFactor(clamped);
    if (activeId) patch(activeId, { zoom: clamped });
  };
  const zoomBy = (delta: number) => setZoom((active?.zoom ?? 1) + delta);

  const bookmarked = Boolean(active && bookmarks.some((b) => b.url === active.url));

  const toggleBookmark = async () => {
    if (!active) return;
    try {
      const next = bookmarked
        ? await removeBookmark(active.url)
        : await addBookmark(active.url, active.title);
      setBookmarks(next);
      setStatus(bookmarked ? "Bookmark removed" : `Bookmarked ${active.title || active.url}`);
    } catch (error) {
      toast.error((error as Error)?.message || "The bookmark could not be saved.");
    }
  };
  useEffect(() => {
    actionsRef.current = { openTab, reopenTab, toggleBookmark, zoomBy, setZoom };
  });

  const runFind = (text: string) => {
    setFindText(text);
    const el = view(activeId);
    if (!el) return;
    if (!text) {
      el.stopFindInPage("clearSelection");
      setFindMatches(null);
      return;
    }
    el.findInPage(text);
  };

  const goFullscreen = () => {
    const node = stageRef.current;
    if (!node) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void node.requestFullscreen();
  };

  const updateSettings = async (change: Partial<BrowserSettings>) => {
    try {
      setSettings(await saveSettings(change));
    } catch (error) {
      toast.error((error as Error)?.message || "The setting could not be saved.");
    }
  };

  const closeFind = () => {
    view(activeId)?.stopFindInPage("clearSelection");
    setFindOpen(false);
    setFindText("");
    setFindMatches(null);
  };
  const findNext = (forward: boolean) => view(activeId)?.findInPage(findText, { forward });
  const reload = () => {
    if (!active) return;
    // A page that never opened has nothing to reload: it is asked for again.
    if (active.error) navigate(active.url);
    else view(activeId)?.reload();
  };
  const toggleDevTools = () => {
    const el = view(activeId);
    if (!el) return;
    if (el.isDevToolsOpened()) el.closeDevTools();
    else el.openDevTools();
  };

  const browser = {
    desktop,
    settings,
    setSettings,
    updateSettings,
    tabs,
    active,
    activeId,
    liveIds,
    viewNonce,
    attach,
    openTab,
    closeTab,
    activateTab,
    reopenTab,
    canReopen: closed > 0,
    navigate,
    address,
    setAddress,
    back: () => view(activeId)?.goBack(),
    forward: () => view(activeId)?.goForward(),
    reload,
    stop: () => view(activeId)?.stop(),
    /** The live page of the open tab, for a command of the right-click menu. */
    guest: () => view(activeId),
    bookmarked,
    toggleBookmark,
    bookmarks,
    setBookmarks,
    visits,
    setVisits,
    downloads,
    setDownloads,
    cookies,
    setCookies,
    findOpen,
    setFindOpen,
    findText,
    findMatches,
    runFind,
    findNext,
    closeFind,
    setZoom,
    zoomBy,
    goFullscreen,
    toggleDevTools,
    status,
    setStatus,
  };
  return { browser, stageRef };
}

export type Browser = ReturnType<typeof useBrowser>["browser"];
