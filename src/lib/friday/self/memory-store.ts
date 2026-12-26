/**
 * FRIDAY · memory store client
 *
 * The desktop memory engine stays the synchronous hot cache and the source of truth until the owner flips the
 * setting. This client keeps the kernel's SQLite copy (`<FRIDAY root>\memory\memory.sqlite3`, kernel/memory_store.py)
 * in step with it:
 *
 *   json   (default)  nothing is sent; the engine and its JSON file are the whole store.
 *   dual              every remember, update, supersede and forget is written to SQLite as well; the JSON file is
 *                     still written. The first run copies the stored rows over and records the migration.
 *   sqlite            as dual, and at boot the rows are read back from SQLite. If the kernel cannot be reached the
 *                     JSON rows stand. The flip is refused until the two copies are provably equal.
 *
 * Writes that cannot reach the kernel wait in a small persisted outbox (ids, never bodies) and are replayed in order
 * when it answers. Nothing here ever rewrites or deletes the state JSON file or its `.bak`.
 */

import { kernelCall } from "../desktop";
import { readLocalState, writeState } from "../persist";

export type MemoryStoreMode = "json" | "dual" | "sqlite";

/** The setting `memory.store.mode`; it is kept with the other stored state under this namespace. */
import { MEMORY_STORE_MODE_KEY, type MemoryItem } from "./memory-engine";

export { MEMORY_STORE_MODE_KEY };
export const MEMORY_STORE_OUTBOX_KEY = "friday.memory.store.outbox.v1";

const BATCH = 400;
const OUTBOX_CAP = 5000;
const RETRY_MS = 15_000;
const DAY_MS = 86_400_000;

type Call = (method: string, params?: Record<string, unknown>) => Promise<unknown | null>;

type OutboxEntry = { op: "u" | "r"; id: string; fp?: string; tomb?: boolean };
type OutboxState = {
  v: 1;
  entries: OutboxEntry[];
  /** Too many waiting writes were dropped from the list: the next sync copies every row again. */
  needsRebuild: boolean;
  reconciledAt: number;
  lastBackupDay: string;
};

export type StoreStatus = {
  ok?: boolean;
  count?: number;
  idChecksum?: string;
  bodyChecksum?: string;
  migratedFromJsonAt?: number | null;
  fts?: boolean;
  degraded?: boolean;
  health?: { state?: string; corruptPath?: string | null };
};

export type MemoryStoreView = {
  mode: MemoryStoreMode;
  /** idle: json mode · syncing · synced · waiting: the kernel did not answer, writes are queued. */
  state: "idle" | "syncing" | "synced" | "waiting";
  pending: number;
  lastSyncAt: number;
  rows: number | null;
  degraded: boolean;
  reason: string | null;
};

type Deps = {
  call: Call;
  /** The live rows of the engine (the source of truth until the flip). */
  rows: () => MemoryItem[];
  importance: (item: MemoryItem) => number;
  adopt: (items: MemoryItem[]) => void;
  now: () => number;
  load: <T>(key: string) => T | null;
  save: (key: string, value: unknown) => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

/** JSON with every object's keys sorted: the same row always gives the same text, here and in a rebuild. */
export function canonicalJson(value: unknown): string {
  const norm = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(norm);
    if (input && typeof input === "object") {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(input as Record<string, unknown>).sort()) {
        const entry = (input as Record<string, unknown>)[key];
        if (entry !== undefined) out[key] = norm(entry);
      }
      return out;
    }
    return input;
  };
  return JSON.stringify(norm(value));
}

