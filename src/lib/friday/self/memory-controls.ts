/**
 * FRIDAY · memory controls (logic only; the panel is src/components/friday/MemoryControls.tsx)
 *
 * The owner's verbs over memory, each one separate and each one honest about what it touched:
 *
 *   pause      stop writing new chat memory (the existing `rememberChats` preference). No row is changed.
 *   off record `memIncognito`: no row, episode, vector or mirror line is written while it is on (the engine's
 *              `remember` refuses, so the extractor, the consolidator and a library import all stop there).
 *   reset      wipe all memory. A snapshot is taken first and a second confirmation is needed.
 *   forget     remove one row or one source from every store, then read each store back and report the hits.
 *   by source  count and delete by where a row came from (chat, voice, teach, library, task, dreaming, mcp).
 *
 * The Markdown mirror (kernel/memory_mirror.py) is driven from here too: sync, hand-edit proposals, the imports
 * review queue and the Markdown export. The database stays the truth; nothing from the mirror is applied unasked.
 */

import { userProfile } from "../brain/user-profile";
import { brainKnowledge } from "../brain/knowledge-base";
import { admitMemory, purgeMemory, type PurgeReport } from "../brain/memory-fabric";
import { kernelCall } from "../desktop";
import { preferences } from "../preferences";
import { readLocalState, scrubState, writeState } from "../persist";
import { shouldMirrorMemory, shouldRememberChats, shouldStayOffRecord } from "../settings-runtime";
import {
  contentFingerprint,
  MEMORY_STATE_KEYS,
  MEMORY_STORE_MODE_KEY,
  memory,
  type MemoryItem,
  type RecallPacket,
} from "./memory-engine";

export const RESET_SNAPSHOT_KEY = "friday.memory.reset-snapshot.v1";
export const RESET_CONFIRM_MS = 120_000;
const KNOWLEDGE_KEY = "friday.brain.knowledge.v1";
const FABRIC_KEY = "friday.memory-fabric.v1";
const MIRROR_DEBOUNCE_MS = 4000;

type Call = <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T | null>;

/* ------------------------------------------------------------------ pause and off the record */

export const memoryPaused = (): boolean => !shouldRememberChats();

/** Pause is a switch on writing, nothing else: every stored row stays exactly as it is. */
export function pauseMemory(paused: boolean): void {
  preferences.setToggle("rememberChats", !paused);
}

export const offRecord = (): boolean => shouldStayOffRecord();

export function setOffRecord(on: boolean): void {
  preferences.setToggle("memIncognito", on);
}

/* ------------------------------------------------------------------ by source */

export type SourceGroup = { key: string; label: string; count: number; ids: string[] };

/** Where a row came from, in the owner's words: chat, voice, teach, library:<document>, task, dreaming, mcp. */
export function sourceKeyOf(item: Pick<MemoryItem, "source" | "provenance">): string {
  const source = String(item.source ?? "")
    .trim()
    .toLowerCase();
  const head = source.split(/[/:\s_-]/, 1)[0] ?? "";
  if (head === "library") {
    const doc = source.split(/[:/]/)[1];
    return doc ? `library:${doc}` : "library";
  }
  if (head === "mcp") return "mcp";
  if (head === "voice" || head === "speech") return "voice";
  if (head === "teach") return "teach";
  if (head === "task") return "task";
  if (head === "dreaming" || head === "dream") return "dreaming";
  if (head === "chat" || head === "user" || head === "owner" || head === "conversation") {
    return "chat";
  }
  return "other";
}

const SOURCE_LABELS: Record<string, string> = {
  chat: "Chat",
  voice: "Voice",
  teach: "Taught",
  task: "Tasks",
  dreaming: "Dreaming",
  mcp: "Connected apps (MCP)",
  other: "Other",
  library: "Library",
};

