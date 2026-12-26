/**
 * Self-upgrade: one import looked through, repaired, tested and only then put into FRIDAY.
 *
 * Every step is real work of the main process on the staged copy: the files are read for faults (import:inspect), the
 * safe repairs are made there (import:repair), each pack runs its own examples (import:verify-packs), and FRIDAY's own
 * typecheck, lint and tests run on a copy of her with the import in place (import:verify). Apply goes through the
 * install gate and copies the files with a backup (import:apply); Roll back puts that backup back (import:rollback).
 * Where the desktop app is missing a run stops and says so: nothing is ever reported that did not happen.
 */
import { imports, type ImportItem } from "./import-engine";
import { readLocalState, restoreFromDisk, writeState } from "./persist";
import type { GovItem } from "./self/governance";
import { submitGate } from "./self/submit-gate";

export type LangKey =
  | "typescript"
  | "javascript"
  | "python"
  | "rust"
  | "go"
  | "csharp"
  | "shell"
  | "config"
  | "docs"
  | "assets"
  | "other";

export type LangStat = {
  lang: LangKey;
  label: string;
  files: number;
  bytes: number;
  share: number;
};

export type Placement = {
  from: string;
  to: string;
  reason: string;
  kind: "code" | "content";
};

/** One fault the main process found in the staged files. With `repair` it can be fixed without guessing. */
export type Finding = {
  id: string;
  level: "error" | "warn" | "info";
  file: string;
  message: string;
  fix: string;
  repair?: string;
  fixed: boolean;
};

export type StageId = "scan" | "map" | "inspect" | "debug" | "packs" | "test" | "stage";
export type UpgradeStage = {
  id: StageId;
  label: string;
  detail: string;
  state: "pending" | "running" | "done" | "failed" | "skipped";
};

export type UpgradeRun = {
  id: string;
  itemId: string;
  name: string;
  createdAt: number;
  finishedAt?: number | undefined;
  /** `plan-only`: a run of an earlier version, which planned but tested and copied nothing. */
  status:
    | "planning"
    | "testing"
    | "ready"
    | "waiting"
    | "applied"
    | "failed"
    | "rolled-back"
    | "plan-only";
  stages: UpgradeStage[];
  languages: LangStat[];
  placements: Placement[];
  findings: Finding[];
  log: string[];
  /** The owner's name for this run. FRIDAY's own version is only changed by a release. */
  version: string;
  autoFix: boolean;
  runTests?: boolean;
  keepBackup?: boolean;
  scanId?: string;
  /** What Roll back puts back. */
  backup?: string;
  /** The approval it waits for, or "". */
  approval?: string;
  /** One line on how it ended or what it waits for. */
  message?: string;
};

export type UpgradeState = { runs: UpgradeRun[]; running: boolean };

type StagedFile = { path: string; size: number; dest: string; area: string; hot: boolean };
type Bridge = {
  inspectImport?: (scan: string) => Promise<{
    ok: boolean;
    error?: string;
    findings?: Omit<Finding, "fixed">[];
    notes?: string[];
    files?: StagedFile[];
    checked?: { json: number; scripts: number; python: number };
  }>;
  repairImport?: (
    scan: string,
    wanted: Finding[],
  ) => Promise<{
    ok: boolean;
    error?: string;
    fixed: string[];
    failed: { id: string; error: string }[];
  }>;
  verifyImportPacks?: (scan: string) => Promise<{
    ok: boolean;
    error?: string;
    packs?: { id: string; kind: string; ok: boolean; skipped?: boolean; detail: string }[];
  }>;
  verifyImport?: (scan: string) => Promise<{
    ok: boolean;
    skipped?: boolean;
    error?: string;
    steps?: { name: string; ok: boolean; detail?: string }[];
  }>;
  applyImport?: (
    scan: string,
    options?: { keepBackup?: boolean },
  ) => Promise<{
    ok: boolean;
    error?: string;
    applied?: number;
    backup?: string | null;
    restartRequired?: boolean;
    verification?: { id?: string; ok?: boolean; error?: string }[];
  }>;
  rollbackImport?: (backup: string) => Promise<{ ok: boolean; error?: string }>;
  onImportProgress?: (
    fn: (event: { id?: string; step?: string; phase?: string }) => void,
  ) => (() => void) | void;
};

const bridge = (): Bridge | null =>
  typeof window === "undefined"
    ? null
    : ((window as unknown as { friday?: Bridge }).friday ?? null);

const KEY = "friday.upgrades.v1";
const DESKTOP = "This needs the FRIDAY desktop app.";
const uid = () => Math.random().toString(36).slice(2, 10);
const words = (failure: unknown) =>
  failure instanceof Error && failure.message ? failure.message : "It did not work.";

