/**
 * FRIDAY · live Install Manager session (renderer)
 *
 * One shared snapshot of the Install Manager page so Core Brain, Auto Mode,
 * and Chat see the same catalog, queue and probe the owner is looking at.
 * The store stays `installer-engine.ts` / `electron/toolchain.cjs` — this
 * module never opens a second installer.
 */

import {
  installer,
  isJobActive,
  provideInstallerEstate,
  type HistoryEntry,
  type InstallerState,
  type Job,
  type LogLine,
} from "./installer-engine";
import type { CatalogEntry, CatalogStatus } from "./catalog";
import type {
  InstallerCatalogChange,
  InventoryIndex,
  InventoryReadResult,
  InventoryRow,
} from "./desktop";

export type InstallerFilter = "all" | "installed" | "updates" | "missing" | "required";

export type InstallerSession = {
  desktop: boolean;
  follow: boolean;
  tab: InstallerFilter;
  category: string;
  query: string;
  selectedPkg: string | null;
  scanning: boolean;
  verifying: boolean;
  lastScanAt: number | null;
  entries: CatalogEntry[];
  jobs: Job[];
  log: LogLine[];
  history: HistoryEntry[];
  installed: number;
  updates: number;
  missing: number;
  requiredMissing: number;
};

const empty = (): InstallerSession => ({
  desktop: false,
  follow: true,
  tab: "all",
  category: "all",
  query: "",
  selectedPkg: null,
  scanning: false,
  verifying: false,
  lastScanAt: null,
  entries: [],
  jobs: [],
  log: [],
  history: [],
  installed: 0,
  updates: 0,
  missing: 0,
  requiredMissing: 0,
});

let session: InstallerSession = empty();
let asker: ((prompt: string) => void) | null = null;

function countsFrom(snap: InstallerState, entries: CatalogEntry[]) {
  let installed = 0;
  let updates = 0;
  let missing = 0;
  let requiredMissing = 0;
  for (const entry of entries) {
    const status: CatalogStatus = installer.statusOf(entry);
    if (status === "Up to date" || status === "Update available") installed += 1;
    if (status === "Update available") updates += 1;
    if (status === "Not installed") missing += 1;
    if (entry.requirement === "required" && !snap.installed[entry.pkg]) requiredMissing += 1;
  }
  return { installed, updates, missing, requiredMissing };
}

export function readLiveInstaller(): InstallerSession {
  const snap = installer.getSnapshot();
  const entries = installer.entries();
  const live = countsFrom(snap, entries);
  return {
    ...session,
    desktop: snap.bridge === "desktop" || session.desktop,
    scanning: snap.scanning,
    verifying: snap.verifying,
    lastScanAt: snap.lastScanAt ?? session.lastScanAt,
    entries: entries.length ? entries : session.entries,
    jobs: snap.jobs.length ? snap.jobs : session.jobs,
    log: snap.log.length ? snap.log : session.log,
    history: snap.history.length ? snap.history : session.history,
    ...live,
  };
}

export function installerSnapshot(): InstallerSession {
  return readLiveInstaller();
}

export function publishInstallerSession(patch: Partial<InstallerSession>): InstallerSession {
  session = {
    ...session,
    ...patch,
    entries: patch.entries ? patch.entries.slice(0, 200) : session.entries,
    jobs: patch.jobs ? patch.jobs.slice(0, 80) : session.jobs,
    log: patch.log ? patch.log.slice(0, 240) : session.log,
    history: patch.history ? patch.history.slice(0, 80) : session.history,
  };
  return session;
}

export function registerInstallerAsk(fn: ((prompt: string) => void) | null): void {
  asker = fn;
}

export function requestInstallerAsk(prompt: string): boolean {
  const text = String(prompt || "").trim();
  if (!text || !asker) return false;
  asker(text);
  return true;
}

