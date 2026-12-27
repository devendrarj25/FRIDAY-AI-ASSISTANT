/**
 * FRIDAY · vector index client
 *
 * A real client for the Python kernel's vector memory (`memory.*` methods over
 * the local bridge). Nothing here invents results: outside the desktop app, or
 * while the kernel is starting, the store reports `unavailable` and the UI says
 * so instead of showing placeholder documents.
 *
 * It also keeps FRIDAY's local six-tier memory in sync with the durable vector
 * index, so what she learns during a session survives and stays searchable —
 * only records that have not been pushed yet are sent (no duplicates).
 */

import { KernelBridge, isDesktop } from "../bridge";
import { readLocalState, writeState } from "../persist";
import { memory, validityState, type MemoryItem } from "../self/memory-engine";
import { expandQuery } from "./retrieval";

/** A recall asks the kernel for at most this long; a late answer means the lexical hits stand. */
const QUERY_TIMEOUT_MS = 4000;

export type VectorHit = {
  kind: string;
  title: string;
  snippet: string;
  score: number;
  /** Canonical memory/knowledge id when the kernel stored one. */
  id?: string;
};

/** Index score and embedding similarity, half and half, so one noisy signal cannot reorder the list alone. */
export function blendEmbeddingScores(hits: VectorHit[], similarity: number[]): VectorHit[] {
  if (similarity.length !== hits.length) return hits;
  const top = Math.max(...hits.map((hit) => hit.score), 1e-9);
  return hits
    .map((hit, index) => ({
      hit,
      blended: 0.5 * (hit.score / top) + 0.5 * Math.max(0, similarity[index] ?? 0),
    }))
    .sort((a, b) => b.blended - a.blended)
    .map(({ hit, blended }) => ({ ...hit, score: Number(blended.toFixed(4)) }));
}

/** auto: judge if one is assigned, else embeddings. The others force one way, for measuring them apart. */
export type RerankMode = "auto" | "none" | "embedding" | "judge";

export type VectorIndexState = {
  /** "chroma" | "numpy" | "none" | null while unknown. */
  backend: string | null;
  available: boolean;
  connected: boolean;
  /** Honest reason when the index cannot be reached. */
  reason: string | null;
  checkedAt: number | null;
  busy: boolean;
  query: string;
  results: VectorHit[];
  searchedAt: number | null;
  /** Local memory records already pushed into the durable index. */
  synced: number;
  lastSyncAt: number | null;
  autoSync: boolean;
  log: { id: string; at: number; line: string; level: "info" | "ok" | "warn" | "error" }[];
};

const SYNC_KEY = "friday.vector.sync.v1";
const STATUS_MS = 30_000;
const SYNC_MS = 5 * 60_000;
const SYNC_SOON_MS = 5_000;
const MAX_LOG = 40;

type SyncState = {
  ids: string[];
  /** updatedAt of each local memory at the moment it was pushed, so an edit is pushed again. */
  stamps?: Record<string, number>;
  lastSyncAt: number | null;
  autoSync: boolean;
};

let seq = 0;
const nextId = () => `vec-${Date.now().toString(36)}-${(seq += 1).toString(36)}`;

const empty = (): VectorIndexState => ({
  backend: null,
  available: false,
  connected: false,
  reason: null,
  checkedAt: null,
  busy: false,
  query: "",
  results: [],
  searchedAt: null,
  synced: 0,
  lastSyncAt: null,
  autoSync: true,
  log: [],
});

class VectorIndex {
  private state: VectorIndexState = empty();
  private snapshot: VectorIndexState = empty();
  private listeners = new Set<() => void>();
  private bridge: KernelBridge | null = null;
  private connecting: Promise<KernelBridge | null> | null = null;
  private pushed = new Set<string>();
  private stamps = new Map<string, number>();
  private timers: ReturnType<typeof setInterval>[] = [];
  private started = false;
  private unwatchMemory: (() => void) | null = null;