/* ------------------------------------------------------------------ sha-256 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** A small synchronous SHA-256 (hex): the checksum must match the kernel's `hashlib.sha256` in any shell. */
export function sha256Hex(data: Uint8Array): string {
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLength = data.length * 8;
  const padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(padded.length - 4, bitLength >>> 0);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const a = w[i - 15]!;
      const b = w[i - 2]!;
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!];
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + K[i]! + w[i]!) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0;
    h[1] = (h[1]! + b) >>> 0;
    h[2] = (h[2]! + c) >>> 0;
    h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0;
    h[5] = (h[5]! + f) >>> 0;
    h[6] = (h[6]! + g) >>> 0;
    h[7] = (h[7]! + hh) >>> 0;
  }
  return [...h].map((word) => word.toString(16).padStart(8, "0")).join("");
}

const encoder = new TextEncoder();

function compareUtf8(a: string, b: string): number {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i += 1) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
}

/** The two checksums the kernel reports (`kernel/memory_store.py` `_checksums`): ids, and ids with bodies. */
export function rowChecksums(bodies: Map<string, string>): {
  idChecksum: string;
  bodyChecksum: string;
} {
  const ids = [...bodies.keys()].sort(compareUtf8);
  let idText = "";
  let bodyText = "";
  for (const id of ids) {
    idText += `${id}\n`;
    bodyText += `${id}\n${bodies.get(id)}\n`;
  }
  return {
    idChecksum: sha256Hex(encoder.encode(idText)),
    bodyChecksum: sha256Hex(encoder.encode(bodyText)),
  };
}

/* ------------------------------------------------------------------ client */

/** What changed in a row that matters to the copy: any of these moving makes the row go out again. */
function signature(item: MemoryItem): string {
  return canonicalJson(item);
}

const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);

function emptyOutbox(): OutboxState {
  return { v: 1, entries: [], needsRebuild: false, reconciledAt: 0, lastBackupDay: "" };
}

export class MemoryStoreClient {
  private mode: MemoryStoreMode = "json";
  private outbox: OutboxState = emptyOutbox();
  private known = new Map<string, string>();
  private seeded = false;
  private started = false;
  private flushing: Promise<void> | null = null;
  private syncing: Promise<void> | null = null;
  private retryTimer: unknown = null;
  private listeners = new Set<() => void>();
  private view: MemoryStoreView = {
    mode: "json",
    state: "idle",
    pending: 0,
    lastSyncAt: 0,
    rows: null,
    degraded: false,
    reason: null,
  };

  constructor(private deps: Deps) {}

  /** The memory engine hands over its rows, its importance score and the way stored rows rejoin it. */
  bind(patch: Partial<Pick<Deps, "rows" | "importance" | "adopt">>): void {
    this.deps = { ...this.deps, ...patch };
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): MemoryStoreView => this.view;

  private publish(patch: Partial<MemoryStoreView>) {
    this.view = { ...this.view, ...patch, mode: this.mode, pending: this.outbox.entries.length };
    this.listeners.forEach((fn) => fn());
  }

  getMode(): MemoryStoreMode {
    const saved = this.deps.load<{ mode?: string }>(MEMORY_STORE_MODE_KEY)?.mode;
    return saved === "dual" || saved === "sqlite" ? saved : "json";
  }

  /** Reads the saved mode and outbox, then syncs. Idempotent, and a no-op in json mode. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.mode = this.getMode();
    const saved = this.deps.load<OutboxState>(MEMORY_STORE_OUTBOX_KEY);
    if (saved && saved.v === 1 && Array.isArray(saved.entries)) {
      this.outbox = { ...emptyOutbox(), ...saved };
    }
    this.publish({ state: this.mode === "json" ? "idle" : "syncing" });
    if (this.mode === "json") return;
    void this.sync();
  }

  /** One pass: read back (sqlite mode), replay the outbox, then make sure the two copies are equal. */
  sync(): Promise<void> {
    if (this.mode === "json") return Promise.resolve();
    // One pass at a time: a second caller waits for the one already running.
    this.syncing ??= this.syncOnce().finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }

  private async syncOnce(): Promise<void> {
    if (this.mode === "sqlite" && !this.seeded) await this.hydrate();
    await this.flush();
    if (!this.outbox.entries.length && !this.seeded) await this.reconcile();
  }

