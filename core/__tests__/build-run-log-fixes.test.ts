import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");
const pack = require_(path.join(ROOT, "scripts/electron-pack.cjs")) as {
  condenseBuilderLine: (line: string) => string;
  lineForwarder: (write: (t: string) => void) => ((c: string) => void) & { flush: () => void };
};
const pipeline = require_(path.join(ROOT, "scripts/build-pipeline.cjs")) as {
  seedElectronCache: (target: string, source: string) => string[];
  seedElectronChecksums: (cacheRoot: string, electronDir: string) => string;
  skipReason: (stdout: string) => string;
  selfTestAnswer: (stdout: string) => Record<string, unknown> | null;
  runNode: (script: string, args: string[], root: string) => { notice: boolean };
};

describe("build run log fixes (2026-11-11)", () => {
  it("condenses the oversized duplicate-dependency line and leaves normal lines alone", () => {
    const long = `  • ${"x".repeat(30)} duplicate dependency references ${"dep ".repeat(200)}`;
    const out = pack.condenseBuilderLine(long);
    expect(out.length).toBeLessThan(160);
    expect(out).toContain("duplicate dependency references");
    expect(pack.condenseBuilderLine("  • packaging platform=win32")).toBe(
      "  • packaging platform=win32",
    );
  });

  it("forwards output line by line, including a final line with no newline", () => {
    const got: string[] = [];
    const push = pack.lineForwarder((t) => got.push(t));
    push("one\ntw");
    push("o\r\nthree");
    push.flush();
    expect(got.join("")).toBe("one\ntwo\nthree");
  });

  it("copies the Electron zip into the build cache once and never overwrites", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-ecache-"));
    const source = path.join(tmp, "default");
    const target = path.join(tmp, "build");
    fs.mkdirSync(path.join(source, "abc"), { recursive: true });
    fs.writeFileSync(path.join(source, "abc", "electron-v45.2.1-win32-x64.zip"), "zip");
    fs.writeFileSync(path.join(source, "abc", "SHASUMS256.txt"), "x");
    expect(pipeline.seedElectronCache(target, source)).toEqual(["electron-v45.2.1-win32-x64.zip"]);
    expect(
      fs.readFileSync(path.join(target, "abc", "electron-v45.2.1-win32-x64.zip"), "utf8"),
    ).toBe("zip");
    expect(pipeline.seedElectronCache(target, source)).toEqual([]);
    expect(pipeline.seedElectronCache(target, target)).toEqual([]);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("seeds the shipped Electron checksums at the shared cache root, so a cached zip is checked offline", () => {
    // The owner's build on 2026-11-20 printed `downloaded label=electron progress=100%`: a cache hit still fetched
    // SHASUMS256.txt from GitHub. electron-builder reads `SHASUMS256.txt-<version>` there instead.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-esums-"));
    const electronDir = path.join(tmp, "electron");
    const cacheRoot = path.join(tmp, "cache");
    fs.mkdirSync(electronDir);
    fs.writeFileSync(path.join(electronDir, "package.json"), JSON.stringify({ version: "45.3.1" }));
    const sha = "a".repeat(64);
    fs.writeFileSync(
      path.join(electronDir, "checksums.json"),
      JSON.stringify({
        "electron-v45.3.1-win32-x64.zip": sha,
        "electron-v45.2.0-win32-x64.zip": "b".repeat(64),
        "electron-v45.3.1-bad.zip": "not-a-sha",
      }),
    );
    const file = pipeline.seedElectronChecksums(cacheRoot, electronDir);
    expect(file).toBe(path.join(cacheRoot, "SHASUMS256.txt-45.3.1"));
    // The same line shape electron-builder's parser accepts: `<sha256> *<file>`, only this version, only real hashes.
    expect(fs.readFileSync(file, "utf8")).toBe(`${sha} *electron-v45.3.1-win32-x64.zip\n`);
    expect(pipeline.seedElectronChecksums(cacheRoot, electronDir)).toBe("");
    // A missing package never breaks the build.
    expect(pipeline.seedElectronChecksums(cacheRoot, path.join(tmp, "missing"))).toBe("");
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("the real Electron package ships a checksum for the Windows zip the build packs", () => {
    const real = JSON.parse(
      fs.readFileSync(path.join(ROOT, "node_modules", "electron", "checksums.json"), "utf8"),
    ) as Record<string, string>;
    const version = (
      JSON.parse(
        fs.readFileSync(path.join(ROOT, "node_modules", "electron", "package.json"), "utf8"),
      ) as {
        version: string;
      }
    ).version;
    expect(real[`electron-v${version}-win32-x64.zip`]).toMatch(/^[a-f0-9]{64}$/);
  });

  it("the build drops a dead FRIDAY_PYTHON and runs the environment check in summary mode", () => {
    const src = fs.readFileSync(path.join(ROOT, "scripts/build-pipeline.cjs"), "utf8");
    expect(src).toContain("dropStalePython(process.env)");
    expect(src).toContain('["--fix", "--summary"]');
  });

  it("a reloaded Ollama row is called by its bare tag (kernel pins it too)", () => {
    const py = fs.readFileSync(path.join(ROOT, "kernel/tests/test_router_wire_model.py"), "utf8");
    expect(py).toContain('wire_model == "qwen3:4b"');
    expect(fs.readFileSync(path.join(ROOT, "kernel/router.py"), "utf8")).not.toContain(
      'model.options.get("model", model.id)',
    );
  });

  it("the restart line names the kernel lines that say why a launch had no kernel", () => {
    const harness = require_(path.join(ROOT, "scripts/readiness-test.cjs")) as {
      restartReportLine: (second: unknown, first: unknown) => string;
    };
    const line = harness.restartReportLine(
      {
        stages: [{ name: "BASIC TASK", ok: false, detail: "watchdog" }],
        output:
          "noise\n[kernel] database is locked\nstill noise\nError occurred in handler for 'kernel:rpc'",
      },
      { kernel: { pid: 1, port: 2 } },
    );
    expect(line).toContain("kernel log:");
    expect(line).toContain("database is locked");
  });

  it("inside setup the voice-stack table is a count plus the rows that need a look", () => {
    const stack = require_(path.join(ROOT, "scripts/voice-stack.cjs")) as {
      print: (rows: unknown[], log: (t: string) => void, o: { summary: boolean }) => number;
    };
    const lines: string[] = [];
    const rows = [
      { layer: "a", state: "PASS", name: "one", detail: "x" },
      { layer: "a", state: "INFO", name: "info row", detail: "i" },
      { layer: "a", state: "WARN", name: "two", detail: "y" },
    ];
    expect(stack.print(rows, (t) => lines.push(t), { summary: true })).toBe(0);
    const text = lines.join("\n");
    // Only a row that needs a look is listed (as a NOTICE); a pass and an INFO row are folded into the count.
    expect(text).toContain("NOTICE  two  y");
    expect(text).not.toContain("one ");
    expect(text).not.toContain("info row");
    // R10: an INFO row is a fact this PC carries (noted, never called kept); the count never says "skipped"
    expect(text).toContain("3 rows: 1 kept, 0 failed, 1 notice, 1 noted");
    expect(text).not.toMatch(/skipped/i);
    expect(lines.every((line) => line.length <= 79)).toBe(true);
    expect(fs.readFileSync(path.join(ROOT, "scripts/doctor.cjs"), "utf8")).toContain('"--summary"');
  });

  it("the toolkit step looks at the copy setup chose first, and setup's own check is a summary", () => {
    const toolkit = fs.readFileSync(path.join(ROOT, "scripts/prefetch-toolkit.cjs"), "utf8");
    expect(toolkit).toContain("managed.readFirst(picked.root)");
    const ps = fs.readFileSync(path.join(ROOT, "scripts/setup-windows.ps1"), "utf8");
    expect(ps).toContain("check-environment.cjs --summary --in-setup");
    expect(ps).not.toContain("check-environment.cjs --fix --summary --in-setup");
    // setup starts no Doctor (its own closing table says what failed); the build runs one Doctor pass
    expect(ps).not.toContain("doctor.cjs");
    expect(ps).toContain("setup-notices.cjs --result setup");
  });

  it("no double-quoted PowerShell string has a bare variable-colon (it parses as a scope-qualified variable)", () => {
    const text = fs.readFileSync(path.join(ROOT, "scripts/setup-windows.ps1"), "utf8");
    const scopes = /^(env|script|global|local|private|using|variable|function)$/i;
    const bad: string[] = [];
    text.split(/\r?\n/).forEach((line, i) => {
      for (const quoted of line.matchAll(/"((?:[^"`]|`.)*)"/g)) {
        for (const v of (quoted[1] ?? "").matchAll(/(?<![`$])[$]([A-Za-z_]\w*):/g)) {
          if (!scopes.test(v[1] ?? "")) bad.push(`${i + 1}: ${v[0]}`);
        }
      }
    });
    expect(bad).toEqual([]);
  });

  it("a terminal gets one in-place progress bar per tool download; a log keeps one line per 25 percent", () => {
    const toolkit = require_(path.join(ROOT, "scripts/prefetch-toolkit.cjs")) as {
      eventPrinter: (
        log: (l: string) => void,
        id: string,
        progressLine: undefined,
        o: { tty: boolean; out: { write: (t: string) => void } },
      ) => ((e: unknown) => void) & { end: () => void };
    };
    const written: string[] = [];
    const lines: string[] = [];
    const live = toolkit.eventPrinter((l) => lines.push(l), "cmake", undefined, {
      tty: true,
      out: { write: (t) => written.push(t) },
    });
    for (const percent of [0, 3, 3, 40, 100]) {
      live({ phase: "Downloading", percent, speedMbps: 5.4 });
    }
    live({ line: "installed" });
    live.end();
    const frames = written.filter((t) => t.startsWith("\r"));
    expect(frames).toHaveLength(4); // 0, 3, 40, 100: a repeat of 3 is not redrawn
    expect(frames[2]).toContain("[#####-------]  40%");
    // A running row never reads 100% (the closing row is the only one that does): the last frame holds at 99%.
    expect(frames[3]).toContain("99%");
    expect(frames[3]).not.toContain("100%");
    expect(written.filter((t) => t === "\n")).toHaveLength(1); // the bar is closed before the next message
    // A sentence line carries the shared `[FRIDAY]` tag of scripts/console-table.cjs.
    expect(lines).toEqual(["[FRIDAY] cmake          installed"]);

    const plain: string[] = [];
    const log = toolkit.eventPrinter((l) => plain.push(l), "pandoc", undefined, {
      tty: false,
      out: { write: () => undefined },
    });
    for (let percent = 0; percent <= 100; percent += 1) log({ phase: "Downloading", percent });
    // 25, 50 and 75 percent: never a line at 0% or at the end.
    expect(plain).toHaveLength(3);
    expect(plain.map((line) => /(\d+)%/.exec(line)?.[1])).toEqual(["25", "50", "75"]);
  });

  it("the readiness run starts the installed Ollama first so chat tries the model setup pulled", async () => {
    const harness = require_(path.join(ROOT, "scripts/readiness-test.cjs")) as {
      ensureLocalChatEngine: (deps: Record<string, unknown>) => Promise<Record<string, unknown>>;
    };
    let ups = 0;
    const started: string[] = [];
    const models = {
      ollamaUp: async () => (++ups >= 3 ? new Set(["qwen3:4b"]) : null),
      findOllama: () => ({ exe: "C:/Ollama/ollama.exe" }),
      startOllama: (exe: string) => started.push(exe),
    };
    const result = await harness.ensureLocalChatEngine({ env: {}, models, waitMs: 1 });
    expect(result).toMatchObject({ up: true, started: true, models: 1 });
    expect(started).toEqual(["C:/Ollama/ollama.exe"]);

    const running = await harness.ensureLocalChatEngine({
      env: {},
      models: { ...models, ollamaUp: async () => new Set(["a", "b"]) },
    });
    expect(running).toMatchObject({ up: true, started: false, models: 2 });

    expect(await harness.ensureLocalChatEngine({ env: { CI: "true" }, models })).toMatchObject({
      up: false,
      skipped: "hosted CI",
    });
    const none = await harness.ensureLocalChatEngine({
      env: {},
      models: { ...models, ollamaUp: async () => null, findOllama: () => null },
    });
    expect(none).toMatchObject({ up: false, skipped: "Ollama is not installed" });
  });

  it("a local build stops at a verified, bootable installer; PR Validation and the release still run the install-and-chat check", () => {
    const { readinessSkip } = require_(path.join(ROOT, "scripts/build-pipeline.cjs")) as {
      readinessSkip: (o: { caller: string }, env?: Record<string, string>) => string;
    };
    expect(readinessSkip({ caller: "cmd" }, {})).toMatch(/^not run:/);
    expect(readinessSkip({ caller: "npm" }, {})).toMatch(/^not run:/);
    expect(readinessSkip({ caller: "cmd" }, { FRIDAY_BUILD_READINESS: "1" })).toBe("");
    for (const caller of ["pr-validation", "friday-release", "node", "ci"]) {
      expect(readinessSkip({ caller }, {})).toBe("");
    }
    const pipeline = fs.readFileSync(path.join(ROOT, "scripts/build-pipeline.cjs"), "utf8");
    expect(pipeline).toContain("verify:install");
  });

  it("the step scripts leave through exitCode, never process.exit(), so Windows does not abort a finished step", () => {
    const { leave } = require_(path.join(ROOT, "scripts/leave.cjs")) as {
      leave: (code?: number, graceMs?: number) => number;
    };
    const before = process.exitCode;
    expect(leave(0, 60_000)).toBe(0);
    expect(process.exitCode).toBe(0);
    expect(leave("3" as unknown as number, 60_000)).toBe(3);
    expect(process.exitCode).toBe(3);
    process.exitCode = before;
    for (const file of [
      "scripts/prefetch-toolkit.cjs",
      "scripts/ensure-electron.cjs",
      "scripts/electron-pack.cjs",
    ]) {
      const text = fs.readFileSync(path.join(ROOT, file), "utf8");
      const main = text.slice(
        text.lastIndexOf("require.main === module") > 0
          ? text.lastIndexOf("require.main === module")
          : text.indexOf("function main"),
      );
      expect(main, file).not.toMatch(/process\.exit\(\s*(ok|status|lines|strict)/);
    }
  });

  it("Doctor does not repeat a step a stamp says was verified minutes ago, and a full or stamp-less run still runs every step", async () => {
    const doctor = require_(path.join(ROOT, "scripts/doctor.cjs")) as {
      runDoctor: (
        steps: { name: string; run: () => { status: number }; stamp?: string }[],
        log: (l: string) => void,
        env: Record<string, string>,
        deps: Record<string, unknown>,
      ) => Promise<{ ok: boolean; rows: { name: string; reused?: boolean }[] }>;
    };
    let ran = 0;
    const steps = [
      { name: "a", run: () => (ran++, { status: 0 }) },
      { name: "b", run: () => (ran++, { status: 0 }), stamp: "models" },
    ];
    const asked: string[] = [];
    const recorded: string[] = [];
    const stamps = (fresh: boolean) => ({
      fresh: (name: string) => (
        asked.push(name),
        fresh ? { at: Date.now(), minutes: 3, by: "setup" } : null
      ),
      record: (name: string) => (recorded.push(name), true),
      clear: () => true,
      line: () => "verified 3 minutes ago",
    });
    const base = { platform: "linux", probe: async () => [] };
    const reused = await doctor.runDoctor(
      steps,
      () => undefined,
      {},
      { ...base, stamps: stamps(true) },
    );
    expect(ran).toBe(1);
    expect(reused.ok).toBe(true);
    expect(reused.rows[1]).toMatchObject({ reused: true, minutes: 3 });
    expect(asked).toEqual(["models"]); // only a step with a stamp asks; step a never touches the record
    const stale = await doctor.runDoctor(
      steps,
      () => undefined,
      {},
      { ...base, stamps: stamps(false) },
    );
    expect(ran).toBe(3);
    expect(stale.rows.some((row) => row.reused)).toBe(false);
    expect(recorded).toEqual(["models"]); // a clean pass of the stamped step is recorded for the next command
    const full = await doctor.runDoctor(
      steps,
      () => undefined,
      { FRIDAY_DOCTOR_FULL: "1" },
      { ...base, stamps: stamps(true) },
    );
    expect(ran).toBe(5);
    expect(full.rows.some((row) => row.reused)).toBe(false);
    const real = doctor as unknown as { STEPS: { name: string; stamp?: string }[] };
    expect(real.STEPS.filter((step) => step.stamp).map((step) => step.name)).toEqual([
      "runtime folders and database",
      "speech, voice and chat models",
      "voice files load and speak",
      "voice stack: runners, models, packages and connections",
      "packs that ship inside the EXE",
      "main-process dependencies",
      "environment registry",
    ]);
  });

  it("a local build does not install FRIDAY on the owner's PC; PR Validation still runs the installer lifecycle", () => {
    const { installerSmokeSkip } = require_(path.join(ROOT, "scripts/build-pipeline.cjs")) as {
      installerSmokeSkip: (o: { caller: string }, env?: Record<string, string>) => string;
    };
    expect(installerSmokeSkip({ caller: "cmd" }, {})).toMatch(/^not run:/);
    expect(installerSmokeSkip({ caller: "npm" }, {})).toMatch(/^not run:/);
    expect(installerSmokeSkip({ caller: "cmd" }, { FRIDAY_BUILD_INSTALLER_SMOKE: "1" })).toBe("");
    for (const caller of ["pr-validation", "friday-release", "friday-test-build", "node"]) {
      expect(installerSmokeSkip({ caller }, {})).toBe("");
    }
  });

  it("names why the packaged speech self-test skipped", () => {
    // The owner's build table said only `stt-self-test skipped`.
    expect(
      pipeline.skipReason(
        'noise\n{"ok": true, "skipped": true, "reason": "faster-whisper is not installed"}\n',
      ),
    ).toBe(" (faster-whisper is not installed)");
    expect(pipeline.skipReason('{"ok": true, "skipped": true}')).toBe("");
    expect(pipeline.skipReason("not json")).toBe("");
    expect(pipeline.skipReason('{"skipped": "no model"}')).toBe(" (no model)");
    expect(pipeline.skipReason('{"skipped": false}')).toBe("");
    // The answer is the last JSON object line, whatever was logged before it.
    expect(pipeline.selfTestAnswer('log {x}\n{"ok": true, "skipped": false}\nbye')).toEqual({
      ok: true,
      skipped: false,
    });
    expect(pipeline.selfTestAnswer("stt: decode patch skipped: X\nTraceback")).toBeNull();
    expect(pipeline.selfTestAnswer("[1, 2]")).toBeNull();
    expect(pipeline.skipReason(JSON.stringify({ reason: "x".repeat(200) }))).toHaveLength(93);
  });
});

describe("a build step in a log still ends with its one closing line", () => {
  it("runNode prints `√ <step>  done in ...` for a step run without the live line, and a failed step prints ×", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-run-node-"));
    try {
      fs.mkdirSync(path.join(dir, "scripts"));
      fs.writeFileSync(path.join(dir, "scripts", "quiet-ok.cjs"), "process.exit(0);\n");
      fs.writeFileSync(path.join(dir, "scripts", "quiet-bad.cjs"), "process.exit(3);\n");
      const written: string[] = [];
      const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
        written.push(String(chunk));
        return true;
      });
      try {
        expect(pipeline.runNode("scripts/quiet-ok.cjs", [], dir)).toEqual({ notice: false });
        expect(() => pipeline.runNode("scripts/quiet-bad.cjs", [], dir)).toThrow(/failed \(3\)/);
      } finally {
        spy.mockRestore();
      }
      const text = written.join("");
      expect(text).toMatch(/√ quiet-ok {2}DONE in /);
      expect(text).toMatch(/× quiet-bad {2}FAILED \(exit 3\) after /);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("npm ci asks for the same closing line, and the pack step keeps its label", () => {
    const src = fs.readFileSync(path.join(ROOT, "scripts/build-pipeline.cjs"), "utf8");
    expect(src).toMatch(
      /run\(\s*"npm ci",\s*\[path\.join\(root, "node_modules"\)\],\s*"npm",\s*args,\s*\{\s*cwd: root,\s*env: npmFetchEnv\(process\.env, \{ ipv4First: Boolean\(gate && gate\.ipv4Only\) \}\),?\s*\},\s*\{ summary: true, limit: "npm-ci" \},?\s*\)/,
    );
    // the registry's name is asked first (npm never retries ENOTFOUND itself)
    expect(src).toMatch(/waitForDnsSync\)\(\[npmRegistryHost\(registry\)\]\)/);
    expect(src).toContain('"scripts/electron-pack.cjs": "packing the installer and portable EXE"');
  });
});
