/**
 * `node scripts/setup-python.cjs --phase <csv>`: the Python step of `npm run setup` is cut into the same eight phases the
 * model step has (runtimes, engines, ollama-models, local-models, voice-runtimes, voice-packs, voice-models), so each stage of
 * setup runs one of them in the owner's order: runtimes and packages first, then the engines, then the models.
 * The runtimes phase also leaves a verified stamp, so a second run within the window prints one line and installs nothing.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const setup = read("scripts/setup-python.cjs");
const runtimeSource = read("scripts/python-runtime.cjs");

type Parsed = { explicit: boolean; phases: string[]; unknown: string[] };
const runtime = require_(path.join(root, "scripts/python-runtime.cjs")) as {
  PHASES: string[];
  MODEL_PHASES: string[];
  parsePhases: (argv: string[]) => Parsed;
  modelPhaseArgs: (parsed: Parsed) => string[];
  runtimesFingerprint: (input: Record<string, unknown>) => string;
  gpuLibsFingerprint: (input: Record<string, unknown>) => string;
  runtimesVerdict: (input: Record<string, unknown>) => { reuse: boolean; why: string };
  installDoneLine: (input: Record<string, unknown>) => string;
  fetchRow: (
    url: string,
    file: string,
    options?: { label?: string; sha256?: string; env?: Record<string, string> },
  ) => { status: number | null } | null;
  openItemsLines: (
    notices: unknown[],
    deps: { env: Record<string, string>; setupNotices: unknown },
  ) => string[];
};

describe("the phase list", () => {
  it("is one canonical order that the model step shares", () => {
    expect(runtime.PHASES).toEqual([
      "runtimes",
      "gpu-libs",
      "engines",
      "ollama-models",
      "local-models",
      "voice-runtimes",
      "voice-packs",
      "voice-models",
    ]);
    expect(runtime.PHASES).not.toContain("weights");
    // runtimes (step 4) and gpu-libs (step 5) are the Python side; the six after them are the model phases
    expect(runtime.MODEL_PHASES).toEqual(runtime.PHASES.slice(2));
  });

  it("knows voice-runtimes: parsed in order, forwarded to the model step, repaired by its own phase", () => {
    const parsed = runtime.parsePhases(["--phase", "voice-packs,voice-runtimes"]);
    expect(parsed).toEqual({
      explicit: true,
      phases: ["voice-runtimes", "voice-packs"],
      unknown: [],
    });
    expect(runtime.modelPhaseArgs(parsed)).toEqual(["--phase", "voice-runtimes,voice-packs"]);
    const probes = require_(path.join(root, "scripts/doctor-probes.cjs")) as {
      REPAIR_PHASES: string[];
      repairPhaseOf: (row: Record<string, unknown>) => string;
    };
    expect(probes.REPAIR_PHASES).toEqual(runtime.PHASES);
    expect(probes.repairPhaseOf({ noticeId: "package:voice-runtime" })).toBe("voice-runtimes");
    expect(probes.repairPhaseOf({ phase: "voice-runtimes" })).toBe("voice-runtimes");
  });

  it("no flag means every phase, in order, and nothing is forwarded with --phase", () => {
    const parsed = runtime.parsePhases(["--something-else"]);
    expect(parsed).toEqual({ explicit: false, phases: runtime.PHASES, unknown: [] });
    expect(runtime.modelPhaseArgs(parsed)).toEqual([]);
  });

  it("reads --phase a,b and --phase=a,b, orders them canonically and drops repeats", () => {
    const spaced = runtime.parsePhases(["--phase", "voice-models,runtimes,voice-models"]);
    expect(spaced.explicit).toBe(true);
    expect(spaced.phases).toEqual(["runtimes", "voice-models"]);
    expect(spaced.unknown).toEqual([]);
    const equals = runtime.parsePhases(["--phase=engines, ollama-models"]);
    expect(equals.phases).toEqual(["engines", "ollama-models"]);
  });

  it("names every unknown phase, and an empty value is one", () => {
    expect(runtime.parsePhases(["--phase", "runtimes,bogus"]).unknown).toEqual(["bogus"]);
    expect(runtime.parsePhases(["--phase", ""]).unknown.length).toBe(1);
    expect(runtime.parsePhases(["--phase"]).unknown.length).toBe(1);
  });

  it("forwards only the model phases of an explicit list to prefetch-models, in the same words", () => {
    const parsed = runtime.parsePhases(["--phase", "runtimes,local-models,engines"]);
    expect(runtime.modelPhaseArgs(parsed)).toEqual(["--phase", "engines,local-models"]);
    expect(runtime.modelPhaseArgs(runtime.parsePhases(["--phase", "runtimes"]))).toEqual([]);
  });
});

describe("the command line", () => {
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [path.join(root, "scripts/setup-python.cjs"), ...args], {
      encoding: "utf8",
      timeout: 60000,
      env: { ...process.env, CI: "", GITHUB_ACTIONS: "", ...env },
    });

  it("exits 2 for an unknown phase and lists the valid ones", () => {
    const out = run(["--phase", "runtimes,bogus"]);
    expect(out.status).toBe(2);
    expect(`${out.stderr}`).toContain("bogus");
    expect(`${out.stderr}`).toContain("runtimes, gpu-libs, engines, ollama-models");
  });

  it("exits 1 with 'run --phase runtimes first' when a model phase finds no virtual environment", () => {
    const home = mkdtempSync(path.join(tmpdir(), "friday-phase-"));
    try {
      const out = run(["--phase", "engines"], {
        FRIDAY_WORKSPACE_ROOT: home,
        FRIDAY_ROOT: home,
        FRIDAY_PYTHON: "",
      });
      expect(out.status).toBe(1);
      expect(`${out.stderr}`).toContain("run --phase runtimes first");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("the model phases", () => {
  it("keeps the no-flag road: every package first, then fetchModelsAndProbe() after the capability extras", () => {
    expect(setup.indexOf("fetchModelsAndProbe();")).toBeGreaterThan(
      setup.indexOf("installing capability extras from"),
    );
    // every phase, voice-runtimes included, is known to the shared parser: no local wrapper
    expect(setup).toContain("const phaseArgs = runtime.parsePhases(process.argv.slice(2));");
    expect(setup).not.toContain("parseSetupPhases");
    expect(setup).toContain("runtime.modelPhaseArgs(");
    expect(setup).toContain('"prefetch-models.cjs"');
  });

  it("forwards FRIDAY_ROOT, FRIDAY_PYTHON and the phases to prefetch-models, and keeps FRIDAY_PLAN_PRINTED", () => {
    const start = setup.indexOf("function fetchModelsAndProbe()");
    const body = setup.slice(start, setup.indexOf("function voiceImportable()", start));
    expect(body).toContain("...runtime.modelPhaseArgs(phaseArgs)");
    expect(body).toContain("FRIDAY_ROOT: picked.root");
    expect(body).toContain("FRIDAY_PYTHON:");
    // The plan is printed by the command that owns it; this step prints no plan of its own.
    expect(setup).not.toMatch(/planLines|FRIDAY_PLAN_PRINTED\s*=\s*["']?0/);
    expect(body).toContain("...process.env");
  });

  it("moves the semantic-memory model into local-models, and the speech probe after voice-models", () => {
    const start = setup.indexOf("function fetchModelsAndProbe()");
    const body = setup.slice(start, setup.indexOf("function voiceImportable()", start));
    expect(body).toContain("fetchMemoryModel();");
    expect(setup).toContain("function fetchMemoryModel()");
    const memory = setup.slice(
      setup.indexOf("function fetchMemoryModel()"),
      setup.indexOf("function fetchChromaEmbeddingModel()"),
    );
    expect(memory).toContain('wantsPhase("local-models")');
    expect(memory).toContain("fetchChromaEmbeddingModel();");
    // The runtimes phase only reports Chroma; it no longer downloads the model.
    const chroma = setup.indexOf('log("chromadb ok (semantic memory enabled)");');
    expect(chroma).toBeGreaterThan(-1);
    expect(setup.slice(chroma, chroma + 120)).not.toContain("fetchChromaEmbeddingModel();");
    // The probe and the speak test belong to the voice-models phase.
    const probeAt = body.indexOf('"--load-probe"');
    expect(body.lastIndexOf('wantsPhase("voice-models")', probeAt)).toBeGreaterThan(-1);
    expect(body.indexOf("voiceSmokeTest(picked.root, speechProof)")).toBeGreaterThan(probeAt);
  });

  it("announces the FRIDAY folder once per run, not once per stage", () => {
    expect(setup).toContain("FRIDAY_FOLDER_ANNOUNCED");
    const start = setup.indexOf("function fetchModelsAndProbe()");
    const body = setup.slice(start, setup.indexOf("function voiceImportable()", start));
    expect(body.indexOf("FRIDAY_FOLDER_ANNOUNCED")).toBeLessThan(body.indexOf("FRIDAY folder:"));
  });

  it("makes no decision from free memory", () => {
    expect(setup).not.toMatch(/freemem|freeRam|free memory|availableMem/i);
  });
});

describe("the runtimes stamp", () => {
  const files = (dir: string, req: string, cap: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "requirements.txt"), req);
    writeFileSync(path.join(dir, "requirements-capabilities.txt"), cap);
  };
  const base = (dir: string) => ({
    kernelDir: dir,
    pythonVersion: "3.14.10",
    gpu: "nvidia",
    root: "C:/friday",
    scripts: ["scripts/setup-python.cjs"],
  });

  it("changes with a requirements file, the Python version or the card, and not with the GPU libraries (their own stamp)", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-fp-"));
    try {
      files(dir, "fastapi>=0.1\n", "numpy>=1\n");
      const first = runtime.runtimesFingerprint(base(dir));
      expect(runtime.runtimesFingerprint(base(dir))).toBe(first);
      expect(runtime.runtimesFingerprint({ ...base(dir), pythonVersion: "3.13.1" })).not.toBe(
        first,
      );
      expect(runtime.runtimesFingerprint({ ...base(dir), cudaLibs: false, ortGpu: false })).toBe(
        first,
      );
      expect(runtime.runtimesFingerprint({ ...base(dir), gpu: "" })).not.toBe(first);
      writeFileSync(path.join(dir, "requirements-capabilities.txt"), "numpy>=2\n");
      expect(runtime.runtimesFingerprint(base(dir))).not.toBe(first);
      files(dir, "fastapi>=0.2\n", "numpy>=2\n");
      expect(runtime.runtimesFingerprint(base(dir))).not.toBe(first);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the gpu-libs stamp changes with the card, the CUDA libraries and the ONNX build, and not otherwise", () => {
    const gpuBase = {
      pythonVersion: "3.14.10",
      gpu: "nvidia",
      cudaLibs: true,
      ortGpu: true,
      root: "C:/friday",
      scripts: ["scripts/setup-python.cjs"],
    };
    const first = runtime.gpuLibsFingerprint(gpuBase);
    expect(runtime.gpuLibsFingerprint(gpuBase)).toBe(first);
    expect(runtime.gpuLibsFingerprint({ ...gpuBase, cudaLibs: false })).not.toBe(first);
    expect(runtime.gpuLibsFingerprint({ ...gpuBase, ortGpu: false })).not.toBe(first);
    expect(runtime.gpuLibsFingerprint({ ...gpuBase, gpu: "" })).not.toBe(first);
    expect(runtime.gpuLibsFingerprint({ ...gpuBase, pythonVersion: "3.13.1" })).not.toBe(first);
  });

  it("skips pip only when the stamp is fresh and the presence check passes", () => {
    const hit = { minutes: 14, by: "setup", at: "2026-11-29T10:00:00.000Z" };
    expect(runtime.runtimesVerdict({ hit, present: true, argv: [], env: {} })).toEqual({
      reuse: true,
      why: "verified",
    });
  });

  it("re-runs for a stale or missing stamp, a presence miss, --force and FRIDAY_FORCE=1", () => {
    const hit = { minutes: 14, by: "setup", at: "x" };
    expect(runtime.runtimesVerdict({ hit: null, present: true, argv: [], env: {} }).reuse).toBe(
      false,
    );
    expect(runtime.runtimesVerdict({ hit, present: false, argv: [], env: {} })).toEqual({
      reuse: false,
      why: "a package or file is missing",
    });
    expect(runtime.runtimesVerdict({ hit, present: true, argv: ["--force"], env: {} })).toEqual({
      reuse: false,
      why: "forced",
    });
    expect(
      runtime.runtimesVerdict({ hit, present: true, argv: [], env: { FRIDAY_FORCE: "1" } }).reuse,
    ).toBe(false);
  });

  it("uses the stamp window of the setup stages (FRIDAY_VERIFIED_MINUTES, default 360) and the shared stamp file", () => {
    const stamps = require_(path.join(root, "scripts/verified-stamp.cjs")) as {
      record: (name: string, o: Record<string, unknown>) => boolean;
      fresh: (name: string, minutes: number, o: Record<string, unknown>) => unknown;
      verifiedMinutes: (env: Record<string, string>) => number;
    };
    expect(stamps.verifiedMinutes({})).toBe(360);
    const home = mkdtempSync(path.join(tmpdir(), "friday-stamp-"));
    try {
      const now = Date.parse("2026-11-29T12:00:00Z");
      const fingerprint = "abc123";
      stamps.record("runtimes", { root: home, now: now - 359 * 60000, fingerprint });
      expect(stamps.fresh("runtimes", 360, { root: home, now, fingerprint })).toBeTruthy();
      expect(stamps.fresh("runtimes", 360, { root: home, now, fingerprint: "other" })).toBeNull();
      stamps.record("runtimes", { root: home, now: now - 361 * 60000, fingerprint });
      expect(stamps.fresh("runtimes", 360, { root: home, now, fingerprint })).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("is wired: checked before pip runs, cleared when a real run starts, recorded only after a clean run", () => {
    expect(setup).toContain("runtime.runtimesVerdict(");
    expect(setup).toContain("runtime.runtimesFingerprint(");
    expect(setup).toContain('verifiedStamp.stageLine("runtimes"');
    expect(setup).toContain("verifiedMinutes(");
    const check = setup.indexOf("runtime.runtimesVerdict(");
    expect(check).toBeLessThan(setup.indexOf("pip missing - trying"));
    expect(check).toBeLessThan(setup.indexOf("installing kernel requirements from"));
    expect(setup).toContain('verifiedStamp.clear("runtimes"');
    const record = setup.indexOf('verifiedStamp.record("runtimes"');
    expect(record).toBeGreaterThan(setup.indexOf("installing capability extras from"));
    expect(setup.slice(record - 400, record)).toContain("blockers.length");
  });

  it("the GPU libraries are their own phase: not run by runtimes, stamped as gpu-libs, one line when there is nothing to do", () => {
    // The runtimes phase no longer installs them: the only calls sit in gpuLibsPhase, after the two stamps are checked.
    const calls = [...setup.matchAll(/^\s*installGpu(SpeechLibraries|OnnxRuntime)\(\);/gm)];
    expect(calls).toHaveLength(2);
    const phaseAt = setup.indexOf("function gpuLibsPhase()");
    const phase = setup.slice(phaseAt, setup.indexOf("\n}\n", phaseAt) + 3);
    expect(phase).toContain("installGpuSpeechLibraries();");
    expect(phase).toContain("installGpuOnnxRuntime();");
    expect(phase).toContain("GPU libraries: not needed (no NVIDIA GPU on this PC)");
    expect(phase).toContain("this PC's plan keeps speech and ONNX Runtime on the CPU");
    expect(phase).toContain("verifiedStamp.record(GPU_LIBS");
    expect(setup).toContain("runtime.gpuLibsFingerprint(");
    expect(setup).toMatch(
      /function finishRun\(\) \{\s*voiceRuntimesPhase\(\);\s*gpuLibsPhase\(\);/,
    );
    // the GPU speech proof stays with the voice models (it needs them)
    expect(setup).toMatch(/gpuSpeechProofStep\(picked\.root\)/);
  });
});

describe("every pip step reports its size, time and speed", () => {
  it("closes each pip install with `√ pip  done in 44s · 311 MB · 7.1 MB/s` and keeps the live line on a console", () => {
    expect(setup).toMatch(/withActivityCommand\(\s*"pip"/);
    expect(setup).toMatch(/combine: "max",\s*summary: opts\.summary !== false/);
  });

  it("prints size, elapsed, speed and the hash check for the wheel steps that are pinned by SHA-256", () => {
    const line = runtime.installDoneLine({
      label: "CUDA 12 libraries",
      ok: true,
      ms: 101_000,
      bytes: 1.7 * 1024 ** 3,
      sha: true,
    });
    expect(line).toContain("CUDA 12 libraries");
    // Decimal sizes and the DONE state word of the shared console table.
    expect(line).toBe("√ CUDA 12 libraries  DONE in 1m41s · 1.8 GB · 18.1 MB/s · sha256 ok");
    // No hash claim without a hash check.
    expect(
      runtime.installDoneLine({ label: "pip", ok: true, ms: 1000, bytes: 0, sha: false }),
    ).not.toContain("sha256");
    // Every pip step pinned by SHA-256 goes through the measured run (the GPU ONNX Runtime step calls `run` too).
    expect(setup).toContain("function runHashed(");
    expect(setup).toMatch(/args\.includes\("--require-hashes"\) && opts\.summary === undefined/);
    expect(setup).toContain("function hashedLabel(");
    expect(setup).toContain(
      "runtime.installDoneLine({ label, ms: Date.now() - began, bytes, sha: true })",
    );
    // A failed step prints no hash claim.
    expect(setup.slice(setup.indexOf("function runHashed("))).toContain(
      "if (result.error || result.status !== 0) return result;",
    );
  });

  it("downloads get-pip.py and the Python installer through the shared row with a size check", () => {
    const getPip = setup.slice(
      setup.indexOf("function downloadGetPip(url)"),
      setup.indexOf("function runShippedGetPip()"),
    );
    expect(getPip).toContain("runtime.fetchRow(");
    expect(getPip).toContain("sha256: getPipPin.sha256");
    // The row is a courtesy: when it cannot run (a proxy, exit 3), the old transport still downloads the file.
    expect(getPip).toContain("urllib.request.urlretrieve");
    expect(getPip).toContain("isPinnedGetPip(file, getPipPin)");
    expect(runtimeSource).toContain("function fetchRow(");
    expect(runtimeSource).toContain("fetch-file.cjs");
    const official = runtimeSource.slice(runtimeSource.indexOf("function downloadOfficialFile"));
    expect(official).toContain("fetchRow(");
  });
});

describe("the shared download row for get-pip.py and the Python installer", () => {
  it("steps aside when a proxy is set, so the caller's own transports download the file", () => {
    expect(
      runtime.fetchRow("https://example.invalid/get-pip.py", "/tmp/never", {
        env: { HTTPS_PROXY: "http://proxy.invalid:3128" },
      }),
    ).toBeNull();
  });

  it("refuses a non-https address through the row's own exit code, never a download", () => {
    const home = mkdtempSync(path.join(tmpdir(), "friday-row-"));
    try {
      const file = path.join(home, "x.py");
      const result = runtime.fetchRow("http://example.invalid/x.py", file, {
        env: { PATH: process.env["PATH"] ?? "" },
      });
      expect(result?.status).toBe(2);
      expect(() => readFileSync(file)).toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("a pinned (hashed) pip step, run with stand-ins", () => {
  const text = setup.slice(
    setup.indexOf("function hashedLabel("),
    setup.indexOf("const CUDA_LIBS_PROBE"),
  );
  type Result = { status: number | null; error?: Error };
  /** The real hashedLabel and runHashed text with a stand-in pip, console and activity helpers. */
  function harness(options: { status?: number; live?: boolean; bytes?: number }) {
    const printed: string[] = [];
    const calls: Array<{ args: string[]; opts: Record<string, unknown> }> = [];
    const fakeRequire = (name: string) => {
      if (name === "./with-activity.cjs")
        return { pipWatchDirs: () => ["/cache"], liveWanted: () => Boolean(options.live) };
      if (name === "./electron-module.cjs")
        return { load: () => ({ sizeOfAll: () => options.bytes ?? 0 }) };
      throw new Error(`unexpected require ${name}`);
    };
    const run = (_exe: string, args: string[], opts: Record<string, unknown>): Result => {
      calls.push({ args, opts });
      return { status: options.status ?? 0 };
    };
    const bundles = { "cuda13-libs": { id: "CUDA 13 libraries" } };
    const made = new Function(
      "run",
      "runtime",
      "path",
      "PIP_BUNDLES",
      "require",
      "console",
      `${text}\nreturn { hashedLabel, runHashed, installedBytes: () => installedBytes };`,
    )(run, runtime, path, bundles, fakeRequire, { log: (line: string) => printed.push(line) });
    return { ...made, printed, calls } as {
      hashedLabel: (args: string[]) => string;
      runHashed: (exe: string, args: string[], opts?: object) => Result;
      installedBytes: () => number;
      printed: string[];
      calls: typeof calls;
    };
  }
  const args = (file: string) => [
    "-m",
    "pip",
    "install",
    "--require-hashes",
    "--no-deps",
    "-r",
    file,
  ];

  it("names the step by its bundle, its pinned list or its folder", () => {
    const h = harness({});
    expect(h.hashedLabel(args("/t/cuda-libs-pinned.txt"))).toBe("CUDA 12 libraries");
    expect(h.hashedLabel(args("/t/cuda13-libs-pinned.txt"))).toBe("CUDA 13 libraries");
    expect(h.hashedLabel(args("/t/ort-gpu/requirements.txt"))).toBe("onnxruntime-gpu wheel");
    expect(h.hashedLabel(["-m", "pip", "download", "--require-hashes"])).toBe("pinned wheels");
  });

  it("closes a good step with size, time, speed and the hash check, and runs pip without its own summary line", () => {
    const h = harness({ bytes: 1.7 * 1024 ** 3 });
    expect(h.runHashed("python", args("/t/cuda-libs-pinned.txt")).status).toBe(0);
    expect(h.calls.length).toBe(1);
    expect(h.calls[0]?.opts["summary"]).toBe(false);
    expect(h.printed.length).toBe(1);
    expect(h.printed[0]).toMatch(/^√ CUDA 12 libraries {2}DONE in .*1\.8 GB.*[MG]B\/s.*sha256 ok$/);
  });

  it("on a console the live line already closes the step, so only the hash check is added", () => {
    const h = harness({ live: true, bytes: 5 * 1024 ** 2 });
    h.runHashed("python", args("/t/cuda-libs-pinned.txt"));
    expect(h.printed).toEqual(["[FRIDAY] CUDA 12 libraries: SHA-256 checked for every file"]);
  });

  it("a pinned wheel's download and its install do not print the same line twice, and a download is not an install", () => {
    const h = harness({ live: true, bytes: 5 * 1024 ** 2 });
    const download = [
      "-m",
      "pip",
      "download",
      "--no-deps",
      "--require-hashes",
      "-r",
      "/t/ort-gpu/requirements.txt",
    ];
    h.runHashed("python", download);
    h.runHashed("python", args("/t/ort-gpu/requirements.txt"));
    expect(h.printed).toHaveLength(2);
    expect(h.printed[0]).toMatch(/wheel downloaded, SHA-256 checked$/);
    expect(h.printed[1]).toMatch(/SHA-256 checked for every file$/);
    expect(h.printed[0]).not.toBe(h.printed[1]);
    expect(h.installedBytes()).toBe(5 * 1024 ** 2);
  });

  it("adds the measured bytes of every good step to the runtimes tally, and nothing for a failed one", () => {
    const h = harness({ bytes: 1.7 * 1024 ** 3 });
    h.runHashed("python", args("/t/cuda-libs-pinned.txt"));
    h.runHashed("python", args("/t/ort-gpu/requirements.txt"));
    expect(h.installedBytes()).toBe(2 * 1.7 * 1024 ** 3);
    const failed = harness({ status: 1, bytes: 1024 });
    failed.runHashed("python", args("/t/cuda-libs-pinned.txt"));
    expect(failed.installedBytes()).toBe(0);
    // the runtimes tally carries them
    expect(setup).toMatch(/failed: done\.missing,\s*bytes: installedBytes,/);
  });

  it("claims no hash check for a step that failed", () => {
    const h = harness({ status: 1, bytes: 1024 });
    expect(h.runHashed("python", args("/t/cuda-libs-pinned.txt")).status).toBe(1);
    expect(h.printed).toEqual([]);
  });
});