const EXT_LANG: Record<string, { lang: LangKey; label: string }> = {
  ts: { lang: "typescript", label: "TypeScript" },
  tsx: { lang: "typescript", label: "TypeScript" },
  js: { lang: "javascript", label: "JavaScript" },
  jsx: { lang: "javascript", label: "JavaScript" },
  mjs: { lang: "javascript", label: "JavaScript" },
  cjs: { lang: "javascript", label: "JavaScript" },
  py: { lang: "python", label: "Python" },
  rs: { lang: "rust", label: "Rust" },
  go: { lang: "go", label: "Go" },
  cs: { lang: "csharp", label: "C#" },
  sh: { lang: "shell", label: "Shell" },
  ps1: { lang: "shell", label: "PowerShell" },
  bat: { lang: "shell", label: "Batch" },
  json: { lang: "config", label: "Config" },
  yml: { lang: "config", label: "Config" },
  yaml: { lang: "config", label: "Config" },
  toml: { lang: "config", label: "Config" },
  env: { lang: "config", label: "Config" },
  md: { lang: "docs", label: "Docs" },
  mdx: { lang: "docs", label: "Docs" },
  txt: { lang: "docs", label: "Docs" },
  png: { lang: "assets", label: "Assets" },
  jpg: { lang: "assets", label: "Assets" },
  jpeg: { lang: "assets", label: "Assets" },
  svg: { lang: "assets", label: "Assets" },
  webp: { lang: "assets", label: "Assets" },
  ico: { lang: "assets", label: "Assets" },
  css: { lang: "assets", label: "Styles" },
};

function extOf(path: string) {
  const base = path.split("/").pop() ?? path;
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "";
}

export function classify(files: { path: string; size: number }[]): LangStat[] {
  const acc = new Map<LangKey, { label: string; files: number; bytes: number }>();
  for (const f of files) {
    const hit = EXT_LANG[extOf(f.path)] ?? { lang: "other" as LangKey, label: "Other" };
    const cur = acc.get(hit.lang) ?? { label: hit.label, files: 0, bytes: 0 };
    cur.files += 1;
    cur.bytes += f.size;
    acc.set(hit.lang, cur);
  }
  const total = files.length || 1;
  return [...acc.entries()]
    .map(([lang, v]) => ({
      lang,
      label: v.label,
      files: v.files,
      bytes: v.bytes,
      share: Math.round((v.files / total) * 100),
    }))
    .sort((a, b) => b.files - a.files);
}

const STAGES: readonly { id: StageId; label: string; detail: string }[] = [
  { id: "scan", label: "Scan & recognise", detail: "every file of the staged copy" },
  { id: "map", label: "Map into FRIDAY tree", detail: "where each file would go" },
  { id: "inspect", label: "Look for faults", detail: "JSON, scripts, Python, keys, clashes" },
  { id: "debug", label: "Auto-debug & fix", detail: "only repairs that need no guess" },
  { id: "packs", label: "Test the packs", detail: "each one runs its own examples" },
  {
    id: "test",
    label: "Run FRIDAY's own tests",
    detail: "typecheck, lint and tests with it in place",
  },
  { id: "stage", label: "Ready for your yes", detail: "nothing is copied before it" },
];

/** A run that was stopped by a restart, and one of an earlier version that only planned. Pure. */
export function restoredRun(run: UpgradeRun): UpgradeRun {
  if (
    !run.scanId &&
    run.status !== "plan-only" &&
    run.stages.every((stage) => stage.id !== "inspect")
  )
    return {
      ...run,
      status: "plan-only",
      message:
        "A run of an earlier version of FRIDAY. It only planned: nothing was tested or copied. Start it again to do the real work.",
    };
  if (run.status === "waiting")
    return {
      ...run,
      status: "ready",
      approval: "",
      message: "FRIDAY was closed before you answered. Press Apply again.",
    };
  if (run.status === "planning" || run.status === "testing")
    return { ...run, status: "failed", message: "FRIDAY was closed while it ran. Start it again." };
  return run;
}

type Listener = () => void;

/** Ends a run early with the reason the owner reads. */
class Stopped extends Error {}

class UpgradeEngine {
  private state: UpgradeState = { runs: [], running: false };
  private listeners = new Set<Listener>();
  private loaded = false;

  subscribe = (fn: Listener) => {
    this.load();
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): UpgradeState => {
    this.load();
    return this.state;
  };