export function formatInstallerExtra(maxChars = 4000): string {
  const snap = readLiveInstaller();
  const active = snap.jobs.filter((job) => isJobActive(job.phase));
  const missing = snap.entries
    .filter((entry) => entry.requirement === "required" && !installer.installedVersion(entry.pkg))
    .slice(0, 10)
    .map((entry) => entry.pkg)
    .join(", ");
  const selected = snap.selectedPkg
    ? snap.entries.find((entry) => entry.pkg === snap.selectedPkg)
    : undefined;
  const probe = snap.selectedPkg ? installer.probeOf(snap.selectedPkg) : undefined;
  const queue = active
    .slice(0, 8)
    .map(
      (job) => `${job.pkg} ${job.action} ${job.phase} ${Math.round(job.progress)}% — ${job.detail}`,
    )
    .join("\n")
    .slice(-800);
  const services = installer
    .getSnapshot()
    .services.filter((row) => row.installed || row.running)
    .map(
      (row) =>
        `${row.id} ${row.running ? "running" : "stopped"}${row.ownedByFriday ? " (FRIDAY started it)" : ""}`,
    )
    .join(", ");
  const log = snap.log
    .slice(0, 16)
    .map((line) => `${line.at} [${line.level}] ${line.line}`)
    .join("\n")
    .slice(-1200);
  const rows = snap.entries
    .slice(0, 20)
    .map((entry) => {
      const status = installer.statusOf(entry);
      const path = installer.probeOf(entry.pkg)?.path || "—";
      return `${entry.pkg} [${status}] ${installer.installedVersion(entry.pkg) ?? "missing"} → ${installer.latestOf(entry)} · ${entry.source} · ${path}`;
    })
    .join("\n")
    .slice(-maxChars);
  return [
    "INSTALL SESSION (live FRIDAY Install Manager — not invented)",
    `desktop: ${snap.desktop ? "yes" : "no (preview)"}`,
    `scanning: ${snap.scanning ? "yes" : "idle"}`,
    `tab: ${snap.tab}`,
    snap.category !== "all" ? `category: ${snap.category}` : "category: all",
    snap.query ? `query: ${snap.query}` : "query: (none)",
    `follow: ${snap.follow ? "on" : "paused"}`,
    `catalog: ${snap.entries.length}`,
    `installed: ${snap.installed}`,
    `updates: ${snap.updates}`,
    `missing: ${snap.missing}`,
    `required missing: ${snap.requiredMissing}${missing ? ` (${missing})` : ""}`,
    `selected: ${snap.selectedPkg || "none"}`,
    selected ? `selected source: ${selected.source} ${selected.url}` : "selected source: none",
    probe?.path ? `selected path: ${probe.path}` : "selected path: (none probed)",
    `services: ${services || "(none read yet)"}`,
    "active jobs:",
    queue || "(idle)",
    "recent catalog:",
    rows || "(empty)",
    "recent installer log:",
    log || "(empty)",
    formatEstateExtra(snap.query || snap.selectedPkg || "", 1600),
  ]
    .filter((part) => part !== "")
    .join("\n");
}

/* ------------------------------------------------------------------ the root index
 * One live read of everything installed in the FRIDAY folder and on the PC: <root>/inventory.json (schema 2, built by
 * electron/install-inventory.cjs, IPC inventory:read), with setup's record of each item. Cached here by its scannedAt and
 * read again in the background at most every 30 s, so a chat turn never waits on the disk. No second index.
 */

type InventoryReader = (force?: boolean) => Promise<InventoryReadResult>;

let estate: { index: InventoryIndex | null; notice: string; at: number } = {
  index: null,
  notice: "",
  at: 0,
};
let estateRead: Promise<InventoryIndex | null> | null = null;
let estateReadForced = false;
let estateReaderOverride: InventoryReader | null = null;
const ESTATE_TTL_MS = 30_000;

function estateReader(): InventoryReader | null {
  if (estateReaderOverride) return estateReaderOverride;
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { friday?: { inventoryRead?: InventoryReader } }).friday;
  return typeof bridge?.inventoryRead === "function" ? bridge.inventoryRead : null;
}

/** Tests only: the reader that stands in for the desktop bridge (null restores it). */
export function setInventoryReaderForTest(reader: InventoryReader | null): void {
  estateReaderOverride = reader;
  estate = { index: null, notice: "", at: 0 };
  estateRead = null;
}

/** Read the root index again (one read at a time). Resolves to the index, or the last one when the read fails. */
export function refreshInventoryRows(force = false): Promise<InventoryIndex | null> {
  const read = estateReader();
  if (!read) return Promise.resolve(estate.index);
  if (estateRead) {
    // A forced read asked while a plain one runs (that one may answer from main's memo): it follows it, never folds in.
    if (force && !estateReadForced) return estateRead.then(() => refreshInventoryRows(true));
    return estateRead;
  }
  const before = estateKey(estate.index);
  estateReadForced = force;
  estateRead = read(force)
    .then((result) => {
      if (result?.inventory)
        estate = { index: result.inventory, notice: result.notice || "", at: Date.now() };
      else
        estate = {
          ...estate,
          notice: result?.notice || result?.error || estate.notice,
          at: Date.now(),
        };
      if (estateKey(estate.index) !== before) notifyEstate();
      return estate.index;
    })
    .catch(() => estate.index)
    .finally(() => {
      estateRead = null;
    });
  return estateRead;
}

/** The rows of the last index read; starts a background read when it is older than 30 s. */
export function readInventoryRows(): InventoryRow[] {
  watchCatalogChanges();
  if (Date.now() - estate.at > ESTATE_TTL_MS) void refreshInventoryRows();
  return estate.index?.items ?? [];
}