  subscribe = (fn: () => void) => {
    this.start();
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = (): VectorIndexState => this.snapshot;

  /** Idempotent: safe to call from every mounted panel. */
  start(): void {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    const saved = readLocalState<SyncState>(SYNC_KEY);
    if (saved) {
      (saved.ids ?? []).forEach((id) => this.pushed.add(id));
      Object.entries(saved.stamps ?? {}).forEach(([id, at]) => this.stamps.set(id, at));
      this.state.synced = this.pushed.size;
      this.state.lastSyncAt = saved.lastSyncAt ?? null;
      this.state.autoSync = saved.autoSync ?? true;
    }
    this.emit();
    void this.refresh();
    // A change in memory reaches the index within seconds, not at the next five-minute tick.
    let soon: ReturnType<typeof setTimeout> | null = null;
    const unwatch = memory.subscribe(() => {
      if (!this.state.autoSync || soon) return;
      soon = setTimeout(() => {
        soon = null;
        void this.syncLocalMemory();
      }, SYNC_SOON_MS);
    });
    this.timers.push(setInterval(() => void this.refresh(), STATUS_MS));
    this.unwatchMemory = unwatch;
    this.timers.push(
      setInterval(() => {
        if (this.state.autoSync) void this.syncLocalMemory();
      }, SYNC_MS),
    );
  }

  stop(): void {
    this.unwatchMemory?.();
    this.unwatchMemory = null;
    this.timers.forEach(clearInterval);
    this.timers = [];
    this.started = false;
  }

  private emit() {
    this.snapshot = { ...this.state, results: [...this.state.results], log: [...this.state.log] };
    this.listeners.forEach((fn) => fn());
  }

  private note(line: string, level: VectorIndexState["log"][number]["level"] = "info") {
    this.state.log = [{ id: nextId(), at: Date.now(), line, level }, ...this.state.log].slice(
      0,
      MAX_LOG,
    );
  }

  private persistSync() {
    writeState(SYNC_KEY, {
      ids: [...this.pushed].slice(-4000),
      stamps: Object.fromEntries([...this.stamps].slice(-4000)),
      lastSyncAt: this.state.lastSyncAt,
      autoSync: this.state.autoSync,
    } satisfies SyncState);
  }

  private async connect(): Promise<KernelBridge | null> {
    if (this.bridge) return this.bridge;
    if (!isDesktop()) {
      this.state.reason = "vector index runs in the FRIDAY desktop app";
      return null;
    }
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      try {
        const bridge = new KernelBridge();
        await bridge.connect();
        this.bridge = bridge;
        this.state.connected = true;
        this.state.reason = null;
        return bridge;
      } catch (error) {
        this.bridge = null;
        this.state.connected = false;
        this.state.reason = error instanceof Error ? error.message : "kernel bridge unavailable";
        return null;
      } finally {
        this.connecting = null;
      }
    })();
    return this.connecting;
  }

  private async call<T>(
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number } = {},
  ): Promise<T | null> {
    const bridge = await this.connect();
    if (!bridge) return null;
    try {
      return await bridge.call<T>(method, params, options);
    } catch (error) {
      // A slow answer is not a dead socket: keep the client and let the caller carry on without hits.
      if (options.timeoutMs && /timed out after/.test(String(error))) return null;
      // A dropped socket must not leave a dead client cached.
      this.bridge = null;
      this.state.connected = false;
      this.state.reason = error instanceof Error ? error.message : String(error);
      return null;
    }
  }

  /**
   * Drop one forgotten memory from the kernel's copy now. If the kernel cannot be reached the id keeps its stamp,
   * so the next sync (which removes every stamped id local memory no longer holds) retries it.
   */
  async remove(id: string): Promise<boolean> {
    const target = String(id || "").trim();
    if (!target) return false;
    const res = await this.call<{ ok: boolean; removed?: number }>("memory.remove", {
      ids: [target],
    });
    if (!res?.ok) return false;
    this.pushed.delete(target);
    this.stamps.delete(target);
    this.state.synced = this.pushed.size;
    this.persistSync();
    this.emit();
    return true;
  }

  /** Live backend status straight from the kernel. */
  async refresh(): Promise<void> {
    const status = await this.call<{
      backend: string;
      available: boolean;
      records?: number | null;
    }>("memory.status");
    this.state.checkedAt = Date.now();
    if (!status) {
      this.state.available = false;
      this.state.backend = null;
    } else {
      this.state.backend = status.backend;
      this.state.available = Boolean(status.available);
      this.state.reason = status.available ? null : "kernel reports no vector backend";
      // The index was emptied under us (a reinstall, a cleared data folder): what this client believes it
      // pushed is gone, so it pushes everything again instead of leaving recall blind.
      if (status.available && status.records === 0 && this.stamps.size > 0) {
        this.pushed = new Set([...this.pushed].filter((id) => !this.stamps.has(id)));
        this.stamps.clear();
        this.state.synced = this.pushed.size;
        this.note("the vector index was empty, so local memory is being pushed again", "warn");
        this.persistSync();
        void this.syncLocalMemory();
      }
    }
    this.emit();
  }

  async queryHits(
    query: string,
    k = 8,
    rerank: RerankMode = "auto",
    modelOverride?: string,
  ): Promise<VectorHit[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const variants = expandQuery(trimmed);
    const first = await this.call<{ results: VectorHit[] }>(
      "memory.search",
      { query: variants[0] ?? trimmed, k },
      { timeoutMs: QUERY_TIMEOUT_MS },
    );
    if (!first) return [];
    const hits = first.results ?? [];
    if (hits.length) return this.reorder(trimmed, hits, rerank, modelOverride);
    if (variants.length < 2) return hits;
    const second = await this.call<{ results: VectorHit[] }>(
      "memory.search",
      { query: variants[1]!, k },
      { timeoutMs: QUERY_TIMEOUT_MS },
    );
    return this.reorder(trimmed, second?.results ?? [], rerank, modelOverride);
  }

  /**
   * Re-order found candidates with the owner's local embedding model when he has one running. The kernel
   * answers `ok: false` when Ollama or the model is missing, and then the order from the index stands.
   */
  private async reorder(
    query: string,
    hits: VectorHit[],
    mode: RerankMode = "auto",
    modelOverride?: string,
  ): Promise<VectorHit[]> {
    if (hits.length < 2 || mode === "none") return hits;
    const model =
      mode === "judge"
        ? null
        : ((mode === "embedding" ? modelOverride : null) ?? this.embeddingModel());
    const judge = mode === "embedding" ? null : (modelOverride ?? this.rerankModel());
    if (mode === "judge" && !judge) return hits;
    const texts = hits.map((hit) => `${hit.title}\n${hit.snippet}`);
    const cross = judge ? this.crossEncoder(judge) : null;
    if (cross) {
      // The first search also loads the model; one that is late leaves the order, and the next search finds it ready.
      const scored = await Promise.race([
        cross(query, texts).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), QUERY_TIMEOUT_MS)),
      ]);
      if (scored?.ok && scored.scores) return blendEmbeddingScores(hits, scored.scores);
      // It is not there now: the embedding model orders the list, unless this one way was asked for alone.
      if (mode === "judge") return hits;
    }
    const ranked = await this.call<{ ok: boolean; scores?: number[] }>("memory.rerank", {
      query,
      texts,
      ...(judge && !cross ? { judge } : model ? { model } : {}),
    });
    return ranked?.ok && ranked.scores ? blendEmbeddingScores(hits, ranked.scores) : hits;
  }

  /** Every installed embedding model but the assigned one, by engine tag: what the retrieval check can compare. */
  otherEmbeddingModels: () => string[] = () => [];
  /** The model assigned to Embedding in Task routing, when it is known. */
  embeddingModelProvider: () => string | null = () => null;
  /** The chat model assigned to Rerank in Task routing, when one is. It then judges relevance in place of embeddings. */
  rerankModelProvider: () => string | null = () => null;
  /** The scorer of a real reranking model on this PC, or null for a chat model that judges. */
  crossEncoder: (
    model: string,
  ) =>
    | ((
        query: string,
        texts: string[],
      ) => Promise<{ ok: boolean; scores?: number[]; reason?: string } | null>)
    | null = () => null;
  private rerankModel(): string | null {
    try {
      return this.rerankModelProvider();
    } catch {
      return null;
    }
  }
  private embeddingModel(): string | null {
    try {
      return this.embeddingModelProvider();
    } catch {
      return null;
    }
  }

  async search(query: string, k = 12): Promise<void> {
    const trimmed = query.trim();
    this.state.query = trimmed;
    if (!trimmed) {
      this.state.results = [];
      this.emit();
      return;
    }
    this.state.busy = true;
    this.emit();
    const hits = await this.queryHits(trimmed, k);
    this.state.busy = false;
    this.state.results = hits;
    this.state.searchedAt = Date.now();
    if (!this.state.available && !hits.length) {
      this.note(`search unavailable: ${this.state.reason ?? "kernel offline"}`, "warn");
    }
    this.emit();
  }

  async add(text: string, kind: string, title: string, id?: string): Promise<boolean> {
    const res = await this.call<{ ok: boolean }>("memory.add", {
      text,
      kind,
      title,
      ...(id ? { id } : {}),
    });
    if (res?.ok) {
      if (id) this.pushed.add(id);
      this.note(`indexed "${title}"`, "ok");
    } else this.note(`could not index "${title}"`, "warn");
    this.emit();
    return Boolean(res?.ok);
  }

  async indexPath(path: string): Promise<{ files: number; chunks: number } | null> {
    this.state.busy = true;
    this.note(`indexing ${path}…`);
    this.emit();
    const res = await this.call<{ ok: boolean; files: number; chunks: number; reason?: string }>(
      "memory.index",
      { path },
    );
    this.state.busy = false;
    if (res?.ok) {
      this.note(`indexed ${res.files} files · ${res.chunks} chunks`, "ok");
      this.emit();
      void this.refresh();
      return { files: res.files, chunks: res.chunks };
    }
    this.note(`index failed: ${res?.reason ?? this.state.reason ?? "kernel offline"}`, "error");
    this.emit();
    return null;
  }

  async reindex(): Promise<boolean> {
    this.state.busy = true;
    this.emit();
    const res = await this.call<{ ok: boolean; backend: string; records?: number }>(
      "memory.reindex",
    );
    this.state.busy = false;
    if (res?.ok) this.note(`reindexed ${res.records ?? "all"} records (${res.backend})`, "ok");
    else this.note("reindex unavailable", "warn");
    this.emit();
    await this.refresh();
    return Boolean(res?.ok);
  }

  setAutoSync(on: boolean): void {
    this.state.autoSync = on;
    this.persistSync();
    this.emit();
    if (on) void this.syncLocalMemory();
  }

  /**
   * Keep the durable vector index equal to local memory: push what is new or edited since it was pushed, and
   * remove what local memory has forgotten, archived, replaced or let expire, so a forgotten fact is not recalled.
   */
  async syncLocalMemory(): Promise<number> {
    const now = Date.now();
    const all = memory.getSnapshot().items;
    const live = all.filter(
      (item: MemoryItem) =>
        item.tier !== "working" &&
        item.tier !== "archived" &&
        // A sealed (private) row has no words here, and its words never go to the kernel's copy.
        item.sensitivity !== "sensitive" &&
        !item.supersededAt &&
        validityState(item, now) === "current",
    );
    const liveIds = new Set(live.map((item) => item.id));
    const toPush = live.filter((item) => {
      if (!this.pushed.has(item.id)) return true;
      const stamp = this.stamps.get(item.id);
      return stamp !== undefined && item.updatedAt > stamp;
    });
    // Only ids this sync pushed are ever removed: a document indexed from a folder is not a memory.
    const toRemove = [...this.stamps.keys()].filter((id) => !liveIds.has(id));
    if (!toPush.length && !toRemove.length) {
      this.state.lastSyncAt = now;
      this.persistSync();
      this.emit();
      return 0;
    }
    const bridge = await this.connect();
    if (!bridge) {
      this.note(`sync skipped: ${this.state.reason ?? "kernel offline"}`, "warn");
      this.emit();
      return 0;
    }
    let removed = 0;
    if (toRemove.length) {
      const res = await this.call<{ ok: boolean; removed?: number }>("memory.remove", {
        ids: toRemove.slice(0, 200),
      });
      if (res?.ok) {
        for (const id of toRemove.slice(0, 200)) {
          this.pushed.delete(id);
          this.stamps.delete(id);
        }
        removed = res.removed ?? 0;
      }
    }
    let pushed = 0;
    for (const item of toPush.slice(0, 50)) {
      const ok = await this.call<{ ok: boolean }>("memory.add", {
        text: `${item.title}\n\n${item.text}`,
        kind: item.tier,
        title: item.title,
        id: item.id,
      });
      if (!ok?.ok) break;
      this.pushed.add(item.id);
      this.stamps.set(item.id, item.updatedAt);
      pushed += 1;
    }
    this.state.synced = this.pushed.size;
    this.state.lastSyncAt = Date.now();
    this.persistSync();
    // More than one batch was waiting: carry on soon instead of after the next five-minute tick.
    if (toPush.length > 50 && pushed === 50) setTimeout(() => void this.syncLocalMemory(), 1_000);
    if (pushed) this.note(`synced ${pushed} memories into the vector index`, "ok");
    if (removed)
      this.note(`removed ${removed} forgotten or replaced memories from the index`, "ok");
    this.emit();
    return pushed;
  }
}

export const vectorIndex = new VectorIndex();

/**
 * Start the index's sync loop once, with no panel mounted: the five-second push, the five-minute sync, the refill
 * of an emptied index and the removal of forgotten ids all live in that loop. Idempotent; a no-op outside the
 * desktop app.
 */
export function ensureVectorIndexStarted(): void {
  if (isDesktop()) vectorIndex.start();
}