  private load() {
    if (this.loaded || typeof window === "undefined") return;
    this.loaded = true;
    try {
      const parsed = readLocalState<Partial<UpgradeState>>(KEY);
      if (parsed) this.state = { runs: (parsed.runs ?? []).map(restoredRun), running: false };
    } catch {
      /* corrupted store: start fresh */
    }
    restoreFromDisk<Partial<UpgradeState>>(KEY, (parsed) => {
      // A run that began in this window is newer than what is on disk.
      if (this.state.running) return;
      this.state = { runs: (parsed.runs ?? this.state.runs).map(restoredRun), running: false };
      this.listeners.forEach((l) => l());
    });
  }

  private emit(next: Partial<UpgradeState>) {
    this.state = { ...this.state, ...next };
    if (typeof window !== "undefined") {
      try {
        writeState(KEY, { runs: this.state.runs.slice(0, 10) });
      } catch {
        /* quota */
      }
    }
    this.listeners.forEach((l) => l());
  }

  get(id: string): UpgradeRun | undefined {
    return this.state.runs.find((run) => run.id === id);
  }

  private patch(id: string, next: Partial<UpgradeRun>) {
    this.emit({ runs: this.state.runs.map((r) => (r.id === id ? { ...r, ...next } : r)) });
  }

  private line(id: string, text: string) {
    const run = this.get(id);
    if (run)
      this.patch(id, {
        log: [...run.log.slice(-200), `[${new Date().toLocaleTimeString()}] ${text}`],
      });
  }

  private mark(id: string, stage: StageId, state: UpgradeStage["state"], detail?: string) {
    const run = this.get(id);
    if (!run) return;
    this.patch(id, {
      stages: run.stages.map((s) =>
        s.id === stage ? { ...s, state, ...(detail ? { detail } : {}) } : s,
      ),
    });
    if (state !== "pending") this.line(id, `${stage}: ${state}${detail ? `, ${detail}` : ""}`);
  }

  /** Looks an import through and tests it. It copies nothing: it ends at "ready" or says why not. */
  start(
    item: ImportItem,
    opts: { autoFix: boolean; runTests: boolean; bumpVersion: string; keepBackup?: boolean },
  ) {
    this.load();
    const id = uid();
    const run: UpgradeRun = {
      id,
      itemId: item.id,
      name: item.name,
      createdAt: Date.now(),
      status: "planning",
      stages: STAGES.map((stage) => ({ ...stage, state: "pending" })),
      languages: classify(item.files),
      placements: [],
      findings: [],
      version: opts.bumpVersion,
      autoFix: opts.autoFix,
      runTests: opts.runTests,
      keepBackup: opts.keepBackup !== false,
      ...(item.scanId ? { scanId: item.scanId } : {}),
      log: [`[${new Date().toLocaleTimeString()}] run started for ${item.name}`],
    };
    this.emit({ runs: [run, ...this.state.runs].slice(0, 10), running: true });
    void this.work(id, item, opts).catch((failure) => this.fail(id, words(failure)));
    return id;
  }

  private fail(id: string, message: string) {
    const run = this.get(id);
    if (!run) return;
    this.patch(id, {
      status: "failed",
      message,
      finishedAt: Date.now(),
      stages: run.stages.map((s) =>
        s.state === "running"
          ? { ...s, state: "failed", detail: message }
          : s.state === "pending"
            ? { ...s, state: "skipped" }
            : s,
      ),
    });
    this.line(id, message);
    this.emit({
      running: this.state.runs.some((r) => r.status === "planning" || r.status === "testing"),
    });
  }