/* ------------------------------------------------------------------ the index follows main's word
 * Main says `installer:catalog-changed` after a forced scan, the boot adopt of setup's record, an update, and a change
 * of the PC's environment (reason "environment": PATH, CUDA_PATH, a winget install). Each one reads the index again at
 * once (forced: main's 30 s memo would hand back the copy from before the change), so chat, voice and the pages see
 * what is on disk now. One listener for the whole app, started by the first reader; no timer.
 */

type CatalogSubscribe = (cb: (change: InstallerCatalogChange) => void) => () => void;

const estateListeners = new Set<() => void>();
let catalogWatch: (() => void) | null = null;
let catalogSubscribeOverride: CatalogSubscribe | null = null;

/** What makes two reads of the index differ for a listener: when it was scanned and each row's state. */
function estateKey(index: InventoryIndex | null): string {
  if (!index) return "";
  return `${index.scannedAt ?? ""}|${index.items.map((row) => `${row.id}:${row.status}:${String(row.installed)}`).join(",")}`;
}

function notifyEstate(): void {
  for (const listener of [...estateListeners]) {
    try {
      listener();
    } catch {
      /* a listener's fault stays its own */
    }
  }
}

function catalogSubscribe(): CatalogSubscribe | null {
  if (catalogSubscribeOverride) return catalogSubscribeOverride;
  if (typeof window === "undefined") return null;
  const bridge = (
    window as unknown as { friday?: { onInstallerCatalogChanged?: CatalogSubscribe } }
  ).friday;
  return typeof bridge?.onInstallerCatalogChanged === "function"
    ? bridge.onInstallerCatalogChanged
    : null;
}

/** Start the one catalogue watch (idempotent). Every reason, "environment" included, forces one read of the index. */
export function watchCatalogChanges(): void {
  if (catalogWatch) return;
  const subscribe = catalogSubscribe();
  if (!subscribe) return;
  try {
    catalogWatch = subscribe(() => {
      void refreshInventoryRows(true);
    });
  } catch {
    catalogWatch = null;
  }
}

/** Tests only: the catalogue-changed source that stands in for the desktop bridge (null restores it and stops the watch). */
export function setCatalogSubscribeForTest(subscribe: CatalogSubscribe | null): void {
  catalogWatch?.();
  catalogWatch = null;
  catalogSubscribeOverride = subscribe;
  estateListeners.clear();
}

/**
 * Called when a read of the index changed what it says (a row appeared, went Ready or went missing). Starts the
 * catalogue watch and a first read when none was made yet. Returns the unsubscribe.
 */
export function onEstateChanged(listener: () => void): () => void {
  estateListeners.add(listener);
  watchCatalogChanges();
  if (!estate.index) void refreshInventoryRows();
  return () => {
    estateListeners.delete(listener);
  };
}

const SPEECH_SIZE_ORDER = ["tiny", "base", "small", "medium", "large-v3-turbo", "large-v3"];

/**
 * The speech sizes whose weights are whole on disk (the root index's `stt-<size>` rows under cache/stt, Ready), the
 * largest first. Voice uses one of these before it would fetch any size again.
 */
export function speechSizesOnDisk(rows: readonly InventoryRow[] = readInventoryRows()): string[] {
  const sizes = rows
    .filter(
      (row) =>
        row.installed === true &&
        row.home === "friday-speech" &&
        /^stt-/i.test(row.id) &&
        !/^(?:missing|incomplete|downloading|unverified)$/i.test(row.status),
    )
    .map((row) => row.id.slice(4));
  const rank = (size: string) => {
    const at = SPEECH_SIZE_ORDER.indexOf(size.toLowerCase());
    return at < 0 ? -1 : at;
  };
  return [...new Set(sizes)].sort((a, b) => rank(b) - rank(a));
}

/**
 * The speech size to listen with: the wanted one when it is on disk, else the largest size already on disk that is not
 * larger than it (so nothing is fetched again), else the wanted one (null when nothing is wanted or on disk).
 */
export function preferredSpeechSize(
  wanted: string | null | undefined,
  rows: readonly InventoryRow[] = readInventoryRows(),
): string | null {
  const have = speechSizesOnDisk(rows);
  const want = String(wanted || "").toLowerCase();
  if (!want || want === "auto") return have[0] ?? null;
  if (have.some((size) => size.toLowerCase() === want)) return want;
  const cap = SPEECH_SIZE_ORDER.indexOf(want);
  const under = have.find((size) => cap < 0 || SPEECH_SIZE_ORDER.indexOf(size) <= cap);
  return under ?? want;
}

const words = (text: string) =>
  String(text || "")
    .toLowerCase()
    .split(/[^a-z0-9.+-]+/)
    .filter((word) => word.length >= 3);