describe("the list of open items has one owner per command", () => {
  const notices = [
    { id: "package:x", kind: "package", label: "x", reason: "it did not install" },
    { id: "package:y", kind: "package", label: "y", reason: "it did not install" },
    {
      id: "model:z",
      kind: "model",
      label: "z",
      reason: "not planned for this PC",
      state: "skipped",
    },
  ];
  const setupNotices = require_(path.join(root, "scripts/setup-notices.cjs"));

  it("a step run by setup, doctor or build prints one count line and leaves the list to its owner", () => {
    for (const owner of ["setup", "doctor", "build"]) {
      const lines = runtime.openItemsLines(notices, {
        env: { FRIDAY_SUMMARY_OWNER: owner },
        setupNotices,
      });
      expect(lines).toEqual(["[FRIDAY] 2 items open, listed at the end"]);
    }
  });

  it("a step run on its own (npm run setup:python) still lists them once", () => {
    const lines = runtime.openItemsLines(notices, { env: {}, setupNotices });
    expect(lines.join("\n")).toContain("2 items");
    expect(lines.some((line: string) => /item\(s\) open, listed at the end/.test(line))).toBe(
      false,
    );
  });

  it("the same count line is printed once per command, not twice in a row", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-count-"));
    try {
      const file = path.join(dir, "friday-notice-list.json");
      writeFileSync(file, "[]");
      const env = { FRIDAY_SUMMARY_OWNER: "setup", FRIDAY_NOTICE_LIST_FILE: file };
      const first = runtime.openItemsLines(notices, { env, setupNotices });
      const second = runtime.openItemsLines(notices, { env, setupNotices });
      expect(first).toEqual(["[FRIDAY] 2 items open, listed at the end"]);
      expect(second).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a later item is counted apart from the open ones, and the pair is printed once per command", () => {
    const later = {
      id: "tool:aria2",
      kind: "tool",
      label: "aria2",
      reason: "install failed",
    };
    const dir = mkdtempSync(path.join(tmpdir(), "friday-count-"));
    try {
      const file = path.join(dir, "friday-notice-list.json");
      writeFileSync(file, "[]");
      const env = { FRIDAY_SUMMARY_OWNER: "setup", FRIDAY_NOTICE_LIST_FILE: file };
      const list = [...notices, later];
      const first = runtime.openItemsLines(list, { env, setupNotices });
      expect(first).toEqual([
        "[FRIDAY] 2 items open, listed at the end",
        "[FRIDAY] 1 item for later in FRIDAY > Install Manager / Models, listed at the end",
      ]);
      expect(runtime.openItemsLines(list, { env, setupNotices })).toEqual([]);
      // the closing count of the notice store prints the same pair, so it adds nothing after it
      expect(setupNotices.summaryLinesOnce(list, { env, owner: "" })).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prints nothing when nothing is open", () => {
    expect(
      runtime.openItemsLines([], { env: { FRIDAY_SUMMARY_OWNER: "setup" }, setupNotices }),
    ).toEqual([]);
  });
});

describe("the model step is settled across separate phase processes", () => {
  const start = setup.indexOf("function everyModelPhaseVerified()");
  const slice = start < 0 ? "" : setup.slice(start, setup.indexOf("\n}\n", start) + 3);
  const stamps = require_(path.join(root, "scripts/verified-stamp.cjs")) as {
    record: (name: string, opts: Record<string, unknown>) => boolean;
    clear: (name: string, opts: Record<string, unknown>) => boolean;
  };
  const build = (dir: string, env: Record<string, string> = {}) =>
    new Function(
      "runtime",
      "verifiedStamp",
      "noticeRoot",
      "process",
      `${slice}\nreturn everyModelPhaseVerified;`,
    )(runtime, stamps, () => dir, { env })() as boolean;

  it("has the helper, and the settle points call it next to the one-process condition", () => {
    expect(slice).toContain("function everyModelPhaseVerified()");
    expect(setup).toMatch(
      /modelPhases\.length === runtime\.MODEL_PHASES\.length \|\| everyModelPhaseVerified\(\)/,
    );
    // a run without the voice-models phase (the local-models stage) settles it too, before it returns
    const early = setup.indexOf('if (!wantsPhase("voice-models")) {');
    expect(early).toBeGreaterThan(-1);
    expect(setup.slice(early, early + 500)).toContain("settleModelStepFromStamps()");
  });

  it("is true only when the six model phases setup runs left a fresh stamp (there is no weights phase)", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-models-settle-"));
    try {
      const ran = [...runtime.MODEL_PHASES];
      expect(ran).toHaveLength(6);
      for (const name of ran.slice(0, 5)) {
        stamps.record(name, { root: dir, by: "setup", fingerprint: `phase-${name}` });
      }
      expect(build(dir)).toBe(false);
      stamps.record(ran[5] as string, { root: dir, by: "setup", fingerprint: "phase-last" });
      expect(build(dir)).toBe(true);
      stamps.clear("voice-models", { root: dir });
      expect(build(dir)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is false without a FRIDAY folder to read the stamps from", () => {
    expect(build("")).toBe(false);
  });
});

describe("the voice runtime check is not printed twice in one setup", () => {
  const start = setup.indexOf("function voiceRuntimeStillVerified()");
  const slice = start < 0 ? "" : setup.slice(start, setup.indexOf("\n}\n", start) + 3);
  const stamps = require_(path.join(root, "scripts/verified-stamp.cjs")) as {
    verifiedMinutes: (env: Record<string, string>) => number;
    fresh: (name: string, minutes: number, opts: Record<string, unknown>) => unknown;
    record: (name: string, opts: Record<string, unknown>) => boolean;
    clear: (name: string, opts: Record<string, unknown>) => boolean;
  };
  const build = (dir: string, argv: string[] = [], env: Record<string, string> = {}) =>
    new Function(
      "verifiedStamp",
      "noticeRoot",
      "process",
      `${slice}\nreturn voiceRuntimeStillVerified;`,
    )(stamps, () => dir, { argv: ["node", "setup-python.cjs", ...argv], env })() as {
      models: number;
      files: number;
    } | null;

  it("is wired: read before the fetch, and the probe and the speak test are skipped only when the fetch passed", () => {
    expect(slice).toContain("function voiceRuntimeStillVerified()");
    const read = setup.indexOf(
      "voiceRuntimeStillVerified()",
      setup.indexOf("function fetchModelsAndProbe()"),
    );
    const fetchAt = setup.indexOf("prefetch-models.cjs", read);
    const skipAt = setup.indexOf("if (!fetchFailed && voiceVerifiedBefore) {");
    const probeAt = setup.indexOf("probing faster-whisper model");
    expect(read).toBeGreaterThan(-1);
    expect(fetchAt).toBeGreaterThan(read);
    expect(skipAt).toBeGreaterThan(fetchAt);
    expect(probeAt).toBeGreaterThan(skipAt);
  });

  it("reuses the check only when voice-models AND voice-files are fresh, never for --force or FRIDAY_FORCE=1", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-voice-verified-"));
    try {
      expect(build(dir)).toBeNull();
      stamps.record("voice-models", { root: dir, by: "setup" });
      expect(build(dir)).toBeNull(); // the models alone were verified: the check has not run yet
      stamps.record("voice-files", { root: dir, by: "setup" });
      expect(build(dir)).toMatchObject({ models: 0, files: 0 });
      expect(build(dir, ["--force"])).toBeNull();
      expect(build(dir, [], { FRIDAY_FORCE: "1" })).toBeNull();
      stamps.clear("voice-models", { root: dir }); // a really broken phase has no stamp: probed again
      expect(build(dir)).toBeNull();
      expect(build("")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("pip stopped by the 30 minute limit (exit 124) is a notice and the end of the methods, never a crash", () => {
  // The two declarations sit above the phase switch (a run of only the later phases reads them); the functions stay here.
  const declarations = setup.slice(
    setup.indexOf("const PIP_HARD_STOP_TEXT"),
    setup.indexOf("let pipHardStopped = false;") + "let pipHardStopped = false;".length,
  );
  const text = `${declarations}\n${setup.slice(
    setup.indexOf("// The step host (scripts/live-console.cjs)"),
    setup.indexOf("// A requirement line may end"),
  )}`;
  type Call = { args: string[] };
  /** The real installWithMethods text with a stand-in pip, clock and notice recorder. */
  function harness(runs: Array<{ status: number; takes: number }>) {
    const calls: Call[] = [];
    const notices: Array<Record<string, string>> = [];
    let clock = 1_000_000;
    const fakeDate = { now: () => clock };
    const run = (_exe: string, args: string[]) => {
      calls.push({ args });
      const next = runs[calls.length - 1] ?? runs[runs.length - 1]!;
      clock += next.takes;
      return { status: next.status };
    };
    const made = new Function(
      "run",
      "notice",
      "log",
      "console",
      "Date",
      "require",
      "python",
      "pipMethods",
      "upgradeDue",
      "installedSizeMb",
      "onnxBefore",
      `${text}\nreturn { installWithMethods, stopped: () => pipHardStopped };`,
    )(
      run,
      (entry: Record<string, string>) => notices.push(entry),
      () => {},
      { error: () => {}, log: () => {} },
      fakeDate,
      (name: string) => {
        if (name === "./live-console.cjs") return { limitsFor: () => ({ hardMs: 30 * 60_000 }) };
        throw new Error(`unexpected require ${name}`);
      },
      "python",
      (extra: string[]) =>
        [1, 2, 3].map((n) => ({ label: `method ${n}`, args: [`m${n}`, ...extra] })),
      false,
      () => 0,
      // No GPU build of ONNX Runtime in this venv: pip's own resolution runs unchanged.
      null,
    ) as { installWithMethods: (extra: string[]) => boolean; stopped: () => boolean };
    return { ...made, calls, notices };
  }

  it("after 30 minutes it records one notice with the exact words, tries no further method, and says it stopped", () => {
    const h = harness([{ status: 124, takes: 30 * 60_000 }]);
    expect(h.installWithMethods(["-r", "x"])).toBe(false);
    expect(h.calls).toHaveLength(1);
    expect(h.stopped()).toBe(true);
    expect(h.notices).toEqual([
      expect.objectContaining({
        id: "package:pip-timeout",
        kind: "package",
        reason: "pip stopped after 30 min with no finish: run npm run setup again, it continues",
        repair: "npm run setup",
      }),
    ]);
  });

  it("a 90 second no-progress stop (also exit 124) still moves on to the next method, without a notice", () => {
    const h = harness([
      { status: 124, takes: 90_000 },
      { status: 0, takes: 5_000 },
    ]);
    expect(h.installWithMethods(["-r", "x"])).toBe(true);
    expect(h.calls).toHaveLength(2);
    expect(h.notices).toEqual([]);
    expect(h.stopped()).toBe(false);
  });

  it("the kernel requirements step ends step 4 with exit 124 and a continue-later line (owner decision 2026-12-04, no longer exit 0) when pip hit the limit", () => {
    expect(setup).toMatch(
      /if \(!installed && pipHardStopped\) \{[\s\S]{0,400}exitIfPipStopped\(\)/,
    );
    expect(setup).toMatch(/function exitIfPipStopped\(\) \{[\s\S]{0,500}process\.exit\(124\)/);
    expect(setup.indexOf("!installed && pipHardStopped")).toBeLessThan(
      setup.indexOf("every official PyPI installation method failed"),
    );
  });
});
