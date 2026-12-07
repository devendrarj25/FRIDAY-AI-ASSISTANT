/**
 * Whether the FRIDAY window is on screen, in one place.
 *
 * The window runs with `backgroundThrottling: false`, so Chromium keeps `document.hidden` false while the window is
 * minimised, hidden to the tray, covered or while the PC sleeps. The main process therefore sends `app:visibility`
 * (minimise, hide, restore, show, occlusion, suspend, resume, lock, unlock) and this store turns it into one answer.
 * `document.visibilitychange` stays as the fallback for the browser preview and for a shell that is older than the
 * channel.
 *
 * Only UI work follows this store: animations, canvases, tickers and pollers that draw or refresh a screen nobody can
 * see. Services never do (voice, agents, the kernel link, PC control, notifications, downloads): they keep running at
 * full speed, and the screen catches up on the first visible frame.
 */

import { setFrameClockHidden } from "./frame-clock";

export type VisibilityReason =
  "visible" | "minimized" | "hidden" | "occluded" | "suspended" | "locked" | "document";

export type VisibilityState = {
  visible: boolean;
  reason: VisibilityReason;
  /** Date.now() of the last change. */
  at: number;
};

/**
 * What `app:visibility` carries (electron/app-visibility.cjs): `active` is true while the window is shown and the PC is
 * awake and unlocked; `window` is visible, hidden, minimized or occluded. `visible` and `reason` are the short form.
 */
type Payload =
  | boolean
  | {
      active?: boolean;
      visible?: boolean;
      reason?: string;
      state?: string;
      window?: string;
      suspended?: boolean;
      locked?: boolean;
    }
  | null
  | undefined;

type Bridge = {
  onAppVisibility?: (cb: (payload: Payload) => void) => () => void;
  getAppVisibility?: () => Promise<Payload>;
  onWindowState?: (cb: (state: { minimized?: boolean }) => void) => () => void;
  getWindowState?: () => Promise<{ minimized?: boolean } | null | undefined>;
};

const REASONS: readonly VisibilityReason[] = [
  "visible",
  "minimized",
  "hidden",
  "occluded",
  "suspended",
  "locked",
  "document",
];

const listeners = new Set<() => void>();
let state: VisibilityState = { visible: true, reason: "visible", at: 0 };
/** What the main process last said; null until it says anything. */
let bridgeVisible: { visible: boolean; reason: VisibilityReason } | null = null;
let documentHidden = false;
let started = false;
let offBridge: Array<() => void> = [];
let notifying = false;
let styleNode: HTMLStyleElement | null = null;

/** Pauses CSS animations of every element while the window is not on screen (state is a root attribute). */
const PAUSE_CSS =
  'html[data-ui-visible="0"] *,html[data-ui-visible="0"] *::before,html[data-ui-visible="0"] *::after{animation-play-state:paused!important}';

function reasonOf(value: unknown, fallback: VisibilityReason): VisibilityReason {
  return typeof value === "string" && (REASONS as readonly string[]).includes(value)
    ? (value as VisibilityReason)
    : fallback;
}

function setRootFlag(visible: boolean): void {
  const root = typeof document !== "undefined" ? document.documentElement : null;
  if (root?.dataset) root.dataset["uiVisible"] = visible ? "1" : "0";
}

function compute(): VisibilityState {
  const now = Date.now();
  if (bridgeVisible && !bridgeVisible.visible) {
    return { visible: false, reason: bridgeVisible.reason, at: now };
  }
  if (documentHidden) return { visible: false, reason: "document", at: now };
  return { visible: true, reason: "visible", at: now };
}

function apply(): void {
  const next = compute();
  if (next.visible === state.visible && next.reason === state.reason) return;
  state = next;
  if (typeof document !== "undefined") {
    setRootFlag(next.visible);
  }
  // The shared frame clock and anything that still reads `visibilitychange` re-evaluate at once. The marker keeps
  // this store from reacting to its own event.
  if (
    typeof document !== "undefined" &&
    typeof document.dispatchEvent === "function" &&
    typeof Event === "function"
  ) {
    notifying = true;
    try {
      document.dispatchEvent(new Event("visibilitychange"));
    } finally {
      notifying = false;
    }
  }
  for (const listener of [...listeners]) listener();
}

