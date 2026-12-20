/**
 * Build-time agent toolkit: portable command-line tools land in the FRIDAY
 * folder before the EXE is built, through the Install Manager's own job. No
 * network and no installs here: the toolchain is a stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { writeCommandStub } from "./helpers/platform-command";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));
const pipeline = require_(path.join(root, "scripts/build-pipeline.cjs"));

type Row = {
  id: string;
  action: string;
  from?: string;
  to?: string;
  version?: string;
  note?: string;
};

describe("agent toolkit manifest", () => {
  it("names only tools the Install Manager can install, and has no size cap", () => {
    // The shipped extension rows (config/install-extensions.json) are part of the catalog.
    toolchain.syncExtensions("");
    const ids = new Set(toolchain.TOOLS.map((tool: { id: string }) => tool.id));
    expect(manifest.maxPrefetchBytes).toBeUndefined();
    for (const entry of [...manifest.prefetch, ...manifest.onDemand]) {
      // `catalog` names the row when it differs from the tool id (ffprobe ships inside the FFmpeg row).
      expect(ids.has(entry.id) || ids.has(entry.catalog), entry.id).toBe(true);
    }
    // No two default entries resolve to one Install Manager row (a second name for FFmpeg would install and report it twice).
    const rows = manifest.prefetch.map(
      (row: { id: string; catalog?: string }) => row.catalog || row.id,
    );
    expect(new Set(rows).size, "two prefetch entries name one catalog row").toBe(rows.length);
    // ffprobe ships in the FFmpeg package: it is a probe of the FFmpeg entry, never an entry of its own.
    expect(manifest.prefetch.some((row: { id: string }) => row.id === "ffprobe")).toBe(false);
    const ffmpeg = manifest.prefetch.find((row: { id: string }) => row.id === "FFmpeg");
    expect(ffmpeg?.probe?.also?.[0]).toMatchObject({ name: "ffprobe", args: ["-version"] });
    for (const entry of manifest.prefetch) expect(entry.why, entry.id).toBeTruthy();
    // A row name in the Install Manager list that differs from the tool id is declared, not guessed.
    expect(manifest.prefetch.find((row: { id: string }) => row.id === "uv (Python)")?.catalog).toBe(
      "uv",
    );
  });

  it("installs the heavy tools FRIDAY's features need before the build, whatever their size", () => {
    const wanted = new Set(manifest.prefetch.map((row: { id: string }) => row.id));
    for (const id of [
      "Docker Desktop",
      "WSL 2",
      "Sandbox runner (Windows Sandbox)",
      "Git",
      "CMake",
      "Go",
      "Rust",
      "OpenJDK (Temurin)",
      "ripgrep",
      "FFmpeg",
    ]) {
      expect(wanted.has(id), id).toBe(true);
    }
    const order = manifest.prefetch.map((row: { id: string }) => row.id);
    expect(order.indexOf("WSL 2")).toBeLessThan(order.indexOf("Docker Desktop"));
  });

  it("marks the administrator tools, and keeps the CUDA Toolkit and the Vulkan SDK out of setup as Install Manager rows", () => {
    const by = Object.fromEntries(manifest.prefetch.map((row: { id: string }) => [row.id, row]));
    for (const id of ["Docker Desktop", "WSL 2", "Sandbox runner (Windows Sandbox)"]) {
      expect(by[id].elevated, id).toBe(true);
    }
    // R10: nothing runs nvcc and llama.cpp's Vulkan build needs only the driver, so setup carries neither.
    for (const id of ["CUDA Toolkit", "Vulkan SDK"]) {
      expect(by[id], id).toBeUndefined();
      const row = manifest.onDemand.find((r: { id: string }) => r.id === id);
      expect(row.verdict, id).toBe("ON-DEMAND");
      expect(row.reason, id).toBeTruthy();
      expect(row.install, id).toBeTruthy();
    }
    expect(manifest.onDemand.find((r: { id: string }) => r.id === "CUDA Toolkit").requires).toBe(
      "nvidia-gpu",
    );
    expect(manifest.onDemand.find((r: { id: string }) => r.id === "CUDA Toolkit").reason).toContain(
      "nvcc",
    );
  });

  it("has no optional tier: no `optional` list, no optional flag, no OPTIONAL verdict", () => {
    expect(manifest.optional).toBeUndefined();
    for (const row of [...manifest.prefetch, ...manifest.onDemand]) {
      expect(row.optional, row.id).toBeUndefined();
      expect(row.optionalReason, row.id).toBeUndefined();
      expect(row.verdict, row.id).not.toBe("OPTIONAL");
    }
    expect(Object.keys(manifest.verdicts)).toEqual(["DEFAULT", "ON-DEMAND"]);
  });

  it("leaves only models and the runners a model needs for later, by kind", () => {
    const prefetched = new Set(manifest.prefetch.map((row: { id: string }) => row.id));
    for (const entry of manifest.onDemand) {
      expect(prefetched.has(entry.id), entry.id).toBe(false);
      expect(entry.reason, entry.id).toBeTruthy();
    }
    for (const id of ["Hugging Face runner", "PyTorch (CUDA)", "vLLM"]) {
      expect(
        manifest.onDemand.some((row: { id: string }) => row.id === id),
        id,
      ).toBe(true);
    }
  });

  it("gives the portable fallbacks a vendor feed so a missing winget does not stop an install", () => {
    for (const id of ["ripgrep", "uv (Python)", "CMake", "Ninja"]) {
      expect(vendor.hasFeed(id), id).toBe(true);
    }
  });
});

describe("toolkit plan", () => {
  const detected = {
    ripgrep: { installed: true, version: "14.1.0" },
    "jq (JSON)": { installed: true, version: "1.7.1" },
    Ninja: { installed: false },
  };
  const latest = { ripgrep: "15.1.0", "jq (JSON)": "1.7.1" };
  const get = (rows: Row[], id: string) => rows.find((row) => row.id === id);

  it("installs what is missing, updates what is older, and keeps what is current", () => {
    const rows = toolkit.toolkitPlan({ detected, latest }) as Row[];
    expect(get(rows, "ripgrep")).toMatchObject({ action: "update", from: "14.1.0", to: "15.1.0" });
    expect(get(rows, "jq (JSON)")).toMatchObject({ action: "keep", version: "1.7.1" });
    expect(get(rows, "Ninja")?.action).toBe("install");
    expect(get(rows, "Docker Desktop")?.action).toBe("install");
  });

  it("only reports an update when updates are switched off, and never claims one it cannot see", () => {
    const rows = toolkit.toolkitPlan({ detected, latest, update: false }) as Row[];
    expect(get(rows, "ripgrep")?.action).toBe("outdated");
    const unknown = toolkit.toolkitPlan({ detected, latest: {} }) as Row[];
    expect(get(unknown, "ripgrep")?.action).toBe("keep");
  });

  it("keeps the CUDA Toolkit out of the plan, and still reads an installed one as a tool to keep and update", () => {
    const rows = toolkit.toolkitPlan({ detected: {} }) as Row[];
    expect(get(rows, "CUDA Toolkit")).toBeUndefined();
    const cuda = manifest.onDemand.find((row: { id: string }) => row.id === "CUDA Toolkit");
    // The generic GPU row still waits for the driver when someone hands the entry in (an Install Manager flow).
    expect(
      get(toolkit.toolkitPlan({ entries: [cuda], detected: {} }) as Row[], "CUDA Toolkit")?.action,
    ).toBe("skip");
  });

  it("skips only the administrator tools for a quick build, and keeps ones already installed", () => {
    const quick = toolkit.toolkitPlan({
      detected: { "Docker Desktop": { installed: true, version: "4.0" } },
      elevated: false,
    }) as Row[];
    expect(get(quick, "WSL 2")?.action).toBe("skip");
    expect(get(quick, "Docker Desktop")?.action).toBe("keep");
    expect(get(quick, "Git")?.action).toBe("install");
  });

  it("compares dotted versions without being fooled by text", () => {
    expect(toolkit.newer("v15.1.0", "14.1.0")).toBe(true);
    expect(toolkit.newer("1.10", "1.9")).toBe(true);
    expect(toolkit.newer("1.7.1", "1.7.1")).toBe(false);
    expect(toolkit.newer("", "1.0")).toBe(false);
    expect(toolkit.newer("unknown", "1.0")).toBe(false);
  });
});

describe("toolkit run", () => {
  // A fresh in-memory ledger per test, so no run writes under a C:/friday folder on this machine.
  // The verified-stamp store is injected too: on a real Windows PC (and the hosted runner) "C:/friday" is a real
  // folder, so a stamp written by an earlier test or run would turn the step into the one-line "verified a moment ago".
  const noStamps = () => ({
    fresh: () => null,
    tally: () => undefined,
    record: () => undefined,
  });
  const freshWin = () => ({
    platform: "win32",
    env: { CI: "", GITHUB_ACTIONS: "" },
    ledger: toolkit.memoryLedger(),
    stamps: noStamps(),
  });
  let win = freshWin();
  beforeEach(() => {
    win = freshWin();
  });

  function fakeToolchain(installed: Record<string, string>, latest: Record<string, string> = {}) {
    const jobs: { id: string; action: string; root: string }[] = [];
    return {
      jobs,
      detectTools: async () => ({
        tools: Object.entries(installed).map(([id, version]) => ({ id, installed: true, version })),
      }),
      wingetUpgrades: async () => ({}),
      toolById: (id: string) => ({ id }),
      latestFor: async (tool: { id: string }) => latest[tool.id] ?? null,
      runJob: async (
        job: { id: string; action: string; root: string },
        emit: (e: unknown) => void,
      ) => {
        jobs.push(job);
        emit({ id: job.id, phase: "Running", line: "downloading" });
        emit({ id: job.id, progress: 100 });
        return { ok: job.id !== "Ninja" };
      },
    };
  }

  const progressLine = (id: string, event: { progress: number }) => `${id} ${event.progress}%`;

  it("does not download what is already installed and updates what is outdated", async () => {
    const all = Object.fromEntries(
      manifest.prefetch.map((row: { id: string }) => [
        row.id,
        row.id === ".NET SDK" ? "10.0.100" : "1.0.0",
      ]),
    );
    const stub = fakeToolchain(all, { ripgrep: "2.0.0" });
    const lines: string[] = [];
    const rows = await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      env: { ...win.env, FRIDAY_VERBOSE: "1" },
      toolchain: stub,
      progressLine,
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs).toEqual([{ id: "ripgrep", action: "update", root: "C:/friday" }]);
    expect(rows.filter((row: { downloaded: boolean }) => row.downloaded)).toHaveLength(1);
    expect(lines.join("\n")).toMatch(/Git +\[#{24}\] KEPT {2}1\.0\.0 {2}already installed/);
    // Without the verbose switch a reused tool prints no row.
    const quiet: string[] = [];
    await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      toolchain: fakeToolchain(all, { ripgrep: "2.0.0" }),
      progressLine,
      log: (l: string) => quiet.push(l),
    });
    expect(quiet.join("\n")).not.toMatch(/Git +\[#{24}\] KEPT/);
    expect(lines.join("\n")).not.toContain("already installed; not downloaded again");
    expect(lines.join("\n")).toContain("updating ripgrep 1.0.0 -> 2.0.0");
    // The progress is the download board's row, and the closing row names where the tool came from.
    expect(lines.join("\n")).toMatch(/ripgrep +\[#{24}\] DONE/);
    expect(lines.join("\n")).toMatch(/ripgrep +\[#{24}\] DONE {2}2\.0\.0 {2}.*official installer/);
  });

  it("counts only real downloads as fetched: an update that changed nothing is unchanged, and the header does not promise it", async () => {
    const all = Object.fromEntries(
      manifest.prefetch.map((row: { id: string }) => [
        row.id,
        row.id === ".NET SDK" ? "10.0.100" : "1.0.0",
      ]),
    );
    const stub = fakeToolchain(all, {
      ripgrep: "2.0.0",
      bat: "2.0.0",
      "Android Platform Tools (adb)": "2.0.0",
    });
    stub.runJob = async (job: { id: string; action: string; root: string }, emit) => {
      stub.jobs.push(job);
      emit({ id: job.id, phase: "Running", line: "downloading" });
      emit({ id: job.id, progress: 100 });
      return job.id === "ripgrep"
        ? { ok: true, probe: { version: "2.0.0" } }
        : { ok: true, upToDate: true, probe: { version: "1.0.0" } };
    };
    const lines: string[] = [];
    const rows = await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      toolchain: stub,
      progressLine,
      log: (l: string) => lines.push(l),
    });
    const text = lines.join("\n");
    const byId = (id: string) => rows.find((row: { id: string }) => row.id === id);
    expect(byId("ripgrep")).toMatchObject({ downloaded: true });
    expect(byId("bat")).toMatchObject({ ok: true, downloaded: false, unchanged: true });
    expect(byId("Android Platform Tools (adb)")).toMatchObject({
      downloaded: false,
      unchanged: true,
    });
    expect(text).toMatch(/agent toolkit done: 1 fetched, 2 unchanged, /);
    // The header promises what can be fetched; the winget-only update is named apart.
    expect(text).toMatch(
      /2 to fetch \(.*\), 1 winget-only update \(Android Platform Tools \(adb\)\)/,
    );
    // adb says the real reason, not "not in winget yet".
    expect(text).toMatch(
      /Android Platform Tools \(adb\) 1\.0\.0 is the newest version winget offers; 2\.0\.0 is out, but the vendor publishes no SHA-256/,
    );
    expect(text).toMatch(
      /bat 1\.0\.0 is the newest version winget offers; 2\.0\.0 is not in winget yet and no official release feed/,
    );
  });

  it("gives each winget-only tool its own reason: adb has no vendor SHA-256, the CUDA Toolkit is notify only", () => {
    const adb = toolkit.wingetOnlyReason("Android Platform Tools (adb)");
    const cuda = toolkit.wingetOnlyReason("CUDA Toolkit");
    expect(adb).toMatch(/vendor publishes no SHA-256/);
    expect(cuda).toMatch(/notify only/);
    expect(cuda).not.toMatch(/SHA-256|zip/);
    expect(toolkit.wingetOnlyReason("ripgrep")).toBe("");
  });

  it("installs every missing tool with progress and warns before an administrator one", async () => {
    const stub = fakeToolchain({});
    const lines: string[] = [];
    const rows = await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      toolchain: stub,
      progressLine,
      log: (l: string) => lines.push(l),
    });
    const ids = stub.jobs.map((job) => job.id);
    expect(ids).toContain("Docker Desktop");
    expect(ids).toContain("Sandbox runner (Windows Sandbox)");
    expect(ids).not.toContain("CUDA Toolkit");
    expect(stub.jobs.every((job) => job.action === "install")).toBe(true);
    expect(rows.find((row: { id: string }) => row.id === "Ninja")).toMatchObject({ ok: false });
    const text = lines.join("\n");
    expect(text).toContain("Docker Desktop needs administrator rights");
    // A tool this PC does not carry prints no row at all (R10): no skipped, optional or later wording.
    expect(text).not.toMatch(/\bskipped\b|\boptional\b|\blater\b|on demand/i);
    expect(text).not.toContain("CUDA Toolkit");
    expect(text).toContain("Ninja was not installed");
    // A tool that could not be installed is named with the way forward (strict mode fails the step on it; by default it is a notice).
    const report = toolkit.failureReport(rows).join("\n");
    expect(report).toContain("ACTION REQUIRED");
    expect(report).toContain("Ninja");
    expect(report).toContain("npm run setup:toolkit");
    expect(text).toContain("no size limit");
    // The Install Manager rows are not part of the plan: the quiet decisions carry them, the output does not.
    expect(text).not.toMatch(/Hugging Face runner/);
    expect(
      rows.decisions.find((row: { id: string }) => row.id === "Hugging Face runner"),
    ).toMatchObject({ role: "tool", reason: expect.stringContaining("Install Manager: ") });
    expect(text).toContain("agent toolkit done:");
  });

  it("does not install the CUDA Toolkit on a PC with an NVIDIA driver: it is an Install Manager row, recorded only as a decision", async () => {
    const stub = fakeToolchain({ "NVIDIA Driver": "560.1" });
    const lines: string[] = [];
    const rows = await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      toolchain: stub,
      progressLine,
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs.map((job) => job.id)).not.toContain("CUDA Toolkit");
    expect(rows.find((row: { id: string }) => row.id === "CUDA Toolkit")).toBeUndefined();
    expect(lines.join("\n")).not.toContain("CUDA Toolkit");
    expect(rows.decisions.find((row: { id: string }) => row.id === "CUDA Toolkit")).toMatchObject({
      role: "tool",
      reason: expect.stringContaining("nvcc"),
    });
  });

  // The JSON of `prefetch-models.cjs --plan --json` for a PC with an NVIDIA card (what the CUDA Toolkit gate reads).
  const gpuPlan = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
    required: [{ id: "cuda-libs", kind: "runtime-pack", action: "install" }],
    skipped: [],
    pc: {
      gpu: { name: "RTX 3060", vramGb: 12, computeCap: 8.6, driver: "560.1" },
      cudaDriver: true,
      diskFreeGb: 400,
      ...over,
    },
    ...extra,
  });

  it("the CUDA Toolkit gate is pure and reads the plan of this PC, never the driver alone", () => {
    const entry = { approxBytes: 3 * 1024 ** 3 };
    expect(toolkit.cudaToolkitGate(gpuPlan(), entry)).toEqual({ ok: true, reason: "" });
    expect(toolkit.cudaToolkitGate(gpuPlan({ diskFreeGb: null }), entry).ok).toBe(true);
    expect(toolkit.cudaToolkitGate(gpuPlan({ diskFreeGb: 4 }), entry).ok).toBe(false);
    expect(toolkit.cudaToolkitGate(null, entry).ok).toBe(false);
    expect(toolkit.cudaToolkitGate({}, entry).ok).toBe(false);
  });

  it("reports a pending restart without stopping the build", async () => {
    const stub = fakeToolchain({});
    const real = stub.runJob;
    stub.runJob = async (job, emit) => {
      const out = await real(job, emit);
      return job.id === "WSL 2" ? { ...out, restartRequired: true } : out;
    };
    const lines: string[] = [];
    const rows = await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      toolchain: stub,
      progressLine,
      log: (l: string) => lines.push(l),
    });
    expect(rows.find((row: { id: string }) => row.id === "WSL 2")).toMatchObject({
      restartRequired: true,
    });
    expect(lines.join("\n")).toContain("WSL 2 asks for a restart");
    // A restart asked for is a notice, not a failure: the later tools are still installed.
    expect(lines.join("\n")).toContain("RESTART WINDOWS once to finish: WSL 2");
    expect(stub.jobs.map((job) => job.id)).toContain("Docker Desktop");
  });

  it("turns a throwing install into a failed row and a notice-only step, never an uncaught crash", async () => {
    const stub = fakeToolchain({});
    stub.runJob = async () => {
      throw new Error("winget exploded");
    };
    const rows = await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      toolchain: stub,
      progressLine,
      log: () => {},
    });
    const tried = rows.filter((row: { skipped?: boolean }) => !row.skipped);
    expect(tried.length).toBeGreaterThan(10);
    expect(tried.every((row: { ok: boolean }) => row.ok === false)).toBe(true);
    expect(toolkit.failureReport(rows).length).toBeGreaterThan(tried.length);
    // A tool that did not install is a notice: the step exits 0 unless the owner opts in to strict mode.
    expect(toolkit.strict({})).toBe(false);
    expect(toolkit.strict({ FRIDAY_PREFETCH_TOOLKIT_STRICT: "0" })).toBe(false);
    expect(toolkit.strict({ FRIDAY_PREFETCH_TOOLKIT_STRICT: "1" })).toBe(true);
    expect(toolkit.strict({ FRIDAY_SETUP_STRICT: "1" })).toBe(true);
  });

  it("records every tool that did not install as one notice, clears it when the tool verifies, and says so in one line", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-toolnotice-"));
    try {
      const lines: string[] = [];
      const rows = [
        { id: "aria2", ok: false, error: "winget exploded" },
        { id: "Git", ok: true, downloaded: false },
      ];
      const recorded = toolkit.recordToolNotices(rows, {
        root: dir,
        log: (l: string) => lines.push(l),
      });
      expect(recorded.map((entry: { id: string }) => entry.id)).toEqual(["tool:aria2"]);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("NOTICE");
      expect(lines[0]).toContain("Not a stop");
      const file = JSON.parse(
        readFileSync(path.join(dir, "runtime", "setup-notices.json"), "utf8"),
      );
      expect(file.notices[0]).toMatchObject({
        id: "tool:aria2",
        kind: "tool",
        installManagerId: "aria2",
        repair: "npm run setup:toolkit",
      });
      toolkit.recordToolNotices([{ id: "aria2", ok: true, downloaded: true }], {
        root: dir,
        log: () => {},
      });
      const after = JSON.parse(
        readFileSync(path.join(dir, "runtime", "setup-notices.json"), "utf8"),
      );
      expect(after.notices).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves with exit 0 on a failed tool by default, and with exit 1 only in strict mode (source)", () => {
    const src = readFileSync(path.join(root, "scripts/prefetch-toolkit.cjs"), "utf8");
    expect(src).toContain("leave(lines.length && strict() ? 1 : 0)");
    expect(src).toContain("recordToolNotices(rows, { root: picked.root })");
    expect(src).toContain("if (strict()) for (const line of lines) console.error(line)");
  });

  it("an update is shadowed only when the file PATH finds first answers older than the release", async () => {
    const all = Object.fromEntries(
      manifest.prefetch.map((row: { id: string }) => [
        row.id,
        row.id === ".NET SDK" ? "10.0.100" : "1.0.0",
      ]),
    );
    all["SQLite"] = "3.53.4";
    const wingetCopyDir = path.join(tmpdir(), "winget", "SQLite.SQLite_x");
    const sqliteFile = path.join(wingetCopyDir, "sqlite3.exe");
    const pathAnswer = (version: string) => ({
      env: { ...win.env, PATH: wingetCopyDir },
      exists: (file: string) => file === sqliteFile,
      run: () => version + " 2026-12-01 abcdef",
    });
    const stub = fakeToolchain(all, { SQLite: "3.55.0" });
    const lines: string[] = [];
    async function once(version: string) {
      lines.length = 0;
      await toolkit.prefetchToolkit(path.join(tmpdir(), "friday-shadow"), {
        ...win,
        ...pathAnswer(version),
        ledger: toolkit.memoryLedger(),
        toolchain: stub,
        progressLine,
        log: (l: string) => lines.push(l),
      });
      return lines.join("\n").replace(/\n\s+/g, " ");
    }
    // The probe still says 3.53.4 (another copy), but the file PATH finds first is 3.55.0: not shadowed.
    expect(await once("3.55.0")).not.toMatch(/shadowed/);
    // The first file really is older: shadowed, and the message names that file and its version.
    const text = await once("3.53.4");
    expect(text).toMatch(
      /shadowed +SQLite +3\.53\.4 +3\.55\.0 is installed, but 3\.53\.4 is found first on PATH/,
    );
    expect(text).toContain(sqliteFile);
  });

  it("tries a newer release once: a shadowed update whose copy is still there is not downloaded on the next run", async () => {
    const all = Object.fromEntries(
      manifest.prefetch.map((row: { id: string }) => [
        row.id,
        row.id === ".NET SDK" ? "10.0.100" : "1.0.0",
      ]),
    );
    const stub = fakeToolchain(all, { CMake: "2.0.0" });
    const lines: string[] = [];
    // The older copy is first on PATH; the release sits in winget's Links folder and cannot be put first.
    const oldDir = path.join(path.sep, "pf", "cmake-old");
    const links = path.join(path.sep, "la", "Microsoft", "WinGet", "Links");
    const copies: Record<string, string> = {
      [path.join(oldDir, "cmake")]: "1.0.0",
      [path.join(links, "cmake")]: "2.0.0",
    };
    const run = () =>
      toolkit.prefetchToolkit("C:/friday", {
        ...win,
        env: { ...win.env, PATH: oldDir, LOCALAPPDATA: path.join(path.sep, "la") },
        exists: (file: string) => file in copies,
        run: (exe: string) => `cmake version ${copies[exe]}`,
        installedBin: () => null,
        managedPath: {
          preferManaged: () => false,
          withFirstPath: (p: string) => p,
        },
        toolchain: stub,
        progressLine,
        log: (l: string) => lines.push(l),
      });
    await run();
    expect(stub.jobs.map((job) => job.id)).toEqual(["CMake"]);
    // The scan still sees 1.0.0 afterwards: the older copy is first on PATH.
    expect(lines.join("\n").replace(/\n\s+/g, " ")).toMatch(
      /shadowed +CMake +1\.0\.0 +2\.0\.0 is installed, but 1\.0\.0 is found first on PATH/,
    );
    lines.length = 0;
    await run();
    await run();
    expect(stub.jobs.map((job) => job.id)).toEqual(["CMake"]);
    expect(lines.join("\n").replace(/\n\s+/g, " ")).toMatch(
      /kept +CMake +1\.0\.0 +2\.0\.0 was tried before/,
    );
    // A still newer release is a new attempt.
    const next = fakeToolchain(all, { CMake: "3.0.0" });
    await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      toolchain: next,
      progressLine,
      log: () => {},
    });
    expect(next.jobs.map((job) => job.id)).toEqual(["CMake"]);
  });

  it("the 'tried before' note names what really happened last time", async () => {
    const all = Object.fromEntries(
      manifest.prefetch.map((row: { id: string }) => [
        row.id,
        row.id === ".NET SDK" ? "10.0.100" : "1.0.0",
      ]),
    );
    const note = async (outcome: string) => {
      const stub = fakeToolchain(all, { CMake: "2.0.0" });
      const lines: string[] = [];
      await toolkit.prefetchToolkit("C:/friday", {
        ...win,
        toolchain: stub,
        progressLine,
        ledger: toolkit.memoryLedger({
          CMake: { to: "2.0.0", outcome, at: Date.now(), seen: "1.0.0" },
        }),
        log: (l: string) => lines.push(l),
      });
      // nothing is downloaded again inside the 24 hour window, whatever the earlier outcome was
      expect(stub.jobs.map((job) => job.id)).toEqual([]);
      return lines.join("\n").replace(/\n\s+/g, " ");
    };
    expect(await note("current")).toMatch(
      /CMake +1\.0\.0 +2\.0\.0 was tried before \(winget answered that it had nothing newer last time; tried again tomorrow\)/,
    );
    // winget's "nothing newer" says nothing about the official installer: the note does not claim there is none.
    expect(await note("current")).not.toMatch(/no official installer/);
    const failed = await note("failed");
    expect(failed).toMatch(
      /2\.0\.0 was tried before \(its installer did not finish last time; tried again tomorrow\)/,
    );
    expect(failed).not.toContain("winget answered that it had nothing newer");
    // a copy FRIDAY found outside winget is not "nothing newer": it says the copy was not installed by winget
    const outside = await note("outside-winget");
    expect(outside).toMatch(
      /2\.0\.0 was tried before \(the installed copy was not put there by winget, so winget cannot update it; tried again tomorrow\)/,
    );
    expect(outside).not.toContain("winget answered that it had nothing newer");
  });

  it("does not ask again for a tool that step 2 (the toolchain) checked in this run", async () => {
    const all = Object.fromEntries(
      manifest.prefetch.map((row: { id: string }) => [
        row.id,
        row.id === ".NET SDK" ? "10.0.100" : "1.0.0",
      ]),
    );
    const stub = fakeToolchain(all, { CMake: "2.0.0" });
    const lines: string[] = [];
    await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      toolchain: stub,
      progressLine,
      env: { ...(win as { env?: object }).env, FRIDAY_TOOLCHAIN_CHECKED: "Git,cmake" },
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs).toEqual([]);
    expect(lines.join("\n").replace(/\n\s+/g, " ")).toMatch(/asked for in step 2/);
  });

  it("looks for no update at all when updates are off (Doctor and the build), and installs what is missing", async () => {
    const all = Object.fromEntries(
      manifest.prefetch.map((row: { id: string }) => [
        row.id,
        row.id === ".NET SDK" ? "10.0.100" : "1.0.0",
      ]),
    );
    delete all["Pandoc"];
    let asked = 0;
    const stub = fakeToolchain(all, { CMake: "2.0.0", Pandoc: "9.0.0" });
    stub.wingetUpgrades = async () => {
      asked += 1;
      return {};
    };
    await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      env: { ...win.env, FRIDAY_PREFETCH_TOOLKIT_UPDATE: "0" },
      toolchain: stub,
      progressLine,
      log: () => {},
    });
    expect(asked).toBe(0);
    expect(stub.jobs).toEqual([{ id: "Pandoc", action: "install", root: "C:/friday" }]);
    const build = readFileSync(path.join(root, "scripts/build-pipeline.cjs"), "utf8");
    expect(build).toContain('"scripts/prefetch-toolkit.cjs", ["--no-update"]');
    // Doctor's fix list asks for the same step; its probe names the command with --no-update (no second resolve).
    const probes = readFileSync(path.join(root, "scripts/doctor-probes.cjs"), "utf8");
    expect(probes).toContain('"node scripts/prefetch-toolkit.cjs --no-update"');
    const fixes = readFileSync(path.join(root, "scripts/doctor-fix.cjs"), "utf8");
    expect(fixes).toContain('node(ctx, "prefetch-toolkit.cjs")');
    const setup = readFileSync(path.join(root, "scripts/setup-windows.ps1"), "utf8");
    expect(setup).toContain("node.exe scripts\\prefetch-toolkit.cjs");
    expect(setup).not.toMatch(/prefetch-toolkit\.cjs --no-update/);
  });

  it("decides an update's outcome from what the next scan sees, and retries a failure after a day", () => {
    expect(toolkit.updateOutcome({ ok: true }, "2.0.0", "2.0.0")).toBe("installed");
    expect(toolkit.updateOutcome({ ok: true }, "2.0.0", "1.0.0")).toBe("shadowed");
    expect(toolkit.updateOutcome({ ok: true, upToDate: true }, "2.0.0", "1.0.0")).toBe("current");
    // a copy winget did not install is its own outcome: the next run's note must not say winget had nothing newer
    expect(toolkit.updateOutcome({ ok: true, outsideWinget: true }, "2.0.0", "1.0.0")).toBe(
      "outside-winget",
    );
    expect(toolkit.updateOutcome({ ok: true, vendorUpdateFailed: "x" }, "2.0.0", "1.0.0")).toBe(
      "failed",
    );
    expect(toolkit.updateOutcome({ ok: false }, "2.0.0", "1.0.0")).toBe("failed");
    const at = 1_000_000;
    const ledger = {
      A: { to: "2.0.0", outcome: "failed", at },
      B: { to: "2.0.0", outcome: "shadowed", at },
    };
    expect(toolkit.alreadyTried(ledger, "A", "2.0.0", at + 3_600_000)).toBeTruthy();
    expect(toolkit.alreadyTried(ledger, "A", "2.0.0", at + 25 * 3_600_000)).toBeNull();
    expect(toolkit.alreadyTried(ledger, "B", "2.0.0", at + 90 * 24 * 3_600_000)).toBeTruthy();
    expect(toolkit.alreadyTried(ledger, "B", "2.1.0", at)).toBeNull();
  });

  it("drops installer spinner frames and progress bars from the log", () => {
    const { tidyChunk } = require_(path.join(root, "electron/installer-output.cjs"));
    const chunk =
      "  -\r  \\\r  |\r  /\r  ██████▒▒▒▒  12.0 MB / 40.0 MB\r  ████████▒▒  32.0 MB / 40.0 MB\r\n" +
      "Successfully installed\r\nSuccessfully installed\r\n  100%\r\n";
    expect(tidyChunk(chunk)).toEqual(["Successfully installed"]);
    expect(tidyChunk("\x1b[1m\x1b[32mFound CMake [Kitware.CMake] Version 4.2.0\x1b[0m")).toEqual([
      "Found CMake [Kitware.CMake] Version 4.2.0",
    ]);
  });

  it("skips offline, off Windows, on hosted CI and when switched off", async () => {
    expect(toolkit.skipReason({ FRIDAY_OFFLINE: "1" }, "win32")).toContain("offline");
    expect(toolkit.skipReason({}, "linux")).toContain("Windows");
    expect(toolkit.skipReason({ CI: "true" }, "win32")).toContain("CI");
    expect(toolkit.skipReason({ CI: "true", FRIDAY_PREFETCH: "1" }, "win32")).toBe("");
    expect(toolkit.skipReason({ FRIDAY_PREFETCH_TOOLKIT: "0" }, "win32")).toContain("turned off");
    expect(toolkit.skipReason({ FRIDAY_PREFETCH: "0" }, "win32")).toContain("turned off");
    const stub = fakeToolchain({});
    expect(
      await toolkit.prefetchToolkit("C:/friday", {
        env: { FRIDAY_OFFLINE: "1" },
        platform: "win32",
        toolchain: stub,
        log: () => {},
      }),
    ).toEqual([]);
    expect(stub.jobs).toHaveLength(0);
  });
});

describe("toolkit install time limit", () => {
  it("defaults to 30 minutes, 45 for administrator tools, and honours the environment", () => {
    expect(toolkit.jobLimitMs({}, false)).toBe(30 * 60_000);
    expect(toolkit.jobLimitMs({}, true)).toBe(45 * 60_000);
    expect(toolkit.jobLimitMs({ FRIDAY_PREFETCH_TOOLKIT_TIMEOUT_MIN: "2" }, false)).toBe(120_000);
    expect(toolkit.jobLimitMs({ FRIDAY_PREFETCH_TOOLKIT_TIMEOUT_MIN: "x" }, false)).toBe(
      30 * 60_000,
    );
  });

  it("cancels and moves on when an install never answers", async () => {
    const cancelled: string[] = [];
    const stub = {
      detectTools: async () => ({ tools: [] }),
      wingetUpgrades: async () => ({}),
      toolById: (id: string) => ({ id }),
      latestFor: async () => null,
      cancelJob: (job: { id: string }) => cancelled.push(job.id),
      runJob: () => new Promise(() => {}),
    };
    const lines: string[] = [];
    const rows = await toolkit.prefetchToolkit("C:/friday", {
      platform: "win32",
      env: { CI: "", GITHUB_ACTIONS: "", FRIDAY_PREFETCH_TOOLKIT_TIMEOUT_MIN: "0.0005" },
      toolchain: stub,
      progressLine: () => "",
      log: (l: string) => lines.push(l),
    });
    expect(cancelled).toContain("ripgrep");
    expect(rows.find((row: { id: string }) => row.id === "ripgrep")).toMatchObject({ ok: false });
    expect(lines.join("\n")).toContain("no answer after");
  }, 60_000);
});

describe("toolkit is part of the one build recipe", () => {
  it("runs inside prepare-environment, after the Electron binary and before the Python setup", () => {
    const commands: string[] = pipeline.PHASE_COMMANDS["prepare-environment"];
    const at = commands.indexOf("scripts/prefetch-toolkit.cjs");
    // The agent tools need no Python: they come before it (the owner's order), after npm ci and the Electron check.
    expect(at).toBeGreaterThan(commands.indexOf("scripts/ensure-electron.cjs"));
    expect(at).toBeLessThan(commands.indexOf("scripts/setup-python.cjs"));
    expect(at).toBeLessThan(commands.indexOf("scripts/init-runtime.cjs"));
    const source = readFileSync(path.join(root, "scripts/build-pipeline.cjs"), "utf8");
    expect(source.indexOf('runNode("scripts/prefetch-toolkit.cjs"')).toBeLessThan(
      source.indexOf('runNode("scripts/setup-python.cjs", [], root)'),
    );
    expect(pipeline.PHASES).not.toContain("prefetch-toolkit");
    expect(source).toContain('runNode("scripts/prefetch-toolkit.cjs", ["--no-update"], root)');
  });

  it("is also run by the Windows setup script, which notes an incomplete toolkit and stops only when strict", () => {
    const setup = readFileSync(path.join(root, "scripts/setup-windows.ps1"), "utf8");
    expect(setup).toContain("scripts\\prefetch-toolkit.cjs");
    expect(setup).toMatch(
      /prefetch-toolkit\.cjs\s*\r?\n\s*if \(\$LASTEXITCODE -ne 0\) \{ Stop-OrNotice /,
    );
    expect(setup).not.toMatch(
      /prefetch-toolkit\.cjs\s*\r?\n\s*if \(\$LASTEXITCODE -ne 0\) \{ Write-Host/,
    );
    // Stop-OrNotice is the stop: it throws when the strict switch is on and only prints a notice otherwise.
    const stopOrNotice = setup.match(/^function Stop-OrNotice\b[\s\S]*?^}\r?$/m)?.[0] ?? "";
    expect(stopOrNotice).toMatch(/if \(\$script:SetupStrict\) \{ throw /);
    expect(stopOrNotice).toContain("Write-Notice");
  });
});

describe("toolkit scan", () => {
  it("asks the scan for the toolkit's own tools and the NVIDIA driver only", async () => {
    let asked: string[] = [];
    const stub = {
      detectTools: async (opts: { only?: string[] }) => {
        asked = asked.length ? asked : (opts.only ?? []);
        return { tools: [] };
      },
      wingetUpgrades: async () => ({}),
      toolById: (id: string) => ({ id }),
      latestFor: async () => null,
      runJob: async () => ({ ok: true }),
    };
    await toolkit.prefetchToolkit("C:/friday", {
      platform: "win32",
      env: { CI: "", GITHUB_ACTIONS: "" },
      toolchain: stub,
      progressLine: () => "",
      log: () => {},
    });
    expect(asked).toContain("NVIDIA Driver");
    expect(asked).toContain("Docker Desktop");
    expect(asked.length).toBe(manifest.prefetch.length + 1);
  });

  it("probes a subset in the real scan without touching the full-scan cache", async () => {
    const out = await toolchain.detectTools({ force: true, root: "", only: ["Git", "ripgrep"] });
    expect(out.tools.map((tool: { id: string }) => tool.id).sort()).toEqual(["Git", "ripgrep"]);
    expect(toolchain.lastDetected().tools ?? []).not.toHaveLength(2);
  }, 60_000);

  it("answers every toolkit id, the agent kit's names of a built-in row included (scrcpy, delta)", async () => {
    // The kit asks for "scrcpy" and "delta"; the catalog rows are "scrcpy (phone screen mirroring)" and
    // "git-delta (diff viewer)". A subset scan that dropped them read both as missing on every run, so setup planned
    // 16.3 MB for two tools winget had installed and asked winget again.
    const ids = manifest.prefetch.map((entry: { id: string }) => entry.id);
    const out = await toolchain.detectTools({ force: true, root: "", only: ids });
    const got = out.tools.map((tool: { id: string }) => tool.id);
    expect([...got].sort()).toEqual([...ids].sort());
    const scrcpy = out.tools.find((tool: { id: string }) => tool.id === "scrcpy");
    expect(scrcpy.aliasOf).toBe("scrcpy (phone screen mirroring)");
    const delta = out.tools.find((tool: { id: string }) => tool.id === "delta");
    expect(delta.aliasOf).toBe("git-delta (diff viewer)");
  }, 120_000);

  it.skipIf(process.platform === "win32")(
    "reads an installed scrcpy and delta under the kit's names, so the plan keeps them",
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-kit-alias-"));
      const saved = process.env["PATH"];
      try {
        const { writeFileSync } = require_("node:fs");
        for (const [name, line] of [
          ["scrcpy", "scrcpy 5.1 <https://github.com/Genymobile/scrcpy>"],
          ["delta", "delta 0.19.2"],
        ] as const) {
          // The shared stub (a .cmd launcher on Windows, a shell script elsewhere) prints the version line.
          const script = path.join(dir, `${name}-version.cjs`);
          writeFileSync(script, `console.log(${JSON.stringify(line)});\n`);
          writeCommandStub(dir, name, script);
        }
        process.env["PATH"] = `${dir}${path.delimiter}${saved}`;
        const out = await toolchain.detectTools({
          force: true,
          root: "",
          only: ["scrcpy", "delta"],
        });
        const detected: Record<string, { installed: boolean; version: string }> = {};
        for (const row of out.tools) detected[row.id] = row;
        expect(detected["scrcpy"]?.installed).toBe(true);
        expect(detected["scrcpy"]?.version).toBe("5.1");
        expect(detected["delta"]?.installed).toBe(true);
        expect(detected["delta"]?.version).toBe("0.19.2");
        const entries = manifest.prefetch.filter((entry: { id: string }) =>
          ["scrcpy", "delta"].includes(entry.id),
        );
        const plan = toolkit.toolkitPlan({ detected, update: false, entries, facts: null });
        expect(plan.map((row: { action: string }) => row.action)).toEqual(["keep", "keep"]);
        const bytes = plan
          .filter((row: { action: string }) => row.action === "install")
          .reduce((sum: number, row: { bytes: number }) => sum + row.bytes, 0);
        expect(bytes).toBe(0);
      } finally {
        process.env["PATH"] = saved;
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );
});

describe("toolkit in every command", () => {
  it("gives each tool a probe, so doctor can tell whether it is there", () => {
    for (const entry of manifest.prefetch) {
      const probe = entry.probe;
      expect(probe, entry.id).toBeTruthy();
      expect(Boolean(probe.file) !== Boolean(probe.cmd?.length), entry.id).toBe(true);
      if (probe.cmd) expect(Array.isArray(probe.args), entry.id).toBe(true);
    }
  });

  it("is required where the setup installs it, repaired by npm run doctor and installed by npm run setup:toolkit", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["setup:toolkit"]).toBe("node scripts/prefetch-toolkit.cjs");
    expect(pkg.scripts["doctor"]).toBe("node scripts/doctor.cjs");
    const check = readFileSync(path.join(root, "scripts/check-environment.cjs"), "utf8");
    expect(check).toContain('group: "agent-toolkit"');
    // Required exactly where the setup would install it (not hosted CI, not offline, not switched off).
    expect(check).toContain("const toolsRequired");
    expect(check).toContain("prefetch-toolkit.cjs");
    expect(check).toContain("required: mustHave && !notApplicable");
    // The fix engine installs what is missing: the toolchain and the toolkit (Doctor's own fix list, scripts/doctor-fix.cjs).
    const fixes = readFileSync(path.join(root, "scripts/doctor-fix.cjs"), "utf8");
    expect(fixes).toContain("setup-windows.ps1");
    expect(fixes).toContain('"-ToolchainOnly"');
    expect(fixes).toContain('node(ctx, "prefetch-toolkit.cjs")');
  });
});

describe("a newer managed copy is used first", () => {
  const managedPath = require_(path.join(root, "electron/managed-path.cjs"));

  const entry = {
    probe: { cmd: ["pandoc.exe", "pandoc"], args: ["--version"], dirs: ["%PF%/Pandoc"] },
  };
  /** A PC with some folders holding a tool, each answering its own version. */
  const pc = (versions: Record<string, string>, pathDirs: string[]) => {
    const calls: string[] = [];
    const env: Record<string, string | undefined> = {
      PATH: pathDirs.join(path.delimiter),
      PF: "/prog",
    };
    return {
      calls,
      env,
      deps: {
        env,
        exists: (exe: string) => Object.keys(versions).some((dir) => exe.startsWith(dir)),
        run: (exe: string) => {
          const dir = Object.keys(versions).find((d) => exe.startsWith(d)) as string;
          return `pandoc ${versions[dir]}\nFeatures: +server`;
        },
        installedBin: () => null,
        managedPath: {
          preferManaged: (_r: string, dir: string) => (calls.push(dir), true),
          withFirstPath: managedPath.withFirstPath,
        },
      },
    };
  };

  it("puts the newest copy first when an older one is found first on PATH (two system copies)", () => {
    const user = path.join("/home", "u", "Pandoc");
    const machine = path.join("/prog", "Pandoc");
    const { deps, env, calls } = pc({ [user]: "3.12.1", [machine]: "3.13" }, [user, "/usr/bin"]);
    const best = toolkit.preferNewestCopy("/friday", entry, null, deps);
    expect(best).toMatchObject({ dir: machine, version: "3.13" });
    expect(calls).toEqual([machine]);
    expect(env["PATH"]?.split(path.delimiter)[0]).toBe(machine);
  });

  it("does nothing when the copy found first already is the newest, or there is only one copy", () => {
    const a = path.join("/a", "Pandoc");
    const b = path.join("/b", "Pandoc");
    const same = pc({ [a]: "3.13", [b]: "3.12.1" }, [a, b]);
    expect(toolkit.preferNewestCopy("/friday", entry, null, same.deps)).toBeNull();
    expect(same.calls).toEqual([]);
    const one = pc({ [a]: "3.13" }, [a]);
    expect(toolkit.preferNewestCopy("/friday", entry, null, one.deps)).toBeNull();
  });

  it("counts the managed copy under runtime as a candidate and survives a failing probe", () => {
    const system = path.join("/prog", "CMake", "bin");
    const managedDir = path.join("/friday", "runtime", "cmake", "bin");
    const cmake = { probe: { cmd: ["cmake.exe", "cmake"], args: ["--version"], dirs: [] } };
    const { deps, env } = pc({ [system]: "4.4.4", [managedDir]: "4.4.5" }, [system]);
    (deps as { installedBin: unknown }).installedBin = () => ({
      bin: path.join(managedDir, "cmake.exe"),
      version: "4.4.5",
    });
    (deps as { run: unknown }).run = (exe: string) => {
      if (exe.startsWith(managedDir)) return "cmake version 4.4.5";
      return "cmake version 4.4.4";
    };
    const best = toolkit.preferNewestCopy("/friday", cmake, { id: "CMake" }, deps);
    expect(best).toMatchObject({ dir: managedDir, version: "4.4.5" });
    expect(env["PATH"]?.split(path.delimiter)[0]).toBe(managedDir);
    const broken = pc({ [system]: "4.4.4" }, [system]);
    (broken.deps as { run: unknown }).run = () => {
      throw new Error("does not run");
    };
    expect(toolkit.preferNewestCopy("/friday", cmake, null, broken.deps)).toBeNull();
    expect(toolkit.preferNewestCopy("/friday", undefined, null, {})).toBeNull();
  });

  it("finds a winget portable package folder (adb in platform-tools) as a candidate copy", () => {
    const adb = {
      install: { winget: "Google.PlatformTools" },
      probe: { cmd: ["adb.exe", "adb"], args: ["version"], dirs: [] },
    };
    const local = path.join("/home", "u", "AppData", "Local");
    const packages = path.join(local, "Microsoft", "WinGet", "Packages");
    const pkg = path.join(packages, "Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe");
    const fresh = path.join(pkg, "platform-tools");
    const old = path.join("/old", "adb");
    const listing: Record<string, string[]> = {
      [packages]: ["Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe", "Other.Tool_x"],
      [pkg]: ["platform-tools"],
    };
    const versions: Record<string, string> = { [old]: "1.0.41", [fresh]: "37.0.3" };
    const env: Record<string, string | undefined> = {
      PATH: [old, "/usr/bin"].join(path.delimiter),
      LOCALAPPDATA: local,
    };
    const calls: string[] = [];
    const deps = {
      env,
      readdir: (dir: string) => {
        if (!listing[dir]) throw new Error("ENOENT");
        return listing[dir];
      },
      exists: (exe: string) => Object.keys(versions).some((dir) => exe.startsWith(dir)),
      run: (exe: string) => {
        const dir = Object.keys(versions).find((d) => exe.startsWith(d)) as string;
        return `Android Debug Bridge version ${versions[dir]}`;
      },
      installedBin: () => null,
      managedPath: {
        preferManaged: (_r: string, dir: string) => (calls.push(dir), true),
        withFirstPath: managedPath.withFirstPath,
      },
    };
    expect(toolkit.wingetPackageDirs(adb, env, deps)).toEqual([pkg, fresh]);
    const best = toolkit.preferNewestCopy("/friday", adb, null, deps);
    expect(best).toMatchObject({ dir: fresh, version: "37.0.3" });
    expect(env["PATH"]?.split(path.delimiter)[0]).toBe(fresh);
  });

  it("reads adb's package version line, not its protocol version (1.0.41)", () => {
    const adb = manifest.prefetch.find(
      (row: { id: string }) => row.id === "Android Platform Tools (adb)",
    );
    expect(adb.probe.versionPattern).toBeTruthy();
    const pkgDir = path.join(tmpdir(), "adb-package", "platform-tools");
    const run = () =>
      "Android Debug Bridge version 1.0.41\nVersion 37.0.4-14304537\nInstalled as C:\\x\\adb.exe\n";
    const deps = { exists: (exe: string) => exe === path.join(pkgDir, "adb.exe"), run };
    expect(toolkit.versionIn(pkgDir, adb, deps)).toBe("37.0.4");
    // An entry with no pattern keeps the first version number.
    expect(toolkit.versionIn(pkgDir, { probe: { cmd: ["adb.exe"] } }, deps)).toBe("1.0.41");
    const adbFront = toolkit.frontCopy(adb, {
      env: { PATH: pkgDir },
      exists: deps.exists,
      run,
    });
    expect(adbFront).toEqual({ file: path.join(pkgDir, "adb.exe"), version: "37.0.4" });
  });

  it("names the older copy that wins on PATH and the step that fixes it", () => {
    const adb = { probe: { cmd: ["adb.exe"], args: ["version"] } };
    const old = path.join("/old", "adb");
    const deps = {
      env: { PATH: [path.join("/none"), old].join(path.delimiter) },
      exists: (exe: string) => exe === path.join(old, "adb.exe"),
    };
    expect(toolkit.firstCopyOnPath(adb, deps)).toBe(path.join(old, "adb.exe"));
    const note = toolkit.shadowWhere(adb, deps);
    expect(note).toContain(path.join(old, "adb.exe"));
    expect(note).toMatch(/remove that copy, or move its folder/);
    expect(toolkit.shadowWhere(adb, { env: { PATH: "" }, exists: () => false })).toBe("");
  });

  it("keeps the recorded front folders first on every later apply, and lists nothing twice", () => {
    expect(managedPath.withFirstPath("C:\\a;C:\\b;C:\\c", ["C:\\B", "C:\\x"], ";")).toBe(
      "C:\\B;C:\\x;C:\\a;C:\\c",
    );
    const dir = mkdtempSync(path.join(tmpdir(), "friday-first-"));
    try {
      const bin = path.join(dir, "runtime", "cmake", "bin");
      mkdirSync(bin, { recursive: true });
      expect(managedPath.preferManaged(dir, bin)).toBe(true);
      expect(managedPath.readFirst(dir)).toEqual([bin]);
      const env = { PATH: ["/usr/bin", "/opt/cmake/bin"].join(path.delimiter) };
      managedPath.applyManagedPath(dir, [], env);
      expect(env.PATH.split(path.delimiter)[0]).toBe(bin);
      // The list the kernel reads keeps the front folders after a later apply rewrites it.
      expect(managedPath.readFirst(dir)).toEqual([bin]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the toolkit log of a real setup run", () => {
  const win = { platform: "win32", env: { CI: "", GITHUB_ACTIONS: "" } };
  const installer = require_(path.join(root, "electron/installer-output.cjs"));

  it("prints one line per 25% of an installer download, not one per chunk or per percent", async () => {
    const lines: string[] = [];
    const stub = {
      detectTools: async () => ({ tools: [] }),
      wingetUpgrades: async () => ({}),
      toolById: (id: string) => ({ id }),
      latestFor: async () => null,
      runJob: async (_job: unknown, emit: (e: unknown) => void) => {
        for (let p = 0; p <= 100; p += 1)
          emit({
            id: "Git",
            phase: "Downloading",
            percent: p,
            line: `Downloading Git ${p}%`,
            speedMbps: 8.4,
          });
        return { ok: true };
      },
    };
    await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      ledger: toolkit.memoryLedger(),
      toolchain: stub,
      progressLine: () => "",
      log: (l: string) => lines.push(l),
    });
    const git = lines.filter((l) => /^Git +\[#*-*\] +\d+%/.test(l));
    // A line at 25, 50 and 75 percent: never one at 0% or at the end (the closing row is the one at 100%).
    expect(git).toHaveLength(3);
    expect(git.map((l) => /(\d+)%/.exec(l)?.[1])).toEqual(["25", "50", "75"]);
    expect(git[1]).toContain("8.4 MB/s");
    expect(lines.some((l) => /Downloading Git \d+%/.test(l))).toBe(false);
  });

  it("drops winget's boilerplate and the echo of the command that was run", () => {
    for (const line of [
      "No available upgrade found.",
      "No newer package versions are available from the configured sources.",
      "This application is licensed to you by its owner.",
      "Microsoft is not responsible for, nor does it grant any licenses to, third-party packages.",
      "[winget] winget upgrade --id Git.Git --silent --accept-package-agreements",
      "[vendor installer] powershell -NoProfile -ExecutionPolicy Bypass -Command $ErrorActionPreference='Stop'",
    ])
      expect(installer.tidyLine(line), line).toBe("");
    for (const line of [
      "Found PowerShell [Microsoft.PowerShell] Version 7.6.10.0",
      "Successfully verified installer hash",
      "Starting package install...",
      "Successfully installed",
    ])
      expect(installer.tidyLine(line), line).toBe(line);
  });

  it("shows the version number alone and names winget's well-known exit code in words", () => {
    expect(toolkit.shortVersion("9.0.2-full_build-www.gyan.dev")).toBe("9.0.2");
    expect(toolkit.shortVersion("2.56.0.windows.4")).toBe("2.56.0");
    expect(toolkit.shortVersion("")).toBe("");
    expect(toolchain.exitCodeText(2316632107)).toBe("winget: no newer version is available");
    expect(toolchain.exitCodeText(0x8a15002b)).toContain("no newer version");
    expect(toolchain.exitCodeText(5)).toBe("exit code 5");
  });

  it("raises no administrator prompt for an archive unpacked into FRIDAY's own folder", () => {
    const source = readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8");
    expect(source).toMatch(/\["msi", "exe"\]\.includes\(String\(feed\.kind/);
  });
});

describe("toolkit log lines say what happens", () => {
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");

  it("says nothing to fetch when every tool is here, instead of `0 to fetch (1 MB at most)`", () => {
    const src = read("scripts/prefetch-toolkit.cjs");
    expect(src).toContain(
      "`${PREFIX} agent toolkit: ${carried.length} tools, nothing to fetch${notHereText}`",
    );
    expect(src).toMatch(
      /fetchable\.length\s+\? `\$\{PREFIX\} agent toolkit: \$\{carried\.length\} tools, \$\{fetchable\.length\} to fetch/,
    );
  });

  it("reads the CUDA Toolkit version from nvcc and records bytes for a download without progress events", () => {
    const cuda = toolchain.TOOLS.find((t: { id: string }) => t.id === "CUDA Toolkit");
    const out =
      "nvcc: NVIDIA (R) Cuda compiler driver\nBuilt on Wed_Apr_16\nCuda compilation tools, release 12.9, V12.9.86\nBuild cuda_12.9.r12.9/compiler.36037853_0";
    expect(cuda.versionPattern.exec(out)?.[1]).toBe("12.9");
    const src = read("electron/toolchain.cjs");
    expect(src).toMatch(
      /verified: true,\s+\/\/ The resolver's own downloader sends no progress events[\s\S]{0,120}bytesTotal:/,
    );
  });

  it("unpacks an archive and places a .phar instead of claiming to run it", () => {
    const src = read("electron/toolchain.cjs");
    expect(src).toContain("/\\.(zip|7z|gz|tgz|tar)$/i.test(file)");
    expect(src).toContain('"unpacking"');
    expect(src).toContain('"placing"');
    expect(src).toContain("line: `${verb} ${path.basename(file)}`");
    expect(src).not.toContain("line: `running ${path.basename(file)}`");
  });
});

describe("an executable with no source for the resolver comes only from its official source", () => {
  type Entry = {
    id: string;
    install?: {
      source?: unknown;
      fetchPolicy?: string;
      url?: string;
      bytes?: number;
      sizeHint?: number;
      fallbacks: { kind: string; ref: string }[];
    };
  };
  const all = [...manifest.prefetch, ...manifest.onDemand] as Entry[];
  const entry = (id: string) => all.find((item) => item.id === id) as Entry;

  it("refuses a release copy, a mirror and a proxy when the record names no source", () => {
    const unpinned: Entry = {
      id: "tool",
      install: {
        fallbacks: [
          { kind: "winget", ref: "a.b" },
          { kind: "release-copy", ref: "copy" },
          { kind: "mirror", ref: "m" },
          { kind: "proxy", ref: "p" },
          { kind: "pip", ref: "pkg" },
        ],
      },
    };
    expect(toolkit.officialOnly(unpinned)).toBe(true);
    expect(toolkit.allowedFallbacks(unpinned).map((item: { kind: string }) => item.kind)).toEqual([
      "winget",
      "pip",
    ]);
    const pinned: Entry = {
      id: "tool",
      install: { ...unpinned.install!, source: "fd" },
    };
    expect(toolkit.officialOnly(pinned)).toBe(false);
    expect(toolkit.allowedFallbacks(pinned)).toHaveLength(5);
    // an explicit official-only policy holds even with a source
    const forced: Entry = {
      id: "tool",
      install: { ...pinned.install!, fetchPolicy: "official-only" },
    };
    expect(toolkit.allowedFallbacks(forced).map((item: { kind: string }) => item.kind)).toEqual([
      "winget",
      "pip",
    ]);
    expect(toolkit.officialOnly({ id: "no-record" })).toBe(false);
  });

  it("marks the plan row and the install job of an unpinned tool, and only those", async () => {
    const rows = toolkit.toolkitPlan({
      detected: {},
      latest: {},
      entries: [entry("CUDA Toolkit"), entry("aria2")].map((item) => ({
        ...item,
        verdict: "DEFAULT",
        requires: undefined,
      })),
      facts: { gpus: ["nvidia"], ramGb: 32 },
    }) as { id: string; officialOnly?: boolean }[];
    expect(rows.find((row) => row.id === "CUDA Toolkit")?.officialOnly).toBe(true);
    expect(rows.find((row) => row.id === "aria2")?.officialOnly).toBeUndefined();
  });

  it("the data is honest: CUDA says official-only, every other executable names its source", () => {
    expect(entry("CUDA Toolkit").install?.fetchPolicy).toBe("official-only");
    expect(toolkit.allowedFallbacks(entry("CUDA Toolkit"))).toHaveLength(2);
    for (const item of all) {
      const install = item.install;
      if (!install) continue;
      expect(install.source || install.fetchPolicy === "official-only", item.id).toBeTruthy();
    }
    const aria2 = entry("aria2").install!;
    expect(aria2.source).toBe("aria2");
    expect(aria2.sizeHint).toBeGreaterThan(0);
    expect("sha256" in aria2).toBe(false);
  });

  it("resolves to one versioned file, never a rolling address", () => {
    const rows = require_(path.join(root, "electron/vendor-sources.cjs")).loadToolSources().rows;
    const adb = rows[entry("Android Platform Tools (adb)").install!.source as string];
    expect(adb.download.urlTemplate).toContain("{version}");
    expect(adb.download.urlTemplate).not.toMatch(/latest/);
    const vulkan = entry("Vulkan SDK").install!.source as { download: { urlTemplate: string } };
    expect(vulkan.download.urlTemplate).toContain("{version}");
    expect(vulkan.download.urlTemplate).not.toMatch(/latest/);
  });
});

describe("the toolkit step inside Doctor's repair: the rows it names and the time it has", () => {
  const win = { platform: "win32", env: { CI: "", GITHUB_ACTIONS: "" } };
  const stubOf = (installed: Record<string, string> = {}, answer: () => Promise<unknown>) => {
    const jobs: string[] = [];
    const cancelled: string[] = [];
    return {
      jobs,
      cancelled,
      detectTools: async () => ({
        tools: Object.entries(installed).map(([id, version]) => ({ id, installed: true, version })),
      }),
      wingetUpgrades: async () => ({}),
      toolById: (id: string) => ({ id }),
      latestFor: async () => null,
      cancelJob: (job: { id: string }) => cancelled.push(job.id),
      runJob: async (job: { id: string }) => {
        jobs.push(job.id);
        return answer();
      },
    };
  };
  afterEach(() => vi.useRealTimers());

  it("FRIDAY_PREFETCH_TOOLKIT_ONLY limits the jobs, the resolver and the rows to the named ids", async () => {
    const asked: string[] = [];
    const stub = stubOf({}, async () => ({ ok: true }));
    const lines: string[] = [];
    const rows = await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      env: { ...win.env, FRIDAY_PREFETCH_TOOLKIT_ONLY: "fzf, ripgrep" },
      ledger: toolkit.memoryLedger(),
      toolchain: stub,
      pinResolver: {
        resolve: async (spec: unknown) => {
          asked.push(typeof spec === "string" ? spec : (spec as { id: string }).id);
          return { ok: false };
        },
      },
      log: (l: string) => lines.push(l),
    });
    expect([...stub.jobs].sort()).toEqual(["fzf", "ripgrep"]);
    expect(rows.map((row: { id: string }) => row.id).sort()).toEqual(["fzf", "ripgrep"]);
    expect(asked.every((id) => ["fzf", "ripgrep"].includes(id))).toBe(true);
    expect(lines.join("\n")).not.toContain("MinGit");
  });

  it("an ONLY list that names no tool of the toolkit limits nothing", async () => {
    const stub = stubOf({}, async () => ({ ok: true }));
    await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      env: { ...win.env, FRIDAY_PREFETCH_TOOLKIT_ONLY: "no-such-tool" },
      ledger: toolkit.memoryLedger(),
      toolchain: stub,
      log: () => undefined,
    });
    expect(stub.jobs).toContain("ripgrep");
    expect(stub.jobs.length).toBeGreaterThan(5);
  });

  it("a run limited to a few rows never stamps the whole toolkit as verified", async () => {
    const calls: string[] = [];
    await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      env: { ...win.env, FRIDAY_PREFETCH_TOOLKIT_ONLY: "fzf" },
      ledger: toolkit.memoryLedger(),
      toolchain: stubOf({}, async () => ({ ok: true })),
      stamps: {
        fresh: () => null,
        record: (name: string) => calls.push(`record ${name}`),
        clear: (name: string) => calls.push(`clear ${name}`),
      },
      log: () => undefined,
    });
    expect(calls).toEqual([]);
  });

  it("the deadline of the step is a separate clamp: no job runs past it, and the rest wait with a line", async () => {
    vi.useFakeTimers();
    const stub = stubOf({}, () => new Promise(() => {}));
    const lines: string[] = [];
    const deadline = Date.now() + 90_000;
    const run = toolkit.prefetchToolkit("C:/friday", {
      ...win,
      env: { ...win.env, FRIDAY_STEP_DEADLINE_MS: String(deadline) },
      ledger: toolkit.memoryLedger(),
      toolchain: stub,
      retryPauseMs: 0,
      log: (l: string) => lines.push(l),
    });
    await vi.advanceTimersByTimeAsync(89_000);
    // The 30-minute default would still be waiting; the deadline has not passed yet either.
    expect(stub.cancelled).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    const rows = await run;
    expect(stub.cancelled).toEqual([stub.jobs[0]]);
    // One job ran; the time is up for the others, which are named once and wait for the next run.
    expect(stub.jobs).toHaveLength(1);
    const text = lines.join("\n");
    expect(text).toMatch(
      /time is up for this repair: .+ wait for the next run \(FRIDAY > Install Manager installs them too\)/,
    );
    expect(text.match(/time is up for this repair/g)).toHaveLength(1);
    const failed = rows.filter((row: { ok: boolean }) => !row.ok);
    expect(failed.length).toBeGreaterThan(1);
    expect(failed.slice(1).every((row: { error: string }) => /time is up/.test(row.error))).toBe(
      true,
    );
  });

  it("starts no job with less than a minute left, and says so", async () => {
    const stub = stubOf({}, async () => ({ ok: true }));
    const lines: string[] = [];
    const rows = await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      env: { ...win.env, FRIDAY_STEP_DEADLINE_MS: String(1_000_000 + 59_000) },
      now: () => 1_000_000,
      ledger: toolkit.memoryLedger(),
      toolchain: stub,
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs).toEqual([]);
    expect(lines.join("\n")).toContain("time is up for this repair: ripgrep");
    const wanted = rows.filter((row: { skipped?: boolean }) => !row.skipped);
    expect(wanted.length).toBeGreaterThan(5);
    expect(wanted.every((row: { ok: boolean }) => row.ok === false)).toBe(true);
  });

  it("with time left every job runs, and no deadline limits nothing", async () => {
    const stub = stubOf({}, async () => ({ ok: true }));
    await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      env: { ...win.env, FRIDAY_STEP_DEADLINE_MS: String(1_000_000 + 3_600_000) },
      now: () => 1_000_000,
      ledger: toolkit.memoryLedger(),
      toolchain: stub,
      log: () => undefined,
    });
    expect(stub.jobs).toContain("ripgrep");
    expect(stub.jobs.length).toBeGreaterThan(5);
  });
});
