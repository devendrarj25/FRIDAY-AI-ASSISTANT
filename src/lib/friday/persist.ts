/**
 * FRIDAY · durable state persistence
 *
 * One storage path for every engine (chat, brain, memory, models, tasks).
 * In the browser the record lives in localStorage. In the packaged desktop app
 * the same record is additionally mirrored to a real JSON file inside the
 * FRIDAY workspace, so chats, memory, learned facts and model choices survive
 * a cache clear, a reinstall or an update.
 *
 * Nothing here changes what an engine stores — only where it durably lands.
 */

import { onUiVisibility } from "./visibility-store";

type StateApi = {
  getState?: (namespace: string) => Promise<unknown>;
  getStateMany?: (namespaces: string[]) => Promise<Record<string, unknown>>;
  setState?: (namespace: string, value: unknown) => Promise<boolean>;
  scrubState?: (
    namespace: string,
    spec: { ids: string[]; texts: string[] },
  ) => Promise<{ dropped: number; files: number }>;
  signalHalted?: (halted: boolean) => boolean;
  storageIdentity?: { id: string; root: string | null } | null;
};

const api = (): StateApi | undefined =>
  typeof window === "undefined" ? undefined : (window.friday as unknown as StateApi | undefined);

const IDENTITY_KEY = "friday.storage.identity";

/**
 * The selected FRIDAY folder is the only store. The browser copy lives with
 * Chromium's profile, so a deleted/changed root would otherwise leave a second
 * store behind (old chats and settings reappearing after a clean reinstall).
 * The main process stamps each root with an id; when the cached stamp does not
 * match, the whole FRIDAY browser cache is dropped before anything hydrates.
 */
function alignWithRoot(): void {
  if (typeof window === "undefined") return;
  const identity = api()?.storageIdentity;
  if (!identity?.id) return; // browser preview, or no folder selected yet
  try {
    if (window.localStorage.getItem(IDENTITY_KEY) === identity.id) return;
    const stale = Object.keys(window.localStorage).filter(
      (key) => key.startsWith("friday.") && key !== IDENTITY_KEY,
    );
    for (const key of stale) window.localStorage.removeItem(key);
    window.localStorage.setItem(IDENTITY_KEY, identity.id);
  } catch {
    /* storage blocked — the disk copy stays authoritative on its own */
  }
}

// Runs at module load: every engine reads through this module, so the cache is
// already aligned with the current root by the time one of them hydrates.
alignWithRoot();

/**
 * The newest value of each namespace whose browser copy has not been written yet. A streaming run changes its record
 * on every token; writing the browser copy (a full JSON.stringify and a synchronous storage write on the page's own
 * thread) each time was a steady cost of every chat. The writes are gathered and made once a moment later, and a read
 * in between sees the newest value.
 */
const unsaved = new Map<string, unknown>();
let localTimer: ReturnType<typeof setTimeout> | null = null;
const LOCAL_WRITE_DELAY_MS = 150;

function flushLocalState(): void {
  if (localTimer) {
    clearTimeout(localTimer);
    localTimer = null;
  }
  if (typeof window === "undefined") return;
  for (const [namespace, value] of unsaved) {
    try {
      window.localStorage.setItem(namespace, JSON.stringify(value));
    } catch {
      /* storage blocked — the desktop copy below still persists the record */
    }
  }
  unsaved.clear();
}