  /** sqlite mode at boot: the stored rows join the engine's; an unreachable kernel leaves the JSON rows as they are. */
  async hydrate(): Promise<boolean> {
    const rows: MemoryItem[] = [];
    for (let offset = 0; ;) {
      const page = (await this.deps.call("memstore.export", { offset, limit: 1000 })) as {
        rows?: Array<{ id: string; body: string }>;
        total?: number;
      } | null;
      if (!page || !Array.isArray(page.rows)) {
        this.publish({
          state: "waiting",
          reason: "the kernel did not answer; the stored JSON rows stand",
        });
        return false;
      }
      for (const row of page.rows) {
        try {
          rows.push(JSON.parse(row.body) as MemoryItem);
        } catch {
          /* a body that does not parse is left in the store and not adopted */
        }
      }
      offset += page.rows.length;
      if (!page.rows.length || offset >= (page.total ?? 0)) break;
    }
    this.deps.adopt(rows);
    return true;
  }

  private bodies(items: MemoryItem[]): Map<string, string> {
    return new Map(items.map((item) => [item.id, canonicalJson(item)]));
  }

  private payload(items: MemoryItem[]): Array<Record<string, unknown>> {
    return items.map((item) => ({
      id: item.id,
      body: canonicalJson(item),
      importance: this.deps.importance(item),
    }));
  }

  private async pushAll(items: MemoryItem[], fromJson: boolean): Promise<StoreStatus | null> {
    // One transaction replaces the stored rows: the payload goes in one call, as the kernel's rebuild takes it.
    const result = (await this.deps.call("memstore.rebuild", {
      rows: this.payload(items),
      fromJson,
    })) as StoreStatus | null;
    return result && result.ok !== false ? result : null;
  }

  /** Compares the stored copy with the engine; copies every row over (once) when they differ. */
  async reconcile(): Promise<boolean> {
    const items = this.deps.rows();
    const mine = rowChecksums(this.bodies(items));
    const status = (await this.deps.call("memstore.status", { check: true })) as StoreStatus | null;
    if (!status || status.ok === false) return this.waiting("the kernel did not answer");
    const equal =
      status.count === items.length &&
      status.idChecksum === mine.idChecksum &&
      status.bodyChecksum === mine.bodyChecksum;
    if (!equal) {
      const fromJson = !status.migratedFromJsonAt;
      const done = await this.pushAll(items, fromJson);
      if (!done) return this.waiting("copying the rows did not finish");
    }
    this.seed(items);
    this.outbox = {
      ...this.outbox,
      entries: [],
      needsRebuild: false,
      reconciledAt: this.deps.now(),
    };
    this.persist();
    this.publish({
      state: "synced",
      lastSyncAt: this.deps.now(),
      rows: items.length,
      degraded: Boolean(status.degraded),
      reason:
        status.health?.state === "recreated"
          ? "the stored file was set aside and rebuilt"
          : status.health?.state === "restored"
            ? "the stored file was damaged and its newest daily copy was put back"
            : null,
    });
    // Whatever the engine wrote while the compare ran is picked up against the snapshot just taken.
    this.noteRows(this.deps.rows());
    return true;
  }

  private seed(items: MemoryItem[]) {
    this.known = new Map(items.map((item) => [item.id, signature(item)]));
    this.seeded = true;
  }

  private waiting(reason: string): false {
    this.publish({ state: "waiting", reason });
    if (this.mode !== "json" && !this.retryTimer) {
      // One retry timer exists only while something waits; it is not an always-on poller.
      this.retryTimer = this.deps.setTimer(() => {
        this.retryTimer = null;
        void this.sync();
      }, RETRY_MS);
    }
    return false;
  }

