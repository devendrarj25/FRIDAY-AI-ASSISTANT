/**
 * FRIDAY · Models page preferences: favourites, hidden models and recently used models.
 *
 * Local, versioned (`friday.models.prefs.v1`), tolerant to a damaged or newer file, and additive: unknown fields a
 * later build adds are kept and written back. Everything here is ORDER and VISIBILITY IN A LIST. It never changes
 * what the router may use: a hidden model is not removed from the pool, a favourite is not pinned, and nothing in
 * this file reads or writes a firewall, a cost policy or a route mode. The router still applies privacy and billing
 * to every turn.
 *
 * `modelsPrefs` follows the `subscribe` / `getSnapshot` contract of `useSyncExternalStore`; `useModelsPrefs()` is in
 * `use-models-prefs.ts`.
 */
import { readLocalState, restoreFromDisk, writeState } from "./persist";

export const MODELS_PREFS_KEY = "friday.models.prefs.v1";
/** The newest rows kept per job. */
export const RECENT_LIMIT = 6;
/** The most favourites or hidden ids kept (a runaway file stays small). */
export const PREFS_LIST_LIMIT = 400;
/** The "recent" list that is not tied to one job (the chat picker). */
export const RECENT_ANY = "any";

export type ModelsPrefs = {
  /** The stored shape version. */
  v: 1;
  /** Registry or catalog model ids the owner starred. */
  favourites: string[];
  /** Model ids the owner hid from the pickers. They stay in the model lists' "Hidden" footer and can be shown again. */
  hidden: string[];
  /** The last models used, newest first, per job id (and `any`). */
  recent: Record<string, string[]>;
  /** Fields a newer build wrote. Kept and written back so an older build never drops them. */
  extra: Record<string, unknown>;
};

export const EMPTY_MODELS_PREFS: ModelsPrefs = Object.freeze({
  v: 1,
  favourites: [],
  hidden: [],
  recent: {},
  extra: {},
}) as ModelsPrefs;

const cleanIds = (value: unknown, limit = PREFS_LIST_LIMIT): string[] => {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const id = typeof item === "string" ? item.trim() : "";
    if (id && !out.includes(id)) out.push(id);
    if (out.length >= limit) break;
  }
  return out;
};

/**
 * Read any stored value as preferences. Never throws: a missing, damaged or older value gives a usable result, and
 * a shape that is not an object gives the empty preferences. An older shape without `recent` or `hidden` gets them
 * empty (additive migration); fields this build does not know are kept in `extra`.
 */
export function parseModelsPrefs(raw: unknown): ModelsPrefs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { ...EMPTY_MODELS_PREFS, recent: {}, extra: {} };
  const source = raw as Record<string, unknown>;
  const recent: Record<string, string[]> = {};
  const rawRecent = source["recent"];
  if (rawRecent && typeof rawRecent === "object" && !Array.isArray(rawRecent)) {
    for (const [job, ids] of Object.entries(rawRecent as Record<string, unknown>)) {
      const clean = cleanIds(ids, RECENT_LIMIT);
      if (clean.length) recent[job] = clean;
    }
  } else if (Array.isArray(rawRecent)) {
    // A first draft stored one flat list: it becomes the chat picker's list.
    const clean = cleanIds(rawRecent, RECENT_LIMIT);
    if (clean.length) recent[RECENT_ANY] = clean;
  }
  const known = new Set(["v", "favourites", "hidden", "recent", "extra"]);
  const extra: Record<string, unknown> = {};
  const rawExtra = source["extra"];
  if (rawExtra && typeof rawExtra === "object" && !Array.isArray(rawExtra)) {
    Object.assign(extra, rawExtra as Record<string, unknown>);
  }
  for (const [key, value] of Object.entries(source)) {
    if (!known.has(key)) extra[key] = value;
  }
  return {
    v: 1,
    favourites: cleanIds(source["favourites"]),
    hidden: cleanIds(source["hidden"]),
    recent,
    extra,
  };
}

/** What the file stores: the known fields and every unknown field a newer build added. */
export function serialiseModelsPrefs(prefs: ModelsPrefs): Record<string, unknown> {
  return {
    ...prefs.extra,
    v: 1,
    favourites: prefs.favourites,
    hidden: prefs.hidden,
    recent: prefs.recent,
  };
}

/* ---------------------------------------------------------------- the lists */

export type PrefsGrouping<T> = {
  /** Starred models, in the order the owner starred them. */
  favourites: T[];
  /** Recently used models for this job that are not favourites, newest first. */
  recent: T[];
  /** Everything else, in the caller's order. */
  rest: T[];
  /** Models the owner hid. A footer shows them and lets him show them again. */
  hidden: T[];
};

/**
 * Split a list into Favourites, Recent, the rest and Hidden. Every row lands in exactly one group, so nothing the
 * caller passed is lost, and a model that is not usable is never made usable by a star. The caller passes only the
 * rows it may show (a firewall-filtered list).
 */
