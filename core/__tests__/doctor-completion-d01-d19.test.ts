/**
 * Doctor completion (D01 to D19 of the Doctor audit): a final look before the verdict, real manual actions, the CUDA bundle
 * rows, the phase of each row, ladders of genuinely different ways, the Windows state rows, lock classification with one
 * retry, per-drive disk rows and the cleanup of FRIDAY's own leftovers, the Ollama service log and port holder, step
 * dependencies and a short verdict, model file structure checks, runner updates in a full run, hard step limits, the
 * "present but broken" rows, the NVIDIA driver entry and the proxy probe. Pure facts and injected spawns: nothing starts a
 * process on this PC. Windows-only probes are unverified on Windows here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const engine = require_(path.join(repo, "scripts/doctor-fix.cjs"));
const probes = require_(path.join(repo, "scripts/doctor-probes.cjs"));
const doctor = require_(path.join(repo, "scripts/doctor.cjs"));
const voiceStack = require_(path.join(repo, "scripts/voice-stack.cjs"));

type Row = any;
const mkRow = (id: string, phase: string | null, extra: Row = {}): Row => ({
  id,
  name: extra["name"] ?? id,
  group: null,
  phase,
  required: true,
  blocker: false,
  ok: false,
  intentional: false,
  skipped: null,
  found: null,
  want: null,
  fix: null,
  owner: false,
  setupStep: null,
  ...extra,
});

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-doctor-d19-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

let runCounter = 0;
const ctxOf = (extra: Row = {}): Row => ({
  runId: `doctor-d19-${(runCounter += 1)}`,
  mode: "full",
  platform: "win32",
  env: {},
  root,
  repo,
  offline: false,
  strict: false,
  maxMinutes: 120,
  pipStopOpen: false,
  hfDown: false,
  lockRetryMs: 0,
  ...extra,
});

function harness(
  opts: {
    spawn?: (cmd: string, args: string[], o: Row) => Row | Promise<Row>;
    after?: (id: string) => Row;
    extra?: Row;
  } = {},
) {
  const calls: Array<{ cmd: string; args: string[]; opts: Row }> = [];
  const logs: string[] = [];
  const spawn = vi.fn(async (cmd: string, args: string[], o: Row) => {
    calls.push({ cmd, args, opts: o });
    return opts.spawn
      ? await opts.spawn(cmd, args, o)
      : { status: 0, signal: null, stderrTail: "" };
  });
  const sleep = vi.fn(async () => {});
  const probe = vi.fn(async (ids?: string[]) =>
    (ids ?? []).map((id) => mkRow(id, null, { ok: true, ...(opts.after?.(id) ?? {}) })),
  );
  const deps = {
    probe,
    spawn,
    sleep,
    log: (line: string) => logs.push(line),
    clearStamp: vi.fn(),
    recordNotice: vi.fn(),
    poll: vi.fn(async () => true),
    readNotices: () => [],
    runStartedAt: () => 0,
    refreshPath: () => false,
    ...(opts.extra ?? {}),
  };
  return { deps, calls, logs, spawn, sleep, probe };
}

describe("D01 final look and real manual actions", () => {
  it("settles a row an earlier step recorded as open but that is fine at the final check", () => {
    const ledger = {
      rows: [
        { id: "electron-binary", state: "STILL BROKEN", blocker: true, why: "x", next: "y" },
        { id: "node-deps", state: "STILL BROKEN", blocker: true, why: "x", next: "y" },
        { id: "ffmpeg", state: "FIXED", blocker: false },
      ],
      actions: { electron: { rows: ["electron-binary"], result: "still-broken" } },
    };
    const final = [mkRow("electron-binary", "electron", { ok: true }), mkRow("node-deps", "deps")];
    const { settled } = engine.reconcileLedger(ledger, final);
    expect(settled).toEqual(["electron-binary"]);
    expect(ledger.rows[0]).toMatchObject({ state: "FIXED", blocker: false, next: "" });
    expect(ledger.rows[1]?.state).toBe("STILL BROKEN");
    expect(ledger.actions.electron.result).toBe("fixed");
    expect(engine.blockersLeft(ledger)).toBe(1);
  });

  it("names the vendor page and the exact command for electron, python, deps and a toolchain tool", () => {
    const next = (phase: string, extra: Row = {}) =>
      engine.afterAttemptNext(
        null,
        { platform: "win32" },
        [],
        mkRow("x", phase, { blocker: true, ...extra }),
      );
    expect(next("electron")).toContain("npm install electron --force");
    expect(next("runtimes")).toContain("https://www.python.org/downloads/windows/");
    expect(next("deps")).toContain("npm ci --prefer-online");
    expect(next("toolchain", { name: "Git", url: "https://git-scm.com/download/win" })).toContain(
      "https://git-scm.com/download/win",
    );
    // a restart is told only after an installer asked for one
    expect(next("electron")).not.toContain("restart Windows");
    expect(
      engine.afterAttemptNext(
        null,
        { platform: "win32", restartPending: true },
        [],
        mkRow("x", "electron", { blocker: true }),
      ),
    ).toContain("restart Windows");
    expect(
      engine.afterAttemptNext(
        null,
        { platform: "win32", restartPending: false },
        [],
        mkRow("c", "gpu-libs", { blocker: true }),
      ),
    ).not.toContain("restart Windows");
  });
});

describe("manual actions of the GPU libraries, engines, packs and the venv", () => {
  const win = { platform: "win32" };
  const next = (row: Row) => engine.afterAttemptNext(null, win, [], row);
  it("tells the GPU libraries as pip wheels of the venv, never as the CUDA toolkit page", () => {
    const row = mkRow("cuda-libs", "gpu-libs", {
      setupStep: 5,
      blocker: true,
      url: "https://developer.nvidia.com/cuda-downloads",
    });
    const text = next(row);
    expect(text).toContain("pip install --upgrade");
    expect(text).toContain("nvidia-cublas-cu12");
    expect(text).not.toContain("developer.nvidia.com/cuda-downloads");
  });
  it("names the engine start or its vendor page and the pack staging command", () => {
    expect(next(mkRow("ollama", "engines", { blocker: true }))).toContain(
      "https://ollama.com/download",
    );
    expect(
      next(
        mkRow("llamacpp-runtime", "engines", {
          blocker: true,
          url: "https://github.com/ggml-org/llama.cpp/releases",
        }),
      ),
    ).toContain("github.com/ggml-org/llama.cpp");
    const packs = next(mkRow("exe-packs", "exe-packs", { blocker: true }));
    expect(packs).toContain("node scripts/stage-toolchain.cjs");
    expect(packs).toContain(".cache\\toolchain");
  });
  it("sends a broken FRIDAY venv to setup:python, not to python.org", () => {
    const venv = next(
      mkRow("venv", "runtimes", { blocker: true, name: "Python .venv (FRIDAY runtime)" }),
    );
    expect(venv).toContain("node scripts/setup-python.cjs");
    expect(venv).not.toContain("python.org");
    expect(next(mkRow("python", "runtimes", { blocker: true, name: "Python" }))).toContain(
      "python.org",
    );
  });
});

describe("D03 the CUDA bundle rows", () => {
  it("builds one row per planned bundle in the gpu-libs phase, with a DLL probe per major", () => {
    const planRow = { id: "cuda13-libs", action: "install" };
    const missing = probes.gpuBundleRow("cuda13-libs", planRow, false);
    expect(missing).toMatchObject({
      id: "cuda13-libs",
      phase: "gpu-libs",
      ok: false,
      required: true,
    });
    expect(missing.found).toContain("fall back to the CPU");
    expect(probes.gpuBundleRow("cuda12-ort-libs", { action: "install" }, true)).toMatchObject({
      id: "cuda12-ort-libs",
      ok: true,
    });
    expect(probes.gpuBundleRow("cuda13-libs", { action: "defer" }, false)?.ok).toBe(true);
    expect(probes.gpuBundleProbeSource("cuda13-libs")).toContain("cudart64_13");
    expect(probes.gpuBundleProbeSource("cuda12-ort-libs")).toContain("cudart64_12");
    expect(probes.gpuBundleProbeSource("nothing")).toBe("");
    const src = fs.readFileSync(path.join(repo, "scripts/check-environment.cjs"), "utf8");
    expect(src).toContain("probes.GPU_BUNDLE_FILES");
  });
});

describe("D04 and D05 the phase of each row", () => {
  it("sends the llama.cpp and ONNX Runtime rows to the entry that can change them", () => {
    const envRow = (name: string, extra: Row = {}) =>
      probes.envRow(
        { name, ok: false, warn: true, group: "local-models", ...extra },
        { win: true },
      );
    const llama = envRow("llama.cpp backend (cuda, vulkan, cpu)");
    expect(llama.phase).toBe("engines");
    const entry = engine.CATALOGUE.find((e: Row) => e.matches(llama));
    expect(entry.id).toBe("engines");
    // a runner row gets the installer's own update as a further way; the other engine rows keep three
    expect(entry.rungs(ctxOf(), [llama]).some((r: Row) => /runners-status/.test(r.label))).toBe(
      true,
    );
    expect(entry.rungs(ctxOf(), []).some((r: Row) => /runners-status/.test(r.label))).toBe(false);
    const nvidiaOrt = envRow("ONNX Runtime build (cpu, gpu, directml)", { phase: "gpu-libs" });
    const gpu = engine.CATALOGUE.find((e: Row) => e.matches(nvidiaOrt));
    expect(gpu.id).toBe("gpu-libs");
    expect(gpu.rungs(ctxOf(), [nvidiaOrt]).length).toBe(gpu.rungs(ctxOf(), []).length + 1);
    expect(probes.planRowPhase("onnxruntime", { pcGpu: "nvidia" })).toBe("gpu-libs");
    expect(probes.planRowPhase("onnxruntime", { pcGpu: "" })).toBe("runtimes");
  });

  it("never sends the destination, place or Python repair rows to the toolchain installer", () => {
    for (const name of [
      "Install destinations",
      "Install places (inventory)",
      "Python runtime repair (Setup)",
    ]) {
      const row = probes.envRow({ name, ok: false, warn: true, group: "toolchain" }, { win: true });
      expect(row.phase, name).not.toBe("toolchain");
      const entry = engine.CATALOGUE.find((e: Row) => e.matches(row));
      expect(entry?.id, name).not.toBe("toolchain");
      const commands = entry
        .rungs(ctxOf(), [row])
        .flatMap((r: Row) => (r.steps || []).map((s: Row) => [s.cmd, ...s.args].join(" ")));
      expect(commands.join(" "), name).not.toMatch(/setup-windows\.ps1/);
    }
  });
});

describe("D06 ladders of genuinely different ways", () => {
  it("no two rungs of an entry share a command and environment, and the long ladders are real", () => {
    const rowsFor = (e: Row) => [
      mkRow("tool:git", e["phase"], { name: "Git" }),
      mkRow("node", e["phase"]),
    ];
    for (const entry of engine.CATALOGUE) {
      const rungs = entry.rungs(ctxOf(), rowsFor(entry));
      const signatures = rungs.map((r: Row) => engine.rungSignature(r));
      expect(new Set(signatures).size, entry.id).toBe(signatures.length);
    }
    const by = (id: string) => engine.CATALOGUE.find((e: Row) => e.id === id);
    const deps = by("deps").rungs(ctxOf(), []);
    expect(deps).toHaveLength(3);
    expect(JSON.stringify(deps[1])).toContain("cache");
    expect(JSON.stringify(deps[2])).toContain("node_modules.old-");
    const toolchain = by("toolchain").rungs(ctxOf(), [mkRow("git", "toolchain")]);
    expect(toolchain.some((r: Row) => (r.steps || []).some((s: Row) => s.cmd === "winget"))).toBe(
      true,
    );
    expect(by("models").rungs(ctxOf(), [mkRow("model:x", "ollama-models")])).toHaveLength(3);
    expect(by("voice").rungs(ctxOf(), [mkRow("voice:x", "voice-models")])).toHaveLength(2);
    for (const id of ["init-runtime", "registry", "runners", "training"])
      expect(by(id).rungs(ctxOf(), []).length, id).toBeGreaterThanOrEqual(2);
  });
});

describe("D07 the Windows state", () => {
  const answer = (table: Record<string, Row>) => (cmd: string, args: string[]) => {
    const key = `${cmd} ${args.join(" ")}`;
    const hit = Object.entries(table).find(([k]) => key.includes(k));
    return hit ? hit[1] : { status: 1, stdout: "", stderr: "" };
  };
  it("reads administrator, restart, installer busy and controlled folder access", () => {
    const run = answer({
      "whoami /groups": { status: 0, stdout: "Mandatory Label\\High Mandatory Level S-1-16-12288" },
      RebootPending: { status: 0, stdout: "" },
      PendingFileRenameOperations: { status: 0, stdout: "x" },
      TryOpenExisting: { status: 0, stdout: "busy" },
      EnableControlledFolderAccess: { status: 0, stdout: "1\n" },
    });
    const state = probes.windowsState({ run, platform: "win32" });
    expect(state).toMatchObject({
      admin: true,
      restartPending: true,
      restartHint: true,
      installerBusy: true,
      cfa: 1,
    });
    const ids = probes.windowsStateRows(state).map((r: Row) => r.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "admin-window",
        "restart-pending",
        "installer-busy",
        "controlled-folder-access",
      ]),
    );
    const restart = probes.windowsStateRows(state).find((r: Row) => r.id === "restart-pending");
    expect(restart.ok).toBe(false);
    const entry = engine.CATALOGUE.find((e: Row) =>
      e.matches({ ...restart, phase: "owner", id: "restart-pending" }),
    );
    expect(entry.id).toBe("precheck");
  });
  it("says nothing on another system, calls a PendingFileRenameOperations value a hint only, and a standard window standard", () => {
    expect(probes.windowsState({ platform: "linux" })).toMatchObject({
      admin: null,
      restartPending: null,
    });
    const hint = probes.windowsStateRows({
      admin: false,
      restartPending: false,
      restartHint: true,
    });
    expect(hint.find((r: Row) => r.id === "restart-hint")).toMatchObject({ ok: true, info: true });
    expect(hint.find((r: Row) => r.id === "admin-window")?.found).toBe("a standard window");
    expect(hint.some((r: Row) => r.id === "restart-pending")).toBe(false);
    expect(probes.CFA_MODES[2]).toBe("audit");
    expect(probes.RESTART_KEYS.servicing).toContain("RebootPending");
  });
  it("owns the words for a busy installer (1618)", () => {
    const rule = engine.UNFIXABLE.find((r: Row) => r.id === "installer-busy");
    expect(rule.test({ id: "installer-busy" })).toBe(true);
    expect(rule.why({})).toContain("1618");
  });
});

describe("D08 lock classification and one retry", () => {
  it("tells apart a synced folder, controlled folder access, an admin-owned folder and a plain permission error", () => {
    expect(
      engine.failureKind("EBUSY: resource busy, rename 'C:\\Users\\a\\OneDrive\\FRIDAY\\x'"),
    ).toBe("sync");
    expect(engine.failureKind("EPERM in Dropbox\\FRIDAY")).toBe("sync");
    expect(engine.failureKind("blocked by Controlled folder access")).toBe("cfa");
    expect(engine.failureKind("EACCES: permission denied, open 'C:\\ProgramData\\x'")).toBe(
      "elevated",
    );
    expect(engine.failureKind("EACCES: permission denied, mkdir 'D:\\x'")).toBe("perm");
    expect(engine.failureKind("EBUSY: resource busy or locked, rename")).toBe("av");
  });

  it("tries a lock error once more after the wait, then stops the ladder", async () => {
    const h = harness({
      spawn: () => ({ status: 1, stderrTail: "EBUSY: resource busy or locked, rename" }),
      after: () => ({ ok: false }),
    });
    const ledger = await engine.runFixes(
      [mkRow("electron-binary", "electron", { blocker: true })],
      ctxOf({ lockRetryMs: 15000 }),
      h.deps,
    );
    expect(h.sleep).toHaveBeenCalledTimes(1);
    expect(h.sleep).toHaveBeenCalledWith(15000);
    expect(h.calls).toHaveLength(2);
    expect(ledger.rows[0]?.next).toContain("Windows Security");
  });

  it("goes on with the next way after a plain permission error and stops on a synced folder", async () => {
    const perm = harness({
      spawn: () => ({ status: 1, stderrTail: "EACCES: permission denied, mkdir 'D:\\x'" }),
      after: () => ({ ok: false }),
    });
    await engine.runFixes([mkRow("electron-binary", "electron")], ctxOf(), perm.deps);
    expect(perm.calls).toHaveLength(2);
    const sync = harness({
      spawn: () => ({ status: 1, stderrTail: "EBUSY: rename C:\\Users\\a\\OneDrive\\FRIDAY\\x" }),
      after: () => ({ ok: false }),
    });
    const ledger = await engine.runFixes(
      [mkRow("electron-binary", "electron")],
      ctxOf(),
      sync.deps,
    );
    expect(sync.calls).toHaveLength(1);
    expect(ledger.rows[0]?.next).toContain("synced folder");
    const cfa = harness({
      spawn: () => ({ status: 1, stderrTail: "denied by Controlled folder access" }),
      after: () => ({ ok: false }),
    });
    const led2 = await engine.runFixes([mkRow("electron-binary", "electron")], ctxOf(), cfa.deps);
    expect(led2.rows[0]?.next).toContain("Ransomware protection");
    const elevated = harness({
      spawn: () => ({
        status: 1,
        stderrTail: "EACCES: permission denied, open 'C:\\Program Files\\x'",
      }),
      after: () => ({ ok: false }),
    });
    const led3 = await engine.runFixes(
      [mkRow("electron-binary", "electron")],
      ctxOf(),
      elevated.deps,
    );
    expect(led3.rows[0]?.next).toContain("administrator window");
  });
});

describe("D09 the drives and what FRIDAY left behind", () => {
  it("makes one row per budget drive and one for TEMP, each against the plan", () => {
    const rows = probes.driveChecks(
      [
        { drive: "system", role: "the system drive", freeGb: 11, needGb: 18, headroom: 1.3 },
        { drive: "friday", role: "the FRIDAY drive", freeGb: 120, needGb: 18.2, headroom: 1.3 },
      ],
      { tempFreeBytes: 1.2 * 1024 ** 3 },
    );
    expect(rows.map((r: Row) => [r.id, r.ok])).toEqual([
      ["disk:system", false],
      ["disk:friday", true],
      ["disk:temp", false],
    ]);
    expect(rows[0].found).toContain("11.0 GB free");
    expect(rows[0].want).toContain("18.0 GB");
  });

  it("stops walking a very large cache after the entry cap", () => {
    fs.mkdirSync(path.join(root, ".cache"), { recursive: true });
    const longAgo = new Date(Date.now() - 9 * 24 * 3600 * 1000);
    for (let i = 0; i < 30; i += 1) {
      const f = path.join(root, ".cache", `f${String(i).padStart(2, "0")}.part`);
      fs.writeFileSync(f, "x");
      fs.utimesSync(f, longAgo, longAgo);
    }
    expect(probes.scanLeftovers(root).parts).toHaveLength(30);
    const capped = probes.scanLeftovers(root, { maxEntries: 10 });
    expect(capped.parts.length).toBeLessThanOrEqual(10);
    expect(capped.parts.length).toBeGreaterThan(0);
  });

  it("removes only .venv.old-* and old .part files, shows the size first, and the disk row goes to the cleanup entry", async () => {
    fs.mkdirSync(path.join(root, ".venv.old-1"), { recursive: true });
    fs.writeFileSync(path.join(root, ".venv.old-1", "a.bin"), Buffer.alloc(2048));
    fs.mkdirSync(path.join(root, ".venv"), { recursive: true });
    fs.mkdirSync(path.join(root, ".cache"), { recursive: true });
    const old = path.join(root, ".cache", "model.bin.part");
    const fresh = path.join(root, ".cache", "new.bin.part");
    const keep = path.join(root, ".cache", "model.bin");
    for (const f of [old, fresh, keep]) fs.writeFileSync(f, "x");
    const longAgo = new Date(Date.now() - 9 * 24 * 3600 * 1000);
    fs.utimesSync(old, longAgo, longAgo);
    const scan = probes.scanLeftovers(root);
    expect(scan.venvs).toHaveLength(1);
    expect(scan.parts).toEqual([old]);
    expect(scan.bytes).toBeGreaterThan(2048);
    const leftRow = probes.leftoversRow(scan);
    expect(leftRow.phase).toBe("cleanup");
    expect(leftRow.found).toContain("1 set-aside Python folder");
    const diskRow = mkRow("disk:system", "cleanup", {
      name: "Free disk space: the system drive",
      found: "11 GB",
      want: "18 GB",
    });
    const entry = engine
      .planFixes([diskRow, mkRow("leftovers", "cleanup")])
      .map((p: Row) => p.entry.id);
    expect(entry).toEqual(["cleanup"]);
    const h = harness({ after: () => ({ ok: true }) });
    const ledger = await engine.runFixes([diskRow, mkRow("leftovers", "cleanup")], ctxOf(), {
      ...h.deps,
      scanLeftovers: probes.scanLeftovers,
      cleanLeftovers: probes.cleanLeftovers,
    });
    expect(ledger.rows.map((r: Row) => r.state)).toEqual(["FIXED", "FIXED"]);
    expect(fs.existsSync(path.join(root, ".venv.old-1"))).toBe(false);
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
    expect(fs.existsSync(keep)).toBe(true);
    expect(fs.existsSync(path.join(root, ".venv"))).toBe(true);
    expect(h.logs.join("\n")).toMatch(
      /cleaning what FRIDAY left: 1 set-aside Python folder\(s\), 1 old \.part file\(s\)/,
    );
  });

  it("a disk row with nothing of FRIDAY's to clean stays with the owner", () => {
    const row = mkRow("disk:friday", "owner", { found: "3 GB", want: "18 GB" });
    expect(engine.planFixes([row])[0]?.entry.id).toBe("precheck");
  });
});

describe("D10 the Ollama service", () => {
  it("keeps the server output in a log, applies the plan settings without FRIDAY_ROOT, and reads the log on failure", async () => {
    const logFile = path.join(root, "runtime", "logs", "ollama-serve.log");
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.writeFileSync(
      logFile,
      "starting\nError: listen tcp 127.0.0.1:11434: bind: address already in use\n",
    );
    const h = harness({ after: () => ({ ok: false }) });
    h.deps.poll.mockResolvedValue(false);
    const ledger = await engine.runFixes(
      [mkRow("ollama-running", "service")],
      ctxOf({ env: { LOCALAPPDATA: root } }),
      { ...h.deps, portHolder: () => "node.exe (pid 4242)" },
    );
    const first = h.calls[0]!;
    expect(first.opts["logFile"]).toBe(logFile);
    expect(first.opts["env"].OLLAMA_NUM_PARALLEL).toBe("1");
    expect(h.calls.some((c) => /ollama app\.exe$/.test(c.cmd))).toBe(true);
    expect(ledger.rows[0]?.why).toContain("port 11434 is held by node.exe (pid 4242)");
    expect(ledger.actions["service"].attempts).toHaveLength(3);
    // the first way's reason names the log's last lines
    expect(ledger.actions["service"].attempts[0].why).toContain("address already in use");
  });
});

describe("D11 step dependencies and a short verdict", () => {
  const stubEngine = (still: Row[]) => ({
    runFixes: async () => ({ rows: still, actions: {}, runId: "r" }),
    closingTable: () => "",
    blockersLeft: () => still.filter((r) => r.blocker).length,
  });
  it("makes init-runtime wait for the Python phase and names the real next action", async () => {
    const body = vi.fn(() => ({ status: 0 }));
    const lines: string[] = [];
    const pythonRow = mkRow("python-runtime", "runtimes", {
      name: "Python .venv",
      found: "missing",
      fix: "install Python 3.12 from https://www.python.org/downloads/windows/",
      blocker: true,
    });
    const steps = [
      { name: "environment", tier: "blocker", phases: ["runtimes"], needsProbe: true },
      {
        name: "runtime folders and database",
        tier: "blocker",
        phases: ["init-runtime"],
        needs: ["runtimes"],
        run: body,
      },
    ];
    const result = await doctor.runDoctor(
      steps,
      (l: string) => lines.push(l),
      { FRIDAY_RUN_ID: "d11" },
      {
        probe: async () => [pythonRow],
        engine: stubEngine([]),
        once: true,
        platform: "linux",
      },
    );
    expect(body).not.toHaveBeenCalled();
    const text = lines.join("\n");
    expect(text).toContain("waits for Python .venv");
    expect(text).toContain("python.org/downloads/windows");
    expect(result.ok).toBe(false);
  });

  it("prints a short verdict: the first three blockers and a count of the rest", async () => {
    const blockers = Array.from({ length: 8 }, (_, i) =>
      mkRow(`python:p${i}`, "runtimes", {
        name: `Package p${i}`,
        found: "missing",
        fix: `pip install p${i}`,
        blocker: true,
        setupStep: 4,
      }),
    );
    const lines: string[] = [];
    await doctor.runDoctor(
      [{ name: "environment", tier: "blocker", phases: ["runtimes"], needsProbe: true }],
      (l: string) => lines.push(l),
      { FRIDAY_RUN_ID: "d11b" },
      {
        probe: async () => blockers,
        engine: stubEngine([]),
        once: true,
        platform: "linux",
      },
    );
    const fail = lines.find((l) => l.startsWith("DOCTOR FAIL")) ?? "";
    expect(fail).toContain("8 blockers still broken");
    expect(fail).toContain("Package p2");
    expect(fail).not.toContain("Package p3");
    const verdict = lines.join(" ").replace(/\s+/g, " ");
    expect(verdict).toContain("+5 more");
    expect(verdict).toContain("+5 more; the full list is above");
    expect(verdict.length).toBeLessThan(2600);
  });
});

describe("D12 voice rows name the repair of their own phase", () => {
  it("looks the command up in the phase table", () => {
    expect(voiceStack.repairFor({ id: "ollama-setup", kind: "installer", phase: "engines" })).toBe(
      "node scripts/setup-python.cjs --phase engines",
    );
    expect(voiceStack.repairFor({ id: "stt-small", phase: "voice-models" })).toBe(
      "node scripts/setup-python.cjs --phase voice-models",
    );
    expect(voiceStack.repairFor({ id: "x", phase: "voice-packs" })).toContain(
      "--phase voice-packs",
    );
    expect(voiceStack.repairFor({ id: "y" })).toContain("--phase voice-models");
  });
  it("offline, an item that is not planned is a NOTICE that says so, never a FAIL", () => {
    const previous = process.env["FRIDAY_OFFLINE"];
    process.env["FRIDAY_OFFLINE"] = "1";
    try {
      const rows = voiceStack.inventory({ root: path.join(root, "none") });
      const setup = rows.filter(
        (r: Row) => r.layer === "setup" && /^(smart-turn|stt-base|ollama-setup)$/.test(r.name),
      );
      for (const r of setup) {
        if (r.state === "FAIL") throw new Error(`${r.name} failed offline`);
      }
      const missing = rows.filter(
        (r: Row) => r.layer === "setup" && /not planned now/.test(r.detail),
      );
      for (const r of missing) expect(r.state).toBe("WARN");
    } finally {
      if (previous === undefined) delete process.env["FRIDAY_OFFLINE"];
      else process.env["FRIDAY_OFFLINE"] = previous;
    }
  });
});

describe("D13 model file structure", () => {
  it("accepts a whole GGUF and names a truncated, empty, headerless or wrong-size one", () => {
    const good = path.join(root, "good.gguf");
    fs.writeFileSync(good, Buffer.concat([Buffer.from("GGUF"), Buffer.alloc(100)]));
    expect(probes.modelFileProblem(good)).toBe("");
    expect(probes.modelFileProblem(good, { bytes: 104 })).toBe("");
    expect(probes.modelFileProblem(good, { bytes: 4000 })).toContain("expected 4000");
    const cut = path.join(root, "cut.gguf");
    fs.writeFileSync(cut, "GGU");
    expect(probes.modelFileProblem(cut)).toContain("GGUF header");
    const empty = path.join(root, "empty.gguf");
    fs.writeFileSync(empty, "");
    expect(probes.modelFileProblem(empty)).toBe("the file is empty");
    expect(probes.modelFileProblem(path.join(root, "missing.gguf"))).toContain("not readable");
  });

  it("finds the broken ones under a folder, moves them aside (never deletes) and builds the row", () => {
    fs.mkdirSync(path.join(root, "models", "chat"), { recursive: true });
    const bad = path.join(root, "models", "chat", "model.gguf");
    fs.writeFileSync(bad, "not a gguf at all");
    fs.writeFileSync(
      path.join(root, "models", "chat", "ok.gguf"),
      Buffer.concat([Buffer.from("GGUF"), Buffer.alloc(8)]),
    );
    const broken = probes.brokenModelFiles(path.join(root, "models"));
    expect(broken.map((b: Row) => path.basename(b.file))).toEqual(["model.gguf"]);
    const row = probes.modelFilesRow(broken);
    expect(row).toMatchObject({ id: "model-files", phase: "local-models", ok: false });
    const moved = probes.moveBadAside(bad, { now: () => 123 });
    expect(moved).toBe(`${bad}.bad-123`);
    expect(fs.existsSync(moved)).toBe(true);
    expect(fs.existsSync(bad)).toBe(false);
    const models = engine.CATALOGUE.find((e: Row) => e.id === "models");
    const steps = models.steps(ctxOf(), [
      mkRow("model-files", "local-models"),
      mkRow("model-open:qwen3:4b", "ollama-models"),
    ]);
    expect(steps[0].args.join(" ")).toContain("moveBadAside");
    expect(steps.some((s: Row) => s.cmd === "ollama" && s.args.join(" ") === "pull qwen3:4b")).toBe(
      true,
    );
  });

  it("asks ollama show and reads its answer", () => {
    expect(probes.ollamaShowProblem("m", { run: () => ({ status: 0, stdout: "ok" }) })).toBe("");
    expect(
      probes.ollamaShowProblem("m", {
        run: () => ({ status: 1, stderr: "Error: no such file or directory\n" }),
      }),
    ).toContain("no such file");
    expect(
      probes.ollamaShowProblem("m", { run: () => ({ error: new Error("ENOENT") }) }),
    ).toBeNull();
  });
});

describe("D14 runners in a full run", () => {
  it("only reports in the build, updates in a full run on AC power and an open line, waits otherwise", () => {
    const run = vi.fn(() => ({ status: 0 }));
    doctor.runners({ once: true, run, env: {} });
    expect(run).toHaveBeenLastCalledWith(["--line"]);
    doctor.runners({ once: false, run, env: {}, allowed: () => ({ ok: true }) });
    expect(run).toHaveBeenLastCalledWith(["--update"]);
    const log = vi.fn();
    doctor.runners({
      once: false,
      run,
      env: {},
      allowed: () => ({ ok: false, why: "the PC is on battery" }),
      log,
    });
    expect(run).toHaveBeenLastCalledWith(["--line"]);
    expect(log.mock.calls[0]?.[0]).toContain("the PC is on battery");
  });
  it("reads battery and metered from the recorded plan", () => {
    const rec = (pc: Row) => () => JSON.stringify({ pc });
    expect(
      doctor.runnerUpdateAllowed(root, rec({ power: { batteryPresent: true, onAc: false } })).ok,
    ).toBe(false);
    expect(doctor.runnerUpdateAllowed(root, rec({ network: { metered: true } })).why).toContain(
      "metered",
    );
    expect(doctor.runnerUpdateAllowed(root, rec({ power: { onAc: true } })).ok).toBe(true);
    expect(
      doctor.runnerUpdateAllowed(root, () => {
        throw new Error("none");
      }).ok,
    ).toBe(true);
  });
});

describe("D15 hard time limits", () => {
  it("gives the long steps a limit and stops a sleeping child", () => {
    const src = fs.readFileSync(path.join(repo, "scripts/doctor.cjs"), "utf8");
    for (const step of [
      "init-runtime.cjs",
      "voice-smoke.cjs",
      "env-registry.cjs",
      "verify-deps.cjs",
      "stage-toolchain.cjs",
    ]) {
      expect(src, step).toContain(`node("${step}"`);
      expect(src, step).toMatch(new RegExp(`"${step.replace(".", "\\.")}": \\d+ \\* 60_000`));
    }
    const script = path.join(root, "sleep.cjs");
    fs.writeFileSync(script, "setTimeout(() => {}, 60000);");
    const rel = path.relative(path.join(repo, "scripts"), script);
    const began = Date.now();
    const result = doctor.node(rel, [], "sleeping", { reason: false, hardMs: 1500 })();
    expect(Date.now() - began).toBeLessThan(30000);
    expect(result.status).not.toBe(0);
    expect(String(result.error)).toContain("stopped after");
  }, 40000);
});

describe("D17 pip check on a GPU or DirectML ONNX Runtime PC", () => {
  it("does not count the expected 'requires onnxruntime, which is not installed' as a conflict", () => {
    const gpuOnly = probes.pipCheckRow("python", {
      run: () => ({
        status: 1,
        stdout:
          "chromadb 1.5.9 requires onnxruntime, which is not installed.\nfaster-whisper 1.2.1 requires onnxruntime, which is not installed.\n",
      }),
    });
    expect(gpuOnly?.ok).toBe(true);
    const mixed = probes.pipCheckRow("python", {
      run: () => ({
        status: 1,
        stdout:
          "chromadb 1.5.9 requires onnxruntime, which is not installed.\na 1.0 requires b, which is not installed.\n",
      }),
    });
    expect(mixed?.ok).toBe(false);
    expect(mixed?.found).toContain("a 1.0 requires b");
    // a failing pip check that printed nothing is still a failure
    expect(probes.pipCheckRow("python", { run: () => ({ status: 1, stdout: "" }) })?.ok).toBe(
      false,
    );
  });
});

describe("D11 a notice of a needed phase does not hold the next step back", () => {
  it("runs the step when the only open row of its needed phase is a notice", async () => {
    const body = vi.fn(() => ({ status: 0 }));
    const notice = mkRow("python-repair-pending", "runtimes", {
      name: "Python runtime repair (Setup)",
      found: "pending",
      required: false,
      blocker: false,
    });
    const lines: string[] = [];
    const result = await doctor.runDoctor(
      [
        { name: "environment", tier: "blocker", phases: ["runtimes"], needsProbe: true },
        {
          name: "runtime folders and database",
          tier: "blocker",
          phases: ["init-runtime"],
          needs: ["runtimes"],
          run: body,
        },
      ],
      (l: string) => lines.push(l),
      { FRIDAY_RUN_ID: "d11n" },
      {
        probe: async () => [notice],
        engine: {
          runFixes: async () => ({ rows: [], actions: {}, runId: "r" }),
          closingTable: () => "",
          blockersLeft: () => 0,
        },
        once: true,
        platform: "linux",
      },
    );
    expect(body).toHaveBeenCalled();
    expect(lines.join("\n")).not.toContain("waits for");
    expect(result).toBeTruthy();
  });
});

describe("D17 present but broken", () => {
  it("reads pip check, a Store stub python, a stale git lock", () => {
    expect(
      probes.pipCheckRow("python", {
        run: () => ({ status: 0, stdout: "No broken requirements found." }),
      })?.ok,
    ).toBe(true);
    const broken = probes.pipCheckRow("python", {
      run: () => ({ status: 1, stdout: "a 1.0 has requirement b>=2, but you have b 1.0." }),
    });
    expect(broken).toMatchObject({ ok: false, phase: "runtimes" });
    const invalid = probes.pipCheckRow("python", {
      run: () => ({ status: 0, stderr: "WARNING: Ignoring invalid distribution ~umpy" }),
    });
    expect(invalid?.ok).toBe(false);
    expect(invalid?.found).toContain("~umpy");
    expect(probes.pipCheckRow("", {})).toBeNull();
    expect(
      probes.pathPythonRow("C:\\Users\\a\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe")?.ok,
    ).toBe(false);
    expect(probes.pathPythonRow("C:\\Python312\\python.exe")).toBeNull();
    fs.mkdirSync(path.join(root, ".git"), { recursive: true });
    fs.writeFileSync(path.join(root, ".git", "index.lock"), "");
    expect(probes.indexLockRow({ repo: root, gitRunning: () => false })).toMatchObject({
      id: "git-index-lock",
      ok: false,
    });
    expect(probes.indexLockRow({ repo: root, gitRunning: () => true })).toBeNull();
    expect(probes.indexLockRow({ repo: path.join(root, "nope") })).toBeNull();
    const rule = engine.UNFIXABLE.find((r: Row) => r.id === "git-index-lock");
    expect(rule.test({ id: "git-index-lock" })).toBe(true);
  });
});

describe("D18 the NVIDIA display driver entry", () => {
  const driver = mkRow("gpu-driver", "gpu-driver", {
    name: "Graphics driver (display)",
    found: "driver 470",
    advice: "https://www.nvidia.com/Download/index.aspx",
  });
  it("runs ensure-gpu-driver in an administrator window and treats exit 10 as a restart for the owner", async () => {
    const fixed = harness();
    const led = await engine.runFixes([driver], ctxOf({ admin: true }), fixed.deps);
    expect(fixed.calls[0]?.args.join(" ")).toMatch(/ensure-gpu-driver\.cjs --admin 1$/);
    expect(led.rows[0]?.state).toBe("FIXED");
    const restart = harness({
      spawn: () => ({ status: 10, stderrTail: "" }),
      after: () => ({ ok: false }),
    });
    const led2 = await engine.runFixes([driver], ctxOf({ admin: true }), restart.deps);
    expect(led2.rows[0]).toMatchObject({
      state: "NEEDS YOU",
      next: "restart Windows, then start the build",
    });
  });
  it("a standard window is NEEDS YOU with the exact command and the vendor page; AMD and Intel stay with the maker", async () => {
    const h = harness();
    const led = await engine.runFixes([driver], ctxOf({ admin: false }), h.deps);
    expect(h.calls).toHaveLength(0);
    expect(led.rows[0]?.state).toBe("NEEDS YOU");
    expect(led.rows[0]?.next).toContain("ensure-gpu-driver.cjs --admin 1");
    expect(led.rows[0]?.next).toContain("nvidia.com");
    const amd = mkRow("gpu-driver", "owner", { name: "Graphics driver (display)", found: "old" });
    expect(engine.planFixes([amd])[0]?.entry.id).toBe("precheck");
    expect(probes.planRowPhase("gpu-driver", { pcGpu: "nvidia" })).toBe("gpu-driver");
    expect(probes.planRowPhase("gpu-driver", { pcGpu: "" })).toBe("owner");
  });
});

describe("D19 labels and the proxy probe", () => {
  it("probes through the app network stack when a proxy is set and says nothing about a proxy when it is off", () => {
    const run = vi.fn(() => ({
      status: 0,
      stdout: JSON.stringify({ "github.com": { state: "up", ms: 5 } }),
    }));
    const out = probes.reachSync(["github.com"], {
      env: { HTTPS_PROXY: "http://proxy:3128" },
      run,
      memo: new Map(),
    });
    expect(out["github.com"].state).toBe("up");
    const off = probes.reachSync(["github.com"], {
      env: { HTTPS_PROXY: "http://proxy:3128", FRIDAY_REACH_PROBE: "0" },
      memo: new Map(),
    });
    expect(off["github.com"]).toMatchObject({ state: "unchecked", reason: "probe off" });
    expect(JSON.stringify(off)).not.toMatch(/proxy/);
  });
  it("heads the voice table with files on disk and engine installers", () => {
    const lines = voiceStack.stackLines(
      [
        { layer: "disk", name: "stt-small", state: "WARN", detail: "missing" },
        { layer: "disk", name: "ollama-setup", state: "WARN", detail: "missing", engine: true },
      ],
      { width: 100 },
    );
    const text = lines.join("\n");
    expect(text).toContain("[files on disk]");
    expect(text).toContain("[engine installers]");
    expect(text).not.toContain("[disk]");
  });
});