  /** The engine saved: whatever changed since the last pass is queued, and sent when the kernel answers. */
  noteRows(items: MemoryItem[]): void {
    if (!this.started) this.start();
    if (this.mode === "json" || !this.seeded) return;
    const live = new Set<string>();
    for (const item of items) {
      live.add(item.id);
      const sig = signature(item);
      if (this.known.get(item.id) === sig) continue;
      this.known.set(item.id, sig);
      this.enqueue({ op: "u", id: item.id });
    }
    for (const id of [...this.known.keys()]) {
      if (live.has(id)) continue;
      this.known.delete(id);
      this.enqueue({ op: "r", id });
    }
    this.persist();
    void this.flush();
  }

  /** A forget: the row, its index entry and every rolling backup copy go, and only the one-way fingerprint stays. */
  noteForgotten(id: string, fingerprint: string): void {
    if (this.mode === "json" && !this.started) this.start();
    if (this.mode === "json") return;
    this.known.delete(id);
    this.enqueue({ op: "r", id, fp: fingerprint, tomb: true });
    this.persist();
    void this.flush();
  }

  private enqueue(entry: OutboxEntry) {
    const kept = this.outbox.entries.filter((old) => {
      if (old.id !== entry.id) return true;
      // An earlier forget stays in front of a later write of the same id; everything else is replaced.
      return Boolean(old.tomb) && entry.op === "u";
    });
    if (entry.op === "r" && !entry.tomb) {
      const tombed = this.outbox.entries.find((old) => old.id === entry.id && old.tomb);
      if (tombed)
        entry = tombed.fp ? { ...entry, tomb: true, fp: tombed.fp } : { ...entry, tomb: true };
    }
    kept.push(entry);
    if (kept.length > OUTBOX_CAP) {
      // Too much waiting: the next sync copies every row instead of replaying each one.
      this.outbox = { ...this.outbox, entries: kept.filter((e) => e.tomb), needsRebuild: true };
      return;
    }
    this.outbox = { ...this.outbox, entries: kept };
  }

  private persist() {
    this.deps.save(MEMORY_STORE_OUTBOX_KEY, this.outbox);
    this.publish({});
  }