export function groupByPrefs<T extends { id: string }>(
  rows: readonly T[],
  prefs: ModelsPrefs,
  job: string = RECENT_ANY,
): PrefsGrouping<T> {
  const byId = new Map(rows.map((row) => [row.id, row] as const));
  const hiddenIds = new Set(prefs.hidden);
  const out: PrefsGrouping<T> = { favourites: [], recent: [], rest: [], hidden: [] };
  const taken = new Set<string>();
  for (const row of rows) {
    if (hiddenIds.has(row.id)) {
      out.hidden.push(row);
      taken.add(row.id);
    }
  }
  for (const id of prefs.favourites) {
    const row = byId.get(id);
    if (row && !taken.has(id)) {
      out.favourites.push(row);
      taken.add(id);
    }
  }
  for (const id of prefs.recent[job] ?? []) {
    const row = byId.get(id);
    if (row && !taken.has(id)) {
      out.recent.push(row);
      taken.add(id);
    }
  }
  for (const row of rows) if (!taken.has(row.id)) out.rest.push(row);
  return out;
}

/* ---------------------------------------------------------------- the store */

class ModelsPrefsStore {
  private state: ModelsPrefs = { ...EMPTY_MODELS_PREFS, recent: {}, extra: {} };
  private listeners = new Set<() => void>();
  private hydrated = false;

  getSnapshot = (): ModelsPrefs => {
    this.hydrate();
    return this.state;
  };

  subscribe = (fn: () => void): (() => void) => {
    this.hydrate();
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  private hydrate() {
    if (this.hydrated || typeof window === "undefined") return;
    this.hydrated = true;
    const saved = readLocalState<unknown>(MODELS_PREFS_KEY);
    if (saved) this.state = parseModelsPrefs(saved);
    // The durable copy on disk wins on the desktop, like every other FRIDAY store.
    restoreFromDisk<unknown>(MODELS_PREFS_KEY, (disk) => {
      this.state = parseModelsPrefs(disk);
      this.listeners.forEach((fn) => fn());
    });
  }

  private commit(next: ModelsPrefs) {
    this.state = next;
    writeState(MODELS_PREFS_KEY, serialiseModelsPrefs(next));
    this.listeners.forEach((fn) => fn());
  }

  isFavourite = (id: string): boolean => this.getSnapshot().favourites.includes(id);
  isHidden = (id: string): boolean => this.getSnapshot().hidden.includes(id);
  recentFor = (job: string = RECENT_ANY): string[] => this.getSnapshot().recent[job] ?? [];

  setFavourite(id: string, on: boolean) {
    const key = id.trim();
    if (!key) return;
    const current = this.getSnapshot();
    const has = current.favourites.includes(key);
    if (on === has) return;
    this.commit({
      ...current,
      favourites: on
        ? [...current.favourites, key].slice(-PREFS_LIST_LIMIT)
        : current.favourites.filter((x) => x !== key),
    });
  }

  toggleFavourite(id: string) {
    this.setFavourite(id, !this.isFavourite(id));
  }

  /** Hide or show a model in the pickers. A hidden model is also dropped from the favourites. */
  setHidden(id: string, hidden: boolean) {
    const key = id.trim();
    if (!key) return;
    const current = this.getSnapshot();
    const has = current.hidden.includes(key);
    if (hidden === has) return;
    this.commit({
      ...current,
      hidden: hidden
        ? [...current.hidden, key].slice(-PREFS_LIST_LIMIT)
        : current.hidden.filter((x) => x !== key),
      favourites: hidden ? current.favourites.filter((x) => x !== key) : current.favourites,
    });
  }

  showAllHidden() {
    const current = this.getSnapshot();
    if (!current.hidden.length) return;
    this.commit({ ...current, hidden: [] });
  }

  /** Record that a model was used for a job (newest first, at most RECENT_LIMIT). The chat picker's list is `any`. */
  noteUsed(job: string, id: string) {
    const key = id.trim();
    const slot = job.trim() || RECENT_ANY;
    if (!key) return;
    const current = this.getSnapshot();
    const apply = (name: string, recent: Record<string, string[]>) => ({
      ...recent,
      [name]: [key, ...(recent[name] ?? []).filter((x) => x !== key)].slice(0, RECENT_LIMIT),
    });
    let recent = apply(slot, current.recent);
    if (slot !== RECENT_ANY) recent = apply(RECENT_ANY, recent);
    this.commit({ ...current, recent });
  }

  clearRecent(job?: string) {
    const current = this.getSnapshot();
    if (job === undefined) {
      if (!Object.keys(current.recent).length) return;
      this.commit({ ...current, recent: {} });
      return;
    }
    if (!current.recent[job]) return;
    const { [job]: _gone, ...recent } = current.recent;
    this.commit({ ...current, recent });
  }

  /** Forget every preference (favourites, hidden, recent). The router and the firewalls are not touched. */
  reset() {
    this.commit({ ...EMPTY_MODELS_PREFS, recent: {}, extra: this.getSnapshot().extra });
  }
}

export const modelsPrefs = new ModelsPrefsStore();
