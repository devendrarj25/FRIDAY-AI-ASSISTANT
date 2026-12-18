/**
 * The third Windows log (2026-12-14): step 3 prints one in-place bar per tool, the GGUF modules step has no stuck 0%
 * row, Doctor's llama.cpp update uses the PC's real GPU facts and never swaps a GPU build for CPU, and the plan total
 * counts only what is still missing. Nothing here touches a console, the network, the clock or the real data folder.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");

type Printer = ((event: unknown) => void) & {
  end: () => void;
  hold: () => void;
  finish: (line: string) => void;
  summary: () => { hash: boolean; bytes: number };
};
const toolkit = require_(path.join(ROOT, "scripts/prefetch-toolkit.cjs")) as {
  eventPrinter: (
    log: (line: string) => void,
    id: string,
    legacy: undefined,
    options: { tty: boolean; out: { write: (text: string) => void }; env?: Record<string, string> },
  ) => Printer;
};

const bar = (printer: Printer, percents: number[]) => {
  for (const percent of percents) printer({ phase: "Downloading", percent, speedMbps: 5.4 });
};

describe("step 3 prints one in-place bar per tool", () => {
  it("draws the closing row over the bar of the same tool, in one write, with no blank row", () => {
    const written: string[] = [];
    const lines: string[] = [];
    const printer = toolkit.eventPrinter((line) => lines.push(line), "gradle", undefined, {
      tty: true,
      out: { write: (text) => written.push(text) },
    });
    bar(printer, [0, 41, 100]);
    printer.hold();
    // Nothing ended the row yet: the closing row replaces it.
    expect(written.filter((text) => text === "\n")).toHaveLength(0);
    printer.finish("gradle   [############] DONE  135.1 MB in 26s");
    expect(written.at(-1)).toBe("\rgradle   [############] DONE  135.1 MB in 26s\x1b[K\n");
    expect(lines).toEqual([]);
    // The row is closed: a later finish is a plain line.
    printer.finish("another");
    expect(lines).toEqual(["another"]);
  });

  it("ends a held bar with a newline when any other line comes first, and when another tool starts", () => {
    const written: string[] = [];
    const lines: string[] = [];
    const out = { write: (text: string) => void written.push(text) };
    const first = toolkit.eventPrinter((line) => lines.push(line), "cmake", undefined, {
      tty: true,
      out,
    });
    bar(first, [10, 60]);
    first.hold();
    const second = toolkit.eventPrinter((line) => lines.push(line), "ninja", undefined, {
      tty: true,
      out,
    });
    bar(second, [5]);
    // cmake's bar was ended by a newline before ninja's first frame was drawn.
    const newline = written.indexOf("\n");
    const ninjaFrame = written.findIndex((text) => text.startsWith("\rninja"));
    expect(newline).toBeGreaterThan(-1);
    expect(newline).toBeLessThan(ninjaFrame);
    second.end();
  });

  it("keeps a failed download's bar and ends it with a newline (end, not hold)", () => {
    const written: string[] = [];
    const printer = toolkit.eventPrinter(() => undefined, "cmake", undefined, {
      tty: true,
      out: { write: (text) => written.push(text) },
    });
    bar(printer, [10, 63]);
    printer.end();
    expect(written.at(-1)).toBe("\n");
  });

  it("does not print the toolchain's SHA-256 narration as lines; the proof still reaches the closing row", () => {
    const lines: string[] = [];
    const printer = toolkit.eventPrinter((line) => lines.push(line), "gradle", undefined, {
      tty: false,
      out: { write: () => undefined },
    });
    printer({ phase: "Verifying", line: "checking the SHA-256 against the official release" });
    printer({ phase: "Verifying", line: "sha256 verified", verified: true });
    expect(lines).toEqual([]);
    expect(printer.summary().hash).toBe(true);
    // A failed check is never swallowed.
    printer({ phase: "Running", line: "tried: sha256 (failed)" });
    expect(lines.join("\n")).toContain("sha256 (failed)");
  });

  it("keeps the narration with FRIDAY_VERBOSE=1", () => {
    const lines: string[] = [];
    const printer = toolkit.eventPrinter((line) => lines.push(line), "gradle", undefined, {
      tty: false,
      out: { write: () => undefined },
      env: { FRIDAY_VERBOSE: "1" },
    });
    printer({ phase: "Verifying", line: "checking the SHA-256 against the official release" });
    expect(lines.join("\n")).toContain("checking the SHA-256");
  });

  it("a piped child under the live host reports records and never draws a cursor row itself", () => {
    const source = fs.readFileSync(path.join(ROOT, "scripts/prefetch-toolkit.cjs"), "utf8");
    // The mode comes from the one shared decision: a console draws, a pipe under the host reports, anything else logs.
    expect(source).toContain("progressMode({ stream: process.stdout, env })");
    expect(source).toMatch(/tty: mode === "tty",\s*protocol: mode === "protocol"/);
    expect(source).not.toMatch(/FRIDAY_LIVE_TTY \|\| ""\) === "1"\)/);
    const host = fs.readFileSync(path.join(ROOT, "scripts/live-console.cjs"), "utf8");
    expect(host).toContain('FRIDAY_LIVE_TTY: logMode ? "" : "1"');
    // The host never closes an open row on a timer: that turned every percent of a slow download into a line.
    expect(host).not.toMatch(/live\.resume\(openRow\);\s*openRow = false;\s*\}\s*\}, 1200\)/);
  });
});

describe("a bundle of small files has no stuck 0% row", () => {
  const fetchFile = require_(path.join(ROOT, "scripts/fetch-file.cjs")) as {
    makeReporter: (
      label: string,
      stream: { isTTY: boolean; write: (text: string) => void },
      env: Record<string, string>,
      now: () => number,
    ) => (
      progress: { bytesDone: number; bytesTotal: number },
      state?: string,
      extra?: { sha?: boolean },
    ) => void;
  };

  it("keeps the clock without drawing a row, then closes with the real time", () => {
    for (const isTTY of [true, false]) {
      const out: string[] = [];
      let clock = 0;
      const draw = fetchFile.makeReporter(
        "GGUF modules",
        { isTTY, write: (text) => void out.push(text) },
        {},
        () => clock,
      );
      draw({ bytesDone: 0, bytesTotal: 0 }, "quiet");
      clock = 4000;
      draw({ bytesDone: 2_000_000, bytesTotal: 0 }, "quiet");
      expect(out).toEqual([]);
      clock = 8000;
      draw({ bytesDone: 4_000_000, bytesTotal: 4_000_000 }, "done", { sha: true });
      const flat = out.join("").replace(/\x1b\[[0-9;]*[A-Za-z]|\r/g, "");
      expect(flat).toContain("GGUF modules");
      expect(flat).toContain("DONE");
      expect(flat).toMatch(/in 8s/);
      expect(flat).not.toMatch(/\b0%/);
    }
  });

  it("sizes a log's row to the console like a live row (12 cells), never the 24-cell row", () => {
    const lines: string[] = [];
    const draw = fetchFile.makeReporter(
      "node.msi",
      { isTTY: false, write: (text) => void lines.push(text) },
      {},
      () => 0,
    );
    draw({ bytesDone: 10_000_000, bytesTotal: 40_000_000 });
    expect(lines.join("")).toMatch(/\[#{3}-{9}\]|\[#{2,4}-+\]/);
    expect(lines.join("")).not.toMatch(/\[[#-]{24}\]/);
  });
});

describe("Doctor's llama.cpp update", () => {
  type Steps = {
    ready: (id: string) => { ok: boolean; reason?: string };
    apply: (id: string, resolved: unknown) => Promise<void>;
  };
  const runners = require_(path.join(ROOT, "scripts/runners-status.cjs")) as {
    defaultSteps: (deps: Record<string, unknown>) => Steps;
    runUpdate: (
      config: unknown,
      options: Record<string, unknown>,
    ) => Promise<Array<{ id: string; state: string; reason: string | null }>>;
  };
  const GPU_FACTS = { gpus: [{ vendor: "NVIDIA", name: "RTX 2060" }] };
  const steps = (extra: Record<string, unknown>) =>
    runners.defaultSteps({
      root: path.join(os.tmpdir(), "friday-runner-update-none"),
      platform: "win32",
      ...extra,
    });

  const engine = (tag = "b13265", backend = "cuda") => {
    const state = { installed: true, backend, tag };
    return { state, detect: () => ({ ...state }) };
  };

  it("asks the PC record for the GPU, not a GPU-less guess, and keeps to the installed backend", async () => {
    const asked: Array<Record<string, unknown>> = [];
    const now = engine();
    const s = steps({
      readFacts: () => GPU_FACTS,
      detect: now.detect,
      install: async (ctx: Record<string, unknown>) => {
        asked.push(ctx);
        now.state.tag = "b13267";
        return { ok: true, backend: "cuda" };
      },
    });
    await s.apply("llamacpp", { tag: "b13267" });
    expect(asked).toHaveLength(1);
    // `only` stops the installer from stepping down inside the update (no wasted Vulkan install, no pruned fallback).
    expect(asked[0]).toMatchObject({
      facts: GPU_FACTS,
      backend: "cuda",
      only: "cuda",
      board: false,
    });
    expect(asked[0]).not.toHaveProperty("keepCurrent");
    expect(typeof asked[0]?.["fetchModel"]).toBe("function");
  });

  it("never accepts a build that stepped down: the run rolls back instead of leaving CPU in place of CUDA", async () => {
    const now = engine();
    const s = steps({
      readFacts: () => GPU_FACTS,
      detect: now.detect,
      install: async () => ({ ok: true, backend: "cpu" }),
    });
    await expect(s.apply("llamacpp", { tag: "b13267" })).rejects.toThrow(
      /cuda build did not install \(it fell back to cpu\)/,
    );
  });

  it("does not report UPDATED when the installer still sees the old build (its own release read was older)", async () => {
    const now = engine();
    const s = steps({
      readFacts: () => GPU_FACTS,
      detect: now.detect,
      install: async () => ({ ok: true, backend: "cuda" }),
    });
    await expect(s.apply("llamacpp", { tag: "b13267" })).rejects.toThrow(
      "b13267 was not installed (the installer's own release read still gives b13265)",
    );
  });

  it("leaves an optional build (ROCm, SYCL, OpenVINO) to setup, with a plain reason", () => {
    const now = engine("b13265", "rocm");
    const s = steps({ readFacts: () => GPU_FACTS, detect: now.detect });
    // The installed backend is not one the base chain of this PC lists.
    expect(s.ready("llamacpp")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/rocm build is an optional build; it updates from setup/),
    });
  });

  it("names the real cause, not the engine installer's whole sentence", async () => {
    const s = steps({
      readFacts: () => GPU_FACTS,
      detect: engine().detect,
      install: async () => ({
        ok: false,
        error:
          "llama.cpp was not installed (cuda: the download was refused); the previous install is untouched",
      }),
    });
    await expect(s.apply("llamacpp", { tag: "b13267" })).rejects.toThrow(
      "the cuda build did not install (cuda: the download was refused)",
    );
  });

  it("is skipped honestly, nothing changed, when this PC has no measurement", async () => {
    expect(steps({ readFacts: () => null }).ready("llamacpp")).toMatchObject({ ok: false });
    expect(steps({ readFacts: () => GPU_FACTS }).ready("llamacpp")).toEqual({ ok: true });
    expect(steps({ readFacts: () => null }).ready("ollama")).toEqual({ ok: true });
    const calls: string[] = [];
    const rows = await runners.runUpdate(
      { runners: [{ id: "llamacpp", name: "llama.cpp", source: { sources: [] } }] },
      {
        installed: { llamacpp: "b13265" },
        resolve: async () => ({ ok: true, tag: "b13267", version: "b13267", action: "update" }),
        ready: () => ({ ok: false, reason: "the update needs the measurement of this PC" }),
        apply: async () => void calls.push("apply"),
        health: async () => ({ ok: true }),
        restore: async () => void calls.push("restore"),
      },
    );
    expect(calls).toEqual([]);
    expect(rows[0]).toMatchObject({ id: "llamacpp", state: "KEPT" });
    expect(rows[0]?.reason).toMatch(/^b13265 stays: the update needs the measurement of this PC/);
  });
});

describe("the plan total counts only what is still missing", () => {
  const models = require_(path.join(ROOT, "scripts/prefetch-models.cjs")) as {
    gpuLibsOnDisk: (
      env: Record<string, string>,
      deps: { python: string },
    ) => Record<string, boolean>;
    getsLines: (plan: unknown) => string[];
  };
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });
  const venv = (files: string[]) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-gpulibs-"));
    dirs.push(dir);
    const site = path.join(dir, "Lib", "site-packages");
    for (const file of files) {
      const full = path.join(site, "nvidia", ...file.split("/"));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, "x");
    }
    return path.join(dir, "Scripts", "python.exe");
  };

  it("reads the CUDA 12 libraries and both ONNX Runtime library bundles from the files themselves", () => {
    const python = venv([
      "cublas/bin/cublas64_12.dll",
      "cudnn/bin/cudnn64_9.dll",
      "cu13/bin/x86_64/cudart64_13.dll",
    ]);
    expect(models.gpuLibsOnDisk({}, { python })).toEqual({
      "cuda-libs": true,
      "cuda13-libs": true,
      "cuda12-ort-libs": false,
    });
  });

  it("says nothing is installed for a half-installed set, an empty venv and no Python", () => {
    expect(
      models.gpuLibsOnDisk({}, { python: venv(["cublas/bin/cublas64_12.dll"]) })["cuda-libs"],
    ).toBe(false);
    expect(models.gpuLibsOnDisk({}, { python: venv([]) })).toEqual({
      "cuda-libs": false,
      "cuda13-libs": false,
      "cuda12-ort-libs": false,
    });
    expect(
      models.gpuLibsOnDisk({}, { python: path.join(os.tmpdir(), "no-such-venv/py.exe") }),
    ).toEqual({
      "cuda-libs": false,
      "cuda13-libs": false,
      "cuda12-ort-libs": false,
    });
  });
});
