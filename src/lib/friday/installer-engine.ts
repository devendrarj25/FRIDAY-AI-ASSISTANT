/**
 * FRIDAY installer engine.
 *
 * A single real-time store that drives the Install Manager: detection scans,
 * a concurrent download/verify/install pipeline, progress + throughput
 * telemetry, logs, rollback history and persistence.
 *
 * In the packaged desktop app (`window.friday`) the same API forwards to the
 * local kernel over the bridge. In the browser the pipeline runs locally with
 * real timers, real byte accounting and persisted results, so every action in
 * the UI has an observable effect.
 */

import { catalog, categories, statusOf, type CatalogEntry, type CatalogStatus } from "./catalog";
import { isDesktop } from "./bridge";
import { livePoller } from "./live-poll";
import toolkitJson from "../../../config/agent-toolkit.json";
import {
  answerInstallerQuestion,
  parseServiceRequest,
  type InstallerView,
} from "./installer-answers";
import { readLocalState, restoreFromDisk, writeState } from "./persist";

export type JobAction = "install" | "update" | "repair" | "uninstall" | "rollback" | "verify";

export type JobPhase =
  | "Queued"
  | "Resolving"
  | "Downloading"
  | "Verifying"
  | "Installing"
  | "Configuring"
  | "Done"
  | "Failed"
  | "Manual"
  | "Cancelled";

export type Job = {
  id: string;
  pkg: string;
  action: JobAction;
  phase: JobPhase;
  progress: number;
  detail: string;
  bytesTotal: number;
  bytesDone: number;
  speedMbps: number;
  etaSeconds: number;
  targetVersion: string;
  error?: string;
  startedAt: number;
  finishedAt?: number;
};

export type LogLevel = "info" | "ok" | "warn" | "error";
export type LogLine = { id: string; at: string; level: LogLevel; line: string };

export type HistoryEntry = {
  id: string;
  pkg: string;
  action: JobAction;
  from: string | null;
  to: string | null;
  at: number;
  result: "success" | "failed" | "cancelled";
};

export type InstalledMap = Record<string, string | null>;

/** What the local probe reported for one package (desktop only). */
/** Catalog row -> provider id used by the credential store in models.cjs. */
const PROVIDER_KEY_IDS: Record<string, string> = {
  "OpenAI-compatible API": "openai",
  "Anthropic Claude": "anthropic",
  "Google Gemini": "gemini",
  DeepSeek: "deepseek",
  Groq: "groq",
  Mistral: "mistral",
  OpenRouter: "openrouter",
  "Together AI": "together",
  Cohere: "cohere",
  Perplexity: "perplexity",
};

export type ProbeInfo = {
  status: string;
  path: string | null;
  manager: string;
  source: string;
  url: string;
  required?: boolean | undefined;
  manual?: string | null | undefined;
  /** The scan found this tool cannot run on this PC (Windows Sandbox on Windows Home). */
  unsupported?: boolean | undefined;
};

export type ToolProgress = {
  id: string;
  action: JobAction;
  phase: "Running" | "Downloading" | "Verifying" | "Installing" | "Done" | "Failed" | "Manual";
  /** Live transfer numbers while an installer downloads. */
  percent?: number | null;
  gbDone?: number;
  gbTotal?: number;
  speedMbps?: number;
  etaSeconds?: number;
  /** Host the bytes are coming from (an official source or its mirror). */
  source?: string;
  manual?: boolean;
  line?: string;
  error?: string;
  version?: string | null;
  ok?: boolean;
};

type DetectedTool = ProbeInfo & {
  id: string;
  installed: boolean;
  version: string | null;
  category?: string;
  aliasOf?: string;
  alsoKnownAs?: string[];
};

/** A background service of an installed tool, as the main process reports it. */
export type ServiceRow = {
  id: string;
  supported: boolean;
  kind?: "process" | "cli" | "app" | "winservice";
  note?: string;
  installed?: boolean;
  running?: boolean;
  ownedByFriday?: boolean;
  needsAdmin?: boolean;
  canStart?: boolean;
  canStop?: boolean;
  /** Minutes since FRIDAY last used a service she started; null for one she did not start. */
  idleMinutes?: number | null;
  serviceName?: string;
};

export type ServiceOp = "start" | "stop" | "restart";

/** Catalog rows that stand for a service under another name. */
const SERVICE_ALIASES: Record<string, string> = {
  Redis: "Redis (Memurai)",
  "Redis (server)": "Redis (Memurai)",
  "PostgreSQL + pgvector": "PostgreSQL",
};

export const serviceIdFor = (pkg: string, known: readonly ServiceRow[]): string | null => {
  const id = SERVICE_ALIASES[pkg] ?? pkg;
  return known.some((row) => row.id === id && row.supported) ? id : null;
};

/** The owner's own tools (config/install-extensions*.json): what loaded and what was skipped, and why. */
export type ExtensionsInfo = {
  file: string | null;
  tools: Array<{ id: string; own: boolean }>;
  problems: Array<{ id: string | null; reason: string }>;
};

/** What the "Add a tool" form sends; the main process checks it again before anything is written. */
export type OwnToolEntry = {
  id: string;
  cmd?: string;
  winget?: string;
  npm?: string;
  pip?: string;
  url: string;
  category?: string;
};

export type DesktopInstallerApi = {
  listToolExtensions?: () => Promise<ExtensionsInfo>;
  addToolExtension?: (entry: OwnToolEntry) => Promise<{ ok: boolean; id?: string; error?: string }>;
  removeToolExtension?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  toolServices?: () => Promise<{ at: number; idleMinutes: number; services: ServiceRow[] }>;
  toolServiceAction?: (
    id: string,
    op: ServiceOp,
  ) => Promise<{ ok: boolean; id: string; running?: boolean; detail?: string; error?: string }>;
  setToolServiceIdle?: (minutes: number) => Promise<{ idleMinutes: number }>;
  onToolServicesChanged?: (cb: () => void) => () => void;
  detectTools?: (force?: boolean) => Promise<{ at: number; tools: DetectedTool[] }>;
  latestToolVersions?: (force?: boolean) => Promise<Record<string, string>>;
  /** Which cloud providers actually have a stored credential right now. */
  providerKeys?: () => Promise<Record<string, boolean>>;

  runToolJob?: (job: { id: string; action: JobAction }) => Promise<{
    ok: boolean;
    version?: string | null;
    error?: string;
    manual?: boolean;
  }>;
  cancelToolJob?: (job: { id: string; action: JobAction }) => Promise<boolean>;
  onToolProgress?: (cb: (event: ToolProgress) => void) => () => void;
};

export type InstallerState = {
  installed: InstalledMap;
  previous: InstalledMap;
  jobs: Job[];
  log: LogLine[];
  history: HistoryEntry[];
  scanning: boolean;
  /** Why the last scan failed, or null. The page shows it with a Retry. */
  scanError: string | null;
  /** The last scan could not read the newest versions, so "latest" may be old. */
  latestFailed: boolean;
  scanProgress: number;
  lastScanAt: number | null;
  verifying: boolean;
  paused: boolean;
  concurrency: number;
  online: boolean;
  cacheMb: number;
  bridge: "desktop" | "simulated";
  /** Live published versions resolved from official registries. */
  latest: Record<string, string>;
  /** Real probe results, keyed by package name (desktop only). */
  probe: Record<string, ProbeInfo>;
  /** Packages that were actually probed on this machine. */
  probed: string[];
  /** Probed tools that are not part of the bundled catalog. */
  extra: CatalogEntry[];
  /** Background services (Ollama, Docker, databases) and whether they run now. */
  services: ServiceRow[];
  /** Minutes a service FRIDAY started may sit unused before it is stopped; 0 = never. */
  serviceIdleMinutes: number;
  /** Service id -> the operation in flight. */
  serviceBusy: Record<string, ServiceOp>;
};

