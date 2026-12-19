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
  // The record shape electron/hardware.cjs writes (vendor in lower case, driver, VRAM, compute capability), so the base
  // chain really holds CUDA and the CUDA update path is the one these tests drive.
  const GPU_FACTS = {
    gpus: [
      {
        vendor: "nvidia",
        name: "NVIDIA GeForce RTX 2060",
        driver: "581.57",
        vramGb: 6,
        computeCap: 7.5,
      },
    ],
    cuda: { driverCuda: "13.0" },
  };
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

  it("the PC facts put CUDA in the chain, so an installed CUDA build is updated as CUDA (not left as an optional build)", async () => {
    const llama = require_(path.join(ROOT, "electron/llama-runtime.cjs")) as {
      backendChain: (facts: unknown) => { chain: Array<{ backend: string }> };
    };
    expect(llama.backendChain(GPU_FACTS).chain.map((e) => e.backend)).toContain("cuda");
    const now = engine("b13040", "cuda");
    const asked: Array<Record<string, unknown>> = [];
    const s = steps({
      readFacts: () => GPU_FACTS,
      detect: now.detect,
      install: async (ctx: Record<string, unknown>) => {
        asked.push(ctx);
        now.state.tag = "b13468";
        return { ok: true, backend: "cuda" };
      },
    });
    expect(s.ready("llamacpp")).toEqual({ ok: true });
    await s.apply("llamacpp", { tag: "b13468" });
    expect(asked[0]).toMatchObject({ backend: "cuda", only: "cuda" });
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

describe("Doctor's llama.cpp update: an awaited check, a demoting rollback and an honest result", () => {
  type Health = { ok: boolean; reason?: string };
  type RealSteps = {
    apply: (id: string, resolved: unknown, o?: { signal?: AbortSignal }) => Promise<void>;
    health: (id: string, resolved?: unknown) => Promise<Health>;
    restore: (id: string, resolved?: unknown) => Promise<void>;
    repair: (id: string) => Promise<{ ok: boolean; tag?: string; how?: string; reason?: string }>;
  };
  type Result = {
    id: string;
    state: string;
    reason: string | null;
    attention?: boolean;
    broken?: boolean;
  };
  const runners = require_(path.join(ROOT, "scripts/runners-status.cjs")) as {
    defaultSteps: (deps: Record<string, unknown>) => RealSteps;
    runUpdate: (config: unknown, options: Record<string, unknown>) => Promise<Result[]>;
    main: (argv: string[], deps: Record<string, unknown>) => Promise<number>;
  };
  const engines = require_(path.join(ROOT, "electron/engine-install.cjs")) as {
    ENGINES: Record<string, unknown>;
    detectEngine: (
      root: string,
      spec: unknown,
    ) => { installed: boolean; tag?: string; path?: string };
    demoteFolder: (dir: string, deps?: Record<string, unknown>) => { ok: boolean; error?: string };
    MARKER: string;
  };
  const notices = require_(path.join(ROOT, "scripts/setup-notices.cjs")) as {
    readNotices: (root: string) => Array<{ id: string } & Record<string, unknown>>;
    recordNotice: (entry: Record<string, unknown>, o: Record<string, unknown>) => string;
  };
  const pins = require_(path.join(ROOT, "electron/pin-resolver.cjs")) as {
    recordInstall: (
      id: string,
      record: Record<string, unknown>,
      o: Record<string, unknown>,
    ) => boolean;
  };
  const FACTS = {
    gpus: [{ vendor: "nvidia", driver: "581.57", vramGb: 6, computeCap: 7.5 }],
    cuda: { driverCuda: "13.0" },
  };
  const BIN = process.platform === "win32" ? "llama-server.exe" : "llama-server";
  const spec = engines.ENGINES["llama.cpp"];
  const roots: string[] = [];
  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });
  const freshRoot = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-llama-rollback-"));
    roots.push(dir);
    return dir;
  };
  const engineDir = (root: string) => path.join(root, "runtime", "engines", "llama.cpp");
  /** One engine folder with its binary and (unless `marker` is null) the installer's marker. */
  const putFolder = (
    root: string,
    name: string,
    marker: Record<string, unknown> | null = { tag: name.split("-")[0], backend: "cuda" },
  ) => {
    const dir = path.join(engineDir(root), name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, BIN), "binary");
    if (marker) fs.writeFileSync(path.join(dir, engines.MARKER), JSON.stringify(marker));
    return dir;
  };
  const activeTag = (root: string) => engines.detectEngine(root, spec).tag;
  /** Steps on a temp engine root whose install adds the b13468 folder, as the real installer's swap does. */
  const onRoot = (root: string, extra: Record<string, unknown> = {}) =>
    runners.defaultSteps({
      root,
      platform: "win32",
      readFacts: () => FACTS,
      install: async () => {
        putFolder(root, "b13468-cuda-13.5", {
          tag: "b13468",
          backend: "cuda",
          installedAt: 2_000,
        });
        return { ok: true, backend: "cuda" };
      },
      ...extra,
    });

  it("awaits the real health check: a binary that starts is healthy, not 'llama-server --version failed'", async () => {
    // node --version exits 0 on every machine: the check that was never awaited turned this into a failure.
    const s = runners.defaultSteps({
      platform: "win32",
      detect: () => ({ installed: true, path: process.execPath, tag: "b13468" }),
    });
    await expect(s.health("llamacpp")).resolves.toEqual({ ok: true });
  });

  it("keeps the real cause of a failed check, and gives the check the long timeout", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const s = runners.defaultSteps({
      platform: "win32",
      detect: () => ({ installed: true, path: "/x/llama-server", tag: "b13468" }),
      check: async (_bin: string, _args: string[], o: Record<string, unknown>) => {
        seen.push(o);
        return { ok: false, reason: "it could not start (exit status 0xc0000135)" };
      },
    });
    await expect(s.health("llamacpp")).resolves.toEqual({
      ok: false,
      reason: "it could not start (exit status 0xc0000135)",
    });
    expect(seen).toEqual([{ timeoutMs: 20000 }]);
  });

  it("demoteFolder takes a folder out of use through its marker, atomically, and the older trusted folder is active", () => {
    const root = freshRoot();
    putFolder(root, "b13040-cuda-13.5", { tag: "b13040", backend: "cuda", installedAt: 1_000 });
    const fresh = putFolder(root, "b13468-cuda-13.5", {
      tag: "b13468",
      backend: "cuda",
      installedAt: 2_000,
    });
    expect(activeTag(root)).toBe("b13468");
    expect(engines.demoteFolder(fresh, { now: () => 5 })).toEqual({ ok: true });
    const marker = JSON.parse(fs.readFileSync(path.join(fresh, engines.MARKER), "utf8"));
    expect(marker).toMatchObject({ tag: "b13468", active: false, healthy: false, demotedAt: 5 });
    expect(fs.readdirSync(fresh).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    expect(activeTag(root)).toBe("b13040");
  });

  it("a rollback demotes and removes the new folder, finds the old build again and checks that it starts", async () => {
    const root = freshRoot();
    putFolder(root, "b13040-cuda-13.5", { tag: "b13040", backend: "cuda", installedAt: 1_000 });
    const checked: string[] = [];
    const s = onRoot(root, {
      check: async (bin: string) => {
        checked.push(bin);
        return { ok: true };
      },
    });
    await s.apply("llamacpp", { tag: "b13468" });
    expect(activeTag(root)).toBe("b13468");
    await s.restore("llamacpp");
    expect(activeTag(root)).toBe("b13040");
    expect(fs.existsSync(path.join(engineDir(root), "b13468-cuda-13.5"))).toBe(false);
    expect(checked).toEqual([path.join(engineDir(root), "b13040-cuda-13.5", BIN)]);
  });

  it("a folder Windows still holds is not a failed rollback: demoted is enough, the old build is active", async () => {
    const root = freshRoot();
    putFolder(root, "b13040-cuda-13.5", { tag: "b13040", backend: "cuda", installedAt: 1_000 });
    const locked = {
      ...fs,
      rmSync: () => {
        throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      },
    };
    const s = onRoot(root, { fs: locked, check: async () => ({ ok: true }) });
    await s.apply("llamacpp", { tag: "b13468" });
    await expect(s.restore("llamacpp")).resolves.toBeUndefined();
    expect(activeTag(root)).toBe("b13040");
    const left = JSON.parse(
      fs.readFileSync(path.join(engineDir(root), "b13468-cuda-13.5", engines.MARKER), "utf8"),
    );
    expect(left).toMatchObject({ active: false, healthy: false });
  });

  it("an old build with no marker becomes active again: the held new folder is moved aside by name", async () => {
    const root = freshRoot();
    putFolder(root, "b13040-cuda-13.5", null);
    const locked = {
      ...fs,
      rmSync: () => {
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      },
    };
    const s = onRoot(root, { fs: locked, check: async () => ({ ok: true }) });
    await s.apply("llamacpp", { tag: "b13468" });
    await s.restore("llamacpp");
    expect(activeTag(root)).toBe("b13040-cuda-13.5");
    expect(fs.existsSync(path.join(engineDir(root), "b13468-cuda-13.5.prev"))).toBe(true);
  });

  it("a .prev left by an earlier rollback of the same build does not stop the move aside", async () => {
    const root = freshRoot();
    putFolder(root, "b13040-cuda-13.5", null);
    const stale = path.join(engineDir(root), "b13468-cuda-13.5.prev");
    fs.mkdirSync(stale, { recursive: true });
    fs.writeFileSync(path.join(stale, "old.txt"), "earlier rollback");
    let held = true;
    const locked = {
      ...fs,
      rmSync: (target: string, o: fs.RmOptions) => {
        // Only the new build's folder is held by Windows; its stale .prev can go.
        if (held && target === path.join(engineDir(root), "b13468-cuda-13.5"))
          throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
        return fs.rmSync(target, o);
      },
      renameSync: (from: string, to: string) => {
        // Windows refuses to rename a folder onto one that exists.
        if (fs.existsSync(to)) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
        return fs.renameSync(from, to);
      },
    };
    const s = onRoot(root, { fs: locked, check: async () => ({ ok: true }) });
    await s.apply("llamacpp", { tag: "b13468" });
    await expect(s.restore("llamacpp")).resolves.toBeUndefined();
    held = false;
    expect(activeTag(root)).toBe("b13040-cuda-13.5");
    expect(fs.existsSync(path.join(stale, "old.txt"))).toBe(false);
    expect(fs.existsSync(path.join(stale, BIN))).toBe(true);
  });

  it("a repair that runs past the time limit is stopped and said so: the required notice, exit 1", async () => {
    const root = freshRoot();
    let signalSeen: AbortSignal | undefined;
    const rows = await runners.runUpdate(config, {
      root,
      installed: { llamacpp: "b13040" },
      resolve: async () => ({ ok: true, tag: "b13468", version: "b13468", action: "update" }),
      deadlineMs: 20,
      apply: async () => {},
      health: async () => ({ ok: false, reason: "x" }),
      restore: async () => {
        throw new Error("no llama.cpp build is left");
      },
      repair: (_id: string, _r: unknown, o: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          signalSeen = o.signal;
          o.signal.addEventListener("abort", () =>
            resolve({ ok: false, reason: "the download was stopped" }),
          );
        }),
    });
    expect(signalSeen?.aborted).toBe(true);
    expect(rows[0]).toMatchObject({ state: "FAILED", attention: true, broken: true });
    expect(rows[0]?.reason).toContain(
      "no llama.cpp build starts after the update (the reinstall was stopped after 1 s, the time limit of the update)",
    );
    expect(notices.readNotices(root).find((n) => n.id === "llamacpp-runtime")).toMatchObject({
      required: true,
      state: "failed",
    });
  });

  it("'restored' is never claimed unchecked: an old build that does not start makes the restore fail with that cause", async () => {
    const root = freshRoot();
    putFolder(root, "b13040-cuda-13.5", { tag: "b13040", backend: "cuda", installedAt: 1_000 });
    const s = onRoot(root, {
      check: async () => ({ ok: false, reason: "did not answer within 20 s" }),
    });
    await s.apply("llamacpp", { tag: "b13468" });
    await expect(s.restore("llamacpp")).rejects.toThrow(
      "b13040 does not start (did not answer within 20 s)",
    );
  });

  it("repair: the build in use is kept when it starts, and reinstalled at the installed backend when it does not", async () => {
    const root = freshRoot();
    putFolder(root, "b13040-cuda-13.5", { tag: "b13040", backend: "cuda", installedAt: 1_000 });
    const ok = onRoot(root, { check: async () => ({ ok: true }) });
    await expect(ok.repair("llamacpp")).resolves.toEqual({
      ok: true,
      tag: "b13040",
      how: "in use",
    });

    const asked: Array<Record<string, unknown>> = [];
    let calls = 0;
    const s = onRoot(root, {
      check: async () => ({ ok: (calls += 1) > 1 }),
      install: async (ctx: Record<string, unknown>) => {
        asked.push(ctx);
        putFolder(root, "b13468-cuda-13.5", { tag: "b13468", backend: "cuda", installedAt: 3_000 });
        return { ok: true, backend: "cuda" };
      },
    });
    await expect(s.repair("llamacpp")).resolves.toEqual({
      ok: true,
      tag: "b13468",
      how: "reinstalled",
    });
    expect(asked[0]).toMatchObject({ facts: FACTS, backend: "cuda", only: "cuda", board: false });
  });

  const config = { runners: [{ id: "llamacpp", name: "llama.cpp", source: { sources: [] } }] };
  const behind = {
    installed: { llamacpp: "b13040" },
    resolve: async () => ({ ok: true, tag: "b13468", version: "b13468", action: "update" }),
  };

  it("FAILED and no build starts: it is reinstalled, and when that fails too the required llamacpp-runtime notice is recorded", async () => {
    const root = freshRoot();
    const errors: string[] = [];
    const code = await runners.main(["--update"], {
      config,
      root,
      ...behind,
      apply: async () => {},
      health: async () => ({ ok: false, reason: "it could not start (exit status 0xc0000135)" }),
      restore: async () => {
        throw new Error("no llama.cpp build is left (b13040 is gone)");
      },
      repair: async () => ({
        ok: false,
        reason: "the reinstall failed (the download was refused)",
      }),
      env: {},
      out: () => {},
      err: (line: string) => errors.push(line),
    });
    expect(code).toBe(1);
    expect(errors[0]).toMatch(/^FAILED llamacpp: llamacpp b13468 failed its health check/);
    expect(errors[0]).toContain("no llama.cpp build starts after the update");
    expect(errors[0]).toContain("Next: node scripts/setup-python.cjs --phase engines");
    const recorded = notices.readNotices(root).find((n) => n.id === "llamacpp-runtime");
    // Required (category 6): Doctor's blocker list and the build gate no longer treat this PC as verified.
    expect(recorded).toMatchObject({
      id: "llamacpp-runtime",
      state: "failed",
      required: true,
      stage: 6,
      repair: "node scripts/setup-python.cjs --phase engines",
    });
  });

  it("FAILED but the build in use starts: exit 1 with that said, and an older llamacpp-runtime notice is cleared", async () => {
    const root = freshRoot();
    notices.recordNotice(
      { id: "llamacpp-runtime", kind: "runtime", reason: "old", state: "failed" },
      { root, print: false },
    );
    const rows = await runners.runUpdate(config, {
      root,
      ...behind,
      apply: async () => {},
      health: async () => ({ ok: false, reason: "x" }),
      restore: async () => {
        throw new Error("b13468 is still the active build");
      },
      repair: async () => ({ ok: true, tag: "b13468", how: "in use" }),
    });
    expect(rows[0]).toMatchObject({ state: "FAILED", attention: true });
    expect(rows[0]?.broken).toBeUndefined();
    expect(rows[0]?.reason).toMatch(/b13468 is in use and starts$/);
    expect(notices.readNotices(root).find((n) => n.id === "llamacpp-runtime")).toBeUndefined();
  });

  it("a healthy update clears an older llamacpp-runtime notice and exits 0", async () => {
    const root = freshRoot();
    notices.recordNotice(
      { id: "llamacpp-runtime", kind: "runtime", reason: "old", state: "failed" },
      { root, print: false },
    );
    const code = await runners.main(["--update"], {
      config,
      root,
      ...behind,
      apply: async () => {},
      health: async () => ({ ok: true }),
      restore: async () => {},
      env: {},
      out: () => {},
      err: () => {},
    });
    expect(code).toBe(0);
    expect(notices.readNotices(root).find((n) => n.id === "llamacpp-runtime")).toBeUndefined();
  });

  it("the time limit stops the download, waits for apply to settle, and only then restores: KEPT, exit-worthy", async () => {
    const calls: string[] = [];
    const rows = await runners.runUpdate(config, {
      root: freshRoot(),
      ...behind,
      deadlineMs: 30,
      apply: (_id: string, _resolved: unknown, o: { signal: AbortSignal }) =>
        new Promise<void>((_resolve, reject) => {
          calls.push("apply");
          o.signal.addEventListener("abort", () => {
            calls.push("aborted");
            setTimeout(() => {
              calls.push("apply settled");
              reject(new Error("the download was stopped"));
            }, 5);
          });
        }),
      health: async () => ({ ok: true }),
      restore: async () => void calls.push("restore"),
    });
    expect(calls).toEqual(["apply", "aborted", "apply settled", "restore"]);
    expect(rows[0]).toMatchObject({ state: "KEPT", attention: true });
    expect(rows[0]?.reason).toBe(
      "llamacpp b13468 failed to install (stopped after 1 s, the time limit of the update); b13040 restored",
    );
  });

  it("Ollama: the restore of the earlier installer has its own time limit, as the install has", async () => {
    const root = freshRoot();
    pins.recordInstall(
      "ollama",
      { version: "0.41.0", previous: { version: "0.40.17", path: "/old/OllamaSetup.exe" } },
      { root },
    );
    const runs: Array<{ file: string; opts: Record<string, unknown> }> = [];
    const s = runners.defaultSteps({
      root,
      platform: "win32",
      run: (file: string, _args: string[], opts: Record<string, unknown>) => {
        runs.push({ file, opts });
        return { status: 0 };
      },
    });
    await s.restore("ollama");
    expect(runs).toEqual([
      { file: "/old/OllamaSetup.exe", opts: { windowsHide: true, timeout: 600000 } },
    ]);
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