  /** Sends the waiting writes in the order they were made. A failed call keeps the rest; none is sent twice. */
  flush(): Promise<void> {
    if (this.mode === "json") return Promise.resolve();
    this.flushing ??= this.drain().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async drain(): Promise<void> {
    if (!this.seeded && !this.outbox.entries.length && !this.outbox.needsRebuild) return;
    while (this.outbox.entries.length) {
      const head = this.outbox.entries[0]!;
      const group: OutboxEntry[] = [];
      for (const entry of this.outbox.entries) {
        if (group.length >= BATCH) break;
        if (entry.op !== head.op || Boolean(entry.tomb) !== Boolean(head.tomb)) break;
        group.push(entry);
      }
      const ok = head.op === "u" ? await this.sendUpserts(group) : await this.sendRemoves(group);
      if (!ok) {
        this.waiting("the kernel did not answer; writes are queued");
        return;
      }
      this.outbox = { ...this.outbox, entries: this.outbox.entries.slice(group.length) };
      this.persist();
    }
    if (this.outbox.needsRebuild) {
      const done = await this.pushAll(this.deps.rows(), false);
      if (!done) {
        this.waiting("copying the rows did not finish");
        return;
      }
      this.seed(this.deps.rows());
      this.outbox = { ...this.outbox, needsRebuild: false };
      this.persist();
    }
    this.publish({
      state: "synced",
      lastSyncAt: this.deps.now(),
      reason: null,
      rows: this.deps.rows().length,
    });
  }

  private async sendUpserts(group: OutboxEntry[]): Promise<boolean> {
    const byId = new Map(this.deps.rows().map((item) => [item.id, item]));
    const present = group
      .map((e) => byId.get(e.id))
      .filter((item): item is MemoryItem => Boolean(item));
    const gone = group.filter((e) => !byId.has(e.id)).map((e) => e.id);
    if (present.length) {
      const res = (await this.deps.call("memstore.upsert", { rows: this.payload(present) })) as {
        ok?: boolean;
      } | null;
      if (!res || res.ok === false) return false;
    }
    if (gone.length) {
      const res = (await this.deps.call("memstore.remove", { ids: gone })) as {
        ok?: boolean;
      } | null;
      if (!res || res.ok === false) return false;
    }
    return true;
  }

  private async sendRemoves(group: OutboxEntry[]): Promise<boolean> {
    const tomb = Boolean(group[0]?.tomb);
    const fingerprints: Record<string, string> = {};
    for (const entry of group) if (entry.fp) fingerprints[entry.id] = entry.fp;
    const res = (await this.deps.call("memstore.remove", {
      ids: group.map((e) => e.id),
      tombstone: tomb,
      fingerprints,
    })) as { ok?: boolean } | null;
    return res !== null && res.ok !== false;
  }

  /**
   * May the owner flip to sqlite? Only when the stored copy has the same row count, the same ids and the same
   * bodies as the engine, and a rebuild from the engine's rows reads back bit for bit.
   */
  async verifyFlip(): Promise<{ ok: boolean; reasons: string[]; count: number }> {
    const reasons: string[] = [];
    const items = this.deps.rows();
    await this.flush();
    const mine = this.bodies(items);
    const sums = rowChecksums(mine);
    const status = (await this.deps.call("memstore.status", { check: true })) as StoreStatus | null;
    if (!status || status.ok === false) {
      return { ok: false, reasons: ["the kernel did not answer"], count: items.length };
    }
    if (this.outbox.entries.length) reasons.push("writes are still waiting to be stored");
    if (status.count !== items.length)
      reasons.push(`row count differs (${status.count} stored, ${items.length} here)`);
    if (status.idChecksum !== sums.idChecksum) reasons.push("the set of ids differs");
    if (status.bodyChecksum !== sums.bodyChecksum) reasons.push("a row body differs");
    if (reasons.length) return { ok: false, reasons, count: items.length };
    // Round trip: write the engine's rows through a rebuild, read every row back, compare the text.
    const rebuilt = await this.pushAll(items, false);
    if (!rebuilt)
      return { ok: false, reasons: ["the rebuild did not finish"], count: items.length };
    const back = new Map<string, string>();
    for (let offset = 0; offset < items.length;) {
      const page = (await this.deps.call("memstore.export", { offset, limit: 1000 })) as {
        rows?: Array<{ id: string; body: string }>;
      } | null;
      if (!page?.rows?.length) break;
      page.rows.forEach((row) => back.set(row.id, row.body));
      offset += page.rows.length;
    }
    const differing = [...mine].filter(([id, body]) => back.get(id) !== body).length;
    if (back.size !== mine.size || differing) {
      return {
        ok: false,
        reasons: [`${differing || mine.size - back.size} row(s) did not read back identically`],
        count: items.length,
      };
    }
    return { ok: true, reasons: [], count: items.length };
  }

  /** Sets the mode. sqlite is refused until the two copies are proven equal; json and dual are always allowed. */
  async setMode(next: MemoryStoreMode): Promise<{ ok: boolean; reasons: string[] }> {
    if (next === "sqlite") {
      if (this.mode === "json") {
        return {
          ok: false,
          reasons: ["turn on dual mode first, so the stored rows are copied and checked"],
        };
      }
      if (!this.seeded) await this.sync();
      if (!this.seeded)
        return { ok: false, reasons: ["the first copy of the rows has not finished"] };
      const flip = await this.verifyFlip();
      if (!flip.ok) return { ok: false, reasons: flip.reasons };
    }
    this.mode = next;
    this.deps.save(MEMORY_STORE_MODE_KEY, { mode: next });
    this.started = true;
    this.seeded = this.seeded && next !== "json";
    if (next === "json") {
      this.publish({ state: "idle" });
      return { ok: true, reasons: [] };
    }
    this.publish({ state: "syncing" });
    void this.sync();
    return { ok: true, reasons: [] };
  }

  /** Once a day (UTC) the kernel copies the store into backup/memory, keeping the newest seven. */
  async maintain(): Promise<string> {
    if (this.mode === "json") return "";
    await this.sync();
    const today = utcDay(this.deps.now());
    if (this.outbox.lastBackupDay === today) return "";
    const res = (await this.deps.call("memstore.backup", {})) as { ok?: boolean } | null;
    if (!res || res.ok === false) return "";
    this.outbox = { ...this.outbox, lastBackupDay: today };
    this.persist();
    return "stored memory backed up";
  }

  /** "Rebuild index from stored rows": the kernel rewrites its rows and index from the engine's rows. */
  async rebuildFromRows(): Promise<boolean> {
    const done = await this.pushAll(this.deps.rows(), false);
    if (done) this.seed(this.deps.rows());
    return Boolean(done);
  }

  /** "Export rows back to JSON": the stored rows as engine items, for a restore into the JSON file. */
  async exportRows(): Promise<MemoryItem[] | null> {
    const out: MemoryItem[] = [];
    for (let offset = 0; ;) {
      const page = (await this.deps.call("memstore.export", { offset, limit: 1000 })) as {
        rows?: Array<{ id: string; body: string }>;
        total?: number;
      } | null;
      if (!page?.rows) return null;
      for (const row of page.rows) out.push(JSON.parse(row.body) as MemoryItem);
      offset += page.rows.length;
      if (!page.rows.length || offset >= (page.total ?? 0)) return out;
    }
  }

  /** Full-text search over the stored rows (FTS5, title weighted). Null when the kernel does not answer. */
  async search(
    query: string,
    filters: {
      k?: number;
      tier?: string | string[];
      scope?: string | string[];
      kind?: string | string[];
      projectId?: string | string[];
      at?: number;
      /** A word of three letters or more also matches the start of a longer word. Default true. */
      prefix?: boolean;
      /** Rows that hold every word close together come first. */
      near?: boolean;
      /** The kernel interrupts the query when it runs over this many milliseconds. */
      timeoutMs?: number;
    } = {},
  ): Promise<MemoryItem[] | null> {
    const res = (await this.deps.call("memstore.search", { query, ...filters })) as {
      results?: Array<{ body: string }>;
    } | null;
    if (!res?.results) return null;
    return res.results.map((row) => JSON.parse(row.body) as MemoryItem);
  }

  /** After a forget: how many copies of the ids are left (table, index, backups). All zero means purged. */
  async verifyForgotten(ids: string[], fingerprints: string[] = []): Promise<boolean | null> {
    await this.flush();
    const res = (await this.deps.call("memstore.verify_absent", { ids, fingerprints })) as {
      absent?: boolean;
    } | null;
    return res ? Boolean(res.absent) : null;
  }

  /** Test seam: a fresh client state, no timers. */
  reset(): void {
    if (this.retryTimer) this.deps.clearTimer(this.retryTimer);
    this.retryTimer = null;
    this.mode = "json";
    this.outbox = emptyOutbox();
    this.known.clear();
    this.seeded = false;
    this.started = false;
    this.flushing = null;
    this.syncing = null;
    this.view = { ...this.view, mode: "json", state: "idle", pending: 0, reason: null };
  }
}

/** The one client of the app. The memory engine binds its rows to it (see memory-engine.ts). */
export const memoryStore = new MemoryStoreClient({
  call: (method, params) => kernelCall(method, params),
  rows: () => [],
  importance: () => 0,
  adopt: () => undefined,
  now: () => Date.now(),
  load: (key) => readLocalState(key),
  save: (key, value) => writeState(key, value),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});