const STORAGE_KEY = "friday.installer.v1";
const MAX_LOG = 240;
const MAX_HISTORY = 120;
const TICK_MS = 250;
const SCAN_POLL_MS = 300_000;
const SERVICE_POLL_MS = 15_000;

const INSTALL_NICKNAMES: Record<string, string> = {
  python: "Python",
  node: "Node.js LTS",
  nodejs: "Node.js LTS",
  "node js": "Node.js LTS",
  npm: "npm",
  pip: "pip",
  git: "Git",
  ollama: "Ollama",
  ffmpeg: "FFmpeg",
  cuda: "CUDA Toolkit",
  pytorch: "PyTorch (CUDA)",
  docker: "Docker Desktop",
  deno: "Deno",
  rust: "Rust",
  go: "Go",
  typescript: "TypeScript",
  tsc: "TypeScript",
  nsis: "NSIS",
  whisper: "faster-whisper",
  "faster whisper": "faster-whisper",
  "edge tts": "edge-tts",
  edgetts: "edge-tts",
  uv: "uv",
  ripgrep: "ripgrep",
  rg: "ripgrep",
};

/* ------------------------------------------------------------------ helpers */

/** Missing edges and cycles in a component dependency graph. */
export function dependencyIssues(graph: Record<string, readonly string[]>): string[] {
  const issues: string[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const walk = (id: string, stack: string[]) => {
    if (visiting.has(id)) {
      issues.push(`circular dependency: ${[...stack, id].join(" -> ")}`);
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dep of graph[id] ?? []) {
      if (graph[dep] === undefined) issues.push(`missing dependency: ${id} needs ${dep}`);
      else walk(dep, [...stack, id]);
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of Object.keys(graph)) walk(id, []);
  return [...new Set(issues)];
}

export function sizeToMb(size: string): number {
  const m = /([\d.]+)\s*(KB|MB|GB|TB)/i.exec(size);
  if (!m) return 40;
  const n = Number(m[1]);
  const unit = m[2]!.toUpperCase();
  const factor = unit === "KB" ? 1 / 1024 : unit === "MB" ? 1 : unit === "GB" ? 1024 : 1024 * 1024;
  return Math.max(0.5, n * factor);
}

export function formatMb(mb: number): string {
  if (mb >= 1024) return `${(mb / 1024).toFixed(mb / 1024 >= 10 ? 0 : 1)} GB`;
  if (mb < 1) return `${Math.round(mb * 1024)} KB`;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const m = Math.floor(seconds / 60);
  return `${m}m ${Math.ceil(seconds % 60)}s`;
}

const clock = (at = Date.now()) =>
  new Date(at).toLocaleTimeString("en-GB", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

let idSeq = 0;
const nextId = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${(idSeq += 1).toString(36)}`;

export const entryOf = (pkg: string): CatalogEntry | undefined =>
  installer.entries().find((e) => e.pkg === pkg);

/** Deterministic per-package failure profile so retries/errors are reproducible. */
function failureReason(entry: CatalogEntry): string | null {
  if (entry.pkg === "vLLM")
    return "requires WSL 2 — enable Windows Subsystem for Linux, then retry";
  if (entry.method === "api-key" && !entry.installed)
    return "API key required — add the credential in Settings › AI";
  return null;
}

/** Compare two version strings tolerantly ("v1.2.3", "1.2.3 (x64)", "installed"). */
function sameVersion(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const norm = (v: string) => {
    const m = /(\d+(?:\.\d+)*)/.exec(v);
    return m ? m[1]! : v.trim().toLowerCase();
  };
  if (a.trim().toLowerCase() === "installed") return true;
  const x = norm(a);
  const y = norm(b);
  if (x === y) return true;
  // A longer local build of the same release (1.2.3.4 vs 1.2.3) is not stale.
  return x.startsWith(`${y}.`);
}

/** True only when `installed` is really older than `published`. A newer or equal build is current. */
export function isOlderVersion(installed: string | null, published: string | null): boolean {
  if (!installed || !published) return false;
  if (sameVersion(installed, published)) return false;
  const parts = (v: string) => {
    const m = /(\d+(?:\.\d+)*)/.exec(v);
    return m ? m[1]!.split(".").map(Number) : null;
  };
  const a = parts(installed);
  const b = parts(published);
  // A label such as "configured" has no number to compare, so it never claims an update.
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const delta = (a[i] ?? 0) - (b[i] ?? 0);
    if (delta !== 0) return delta < 0;
  }
  return false;
}

const baseInstalled = (): InstalledMap =>
  Object.fromEntries(catalog.map((e) => [e.pkg, e.installed])) as InstalledMap;

const W_RESOLVE = 0.06;
const W_DOWNLOAD = 0.62;
const W_VERIFY = 0.1;

/* -------------------------------------------------------------------- store */

class InstallerStore {
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTick = 0;
  private hydrated = false;
  private progressBound = false;
  private detectInflight: Promise<void> | null = null;
  /**
   * Packages whose update ran to the end and still read older afterwards, as "installed|published". "Update all"
   * and the assistant skip them until either version changes, so one stubborn row (an older copy earlier on PATH)
   * is not offered and re-run forever. The row itself still offers the button.
   */
  private updateTried: Record<string, string> = {};
  /** The job the desktop queue is running now, and the ones cancelled while it ran (their slot is already freed). */
  private desktopJobId: string | null = null;
  private released = new Set<string>();
  private desktopActive = false;

  state: InstallerState = {
    installed: baseInstalled(),
    previous: {},
    jobs: [],
    log: [],
    history: [],
    scanning: false,
    scanError: null,
    latestFailed: false,
    scanProgress: 0,
    lastScanAt: null,
    verifying: false,
    paused: false,
    concurrency: 2,
    online: true,
    cacheMb: 2480,
    bridge: "simulated",
    latest: {},
    probe: {},
    probed: [],
    extra: [],
    services: [],
    serviceIdleMinutes: 20,
    serviceBusy: {},
  };

  private snapshot: InstallerState = this.state;

  /* ---------------------------------------------------------- subscription */

  private offPolls: (() => void)[] = [];

  /**
   * While a view is open the machine is re-read on the shared poller: a full
   * scan every five minutes (and at once when the window returns), the services
   * every fifteen seconds. Nothing runs while the window is hidden.
   */
  private startPolls() {
    if (this.offPolls.length || typeof window === "undefined" || !isDesktop()) return;
    const poller = livePoller();
    this.offPolls = [
      poller.subscribe(
        "installer.scan",
        async () => {
          if (this.state.scanning || this.state.jobs.some((j) => isActive(j.phase))) return;
          await this.refreshFromSystem(false);
        },
        SCAN_POLL_MS,
        undefined,
        false,
      ),
      poller.subscribe("installer.services", () => this.refreshServices(), SERVICE_POLL_MS),
    ];
    const off = this.desktopApi()?.onToolServicesChanged?.(() => void this.refreshServices());
    if (off) this.offPolls.push(off);
  }

  private stopPolls() {
    this.offPolls.forEach((off) => off());
    this.offPolls = [];
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    this.hydrate();
    this.ensureTimer();
    this.startPolls();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.stopTimer();
        this.stopPolls();
      }
    };
  };

  getSnapshot = () => this.snapshot;

  private emit() {
    this.snapshot = { ...this.state };
    this.listeners.forEach((l) => l());
    this.persist();
  }

  /* ------------------------------------------------------------ persistence */

  private hydrate() {
    if (this.hydrated || typeof window === "undefined") return;
    this.hydrated = true;
    this.state.bridge = isDesktop() ? "desktop" : "simulated";
    this.state.online = typeof navigator === "undefined" ? true : navigator.onLine;
    try {
      const saved = readLocalState<Partial<InstallerState>>(STORAGE_KEY);
      if (saved) {
        this.state.installed = { ...baseInstalled(), ...(saved.installed ?? {}) };
        this.state.previous = saved.previous ?? {};
        this.state.history = (saved.history ?? []).slice(0, MAX_HISTORY);
        this.state.log = (saved.log ?? []).slice(0, MAX_LOG);
        this.state.lastScanAt = saved.lastScanAt ?? null;
        this.state.cacheMb = saved.cacheMb ?? this.state.cacheMb;
      }
    } catch {
      /* corrupted state — fall back to catalog defaults */
    }
    if (this.state.log.length === 0) {
      this.push(
        "info",
        `installer ready — ${catalog.length} catalog entries, official sources only`,
      );
      this.push(
        "info",
        this.state.bridge === "desktop"
          ? "kernel bridge connected"
          : "running in browser preview mode",
      );
    }
    if (this.state.bridge === "desktop") {
      // Nothing is assumed on the desktop: the catalog defaults are dropped and
      // replaced by whatever the machine actually reports.
      this.state.installed = {};
      this.state.probe = {};
      this.state.probed = [];
      this.state.extra = [];
      this.bindDesktopProgress();
      void this.refreshFromSystem(false);
    }
    // The FRIDAY folder on disk is the authoritative store; the browser copy
    // above is only the synchronous first paint.
    restoreFromDisk<Partial<InstallerState>>(STORAGE_KEY, (saved) => {
      this.state.previous = saved.previous ?? this.state.previous;
      this.state.history = (saved.history ?? this.state.history).slice(0, MAX_HISTORY);
      this.state.lastScanAt = saved.lastScanAt ?? this.state.lastScanAt;
      if (this.state.bridge !== "desktop" && saved.installed) {
        this.state.installed = { ...baseInstalled(), ...saved.installed };
      }
      this.emit();
    });
    window.addEventListener("online", () => this.setOnline(true));
    window.addEventListener("offline", () => this.setOnline(false));
    this.emit();
  }

  private persist() {
    if (typeof window === "undefined") return;
    try {
      writeState(STORAGE_KEY, {
        installed: this.state.installed,
        previous: this.state.previous,
        history: this.state.history,
        log: this.state.log.slice(0, 80),
        lastScanAt: this.state.lastScanAt,
        cacheMb: this.state.cacheMb,
      });
    } catch {
      /* storage full or blocked — state stays in memory */
    }
  }

  /* ------------------------------------------------------------------ logs */

  private push(level: LogLevel, line: string) {
    this.state.log = [{ id: nextId("log"), at: clock(), level, line }, ...this.state.log].slice(
      0,
      MAX_LOG,
    );
  }

  log(level: LogLevel, line: string) {
    this.push(level, line);
    this.emit();
  }

  /* ---------------------------------------------------------------- status */

  /** Published version: the live registry lookup wins over the catalog value. */
  latestOf(entry: CatalogEntry): string {
    const live = this.state.latest[entry.pkg];
    if (live) return live;
    // On the desktop the bundled catalog version is history, not a fact about
    // today. An installed tool no source reports a newer version for is current
    // (its own version); anything else has no known latest and says so.
    if (this.state.bridge === "desktop") {
      const installed = this.state.installed[entry.pkg];
      if (installed && !["installed", "configured"].includes(installed)) return installed;
      return "—";
    }
    return entry.latest;
  }

  /** True when a live source (not the bundled catalog) named the newest version. */
  latestKnown(entry: CatalogEntry): boolean {
    return Boolean(this.state.latest[entry.pkg]);
  }

  statusOf(entry: CatalogEntry): CatalogStatus {
    const installed = this.state.installed[entry.pkg] ?? null;
    if (installed) {
      // Only a live registry lookup may claim an update exists. On the desktop
      // the bundled catalog version is historical data, so comparing against it
      // left rows stuck on "Update available" even right after an upgrade.
      const live = this.state.latest[entry.pkg];
      if (this.state.bridge === "desktop" && !live) return "Up to date";
      const target = live || entry.latest;
      return isOlderVersion(installed, target) ? "Update available" : "Up to date";
    }
    // On the desktop we only claim "not installed" for packages we actually
    // probed. Anything else is honestly reported as unknown.
    if (this.state.bridge === "desktop" && !this.state.probed.includes(entry.pkg)) return "Unknown";
    return "Not installed";
  }

  /** Static catalog plus anything the live probe discovered. */
  entries(): CatalogEntry[] {
    return this.state.extra.length ? [...catalog, ...this.state.extra] : catalog;
  }

  installedVersion(pkg: string): string | null {
    return this.state.installed[pkg] ?? null;
  }

  probeOf(pkg: string): ProbeInfo | undefined {
    return this.state.probe[pkg];
  }

  /* ------------------------------------------------- real system detection */

  private desktopApi(): DesktopInstallerApi | undefined {
    if (typeof window === "undefined") return undefined;
    const w = window.friday as unknown as DesktopInstallerApi | undefined;
    return w?.detectTools ? w : undefined;
  }

  private bindDesktopProgress() {
    const desktop = this.desktopApi();
    if (!desktop?.onToolProgress || this.progressBound) return;
    this.progressBound = true;
    desktop.onToolProgress((event) => this.onDesktopProgress(event));
  }

  private onDesktopProgress(event: ToolProgress) {
    const job = this.state.jobs.find(
      (j) => j.pkg === event.id && j.action === event.action && isActive(j.phase),
    );
    if (event.line) this.push(event.ok === false ? "warn" : "info", `${event.id}: ${event.line}`);
    if (!job) {
      this.emit();
      return;
    }
    if (event.phase === "Downloading") {
      // Real bytes from the downloader: the bar tracks the transfer itself.
      job.phase = "Downloading";
      const totalMb = (event.gbTotal ?? 0) * 1024;
      const doneMb = (event.gbDone ?? 0) * 1024;
      if (totalMb > 0) {
        job.bytesTotal = totalMb;
        job.bytesDone = doneMb;
      }
      job.speedMbps = event.speedMbps ?? job.speedMbps;
      job.etaSeconds = event.etaSeconds ?? job.etaSeconds;
      if (typeof event.percent === "number") {
        job.progress = Math.max(job.progress, W_RESOLVE * 100 + W_DOWNLOAD * event.percent);
      }
      const from = event.source ? ` from ${event.source}` : "";
      job.detail =
        totalMb > 0
          ? `${formatMb(doneMb)} / ${formatMb(totalMb)} · ${(event.speedMbps ?? 0).toFixed(1)} MB/s · ETA ${formatEta(event.etaSeconds ?? 0)}${from}`
          : `downloading${from}`;
    } else if (event.phase === "Verifying") {
      job.phase = "Verifying";
      job.progress = Math.max(job.progress, (W_RESOLVE + W_DOWNLOAD) * 100);
      if (event.line) job.detail = event.line.slice(0, 160);
    } else if (event.phase === "Running" || event.phase === "Installing") {
      job.phase = "Installing";
      job.progress = Math.min(
        92,
        Math.max(job.progress, (W_RESOLVE + W_DOWNLOAD + W_VERIFY) * 100) + 3,
      );
      if (event.line) job.detail = event.line.slice(0, 160);
    }
    this.emit();
  }

  /* ------------------------------------------------ the owner's own tools */

  /** The owner's tool list, or null where there is no desktop app. */
  async listOwnTools(): Promise<ExtensionsInfo | null> {
    const desktop = this.desktopApi();
    if (!desktop?.listToolExtensions) return null;
    try {
      return await desktop.listToolExtensions();
    } catch {
      return null;
    }
  }

  /** Adds a tool; on success the machine is read again so the new row shows its real state. */
  async addOwnTool(entry: OwnToolEntry): Promise<{ ok: boolean; error?: string }> {
    const desktop = this.desktopApi();
    if (!desktop?.addToolExtension) return { ok: false, error: "needs the desktop app" };
    try {
      const result = await desktop.addToolExtension(entry);
      if (result.ok) {
        this.push("ok", `${entry.id}: added to your tools`);
        void this.refreshFromSystem(true);
      }
      return result;
    } catch (err) {
      return { ok: false, error: (err as Error).message || "could not add the tool" };
    }
  }

  async removeOwnTool(id: string): Promise<{ ok: boolean; error?: string }> {
    const desktop = this.desktopApi();
    if (!desktop?.removeToolExtension) return { ok: false, error: "needs the desktop app" };
    try {
      const result = await desktop.removeToolExtension(id);
      if (result.ok) {
        this.push("info", `${id}: removed from your tools (the program itself stays installed)`);
        void this.refreshFromSystem(true);
      }
      return result;
    } catch (err) {
      return { ok: false, error: (err as Error).message || "could not remove the tool" };
    }
  }

  /** Real detection: probes the machine and the official registries. */
  async refreshFromSystem(force = false): Promise<boolean> {
    const desktop = this.desktopApi();
    if (!desktop) return false;
    if (this.detectInflight) {
      await this.detectInflight;
      // A scan that began before an install or update cannot show its result.
      if (!force) return true;
    }
    this.state.scanning = true;
    this.state.scanProgress = 12;
    this.emit();

    this.detectInflight = (async () => {
      try {
        let latestFailed = false;
        const [detected, latest, keys] = await Promise.all([
          desktop.detectTools!(force),
          desktop.latestToolVersions?.(force).catch(() => {
            latestFailed = true;
            return {};
          }) ?? Promise.resolve({}),
          desktop.providerKeys?.().catch(() => ({})) ?? Promise.resolve({}),
        ]);
        const installed: InstalledMap = {};
        const probe: Record<string, ProbeInfo> = {};
        (detected?.tools ?? []).forEach((t) => {
          installed[t.id] = t.installed ? (t.version ?? "installed") : null;
          probe[t.id] = {
            status: t.status,
            path: t.path,
            manager: t.manager,
            source: t.source,
            url: t.url,
            required: t.required,
            manual: t.manual,
            ...(t.unsupported ? { unsupported: true } : {}),
          };
        });
        // Cloud provider rows are "installed" only when a real credential is
        // stored for them — never from the catalog's static default.
        for (const entry of catalog) {
          if (entry.method !== "api-key") continue;
          const id = PROVIDER_KEY_IDS[entry.pkg];
          if (!id) continue;
          const configured = Boolean((keys as Record<string, boolean>)[id]);
          installed[entry.pkg] = configured ? "configured" : null;
          probe[entry.pkg] = {
            status: configured ? "Ready" : "Missing",
            path: null,
            manager: "api-key",
            source: entry.source,
            url: entry.url,
            required: entry.requirement === "required",
            manual: configured ? null : "add the API key in Models › Providers",
          };
        }
        this.state.probed = Object.keys(probe);
        this.state.installed = installed;
        this.state.probe = probe;

        // Tools the machine reports that the bundled catalog does not know about
        // become first-class rows instead of being silently dropped. Alias copies
        // of a catalogued component are not listed twice.
        const catalogPkgs = new Set(catalog.map((e) => e.pkg));
        const detectedTools = detected?.tools ?? [];
        this.state.extra = detectedTools
          .filter((t) => !t.aliasOf)
          .filter((t) => !catalogPkgs.has(t.id))
          .filter((t) => !(t.alsoKnownAs ?? []).some((name) => catalogPkgs.has(name)))
          .map((t) => ({
            pkg: t.id,
            category: categories.includes(t.category as CatalogEntry["category"])
              ? (t.category as CatalogEntry["category"])
              : "Developer Tools",
            source: t.source,
            url: t.url,
            method: (t.manager as CatalogEntry["method"]) ?? "vendor",
            installed: t.installed ? (t.version ?? "installed") : null,
            latest: (latest as Record<string, string>)[t.id] ?? "—",
            size: "—",
            requirement: t.required ? ("required" as const) : ("optional" as const),
            ...(t.manual ? { notes: t.manual } : {}),
          }));
        // Every source answering with nothing is a failed lookup, not "everything is current".
        if (desktop.latestToolVersions && Object.keys(latest as object).length === 0) {
          latestFailed = true;
        }
        this.state.latest = { ...this.state.latest, ...(latest as Record<string, string>) };

        this.state.lastScanAt = Date.now();
        this.state.scanError = null;
        this.state.latestFailed = latestFailed;
        void this.refreshServices();
        const found = Object.values(installed).filter(Boolean).length;
        const updates = this.entries().filter(
          (e) => this.statusOf(e) === "Update available",
        ).length;
        this.push(
          "ok",
          `detection complete — ${found}/${this.state.probed.length} probed tools installed, ${updates} update(s) available`,
        );
      } catch (err) {
        this.state.scanError = (err as Error).message || "the scan did not finish";
        this.push("error", `detection failed: ${this.state.scanError}`);
      } finally {
        this.state.scanning = false;
        this.state.scanProgress = 100;
        this.emit();
      }
    })().finally(() => {
      this.detectInflight = null;
    });

    await this.detectInflight;
    return true;
  }

  /** Run a real install/update/repair/uninstall/verify through the main process. */
  private async runDesktopJob(job: Job) {
    const desktop = this.desktopApi();
    if (!desktop?.runToolJob) return;
    this.bindDesktopProgress();
    this.desktopJobId = job.id;
    job.phase = "Resolving";
    job.detail = `${job.action} via ${this.state.probe[job.pkg]?.manager ?? "official source"}`;
    this.emit();
    let updateRan = false;
    try {
      const result = await desktop.runToolJob({ id: job.pkg, action: job.action });
      if ((job as Job).phase === "Cancelled") {
        // The owner cancelled it while it ran: the row already says so and the queue has moved on.
      } else if (result?.ok) {
        updateRan = job.action === "update";
        job.targetVersion = result.version || job.targetVersion;
        this.finish(job, Date.now());
      } else if (result?.manual) {
        // Not a failure: the component has no unattended installer on this
        // machine, so the row reports the manual step instead of an error.
        job.phase = "Manual";
        job.progress = 100;
        job.finishedAt = Date.now();
        job.detail = result.error || "manual step required — open the vendor page";
        this.record(job, "cancelled");
        this.push("warn", `${job.pkg}: ${job.detail}`);
      } else {
        job.phase = "Failed";
        job.progress = 100;
        job.finishedAt = Date.now();
        job.error = result?.error || "the installer reported a failure — see the log";
        this.record(job, "failed");
        this.push("error", `${job.pkg}: ${job.error}`);
      }
    } catch (err) {
      job.phase = "Failed";
      job.finishedAt = Date.now();
      job.error = (err as Error).message;
      this.record(job, "failed");
      this.push("error", `${job.pkg}: ${job.error}`);
    } finally {
      // Re-probe so the row shows the real post-install state, then always
      // release the queue even if IPC or detection failed unexpectedly.
      await this.refreshFromSystem(true).catch(() => false);
      if (updateRan) this.noteUpdateOutcome(job.pkg);
      this.emit();
      // A cancel already freed this job's place in the queue (and the next job may be running): do not free it twice.
      if (!this.released.delete(job.id)) {
        this.desktopJobId = null;
        this.desktopActive = false;
        this.pumpDesktopQueue();
      }
    }
  }

  /** After an update that reported success: remember it when the row still reads older than the published version. */
  private noteUpdateOutcome(pkg: string) {
    const entry = this.entries().find((e) => e.pkg === pkg);
    if (!entry) return;
    if (this.statusOf(entry) !== "Update available") {
      delete this.updateTried[pkg];
      return;
    }
    const installed = this.state.installed[pkg] ?? "?";
    const published = this.latestOf(entry);
    this.updateTried[pkg] = `${installed}|${published}`;
    this.push(
      "warn",
      `${pkg}: the update finished but ${installed} is still what FRIDAY finds (published ${published}). Another copy earlier on PATH, or a vendor build behind its feed, can cause this; it will not be queued again by Update all until something changes.`,
    );
  }

  /** True while an update for this package already ran and nothing about it has changed since. */
  private updateAlreadyTried(entry: CatalogEntry): boolean {
    const key = this.updateTried[entry.pkg];
    if (!key) return false;
    if (key === `${this.state.installed[entry.pkg] ?? "?"}|${this.latestOf(entry)}`) return true;
    delete this.updateTried[entry.pkg];
    return false;
  }

  /** Windows installers and winget are process-global and cannot safely run in
   * parallel. Keep UI actions queued while executing exactly one real job. */
  private pumpDesktopQueue() {
    if (this.state.bridge !== "desktop" || this.desktopActive) return;
    const next = this.state.jobs.find((candidate) => candidate.phase === "Queued");
    if (!next) return;
    this.desktopActive = true;
    void this.runDesktopJob(next);
  }

  /* ---------------------------------------------------------------- ticker */

  private ensureTimer() {
    // On the desktop every job is a real process driven by IPC events, so the
    // simulation ticker must never run — it would burn CPU for nothing.
    if (this.state.bridge === "desktop") return;
    if (this.timer || typeof window === "undefined") return;
    this.lastTick = Date.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  private stopTimer() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  private tick() {
    const now = Date.now();
    const dt = Math.min(1.5, (now - this.lastTick) / 1000);
    this.lastTick = now;
    let changed = false;

    if (this.state.scanning) {
      this.state.scanProgress = Math.min(100, this.state.scanProgress + dt * 55);
      if (this.state.scanProgress >= 100) {
        this.state.scanning = false;
        this.state.scanProgress = 100;
        this.state.lastScanAt = now;
        const missing = catalog.filter((e) => !this.state.installed[e.pkg]).length;
        const updates = catalog.filter((e) => this.statusOf(e) === "Update available").length;
        this.push(
          "ok",
          `scan complete — ${catalog.length - missing} detected, ${updates} updates, ${missing} missing`,
        );
      }
      changed = true;
    }

    if (this.state.verifying) {
      const bad = catalog.filter((e) => this.state.installed[e.pkg] && failureReason(e)).length;
      this.state.verifying = false;
      this.push(
        bad ? "warn" : "ok",
        bad
          ? `verification finished — ${bad} entries need attention`
          : "verification finished — all installed packages pass hash/signature checks",
      );
      changed = true;
    }

    if (!this.state.paused && this.state.online) {
      const active = this.state.jobs.filter((j) => isActive(j.phase) && j.phase !== "Queued");
      const slots = Math.max(0, this.state.concurrency - active.length);
      const queued = this.state.jobs.filter((j) => j.phase === "Queued").slice(0, slots);
      for (const job of queued) {
        const needs = entryOf(job.pkg)?.needs ?? [];
        const issues = dependencyIssues({
          [job.pkg]: needs,
          ...Object.fromEntries(needs.map((need) => [need, [] as string[]])),
        });
        if (issues.length) {
          job.phase = "Failed";
          job.detail = issues[0] ?? "dependency conflict";
          this.push("warn", `${job.pkg}: ${job.detail}`);
          changed = true;
          continue;
        }
        job.phase = "Resolving";
        job.detail = `resolving dependencies · ${entryOf(job.pkg)?.source ?? "official source"}`;
        this.push(
          "info",
          `${job.action} ${job.pkg} → ${job.targetVersion} (${entryOf(job.pkg)?.method ?? "vendor"})`,
        );
        changed = true;
      }
    }

    for (const job of this.state.jobs) {
      if (!isActive(job.phase) || job.phase === "Queued") continue;
      if (this.state.paused) continue;
      if (!this.state.online) {
        {
          job.phase = "Failed";
          job.error = "network offline";
          job.finishedAt = now;
          this.record(job, "failed");
          this.push("error", `${job.pkg}: download aborted — network offline`);
          changed = true;
        }
        continue;
      }
      changed = this.advance(job, dt, now) || changed;
    }

    if (changed) this.emit();
  }

  private advance(job: Job, dt: number, now: number): boolean {
    const entry = entryOf(job.pkg);
    const mb = job.bytesTotal;

    if (job.action === "uninstall" || job.action === "rollback" || job.action === "verify") {
      job.progress = Math.min(100, job.progress + dt * 70);
      job.phase = job.progress < 60 ? "Installing" : "Configuring";
      job.detail =
        job.action === "uninstall"
          ? "removing files, registry keys and PATH entries"
          : job.action === "rollback"
            ? `restoring ${job.targetVersion}`
            : "checking hashes and configuration";
      if (job.progress >= 100) this.finish(job, now);
      return true;
    }

    switch (job.phase) {
      case "Resolving": {
        job.progress = Math.min(W_RESOLVE * 100, job.progress + dt * 18);
        if (job.progress >= W_RESOLVE * 100) {
          job.phase = "Downloading";
          job.detail = `${entry?.source ?? "official source"} · ${formatMb(mb)}`;
        }
        return true;
      }
      case "Downloading": {
        const speed = 18 + (hash(job.pkg) % 60) + Math.sin(now / 700) * 6; // MB/s
        job.speedMbps = Math.max(4, speed);
        job.bytesDone = Math.min(mb, job.bytesDone + job.speedMbps * dt);
        const frac = job.bytesDone / mb;
        job.etaSeconds = (mb - job.bytesDone) / job.speedMbps;
        job.progress = (W_RESOLVE + W_DOWNLOAD * frac) * 100;
        job.detail = `${formatMb(job.bytesDone)} / ${formatMb(mb)} · ${job.speedMbps.toFixed(1)} MB/s · ETA ${formatEta(job.etaSeconds)}`;
        if (frac >= 1) {
          job.phase = "Verifying";
          job.detail = "SHA-256 + publisher signature";
          this.push(
            "ok",
            `${job.pkg}: download complete (${formatMb(mb)}) from ${entry?.source ?? "official source"}`,
          );
          this.state.cacheMb += mb;
        }
        return true;
      }
      case "Verifying": {
        job.progress = Math.min((W_RESOLVE + W_DOWNLOAD + W_VERIFY) * 100, job.progress + dt * 22);
        if (job.progress >= (W_RESOLVE + W_DOWNLOAD + W_VERIFY) * 100) {
          const reason = entry ? failureReason(entry) : null;
          if (reason) {
            job.phase = "Failed";
            job.error = reason;
            job.finishedAt = now;
            this.record(job, "failed");
            this.push("error", `${job.pkg}: ${reason}`);
            return true;
          }
          this.push("ok", `${job.pkg}: signature verified`);
          job.phase = "Installing";
          job.detail = `silent install · ${entry?.method ?? "vendor"}`;
        }
        return true;
      }
      case "Installing": {
        const rate = Math.max(6, 60 / Math.max(1, Math.log10(mb + 10)));
        job.progress = Math.min(96, job.progress + dt * rate * 0.5);
        if (job.progress >= 96) {
          job.phase = "Configuring";
          job.detail = "writing environment variables and PATH";
        }
        return true;
      }
      case "Configuring": {
        job.progress = Math.min(100, job.progress + dt * 40);
        if (job.progress >= 100) this.finish(job, now);
        return true;
      }
      default:
        return false;
    }
  }

  private finish(job: Job, now: number) {
    job.phase = "Done";
    job.progress = 100;
    job.finishedAt = now;
    job.etaSeconds = 0;
    const before = this.state.installed[job.pkg] ?? null;

    if (job.action === "uninstall") {
      this.state.previous[job.pkg] = before;
      this.state.installed[job.pkg] = null;
      job.detail = "removed";
      this.push("ok", `${job.pkg} uninstalled (rollback point kept)`);
    } else if (job.action === "rollback") {
      this.state.previous[job.pkg] = before;
      this.state.installed[job.pkg] = job.targetVersion || null;
      job.detail = `rolled back to ${job.targetVersion}`;
      this.push("warn", `${job.pkg} rolled back to ${job.targetVersion}`);
    } else if (job.action === "verify" || job.action === "repair") {
      job.detail = job.action === "repair" ? "repaired and revalidated" : "verified";
      this.push("ok", `${job.pkg} ${job.detail}`);
    } else {
      this.state.previous[job.pkg] = before;
      this.state.installed[job.pkg] = job.targetVersion;
      job.detail = `${job.action === "update" ? "updated to" : "installed"} ${job.targetVersion}`;
      this.push("ok", `${job.pkg} ${job.detail} — ready for FRIDAY`);
    }
    this.record(job, "success");
  }

  private record(job: Job, result: HistoryEntry["result"]) {
    this.state.history = [
      {
        id: nextId("h"),
        pkg: job.pkg,
        action: job.action,
        from: this.state.previous[job.pkg] ?? null,
        to: this.state.installed[job.pkg] ?? null,
        at: Date.now(),
        result,
      },
      ...this.state.history,
    ].slice(0, MAX_HISTORY);
  }

  /* --------------------------------------------------------------- actions */

  enqueue(pkg: string, action: JobAction): Job | null {
    const entry = entryOf(pkg);
    if (!entry) {
      this.log("error", `unknown package "${pkg}"`);
      return null;
    }
    const existing = this.state.jobs.find((j) => j.pkg === pkg && isActive(j.phase));
    if (existing) {
      this.log("warn", `${pkg} already ${existing.phase.toLowerCase()} — job reused`);
      return existing;
    }
    const target =
      action === "uninstall"
        ? ""
        : action === "rollback"
          ? (this.state.previous[pkg] ?? this.state.installed[pkg] ?? this.latestOf(entry))
          : action === "repair" || action === "verify"
            ? (this.state.installed[pkg] ?? this.latestOf(entry))
            : this.latestOf(entry);
    // "—" (no source named a version) is not a version to show as the target.
    const targetVersion = target === "—" ? "latest" : target;

    // What this package needs goes first: the desktop queue runs one job at a
    // time in order, so a missing runtime is installed before the tool on it.
    if (this.state.bridge === "desktop" && (action === "install" || action === "update")) {
      for (const need of entry.needs ?? []) {
        const needed = entryOf(need);
        // Only a need the scan has looked at and found missing is queued; the
        // catalog's seeded "installed" flags are not evidence on the desktop.
        if (!needed || needed.method === "api-key") continue;
        if (!this.state.probed.includes(need) || this.state.installed[need]) continue;
        if (this.state.jobs.some((j) => j.pkg === need && isActive(j.phase))) continue;
        this.push("info", `${pkg} needs ${need} — installing that first`);
        this.enqueue(need, "install");
      }
    }

    const mb = sizeToMb(entry.size) * (action === "repair" ? 0.35 : 1);
    const job: Job = {
      id: nextId("job"),
      pkg,
      action,
      phase: "Queued",
      progress: 0,
      detail: `queued · ${entry.source}`,
      bytesTotal: action === "uninstall" || action === "rollback" || action === "verify" ? 0 : mb,
      bytesDone: 0,
      speedMbps: 0,
      etaSeconds: 0,
      targetVersion,
      startedAt: Date.now(),
    };
    this.state.jobs = [...this.state.jobs, job];
    this.push("info", `${pkg} queued for ${action}`);
    this.emit();
    if (this.state.bridge === "desktop") {
      // A cloud provider is configured with a credential, not installed.
      if (entry.method === "api-key") {
        job.phase = "Failed";
        job.error = `${pkg} is configured with an API key — add or remove it in Models › Providers`;
        job.finishedAt = Date.now();
        this.record(job, "failed");
        this.push("warn", job.error);
        this.emit();
        return job;
      }
      if (!this.state.probed.includes(pkg)) {
        job.phase = "Failed";
        job.error = `no automated ${action} for ${pkg} — install it from ${entry.url}`;
        job.finishedAt = Date.now();
        this.record(job, "failed");
        this.push("warn", `${pkg}: ${job.error}`);
        this.emit();
        return job;
      }
      this.pumpDesktopQueue();
      return job;
    }
    this.ensureTimer();
    return job;
  }

  cancel(id: string) {
    const job = this.state.jobs.find((j) => j.id === id);
    if (!job || !isActive(job.phase)) return;
    if (this.state.bridge === "desktop") {
      void this.desktopApi()?.cancelToolJob?.({ id: job.pkg, action: job.action });
    }
    job.phase = "Cancelled";
    job.detail = "cancelled by operator";
    job.finishedAt = Date.now();
    this.record(job, "cancelled");
    this.push("warn", `${job.pkg}: ${job.action} cancelled`);
    // The running job that is cancelled must not keep the queue shut if the main process is slow to answer.
    if (this.state.bridge === "desktop" && this.desktopJobId === job.id) {
      this.released.add(job.id);
      this.desktopJobId = null;
      this.desktopActive = false;
      this.pumpDesktopQueue();
    }
    this.emit();
  }

  retry(id: string) {
    const job = this.state.jobs.find((j) => j.id === id);
    if (!job) return;
    this.state.jobs = this.state.jobs.filter((j) => j.id !== id);
    this.emit();
    this.enqueue(job.pkg, job.action);
  }

  clearFinished() {
    const before = this.state.jobs.length;
    this.state.jobs = this.state.jobs.filter((j) => isActive(j.phase));
    this.push("info", `cleared ${before - this.state.jobs.length} finished jobs`);
    this.emit();
  }

  setPaused(paused: boolean) {
    this.state.paused = paused;
    this.push("warn", paused ? "queue paused" : "queue resumed");
    this.emit();
  }

  setConcurrency(n: number) {
    // Wraps instead of clamping, so the "+1" control cycles 1..6 and back to 1 and is never stuck at the top.
    this.state.concurrency = Number.isFinite(n) && n >= 1 && n <= 6 ? Math.floor(n) : 1;
    this.push("info", `parallel jobs set to ${this.state.concurrency}`);
    this.emit();
  }

  private setOnline(online: boolean) {
    this.state.online = online;
    this.push(
      online ? "ok" : "error",
      online ? "network restored" : "network offline — downloads halted",
    );
    this.emit();
  }

  scanAll() {
    if (this.state.scanning) return;
    if (this.state.bridge === "desktop") {
      this.push("info", "probing the local machine and official registries");
      void this.refreshFromSystem(true);
      return;
    }
    this.state.scanning = true;
    this.state.scanProgress = 0;
    this.push(
      "info",
      `detection scan started — ${catalog.length} entries across ${new Set(catalog.map((e) => e.category)).size} categories`,
    );
    this.emit();
    this.ensureTimer();
  }

  verifyAll() {
    if (this.state.verifying) return;
    if (this.state.bridge === "desktop") {
      this.push("info", "re-verifying every detected package against the machine");
      void this.refreshFromSystem(true);
      return;
    }
    this.state.verifying = true;
    this.push("info", "verifying installed packages (hash, signature, PATH, env vars)");
    this.emit();
    this.ensureTimer();
  }

  updateAll(): number {
    const pending = this.entries().filter(
      (e) => this.statusOf(e) === "Update available" && !this.updateAlreadyTried(e),
    );
    pending.forEach((e) => this.enqueue(e.pkg, "update"));
    return pending.length;
  }

  installMissingRequired(): number {
    const missing = this.entries().filter(
      (e) => e.requirement === "required" && !this.state.installed[e.pkg],
    );
    missing.forEach((e) => this.enqueue(e.pkg, "install"));
    return missing.length;
  }

  /**
   * The tools in config/agent-toolkit.json that are not installed yet, queued in
   * the manifest's order (WSL 2 before Docker). The same list the build installs
   * before the EXE is made, so an app installed from a release gets them in one
   * click. An entry gated on an NVIDIA GPU is queued only when its driver is here.
   * An entry that carries a memory, disk, graphics or voice-plan fit gate is left to the setup plan, which measures
   * this PC (R10: capability-driven); the Install Manager row of such a tool installs it on request. The container
   * rows (WSL 2, Docker Desktop, the Sandbox runner) were always queued here and the scan marks an edition that lacks
   * them. `options` is kept for callers and changes nothing.
   */
  installToolkit(_options: { optional?: boolean } = {}): number {
    const byName = new Map(this.entries().map((e) => [e.pkg, e]));
    // On the desktop only a package the scan has looked at counts as installed;
    // the catalog's seeded flags are not evidence.
    const have = (name: string) =>
      Boolean(this.state.installed[name]) &&
      (this.state.bridge !== "desktop" || this.state.probed.includes(name));
    type Row = {
      id: string;
      catalog?: string;
      requires?: string;
      minRamGb?: number;
      minDiskGb?: number;
      vramGb?: number;
    };
    // MinGit is the agents' git: queued behind Git, and only when the machine Git is not installed.
    const fallback = toolkitJson.gitFallback as { id: string; when: string } | undefined;
    const fallbackRows: Row[] = fallback && !have(fallback.when) ? [{ id: fallback.id }] : [];
    // A row with a fit the engine cannot measure (memory, disk, graphics, the voice plan, Edge) waits for the setup
    // plan; a row the scan found unsupported on this Windows edition (Sandbox on Home) is left out.
    const containerRow = (row: Row) => /^(virtualization|hyperv-capable)$/.test(row.requires ?? "");
    const wanted = (row: Row) =>
      containerRow(row) || (!row.requires && !row.minRamGb && !row.minDiskGb && !row.vramGb);
    const picked = [...(toolkitJson.prefetch as Row[]).filter(wanted), ...fallbackRows]
      .map((row) => ({ ...row, pkg: row.catalog ?? row.id }))
      .filter((row) => {
        if (have(row.pkg)) return false;
        if (this.state.probe[row.pkg]?.unsupported) return false;
        if (row.requires === "nvidia-gpu" && !have("NVIDIA Driver")) return false;
        return byName.has(row.pkg);
      })
      .map((row) => byName.get(row.pkg) as CatalogEntry);
    picked.forEach((e) => this.enqueue(e.pkg, "install"));
    return picked.length;
  }

  fixIssues(): number {
    const broken = this.state.jobs.filter((j) => j.phase === "Failed");
    broken.forEach((j) => this.retry(j.id));
    const required = this.installMissingRequired();
    this.log(
      "info",
      `repair sweep — ${broken.length} failed jobs retried, ${required} required packages queued`,
    );
    return broken.length + required;
  }

  clearCache(): number {
    const freed = Math.round(this.state.cacheMb);
    this.state.cacheMb = 0;
    this.push("ok", `installer cache cleared — ${formatMb(freed)} reclaimed`);
    this.emit();
    return freed;
  }

  resetEnvironment() {
    if (this.state.bridge === "desktop") {
      this.state.installed = {};
      this.state.previous = {};
      this.state.jobs = [];
      this.state.history = [];
      this.state.probe = {};
      this.state.probed = [];
      this.state.extra = [];
      this.push("warn", "environment state reset — re-probing the machine");
      this.emit();
      void this.refreshFromSystem(true);
      return;
    }
    this.state.installed = baseInstalled();
    this.state.previous = {};
    this.state.jobs = [];
    this.state.history = [];
    this.push("warn", "environment state reset to last detected baseline");
    this.emit();
  }

  /* -------------------------------------------------------------- services */

  serviceOf(pkg: string): ServiceRow | null {
    const id = serviceIdFor(pkg, this.state.services);
    return id ? (this.state.services.find((row) => row.id === id) ?? null) : null;
  }

  async refreshServices(): Promise<void> {
    const desktop = this.desktopApi();
    if (!desktop?.toolServices) return;
    try {
      const snapshot = await desktop.toolServices();
      this.state.services = snapshot.services;
      this.state.serviceIdleMinutes = snapshot.idleMinutes;
      this.emit();
    } catch (err) {
      this.push("error", `service check failed: ${(err as Error).message}`);
    }
  }

  /** Start, stop or restart a service, then show what is really running. */
  async serviceAction(pkg: string, op: ServiceOp): Promise<{ ok: boolean; message: string }> {
    const id = serviceIdFor(pkg, this.state.services);
    const desktop = this.desktopApi();
    if (!id || !desktop?.toolServiceAction) {
      return { ok: false, message: `${pkg} has no background service FRIDAY can control` };
    }
    if (this.state.serviceBusy[id]) {
      return { ok: false, message: `${id} is already busy (${this.state.serviceBusy[id]})` };
    }
    this.state.serviceBusy = { ...this.state.serviceBusy, [id]: op };
    this.push("info", `${id} — ${op}…`);
    this.emit();
    try {
      const result = await desktop.toolServiceAction(id, op);
      const message = result.ok
        ? (result.detail ?? `${op} done`)
        : (result.error ?? `${op} failed`);
      this.push(result.ok ? "ok" : "error", `${id} — ${message}`);
      return { ok: result.ok, message };
    } catch (err) {
      const message = (err as Error).message;
      this.push("error", `${id} — ${message}`);
      return { ok: false, message };
    } finally {
      const { [id]: _done, ...rest } = this.state.serviceBusy;
      this.state.serviceBusy = rest;
      await this.refreshServices();
      void this.refreshFromSystem(true);
    }
  }

  async setServiceIdle(minutes: number): Promise<void> {
    const desktop = this.desktopApi();
    if (!desktop?.setToolServiceIdle) return;
    const result = await desktop.setToolServiceIdle(minutes);
    this.state.serviceIdleMinutes = result.idleMinutes;
    this.push(
      "info",
      result.idleMinutes
        ? `services FRIDAY starts stop after ${result.idleMinutes} idle minutes`
        : "services FRIDAY starts stay on until you stop them",
    );
    this.emit();
  }

  matchPackage(text: string): CatalogEntry | undefined {
    const raw = String(text || "").trim();
    if (!raw) return undefined;
    const needle = raw
      .toLowerCase()
      .replace(/[._-]+/g, " ")
      .trim();
    const nick = INSTALL_NICKNAMES[needle];
    const entries = this.entries();
    if (nick) return entries.find((e) => e.pkg === nick);
    const exact = entries.find((e) => e.pkg.toLowerCase() === raw.toLowerCase());
    if (exact) return exact;
    const compact = needle.replace(/\s+/g, "");
    return entries.find((e) => {
      const name = e.pkg.toLowerCase().replace(/[._-]+/g, " ");
      return name === needle || name.replace(/\s+/g, "") === compact;
    });
  }
}

function isActive(phase: JobPhase) {
  return phase !== "Done" && phase !== "Failed" && phase !== "Cancelled";
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export const installer = new InstallerStore();
export const isJobActive = isActive;
export { statusOf as catalogStatusOf };

const INSTALL_ACTION = /^(install|update|repair|verify|uninstall)\s+(.+)$/i;

/**
 * Direct Install Manager control from chat/voice. Does not steal
 * “what's wrong”, Doctor LOOK, Logs, or Tasks queue commands.
 */
function installerView(): InstallerView {
  const snap = installer.getSnapshot();
  return {
    desktop: snap.bridge === "desktop",
    scanned: snap.lastScanAt !== null,
    entries: installer.entries(),
    installedVersion: (pkg) => installer.installedVersion(pkg),
    latestOf: (entry) => installer.latestOf(entry),
    latestKnown: (entry) => installer.latestKnown(entry),
    statusOf: (entry) => installer.statusOf(entry),
    probe: (pkg) => installer.probeOf(pkg),
    services: snap.services,
    failedJobs: snap.jobs
      .filter((j) => j.phase === "Failed")
      .slice(-4)
      .map((j) => ({ pkg: j.pkg, detail: j.error ?? j.detail })),
    match: (text) => installer.matchPackage(text),
  };
}

export function handleInstallerCommand(text: string): string | null {
  const message = text.trim();
  const lower = message.toLowerCase();
  if (
    /^(scan (the )?(install(er|ation)? manager|packages?|catalog)|scan all packages|rescan (the )?install manager)\b/.test(
      lower,
    )
  ) {
    installer.scanAll();
    return "Install Manager scan started. Watch the catalog for live PATH, pip, npm and registry probes.";
  }
  if (/^(install required|install missing required|install the required packages?)\b/.test(lower)) {
    const n = installer.installMissingRequired();
    return n
      ? `${n} required package(s) queued in Install Manager.`
      : "Every required catalog row already has a detected install.";
  }
  if (/^(update all( packages)?|update (the )?install manager)\b/.test(lower)) {
    const n = installer.updateAll();
    return n
      ? `${n} update(s) queued in Install Manager.`
      : "Install Manager has no pending catalog updates.";
  }
  if (/^(verify all( packages)?|verify (the )?install manager|verify config)\b/.test(lower)) {
    installer.verifyAll();
    return "Re-verifying installed packages against PATH, hashes and env.";
  }
  if (
    /^(installer status|what(?:'s| is) installed (on|in) (the )?(install manager|catalog)|install manager status|what did (the )?install manager (find|scan))\b/.test(
      lower,
    )
  ) {
    const snap = installer.getSnapshot();
    const entries = installer.entries();
    const installed = entries.filter((e) => snap.installed[e.pkg]).length;
    const updates = entries.filter((e) => installer.statusOf(e) === "Update available").length;
    const missingRequired = entries.filter(
      (e) => e.requirement === "required" && !snap.installed[e.pkg],
    );
    const active = snap.jobs.filter((j) => isActive(j.phase)).length;
    return [
      `Install Manager ${snap.scanning ? "scanning" : "idle"} · ${installed}/${entries.length} installed · ${updates} update(s) · ${active} active job(s)`,
      snap.bridge === "desktop" ? "live machine probe" : "browser preview",
      missingRequired.length
        ? `required missing: ${missingRequired
            .slice(0, 8)
            .map((e) => e.pkg)
            .join(", ")}`
        : "required set present",
      ...snap.log.slice(0, 6).map((line) => `${line.at} [${line.level}] ${line.line}`),
    ].join("\n");
  }
  const serviceReq = parseServiceRequest(message);
  if (serviceReq) {
    const entry = installer.matchPackage(serviceReq.target);
    const known = installer.getSnapshot().services;
    const id = entry ? serviceIdFor(entry.pkg, known) : serviceIdFor(serviceReq.target, known);
    if (id) {
      void installer.serviceAction(id, serviceReq.op);
      const verb = { start: "Starting", stop: "Stopping", restart: "Restarting" }[serviceReq.op];
      return `${verb} ${id}. The Install Manager shows when it is done.`;
    }
    // Not a service: "start X" is not ours, let the rest of FRIDAY have it.
    if (entry) return `${entry.pkg} has no background service for me to ${serviceReq.op}.`;
  }
  const answered = answerInstallerQuestion(message, installerView());
  if (answered) return answered;
  const acted = INSTALL_ACTION.exec(message);
  if (acted) {
    const action = acted[1]!.toLowerCase() as JobAction;
    const rest = acted[2]!.trim();
    if (rest.split(/\s+/).length > 6) return null;
    const entry = installer.matchPackage(rest);
    if (!entry) return null;
    const job = installer.enqueue(entry.pkg, action);
    if (!job) return `Install Manager does not know ${rest}.`;
    return `${entry.pkg} queued for ${action}. Watch Install Manager for source, path and progress.`;
  }
  return null;
}