/** Rows whose id, FRIDAY name, category or path names a word of `query`; every row when the query names none. */
function rowsFor(query: string, rows: InventoryRow[]): InventoryRow[] {
  const wanted = words(query);
  if (!wanted.length) return rows;
  const hits = rows.filter((row) => {
    const hay =
      `${row.id} ${row.fridayName || ""} ${row.name || ""} ${row.category} ${row.path || ""}`.toLowerCase();
    return wanted.some((word) => hay.includes(word));
  });
  return hits.length ? hits : rows;
}

function catalogStatusOf(row: InventoryRow): string {
  try {
    const entry = installer
      .entries()
      .find((item) => item.pkg.toLowerCase() === row.id.toLowerCase());
    return entry ? installer.statusOf(entry) : "";
  } catch {
    return "";
  }
}

/** One line per row: installed, where (home and root-relative path), version, update, setup's note, catalog status. */
export function estateLine(row: InventoryRow): string {
  const homes = estate.index?.homes || {};
  const where =
    homes[row.home]?.inRoot === false
      ? `on this PC (${row.home})`
      : `in the FRIDAY folder (${row.home})`;
  const version = row.version ? ` ${row.version}` : "";
  const update = row.updateAvailable && row.latest ? ` · update ${row.latest}` : "";
  const found = row.foundBy === "setup" ? " · found where setup put it" : "";
  const engine = row.engine ? ` · ${row.engine.backend || "cpu"} build ${row.engine.tag}` : "";
  const langs = row.langs?.length ? ` · languages ${row.langs.join(", ")}` : "";
  const note = row.setup?.note ? ` · setup: ${row.setup.note}` : "";
  const catalog = catalogStatusOf(row);
  return `${row.fridayName || row.id} [${row.category}] ${row.status}${version} ${where} ${row.path || "—"}${engine}${langs}${update}${found}${note}${catalog ? ` · Install Manager: ${catalog}` : ""}`;
}

export type SetupRowNote = { label: string; note: string; tone: "warning" | "destructive" };

/**
 * Setup's note per Install Manager row (keyed by the lower-case package id, also without its `tool:` prefix): only the
 * items setup did not leave ready (failed, skipped, restart needed, files gone, wrong place). Pure.
 */
export function setupNotesByPkg(rows: readonly InventoryRow[]): Map<string, SetupRowNote> {
  const out = new Map<string, SetupRowNote>();
  for (const row of rows) {
    const setup = row.setup;
    if (!setup?.note) continue;
    const label =
      setup.state === "failed"
        ? "Setup failed"
        : setup.state === "skipped"
          ? "Setup skipped"
          : setup.state === "reboot-required"
            ? "Restart needed"
            : "Setup copy gone";
    const value: SetupRowNote = {
      label,
      note: setup.note,
      tone: setup.state === "failed" ? "destructive" : "warning",
    };
    const id = row.id.toLowerCase();
    const at = id.indexOf(":");
    for (const key of [id, at > 0 ? id.slice(at + 1) : ""])
      if (key && !out.has(key)) out.set(key, value);
  }
  return out;
}

/** The root index for one turn, narrowed to what `query` names. Empty when no index has been read yet. */
export function formatEstateExtra(query = "", maxChars = 3000): string {
  const rows = readInventoryRows();
  const index = estate.index;
  if (!index) return "";
  const totals = index.totals ?? ({} as Partial<InventoryIndex["totals"]>);
  const setup = index.setup ?? { found: false, stale: false, records: 0 };
  const lines = rowsFor(query, rows).slice(0, 40).map(estateLine).join("\n").slice(0, maxChars);
  return [
    "ROOT INDEX (inventory.json — what setup and the app installed, read from disk, not invented)",
    `items: ${totals.items ?? rows.length} · ready: ${totals.installed ?? 0} · missing: ${totals.missing ?? 0} · unverified: ${totals.unverified ?? 0} · updates: ${totals.updatesAvailable ?? 0} · setup notes: ${totals.setupNotes ?? 0}`,
    `setup record: ${setup.found ? (setup.stale ? "written on another PC (ignored)" : `${setup.records} item(s)`) : "none in this folder"}`,
    estate.notice ? `notice: ${estate.notice}` : "",
    lines || "(empty)",
  ]
    .filter(Boolean)
    .join("\n");
}

export function resetInstallerSession(): void {
  session = empty();
}

// The answers ("X kahan install hai", "setup ne kya install kiya", "root folder me kya hai") read this one index.
provideInstallerEstate(() => ({
  rows: readInventoryRows(),
  line: estateLine,
  inRoot: (home: string) => estate.index?.homes?.[home]?.inRoot,
  setup: estate.index?.setup ?? null,
}));
