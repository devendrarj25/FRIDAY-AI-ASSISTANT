/**
 * FRIDAY · people, commitments and runbooks tables (client)
 *
 * Three small tables of the owner's own facts. The desktop keeps them in its saved state (the copy the screens read
 * at once, and the one that survives a restart even when the kernel is down); the kernel's SQLite store
 * (`kernel/memory_store.py`, schema v2) keeps the durable second copy. A write goes to the saved state first and then
 * to the kernel; when the kernel does not answer, the key waits in a small persisted list (keys, never text) and is
 * replayed by `flush`. At boot `hydrate` adds rows the kernel holds and the desktop lost, except rows the owner
 * forgot. Nothing here ever deletes a row the owner did not ask to drop.
 */

import { kernelCall } from "../desktop";
import { readLocalState, restoreFromDisk, writeState } from "../persist";

export type MemoryTableName = "people" | "commitments" | "runbooks";

type Call = (method: string, params?: Record<string, unknown>) => Promise<unknown | null>;

export type TableDeps = {
  call: Call;
  load: <T>(key: string) => T | null;
  save: (key: string, value: unknown) => void;
  /** Adopts the copy the desktop shell kept on disk when the browser cache has none (a no-op in a test). */
  restore?: <T>(key: string, apply: (value: T) => void) => void;
};

export const defaultTableDeps = (): TableDeps => ({
  call: (method, params) => kernelCall(method, params),
  load: (key) => readLocalState(key),
  save: (key, value) => writeState(key, value),
  restore: (key, apply) => restoreFromDisk(key, apply),
});

export type TableSpec<Row> = {
  /** The kernel table, or null for rows that stay in the saved state only. */
  table: MemoryTableName | null;
  /** The saved-state namespace. */
  key: string;
  keyOf: (row: Row) => string;
  encode: (row: Row) => Record<string, unknown>;
  decode: (raw: Record<string, unknown>) => Row | null;
};

type Blob<Row> = { v: 1; rows: Row[]; up: string[]; del: string[] };

const BATCH = 400;

export class MirroredTable<Row> {
  private blob: Blob<Row> = { v: 1, rows: [], up: [], del: [] };
  private loaded = false;
  private flushing: Promise<boolean> | null = null;
  private again = false;
  private listeners = new Set<() => void>();

  constructor(
    private readonly spec: TableSpec<Row>,
    private readonly deps: TableDeps = defaultTableDeps(),
  ) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private emit() {
    this.listeners.forEach((fn) => fn());
  }

  private adopt(saved: Partial<Blob<Row>> | null): void {
    if (!saved || !Array.isArray(saved.rows)) return;
    this.blob = {
      v: 1,
      rows: saved.rows,
      up: Array.isArray(saved.up) ? saved.up : [],
      del: Array.isArray(saved.del) ? saved.del : [],
    };
  }

  private ensure(): Blob<Row> {
    if (this.loaded) return this.blob;
    this.loaded = true;
    this.adopt(this.deps.load<Blob<Row>>(this.spec.key));
    this.deps.restore?.<Blob<Row>>(this.spec.key, (disk) => {
      this.adopt(disk);
      this.emit();
    });
    return this.blob;
  }

  private persist(): void {
    this.deps.save(this.spec.key, this.blob);
    this.emit();
  }

  list(): Row[] {
    return [...this.ensure().rows];
  }

  get(key: string): Row | undefined {
    return this.ensure().rows.find((row) => this.spec.keyOf(row) === key);
  }

  /** Insert or replace by key. The kernel copy follows (now, or on the next `flush`). */
  put(row: Row): void {
    const blob = this.ensure();
    const key = this.spec.keyOf(row);
    const at = blob.rows.findIndex((entry) => this.spec.keyOf(entry) === key);
    if (at >= 0) blob.rows[at] = row;
    else blob.rows.push(row);
    blob.del = blob.del.filter((entry) => entry !== key);
    if (this.spec.table && !blob.up.includes(key)) blob.up.push(key);
    this.persist();
    void this.flush();
  }

  /** Remove rows by key from the saved state now; the kernel copy (and its backups) follow. Returns how many went. */
  drop(keys: string[]): number {
    const blob = this.ensure();
    if (!keys.length) return 0;
    const gone = new Set(keys);
    const before = blob.rows.length;
    blob.rows = blob.rows.filter((row) => !gone.has(this.spec.keyOf(row)));
    blob.up = blob.up.filter((entry) => !gone.has(entry));
    if (this.spec.table) {
      for (const key of keys) if (!blob.del.includes(key)) blob.del.push(key);
    }
    this.persist();
    void this.flush();
    return before - blob.rows.length;
  }

  pending(): number {
    const blob = this.ensure();
    return blob.up.length + blob.del.length;
  }

  /**
   * Replays the waiting writes in order. False while the kernel does not answer; the keys stay waiting. A change made
   * while a pass is running gets one more pass before the promise settles, so the caller never sees a stale result.
   */
  flush(): Promise<boolean> {
    if (!this.spec.table) return Promise.resolve(true);
    if (this.flushing) {
      this.again = true;
      return this.flushing;
    }
    this.flushing = (async () => {
      for (;;) {
        this.again = false;
        const ok = await this.flushOnce();
        if (!ok || !this.again) return ok;
      }
    })().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async flushOnce(): Promise<boolean> {
    const table = this.spec.table;
    if (!table) return true;
    const blob = this.ensure();
    while (blob.up.length) {
      const keys = blob.up.slice(0, BATCH);
      const rows = keys
        .map((key) => blob.rows.find((row) => this.spec.keyOf(row) === key))
        .filter((row): row is Row => row !== undefined)
        .map((row) => this.spec.encode(row));
      const done = rows.length
        ? await this.deps.call(`memstore.${table}.upsert`, { rows }).catch(() => null)
        : {};
      if (!done) return false;
      blob.up = blob.up.filter((key) => !keys.includes(key));
      this.deps.save(this.spec.key, blob);
    }
    while (blob.del.length) {
      const ids = blob.del.slice(0, BATCH);
      const done = await this.deps.call(`memstore.${table}.remove`, { ids }).catch(() => null);
      if (!done) return false;
      blob.del = blob.del.filter((key) => !ids.includes(key));
      this.deps.save(this.spec.key, blob);
    }
    this.emit();
    return true;
  }

  /** Adds the rows the kernel holds and the desktop does not (never one the owner removed). Returns how many. */
  async hydrate(): Promise<number> {
    const table = this.spec.table;
    if (!table) return 0;
    const blob = this.ensure();
    const page = (await this.deps
      .call(`memstore.${table}.list`, { limit: 2000 })
      .catch(() => null)) as { rows?: Array<Record<string, unknown>> } | null;
    if (!page || !Array.isArray(page.rows)) return 0;
    const have = new Set(blob.rows.map((row) => this.spec.keyOf(row)));
    let added = 0;
    for (const raw of page.rows) {
      const row = this.spec.decode(raw);
      if (!row) continue;
      const key = this.spec.keyOf(row);
      if (have.has(key) || blob.del.includes(key)) continue;
      blob.rows.push(row);
      have.add(key);
      added += 1;
    }
    if (added) this.persist();
    return added;
  }
}