/** Synchronous read of the browser copy. Always safe, never throws. */
export function readLocalState<T>(namespace: string): T | null {
  if (typeof window === "undefined") return null;
  try {
    if (unsaved.has(namespace)) {
      return JSON.parse(JSON.stringify(unsaved.get(namespace))) as T;
    }
    const raw = window.localStorage.getItem(namespace);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

let diskBatch: Map<string, Array<(value: unknown) => void>> | null = null;

/** The reads asked in one tick leave as one `state:getMany` round trip (older shells answer them one by one). */
function flushDiskBatch() {
  const batch = diskBatch;
  diskBatch = null;
  if (!batch) return;
  const bridge = api();
  const names = [...batch.keys()];
  const settle = (name: string, value: unknown) =>
    batch.get(name)?.forEach((resolve) => resolve(value ?? null));
  const single = () =>
    names.forEach((name) =>
      Promise.resolve(bridge?.getState?.(name))
        .then((value) => settle(name, value))
        .catch(() => settle(name, null)),
    );
  if (!bridge?.getStateMany || names.length === 1) return single();
  // The main process answers at most 32 names per call.
  for (let i = 0; i < names.length; i += 32) {
    const part = names.slice(i, i + 32);
    bridge
      .getStateMany(part)
      .then((all) => part.forEach((name) => settle(name, all?.[name])))
      .catch(() =>
        part.forEach((name) =>
          Promise.resolve(bridge.getState?.(name))
            .then((value) => settle(name, value))
            .catch(() => settle(name, null)),
        ),
      );
  }
}

/** Reads the durable desktop copy. Resolves to null in the browser preview. */
export function readDiskState<T>(namespace: string): Promise<T | null> {
  const bridge = api();
  if (!bridge?.getState) return Promise.resolve(null);
  return new Promise<T | null>((resolve) => {
    if (!diskBatch) {
      diskBatch = new Map();
      queueMicrotask(flushDiskBatch);
    }
    const list = diskBatch.get(namespace) ?? [];
    list.push(resolve as (value: unknown) => void);
    diskBatch.set(namespace, list);
  });
}

const pending = new Map<string, ReturnType<typeof setTimeout>>();
/** The body each waiting write will send, so a scrub can land it first and then clean it. */
const pendingBody = new Map<string, unknown>();

/** The owner's autonomy record (`self/autonomy.ts`). Its `halted` flag is Stop everything. */
const AUTONOMY_NAMESPACE = "friday.autonomy.v1";

/**
 * The saved copy of the autonomy record lands on the 400 ms delay below, and the main process gates shell commands and
 * tool calls from that copy. Telling it synchronously, in the same tick the state changes, closes that window.
 * Returns whether the main process took the signal: a refusal (a frame that is not the window's own page, a window that
 * is gone), a missing bridge answer or a throw all read as "not taken".
 */
function signalHalted(bridge: StateApi | undefined, value: unknown): boolean {
  try {
    return bridge?.signalHalted?.((value as { halted?: unknown } | null)?.halted === true) === true;
  } catch {
    /* no desktop bridge: the saved copy still carries the flag */
    return false;
  }
}
/** Namespaces this session has already written — never overwritten by a restore. */
const written = new Set<string>();

/**
 * Writes the browser copy immediately and the durable desktop copy on a short
 * debounce, so a streaming run never hits disk on every token.
 */
export function writeState(namespace: string, value: unknown): void {
  if (typeof window === "undefined") return;
  written.add(namespace);
  unsaved.set(namespace, value);
  localTimer ??= setTimeout(flushLocalState, LOCAL_WRITE_DELAY_MS);
  const bridge = api();
  const taken = namespace === AUTONOMY_NAMESPACE ? signalHalted(bridge, value) : true;
  if (!bridge?.setState) return;
  const queued = pending.get(namespace);
  if (queued) clearTimeout(queued);
  // A Stop everything the main process did not take only reaches it through the saved copy: write it now, not in 400 ms.
  if (!taken && (value as { halted?: unknown } | null)?.halted === true) {
    pending.delete(namespace);
    void bridge.setState(namespace, value).catch(() => undefined);
    return;
  }
  pendingBody.set(namespace, value);
  pending.set(
    namespace,
    setTimeout(() => {
      pending.delete(namespace);
      pendingBody.delete(namespace);
      void bridge.setState?.(namespace, value).catch(() => undefined);
    }, 400),
  );
}

/**
 * Forget rows in the saved desktop copies of one namespace: the state file, its `.bak` and its set-aside damaged copies lose
 * every row with one of `ids` or exactly one of `texts`. A write still waiting on its debounce lands first (it is then
 * cleaned with the rest), so neither the newest rows are lost nor a stale write puts the old ones back. A no-op in the browser, where the browser copy is the engine's own write.
 */
export async function scrubState(
  namespace: string,
  spec: { ids: string[]; texts: string[] },
): Promise<{ dropped: number; files: number }> {
  const none = { dropped: 0, files: 0 };
  const bridge = api();
  if (!bridge?.scrubState || (!spec.ids.length && !spec.texts.length)) return none;
  const queued = pending.get(namespace);
  try {
    if (queued) {
      clearTimeout(queued);
      pending.delete(namespace);
      const body = pendingBody.get(namespace);
      pendingBody.delete(namespace);
      await bridge.setState?.(namespace, body);
    }
    return (await bridge.scrubState(namespace, spec)) ?? none;
  } catch {
    return none;
  }
}

/**
 * Sends every write that is still waiting on its short debounce now. The page is going away
 * (window hidden, closed, reloaded) and a timer that has not fired would lose the newest record.
 * Engines that hold their own debounce register a flusher so theirs runs first.
 */
const flushers = new Set<() => void>();

export function registerFlush(flush: () => void): () => void {
  flushers.add(flush);
  return () => flushers.delete(flush);
}

export function flushPendingState(): void {
  for (const flush of flushers) {
    try {
      flush();
    } catch {
      /* one engine failing must not hold back the others */
    }
  }
  // After the engines: what they just wrote reaches the browser copy, which the disk copy below is read from.
  flushLocalState();
  const bridge = api();
  for (const [namespace, timer] of [...pending]) {
    clearTimeout(timer);
    pending.delete(namespace);
    pendingBody.delete(namespace);
    if (!bridge?.setState) continue;
    try {
      const raw = window.localStorage.getItem(namespace);
      if (raw !== null) void bridge.setState(namespace, JSON.parse(raw)).catch(() => undefined);
    } catch {
      /* the next write retries */
    }
  }
}

// A test or a bare preview can give `window` without events; the flush then simply has no trigger.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("pagehide", flushPendingState);
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushPendingState();
    });
    // A minimised or tray-hidden window keeps `visibilityState` visible (no background throttling), so the
    // window's own visibility flushes what is waiting before the PC can end the process.
    onUiVisibility((visible) => {
      if (!visible) flushPendingState();
    });
  }
}