export function sourceGroups(items: readonly MemoryItem[]): SourceGroup[] {
  const groups = new Map<string, SourceGroup>();
  for (const item of items) {
    const key = sourceKeyOf(item);
    const label = key.startsWith("library:")
      ? `Library document ${key.slice("library:".length)}`
      : (SOURCE_LABELS[key] ?? key);
    const group = groups.get(key) ?? { key, label, count: 0, ids: [] };
    group.count += 1;
    group.ids.push(item.id);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

/** Removes only the rows of one source through the purge funnel, and says how many went from each store. */
export function deleteBySource(source: string): PurgeReport {
  const ids = memory
    .getSnapshot()
    .items.filter((item) => sourceKeyOf(item) === source)
    .map((item) => item.id);
  return purgeMemory(ids);
}

/* ------------------------------------------------------------------ reset (separate from pause) */

export type ResetOffer = { token: string; rows: number; snapshotAt: number; expiresAt: number };

let resetOffer: ResetOffer | null = null;

/**
 * Step one: the snapshot. Every row is written to its own snapshot key (and the engine's rolling backup is taken)
 * before anything is removed, and a token that expires is handed back. Nothing is deleted here.
 */
export function requestReset(now = Date.now()): ResetOffer {
  const items = memory.getSnapshot().items;
  memory.backup();
  writeState(RESET_SNAPSHOT_KEY, { at: now, items });
  resetOffer = {
    token: `reset-${now.toString(36)}-${items.length}`,
    rows: items.length,
    snapshotAt: now,
    expiresAt: now + RESET_CONFIRM_MS,
  };
  return resetOffer;
}

/** Step two: only the token of the live offer wipes memory. Pinned rows go too: reset means start again. */
export function confirmReset(
  token: string,
  now = Date.now(),
): { ok: boolean; reason?: string; report?: PurgeReport } {
  if (!resetOffer || resetOffer.token !== token) return { ok: false, reason: "no reset requested" };
  if (now > resetOffer.expiresAt) {
    resetOffer = null;
    return { ok: false, reason: "the confirmation expired; ask again" };
  }
  resetOffer = null;
  const report = purgeMemory(memory.getSnapshot().items.map((item) => item.id));
  return { ok: true, report };
}

export function cancelReset(): void {
  resetOffer = null;
}

/**
 * Puts the rows of the last reset snapshot back (the way out of a reset that was a mistake). The owner asks for it, so
 * the sentences reset forgot are taught again on purpose (`reteach`); a private row whose words live only in the vault
 * stays gone, and restored rows get new ids.
 */
export function restoreReset(): number {
  const saved = readLocalState<{ at: number; items: MemoryItem[] }>(RESET_SNAPSHOT_KEY);
  let restored = 0;
  for (const item of saved?.items ?? []) {
    if (!item.text || item.sensitivity === "sensitive") continue;
    const row = memory.remember({
      tier: item.tier,
      ...(item.kind ? { kind: item.kind } : {}),
      title: item.title,
      text: item.text,
      tags: item.tags,
      source: item.source,
      confidence: item.confidence,
      ...(item.verified ? { verified: true } : {}),
      ...(item.taint ? { taint: true } : {}),
      reteach: true,
    });
    if (row.id !== "withheld") {
      if (item.pinned) memory.pin(row.id);
      restored += 1;
    }
  }
  return restored;
}

/* ------------------------------------------------------------------ what did you use */

export type MemoryUse = {
  ids: string[];
  used: { id: string; title: string; source: string; tier: string }[];
  withheld: { id: string; reason: string }[];
  at: number;
  text: string;
};

/** The rows the latest answer actually drew on, with their real ids, from the recall packet. */
export function whatDidYouUse(): MemoryUse {
  const last = memory.lastRetrieval();
  const packet: RecallPacket | undefined = last.packet;
  const used = packet
    ? packet.used.map((row) => ({
        id: row.id,
        title: row.title,
        source: row.source,
        tier: row.tier,
      }))
    : last.ids.map((id) => {
        const item = memory.getSnapshot().items.find((row) => row.id === id);
        return { id, title: item?.title ?? id, source: item?.source ?? "", tier: item?.tier ?? "" };
      });
  const withheld = packet?.withheld ?? [];
  const text = used.length
    ? `I used ${used.length} memory item(s) for the last answer: ${used
        .map((row) => `${row.title} [${row.id}]`)
        .join("; ")}.` +
      (withheld.length ? ` I held back ${withheld.length} that did not pass the checks.` : "")
    : "I did not draw on any stored memory for the last answer.";
  return { ids: used.map((row) => row.id), used, withheld, at: last.at, text };
}

/* ------------------------------------------------------------------ forget everywhere, with proof */

export type StoreHit = {
  store: string;
  /** Copies still found. `null`: the store is not in use or could not be asked, so it holds nothing to check. */
  hits: number | null;
  note?: string;
};

export type ForgetReport = {
  ids: string[];
  stores: StoreHit[];
  /** True when every store that could be asked reads zero. */
  ok: boolean;
  purge: Omit<PurgeReport, "settled">;
};

export type ForgetTarget = { id: string } | { ids: string[] } | { source: string };

export type ForgetDeps = {
  call: Call;
  /** Scrubs the saved copies (state file, `.bak`, `.corrupt-*`, snapshots) again; the count is what it still found. */
  scrub: (ids: string[], texts: string[]) => Promise<{ dropped: number; files: number }>;
  /** Copies left in the SQLite store (table, index, rolling backups), or null when it is not in use. */
  sqlite: (ids: string[], fingerprints: string[]) => Promise<number | null>;
  /** Copies left in the vector index, or null when the kernel is away. */
  vector: (ids: string[], texts: string[]) => Promise<number | null>;
};

function defaultDeps(): ForgetDeps {
  return {
    call: kernelCall,
    scrub: async (ids, texts) => {
      const all = await Promise.all(
        [...MEMORY_STATE_KEYS, KNOWLEDGE_KEY].map((key) => scrubState(key, { ids, texts })),
      );
      return {
        dropped: all.reduce((sum, row) => sum + row.dropped, 0),
        files: all.reduce((sum, row) => sum + row.files, 0),
      };
    },
    sqlite: async (ids, fingerprints) => {
      const mode = readLocalState<{ mode?: string }>(MEMORY_STORE_MODE_KEY)?.mode;
      if (mode !== "dual" && mode !== "sqlite") return null;
      const res = await kernelCall<{
        memory_items?: number;
        fts_orphans?: number;
        backups?: Record<string, number>;
      }>("memstore.verify_absent", { ids, fingerprints });
      if (!res) return null;
      const backups = Object.values(res.backups ?? {}).reduce((sum, n) => sum + Math.max(0, n), 0);
      return (res.memory_items ?? 0) + (res.fts_orphans ?? 0) + backups;
    },
    vector: async (ids, texts) => {
      let found = 0;
      let asked = false;
      for (const text of texts.slice(0, 20)) {
        const res = await kernelCall<{ results?: { id?: string }[] }>("memory.search", {
          query: text.slice(0, 200),
          k: 8,
        });
        if (!res) continue;
        asked = true;
        found += (res.results ?? []).filter((row) => row.id && ids.includes(String(row.id))).length;
      }
      return asked || !texts.length ? found : null;
    },
  };
}

const escaped = (text: string): string => JSON.stringify(text).slice(1, -1);

function stateHits(
  keys: readonly string[],
  ids: string[],
  texts: string[],
  withIds: boolean,
): number {
  let hits = 0;
  for (const key of keys) {
    const raw = readLocalState<unknown>(key);
    if (raw == null) continue;
    const body = JSON.stringify(raw);
    if (withIds) hits += ids.filter((id) => body.includes(`"${id}"`)).length;
    hits += texts.filter((text) => body.includes(escaped(text))).length;
  }
  return hits;
}

/**
 * Forgets one row, a list of rows or a whole source from every store, then reads every store back.
 * The tombstone (a one-way fingerprint, never the sentence) stays so the same sentence is not inferred again.
 */
export async function forgetVerified(
  target: ForgetTarget,
  deps: Partial<ForgetDeps> = {},
): Promise<ForgetReport> {
  const d = { ...defaultDeps(), ...deps };
  const items = memory.getSnapshot().items;
  const ids = [
    ...new Set(
      "id" in target
        ? [target.id]
        : "ids" in target
          ? target.ids
          : items.filter((item) => sourceKeyOf(item) === target.source).map((item) => item.id),
    ),
  ].filter(Boolean);
  const rows = items.filter((item) => ids.includes(item.id));
  const texts = rows.map((row) => row.text).filter((text) => contentFingerprint(text));
  const fingerprints = rows
    .map((row) => row.fingerprint ?? contentFingerprint(row.text))
    .filter(Boolean);

  const purge = purgeMemory(ids);
  await purge.settled;
  // The mirror: drop proposed edits that carry the words, rebuild the files from what is left, then read them back.
  // A rebuild writes files, so it follows the same switches as every other mirror write: off the record or the
  // mirror switched off means nothing is written (the read-back below still reports what the files hold).
  await d.call("memmirror.forget", { ids, texts });
  if (!offRecord() && shouldMirrorMemory()) await syncMirror({ call: d.call });
  const mirror = await d.call<{ hits?: number }>("memmirror.verify_absent", { ids, texts });
  const scrub = await d.scrub(ids, texts);
  const sqlite = await d.sqlite(ids, fingerprints);
  const vector = await d.vector(ids, texts);

  const engine = memory
    .getSnapshot()
    .items.filter(
      (item) =>
        ids.includes(item.id) ||
        texts.some(
          (text) => item.text && contentFingerprint(item.text) === contentFingerprint(text),
        ),
    );
  const profileLines = userProfile
    .getSnapshot()
    .notes.split(/\n+/)
    .filter((line) => texts.some((text) => contentFingerprint(line) === contentFingerprint(text)));
  const knowledge = brainKnowledge
    .getSnapshot()
    .entries.filter(
      (entry) =>
        (entry.derivedFromMemoryId !== undefined && ids.includes(entry.derivedFromMemoryId)) ||
        ids.some((id) => entry.source === `memory:${id}` || entry.source === `memory/${id}`) ||
        texts.some((text) => contentFingerprint(entry.body) === contentFingerprint(text)),
    );
  const fromMcp = engine.filter((item) => sourceKeyOf(item) === "mcp").length;

  const stores: StoreHit[] = [
    { store: "memory rows", hits: engine.length },
    { store: "saved state", hits: stateHits(MEMORY_STATE_KEYS, ids, texts, true) },
    {
      store: "saved files and snapshots",
      hits: scrub.dropped,
      note: `${scrub.files} file(s) checked`,
    },
    { store: "belief fabric", hits: stateHits([FABRIC_KEY], ids, texts, false) },
    {
      store: "knowledge entries",
      hits: knowledge.length + stateHits([KNOWLEDGE_KEY], ids, texts, false),
    },
    { store: "profile notes", hits: profileLines.length },
    {
      store: "SQLite and search index",
      hits: sqlite,
      ...(sqlite === null ? { note: "not in use" } : {}),
    },
    {
      store: "vector index",
      hits: vector,
      ...(vector === null ? { note: "kernel not reached" } : {}),
    },
    {
      store: "Markdown mirror",
      hits: mirror?.hits ?? null,
      ...(mirror ? {} : { note: "kernel not reached" }),
    },
    { store: "connected apps", hits: fromMcp },
  ];
  const { settled, ...rest } = purge;
  void settled;
  return { ids, stores, ok: stores.every((row) => !row.hits), purge: rest };
}

/* ------------------------------------------------------------------ mirror files, edits, imports */

export type MirrorStatus = {
  ok?: boolean;
  files?: Record<string, { chars: number; edited: boolean } | null>;
  daily?: string[];
  pendingEdits?: number;
  pendingImports?: number;
  rebuiltAt?: number | null;
};
export type MirrorEdit = {
  id: string;
  file: string;
  kind: "edit" | "remove" | "add";
  rowId: string;
  text: string;
  before: string;
};
export type MirrorImport = {
  id: string;
  name: string;
  chars: number;
  preview: string;
  taint: boolean;
  status: "pending" | "approved" | "rejected";
  /** Hex sha256 of the bytes the owner reviewed; the kernel refuses an approval when the file no longer matches. */
  sha256?: string;
};

const profileLines = (): string[] =>
  userProfile
    .getSnapshot()
    .notes.split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

/** Writes OWNER.md, MEMORY.md and the daily notes from the rows now in memory. Sensitive rows are stubs there. */
export async function syncMirror(deps: { call?: Call } = {}): Promise<MirrorStatus | null> {
  const call = deps.call ?? kernelCall;
  return call<MirrorStatus>("memmirror.rebuild", {
    rows: memory.getSnapshot().items,
    profileNotes: profileLines(),
  });
}

let mirrorTimer: ReturnType<typeof setTimeout> | null = null;

/** Debounced sync after a change; a no-op outside the desktop app and while memory is off the record. */
export function scheduleMirrorSync(): void {
  if (mirrorTimer || offRecord() || !shouldMirrorMemory()) return;
  mirrorTimer = setTimeout(() => {
    mirrorTimer = null;
    void syncMirror();
  }, MIRROR_DEBOUNCE_MS);
}

export const mirrorStatus = (call: Call = kernelCall): Promise<MirrorStatus | null> =>
  call<MirrorStatus>("memmirror.status");

/** The Markdown export. Sensitive rows are a stub line unless the owner asks for the vault. */
export async function exportMarkdown(
  options: { includeSensitive?: boolean; call?: Call } = {},
): Promise<string | null> {
  const call = options.call ?? kernelCall;
  const res = await call<{ markdown?: string }>("memmirror.export", {
    rows: memory.getSnapshot().items,
    profileNotes: profileLines(),
    includeSensitive: options.includeSensitive === true,
  });
  return res?.markdown ?? null;
}

export async function mirrorEdits(call: Call = kernelCall): Promise<MirrorEdit[] | null> {
  const res = await call<{ edits?: MirrorEdit[] }>("memmirror.edits");
  return res ? (res.edits ?? []) : null;
}

/**
 * Approve applies one proposed hand edit to the database through the engine; reject drops it. Nothing is applied
 * without the owner's decision.
 */
export async function decideEdit(
  edit: MirrorEdit,
  approve: boolean,
  call: Call = kernelCall,
): Promise<boolean> {
  const res = await call<{ ok?: boolean; edit?: MirrorEdit | null }>("memmirror.decide_edit", {
    id: edit.id,
    approve,
  });
  if (!res?.ok) return false;
  if (!approve || !res.edit) return true;
  if (edit.kind === "remove") {
    await forgetVerified({ id: edit.rowId }, { call });
    return true;
  }
  if (edit.kind === "edit") {
    const old = memory.getSnapshot().items.find((item) => item.id === edit.rowId);
    if (!old) return true;
    const next = memory.remember({
      tier: old.tier,
      ...(old.kind ? { kind: old.kind } : {}),
      title: old.title,
      text: edit.text,
      tags: old.tags,
      source: "owner",
      reteach: true,
    });
    if (next.id !== "withheld") memory.supersede(old.id, next.id, "edited in the Markdown mirror");
    return true;
  }
  memory.remember({
    tier: "semantic",
    title: edit.text.slice(0, 60),
    text: edit.text,
    tags: ["mirror-edit"],
    source: "owner",
    reteach: true,
  });
  return true;
}

export async function importReview(
  options: { scan?: boolean; call?: Call } = {},
): Promise<MirrorImport[] | null> {
  const call = options.call ?? kernelCall;
  const res = await call<{ imports?: MirrorImport[] }>("memmirror.imports", {
    scan: options.scan === true,
  });
  return res ? (res.imports ?? []) : null;
}

/** The most lines one approval stores, and the longest line kept: the same caps the kernel applies to a dropped file. */
export const IMPORT_MAX_LINES = 400;
export const IMPORT_LINE_CHARS = 400;

/**
 * Approve stores each line of the dropped file through the write funnel (the privacy classes and the vault, the
 * credential refusal, the taint rule), one decision at a time. The words came from outside the owner, so a row is
 * tainted: an episode, never a pinned fact. The approval is bound to the digest of the file the owner reviewed; the
 * kernel refuses it when the bytes changed since. Reject only marks the file. The text was data until this call and is
 * never read as an instruction.
 */
export async function decideImport(
  entry: MirrorImport,
  approve: boolean,
  call: Call = kernelCall,
): Promise<number> {
  const res = await call<{ ok?: boolean; lines?: string[] }>("memmirror.decide_import", {
    id: entry.id,
    approve,
    ...(approve && entry.sha256 ? { digest: entry.sha256 } : {}),
  });
  if (!res?.ok || !approve) return 0;
  let stored = 0;
  for (const raw of (res.lines ?? []).slice(0, IMPORT_MAX_LINES)) {
    const line = String(raw).trim().slice(0, IMPORT_LINE_CHARS);
    if (!line) continue;
    const result = admitMemory({
      tier: "semantic",
      title: line.slice(0, 60),
      text: line,
      tags: ["import", "owner-approved"],
      source: `import:${entry.name}`,
      taint: true,
    });
    if (result.stored) stored += 1;
  }
  return stored;
}