  private async work(id: string, item: ImportItem, opts: { autoFix: boolean; runTests: boolean }) {
    const api = bridge();
    const scan = item.scanId;
    this.mark(id, "scan", "running");
    if (!api?.inspectImport) throw new Stopped(DESKTOP);
    if (!scan)
      throw new Stopped(
        "This import has no staged copy on this PC. Import it again, then start the upgrade.",
      );
    let read = await api.inspectImport(scan);
    if (!read.ok || !read.files)
      throw new Stopped(read.error || "The staged files could not be read.");
    // A repair can change what a file is (a manifest that reads again makes a pack of its folder), so this runs again after it.
    let code = 0;
    const map = (files: readonly StagedFile[]) => {
      const placements = files.map((file) => ({
        from: file.path,
        to: file.dest,
        reason: item.placements?.find((p) => p.path === file.path)?.reason ?? file.area,
        kind: file.hot ? ("content" as const) : ("code" as const),
      }));
      code = placements.filter((p) => p.kind === "code").length;
      this.patch(id, { placements, languages: classify([...files]) });
      this.mark(id, "scan", "done", `${files.length} files`);
      this.mark(
        id,
        "map",
        "done",
        code
          ? `${files.length - code} content, ${code} of FRIDAY's own code or settings`
          : `${files.length} content files`,
      );
    };
    map(read.files);

    const keep = (repaired: readonly Finding[]) => {
      const open = (read.findings ?? []).map((f): Finding => ({ ...f, fixed: false }));
      this.patch(id, { findings: [...open, ...repaired] });
      return open;
    };
    let open = keep([]);
    const count = (level: Finding["level"]) => open.filter((f) => f.level === level).length;
    this.mark(
      id,
      "inspect",
      "done",
      [
        open.length ? `${count("error")} faults, ${count("warn")} to know` : "no faults found",
        ...(read.notes ?? []),
      ].join(". "),
    );

    const repairable = open.filter((f) => f.repair);
    if (!repairable.length) this.mark(id, "debug", "skipped", "nothing to repair");
    else if (!opts.autoFix || !api.repairImport)
      this.mark(id, "debug", "skipped", `${repairable.length} can be repaired: press fix now`);
    else {
      this.mark(id, "debug", "running");
      const done = await api.repairImport(scan, repairable);
      const fixed = repairable.filter((f) => done.fixed.includes(f.id));
      read = await api.inspectImport(scan);
      open = keep(fixed.map((f) => ({ ...f, fixed: true })));
      if (read.files) map(read.files);
      this.mark(
        id,
        "debug",
        "done",
        `${fixed.length} of ${repairable.length} repaired and read again`,
      );
    }

    this.patch(id, { status: "testing" });
    this.mark(id, "packs", "running");
    const packs = (await api.verifyImportPacks?.(scan)) ?? { ok: false, error: DESKTOP };
    const rows = ("packs" in packs && packs.packs) || [];
    const bad = rows.filter((pack) => !pack.ok && !pack.skipped);
    for (const pack of rows)
      this.line(
        id,
        `${pack.kind} ${pack.id}: ${pack.ok ? "ok" : pack.skipped ? "skipped" : "failed"}, ${pack.detail}`,
      );
    if (!packs.ok)
      throw new Stopped(
        bad.length
          ? `${bad.length} of ${rows.length} packs failed their test: ${bad.map((p) => `${p.id} (${p.detail})`).join(", ")}`
          : packs.error || "The packs could not be tested.",
      );
    this.mark(
      id,
      "packs",
      rows.length ? "done" : "skipped",
      rows.length ? `${rows.length} passed` : "it holds no pack to run",
    );

    if (!code) this.mark(id, "test", "skipped", "it changes no code of FRIDAY herself");
    else if (!opts.runTests)
      this.mark(id, "test", "skipped", "switched off: FRIDAY's own code is changed without a test");
    else {
      this.mark(id, "test", "running", "making a copy of FRIDAY with the import in place");
      const off = api.onImportProgress?.((event) => {
        if (event.id === scan && event.step) this.mark(id, "test", "running", event.step);
      });
      try {
        const tested = (await api.verifyImport?.(scan)) ?? { ok: false, error: DESKTOP };
        const steps = ("steps" in tested && tested.steps) || [];
        for (const step of steps)
          this.line(id, `${step.name}: ${step.ok ? "ok" : `failed\n${step.detail ?? ""}`}`);
        const failed = steps.filter((step) => !step.ok);
        if ("skipped" in tested && tested.skipped)
          this.mark(id, "test", "skipped", tested.error || "could not run here");
        else if (!tested.ok)
          throw new Stopped(
            failed.length
              ? `With this import FRIDAY's own checks fail: ${failed.map((s) => s.name).join(", ")}`
              : tested.error || "FRIDAY's own checks could not run.",
          );
        else this.mark(id, "test", "done", `${steps.length} checks passed`);
      } finally {
        off?.();
      }
    }

    const faults = open.filter((f) => f.level === "error").length;
    if (faults)
      throw new Stopped(`${faults} fault(s) are left in the files. They are listed under Issues.`);
    this.mark(id, "stage", "done", "waits for you");
    this.patch(id, {
      status: "ready",
      finishedAt: Date.now(),
      message: "Tested. Nothing is copied yet.",
    });
    this.emit({
      running: this.state.runs.some((r) => r.status === "planning" || r.status === "testing"),
    });
  }