/** True when a durable FRIDAY_ROOT store is reachable (packaged desktop app). */
export function hasDiskStore(): boolean {
  return Boolean(api()?.getState);
}

/**
 * Restores a namespace from the durable FRIDAY_ROOT copy.
 *
 * On the desktop the folder on disk is the ONLY authoritative store: the
 * browser copy is a synchronous paint cache, so the disk record is applied
 * even when a cached copy exists. A namespace the engine has already written
 * this session is skipped so an in-flight change is never clobbered.
 * In the browser preview (no bridge) the cached copy is all there is.
 */
export function restoreFromDisk<T>(namespace: string, apply: (value: T) => void): void {
  if (typeof window === "undefined") return;
  const cached = readLocalState<T>(namespace);
  if (!hasDiskStore()) return;
  if (cached !== null && !written.has(namespace)) {
    /* fall through: disk still wins */
  } else if (written.has(namespace)) {
    return;
  }
  void readDiskState<T>(namespace).then((value) => {
    if (value === null || value === undefined) return;
    if (written.has(namespace)) return;
    if (cached !== null && JSON.stringify(cached) === JSON.stringify(value)) return;
    try {
      window.localStorage.setItem(namespace, JSON.stringify(value));
    } catch {
      /* cache is optional */
    }
    apply(value);
  });
}
