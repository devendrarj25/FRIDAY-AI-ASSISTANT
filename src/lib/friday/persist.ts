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
  /** Every stored body of the FRIDAY folder at once, read while the page loads (only when the browser copy is not its). */
  readAllState?: () => Record<string, unknown> | null;
};

const api = (): StateApi | undefined =>
  typeof window === "undefined" ? undefined : (window.friday as unknown as StateApi | undefined);

const IDENTITY_KEY = "friday.storage.identity";

/** Kept in the browser copy alone up to 1.3.5.7: never dropped before the FRIDAY folder is known to hold them. */
const ONCE_BROWSER_ONLY = [
  "friday.voice.notes.v1",
  "friday.voice.preferences.v1",
  "friday.voice.cloudUsage.v1",
];
/** `{ [namespace]: print of the text the folder last took }` for the stores above. */
const ON_DISK_KEY = "friday.storage.onDisk";

function onDisk(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(ON_DISK_KEY) || "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** A short print of a text, to know it again (FNV-1a and its length). Not a security check. */
function printOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  }
  return `${text.length}-${(hash >>> 0).toString(36)}`;
}

function noteOnDisk(namespace: string, text: string | null): void {
  if (!ONCE_BROWSER_ONLY.includes(namespace)) return;
  try {
    const prints = onDisk();
    if (text === null) delete prints[namespace];
    else prints[namespace] = printOf(text);
    window.localStorage.setItem(ON_DISK_KEY, JSON.stringify(prints));
  } catch {
    /* storage blocked: there is then no browser copy to lose either */
  }
}

/** What the folder holds and the browser storage had no room for: read from here for as long as the page lives. */
const beyondBrowser = new Map<string, unknown>();

/**
 * Puts one body into the browser copy. When it does not fit, the older copy goes too (it would be read as the newest at
 * the next start), and the stamp with it: the next start then takes everything from the folder again.
 */
function cacheInBrowser(namespace: string, value: unknown): boolean {
  try {
    window.localStorage.setItem(namespace, JSON.stringify(value));
    beyondBrowser.delete(namespace);
    return true;
  } catch {
    beyondBrowser.set(namespace, value);
    try {
      if (hasDiskStore()) {
        window.localStorage.removeItem(namespace);
        window.localStorage.removeItem(IDENTITY_KEY);
      }
    } catch {
      /* storage blocked: there is no older copy either */
    }
    return false;
  }
}

/**
 * The selected FRIDAY folder is the only store. The browser copy lives with
 * Chromium's profile, so a deleted/changed root would otherwise leave a second
 * store behind (old chats and settings reappearing after a clean reinstall).
 * The main process stamps each root with an id; when the cached stamp does not
 * match, the whole FRIDAY browser cache is dropped before anything hydrates, and filled again from the folder at once:
 * a store that reads only the browser copy (the saved chats) would else begin empty and write that over the folder.
 * Without a folder (none chosen, or its disk is not connected) nothing is dropped, and a store the folder has not taken
 * yet waits for `keepOnDisk`.
 */