function fromPayload(payload: Payload): void {
  if (payload === null || payload === undefined) return;
  if (typeof payload === "boolean") {
    bridgeVisible = { visible: payload, reason: payload ? "visible" : "hidden" };
    apply();
    return;
  }
  const visible = typeof payload.active === "boolean" ? payload.active : payload.visible !== false;
  let reason: VisibilityReason = "visible";
  if (!visible) {
    if (payload.suspended) reason = "suspended";
    else if (payload.locked) reason = "locked";
    else reason = reasonOf(payload.reason ?? payload.window ?? payload.state, "hidden");
  }
  bridgeVisible = { visible, reason };
  apply();
}

function bridge(): Bridge | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { friday?: Bridge }).friday ?? null;
}

function ensureStarted(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  documentHidden = typeof document !== "undefined" && Boolean(document.hidden);
  if (typeof document !== "undefined") {
    // The visibility style is tiny, shipped by this module so it cannot be forgotten by a page.
    if (typeof document.createElement === "function") {
      styleNode = document.createElement("style");
      styleNode.setAttribute("data-friday-visibility", "");
      styleNode.textContent = PAUSE_CSS;
      document.head?.appendChild(styleNode);
    }
    setRootFlag(!documentHidden);
    const onDocument = () => {
      if (notifying) return;
      documentHidden = Boolean(document.hidden);
      apply();
    };
    if (typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", onDocument);
      offBridge.push(() => document.removeEventListener("visibilitychange", onDocument));
    }
  }
  const api = bridge();
  if (api?.onAppVisibility) {
    offBridge.push(api.onAppVisibility(fromPayload));
    // The state at the moment the page started (it may have been hidden or minimised before any event).
    void api
      .getAppVisibility?.()
      .then((first) => {
        if (!bridgeVisible) fromPayload(first);
      })
      .catch(() => undefined);
  } else if (api?.onWindowState) {
    // A shell without `app:visibility` still reports minimise and restore.
    offBridge.push(
      api.onWindowState((s) => {
        fromPayload({ visible: !s?.minimized, reason: "minimized" });
      }),
    );
    void api
      .getWindowState?.()
      .then((s) => {
        if (s && !bridgeVisible) fromPayload({ visible: !s.minimized, reason: "minimized" });
      })
      .catch(() => undefined);
  }
  setFrameClockHidden(() => !state.visible);
  apply();
}

export const visibilityStore = {
  subscribe(listener: () => void): () => void {
    ensureStarted();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  get(): VisibilityState {
    return state;
  },
};

/** True while the window is on screen. Safe to call before anything subscribed (it starts the listeners). */
export function isUiVisible(): boolean {
  ensureStarted();
  return state.visible;
}

/** Calls `cb(visible)` on every change. Returns the unsubscribe function. */
export function onUiVisibility(
  cb: (visible: boolean, reason: VisibilityReason) => void,
): () => void {
  let last = isUiVisible();
  return visibilityStore.subscribe(() => {
    const now = state.visible;
    if (now === last) return;
    last = now;
    cb(now, state.reason);
  });
}

/**
 * setInterval for UI work: it fires only while the window is on screen. Back on screen it fires once at once when a
 * run was missed, then keeps its rhythm. Never use it for a service (voice, agents, kernel link, PC control).
 */
export function visibleInterval(fn: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setInterval> | null = null;
  let missed = false;
  let stopped = false;
  const arm = () => {
    if (timer !== null || stopped) return;
    timer = setInterval(fn, ms);
  };
  const disarm = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  const off = onUiVisibility((visible) => {
    if (stopped) return;
    if (!visible) {
      missed = true;
      disarm();
      return;
    }
    if (missed) {
      missed = false;
      fn();
    }
    arm();
  });
  if (isUiVisible()) arm();
  else missed = true;
  return () => {
    stopped = true;
    disarm();
    off();
  };
}

/** setTimeout chain for UI work that waits while the window is off screen and continues on the first visible moment. */
export function whenUiVisible(fn: () => void): () => void {
  if (isUiVisible()) {
    fn();
    return () => undefined;
  }
  let fired = false;
  const off = onUiVisibility((visible) => {
    if (!visible || fired) return;
    fired = true;
    queueMicrotask(off);
    fn();
  });
  return () => {
    fired = true;
    off();
  };
}

/** Tests only: forget everything and release the listeners. */
export function resetVisibilityStore(): void {
  for (const off of offBridge) off();
  offBridge = [];
  styleNode?.remove();
  styleNode = null;
  listeners.clear();
  state = { visible: true, reason: "visible", at: 0 };
  bridgeVisible = null;
  documentHidden = false;
  started = false;
  notifying = false;
  const root = typeof document !== "undefined" ? document.documentElement : null;
  if (root?.dataset) delete root.dataset["uiVisible"];
  setFrameClockHidden(() => typeof document !== "undefined" && Boolean(document.hidden));
}