  /** Copies the import into FRIDAY through the install gate, with a backup unless the owner switched that off. */
  async apply(
    id: string,
  ): Promise<{ ok: boolean; pending?: boolean; error?: string; message?: string }> {
    const run = this.get(id);
    const api = bridge();
    if (!run) return { ok: false, error: "This run is not in the list any more." };
    if (run.status !== "ready" || !run.scanId)
      return { ok: false, error: "Only a run that passed can be applied." };
    if (!api?.applyImport) return { ok: false, error: DESKTOP };
    const scan = run.scanId;
    const code = run.placements.filter((p) => p.kind === "code").length;
    this.patch(id, { status: "waiting", message: "Waits for your approval in Self-management." });
    let backup = "";
    let said = "";
    const gate = await submitGate({
      kind: "install",
      title: `Apply upgrade “${run.name}”`,
      rationale: `Places ${run.placements.length} file(s)${code ? `, ${code} of them FRIDAY's own code or settings` : ""}. ${
        run.keepBackup === false
          ? "No backup is kept, so it cannot be rolled back."
          : "What they replace is backed up first."
      }`,
      risk: "review",
      evidence: run.stages.map((stage) => `${stage.label}: ${stage.state}, ${stage.detail}`),
      apply: async () => {
        const done = await api.applyImport!(scan, { keepBackup: run.keepBackup !== false });
        if (!done.ok) return { ok: false, detail: done.error || "The files could not be copied." };
        backup = done.backup || "";
        const off = (done.verification ?? []).filter((check) => !check.ok);
        said = [
          `${done.applied ?? 0} file(s) copied`,
          ...(off.length ? [`${off.map((c) => c.id).join(", ")} did not pass and stays off`] : []),
          ...(done.restartRequired ? ["restart FRIDAY to load them"] : []),
        ].join(". ");
        this.patch(id, {
          status: "applied",
          finishedAt: Date.now(),
          message: `${said}.`,
          ...(backup ? { backup } : {}),
        });
        this.line(id, said);
        imports.applied(run.itemId, {
          name: run.name,
          ...(backup ? { backup } : {}),
          detail: said,
        });
        return { ok: true, detail: said, ...(backup ? { checkpoint: backup } : {}) };
      },
    });
    const settle = (now: GovItem) => {
      if (now.stage === "completed") return { ok: true, message: `${said}.` };
      const error = now.error || (now.stage === "rejected" ? "You said no to it." : now.stage);
      // Nothing was copied, so the run can be applied again.
      this.patch(id, { status: "ready", message: `Not applied: ${error}` });
      this.line(id, error);
      return { ok: false, error };
    };
    if (!gate.waiting) return settle(gate.item);
    this.patch(id, { approval: gate.item.id });
    void gate.settled.then(
      (now) => {
        this.patch(id, { approval: "" });
        settle(now);
      },
      () => undefined,
    );
    return { ok: true, pending: true };
  }

  async rollback(id: string): Promise<{ ok: boolean; error?: string }> {
    const run = this.get(id);
    const api = bridge();
    if (!run?.backup || !api?.rollbackImport)
      return { ok: false, error: "No backup of this run was kept." };
    const done = await api
      .rollbackImport(run.backup)
      .catch((failure: unknown) => ({ ok: false, error: words(failure) }));
    if (!done.ok) {
      const error = done.error || "The old files could not be put back.";
      this.line(id, `roll back failed: ${error}`);
      return { ok: false, error };
    }
    this.patch(id, { status: "rolled-back", message: "The files are as they were before it." });
    this.line(id, "rolled back");
    imports.rolledBack(run.backup);
    return { ok: true };
  }

  /** Repairs one fault in the staged copy and reads the files again. The tests are run by starting the upgrade again. */
  async fix(runId: string, findingId: string): Promise<{ ok: boolean; error?: string }> {
    const run = this.get(runId);
    const finding = run?.findings.find((f) => f.id === findingId);
    const api = bridge();
    if (!run?.scanId || !finding?.repair)
      return { ok: false, error: finding?.fix ?? "It is gone." };
    if (!api?.repairImport || !api.inspectImport) return { ok: false, error: DESKTOP };
    const done = await api.repairImport(run.scanId, [finding]).catch((failure: unknown) => ({
      ok: false,
      error: words(failure),
      fixed: [] as string[],
      failed: [] as { id: string; error: string }[],
    }));
    if (!done.ok)
      return {
        ok: false,
        error: done.failed[0]?.error || done.error || "It could not be repaired.",
      };
    this.patch(runId, {
      findings: run.findings.map((f) => (f.id === findingId ? { ...f, fixed: true } : f)),
    });
    this.line(runId, `repaired ${finding.file}`);
    return { ok: true };
  }

  remove(id: string) {
    this.emit({ runs: this.state.runs.filter((r) => r.id !== id) });
  }

  clear() {
    this.emit({ runs: [], running: false });
  }
}

export const upgrades = new UpgradeEngine();