function alignWithRoot(): void {
  if (typeof window === "undefined") return;
  const identity = api()?.storageIdentity;
  if (!identity?.id || !identity.root) return; // browser preview, or no folder selected yet
  try {
    if (window.localStorage.getItem(IDENTITY_KEY) === identity.id) return;
    const prints = onDisk();
    const carried = ONCE_BROWSER_ONLY.filter((key) => {
      const text = window.localStorage.getItem(key);
      return text !== null && prints[key] !== printOf(text);
    });
    const kept = new Set([IDENTITY_KEY, ON_DISK_KEY, ...carried]);
    const stale = Object.keys(window.localStorage).filter(
      (key) => key.startsWith("friday.") && !kept.has(key),
    );
    for (const key of stale) window.localStorage.removeItem(key);
    // What is carried over meets the new folder as a stranger: it is joined with what is there, not laid over it.
    for (const key of carried) noteOnDisk(key, null);
    const folder = api()?.readAllState?.() ?? {};
    const all = Object.entries(folder)
      .filter(([key, body]) => key.startsWith("friday.") && !kept.has(key) && body !== null)
      .map(([key, body]) => cacheInBrowser(key, body));
    if (all.every(Boolean)) window.localStorage.setItem(IDENTITY_KEY, identity.id);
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
  // Where the browser copy has no room or is blocked, the desktop copy still persists the record.
  for (const [namespace, value] of unsaved) cacheInBrowser(namespace, value);
  unsaved.clear();
}

/** Synchronous read of the browser copy. Always safe, never throws. */
export function readLocalState<T>(namespace: string): T | null {
  if (typeof window === "undefined") return null;
  try {
    if (unsaved.has(namespace)) {
      return JSON.parse(JSON.stringify(unsaved.get(namespace))) as T;
    }
    if (beyondBrowser.has(namespace)) {
      return JSON.parse(JSON.stringify(beyondBrowser.get(namespace))) as T;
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
/** Hands one body to the desktop, which answers true once it is in the folder. */
function send(bridge: StateApi | undefined, namespace: string, value: unknown): void {
  void bridge
    ?.setState?.(namespace, value)
    .then((saved) => {
      if (saved) noteOnDisk(namespace, JSON.stringify(value));
    })
    .catch(() => undefined);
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
    send(bridge, namespace, value);
    return;
  }
  pendingBody.set(namespace, value);
  pending.set(
    namespace,
    setTimeout(() => {
      pending.delete(namespace);
      pendingBody.delete(namespace);
      send(bridge, namespace, value);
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
    const body = pendingBody.get(namespace);
    pending.delete(namespace);
    pendingBody.delete(namespace);
    if (bridge?.setState && body !== undefined) send(bridge, namespace, body);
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
    cacheInBrowser(namespace, value);
    apply(value);
  });
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

/** The browser storage (null without one) for a synchronous store: every write also goes to the FRIDAY folder. */
export function mirroredStorage(): StorageLike | null {
  if (typeof localStorage === "undefined") return null;
  const storage = localStorage;
  return {
    // What waits to be written, or had no room there, is newer than the browser storage: a store that adds to an old
    // or missing list would write that over the folder's.
    getItem: (key) => {
      const held = unsaved.has(key) ? unsaved.get(key) : beyondBrowser.get(key);
      return held === undefined ? storage.getItem(key) : JSON.stringify(held);
    },
    setItem: (key, text) => {
      // First the folder: a full browser storage must not cost the copy that counts.
      writeState(key, JSON.parse(text));
      storage.setItem(key, text);
    },
  };
}

/**
 * Brings a store that was once in the browser copy alone together with its copy in the FRIDAY folder, when its module
 * loads. The folder counts, except where it has none, or where the browser copy changed after the folder last took it
 * (an older version, or a write that was cut off): then the browser copy is written there. Two copies that never met
 * are joined with `merge(browser, folder)`. `apply` gets what the store should now hold when it read something else.
 */
export function keepOnDisk<T>(
  namespace: string,
  merge: (browser: T, folder: T) => T,
  apply: (value: T) => void = () => undefined,
): void {
  if (typeof window === "undefined" || !hasDiskStore()) return;
  const textOf = (value: T | null) => (value === null ? null : JSON.stringify(value));
  const start = textOf(readLocalState<T>(namespace));
  void readDiskState<T>(namespace).then((folder) => {
    const browser = readLocalState<T>(namespace);
    const text = textOf(browser);
    if (folder === null || folder === undefined) {
      if (browser !== null) writeState(namespace, browser);
      return;
    }
    const theirs = JSON.stringify(folder);
    const last = onDisk()[namespace];
    if (text === theirs) return noteOnDisk(namespace, theirs);
    const unchanged = text === start && (start === null || last === printOf(start));
    if (browser === null || unchanged) {
      cacheInBrowser(namespace, folder);
      noteOnDisk(namespace, theirs);
      return apply(folder);
    }
    if (last && text === start) return writeState(namespace, browser);
    const joined = merge(browser, folder);
    writeState(namespace, joined);
    flushLocalState();
    apply(joined);
  });
}
