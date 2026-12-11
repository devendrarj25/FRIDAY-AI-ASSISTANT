/**
 * The eleven stages of `npm run setup` as one truth: the titles `Step N of 11` prints (scripts/setup-windows.ps1), the rows of
 * the closing table (scripts/setup-notices.cjs STAGES), the phases of scripts/setup-python.cjs behind them, and the console
 * preparation of the script. Linux unit tests only: Windows PowerShell 5.1 and the real console run on the owner's PC.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..", "..");
const require_ = createRequire(import.meta.url);
const notices = require_("../../scripts/setup-notices.cjs");
const stamp = require_("../../scripts/verified-stamp.cjs");
const live = require_("../../scripts/live-console.cjs");
const ps1 = readFileSync(path.join(root, "scripts/setup-windows.ps1")).toString("latin1");
const setupPython = readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");

/** The titles of the eleven steps, in the owner's order. */
const TITLES = [
  "Node + Electron",
  "Toolchain",
  "Agent tools",
  "Python packages and runtimes",
  "GPU libraries",
  "Model runners",
  "Chat models (fast + best)",
  "Voice packs and models",
  "Packs for the EXE",
  "Tuning kits",
  "Final check (no downloads)",
];

const fn = (name: string) =>
  ps1.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^}\\r?$`, "m"))?.[0] ?? "";

describe("the titles are one list in the script and in the closing table", () => {
  it("setup prints the eleven titles in order, and the closing table names the same eleven stages", () => {
    const printed = [...ps1.matchAll(/^ {2}Write-Stage (\d+) '([^']+)'\r?$/gm)].map((m) => [
      Number(m[1]),
      m[2],
    ]);
    expect(printed).toEqual(TITLES.map((title, i) => [i + 1, title]));
    expect((notices.STAGES as { n: number; name: string }[]).map((s) => [s.n, s.name])).toEqual(
      TITLES.map((title, i) => [i + 1, title]),
    );
  });

  it("every title fits the 44-character name column of the closing table", () => {
    for (const title of TITLES) expect(title.length, title).toBeLessThanOrEqual(44);
  });

  it("the stamps and tallies of the stages are the keys the phases write", () => {
    const keys = (notices.STAGES as { stamps: string[] }[]).flatMap((s) => s.stamps);
    expect(keys).toEqual([
      "node-deps",
      "toolchain",
      "agent-tools",
      "runtimes",
      "voice-runtimes",
      "gpu-libs",
      "engines",
      "ollama-models",
      "local-models",
      "voice-packs",
      "voice-models",
      "exe-packs",
      "training-envs",
      "environment",
    ]);
  });
});

describe("the closing table has eleven rows", () => {
  const folder = () => mkdtempSync(path.join(tmpdir(), "friday-stage-titles-"));

  it("one row per step with its counts, READY TO BUILD, and the Downloaded this run line", () => {
    const dir = folder();
    for (const key of (notices.STAGES as { stamps: string[] }[]).flatMap((s) => s.stamps)) {
      stamp.tally(key, { installed: 1, kept: 2, skipped: 0, bytes: 1_000_000_000 }, { root: dir });
    }
    const lines = notices.resultLines({ root: dir, env: {} }) as string[];
    // the eleven stages in order; a long title wraps onto a second line that holds no numbers
    // DONE, KEPT, FAILED and NEEDS YOU: four numbers, no SKIPPED column
    const rows = lines.filter((l) => /\d+\s+\d+\s+\d+\s+\d+$/.test(l));
    expect(rows).toHaveLength(11);
    expect(lines.join("\n")).not.toMatch(/SKIPPED/);
    expect(
      rows.map((row, at) => row.startsWith((TITLES[at] ?? "").slice(0, 30).trimEnd())),
    ).toEqual(TITLES.map(() => true));
    expect(lines.join("\n")).toContain("Tuning kits");
    expect(lines.at(-2)).toBe("Downloaded this run 14.0 GB");
    expect(lines.at(-1)).toBe("READY TO BUILD  npm run build:win");
  });

  it("an item that needs the owner is counted on the step that owns it (FFmpeg the toolchain, WSL an agent tool, a voice item the voice step)", () => {
    const dir = folder();
    notices.recordNotice(
      { id: "tool:wsl", kind: "tool", label: "WSL", reason: "restart Windows first", owner: true },
      { root: dir, print: false },
    );
    notices.recordNotice(
      { id: "tool:FFmpeg", kind: "tool", label: "FFmpeg", reason: "restart Windows", owner: true },
      { root: dir, print: false },
    );
    notices.recordNotice(
      { id: "voice:x", kind: "voice", label: "Hindi voice", reason: "HTTP 500", owner: true },
      { root: dir, print: false },
    );
    const lines = notices.resultLines({ root: dir, env: {} }) as string[];
    const cell = (title: string) =>
      lines
        .find((l) => l.startsWith(title))
        ?.trim()
        .split(/\s+/)
        .at(-1);
    expect(cell("Toolchain")).toBe("1");
    expect(cell("Voice packs and models")).toBe("1");
    expect(cell("Agent tools")).toBe("1");
    // only FFmpeg (the toolchain) is required: NOT READY FOR BUILD with its fix; WSL and the voice item install later
    // WSL is the owner's to enable, the voice item installs from the Install Manager: the line says both
    expect(lines.at(-3)).toBe(
      "Later: 2 items wait for you or install from FRIDAY > Install Manager / Models",
    );
    expect(lines.at(-2)).toBe("NOT READY FOR BUILD  1 required item open (listed above)");
    expect(lines.at(-1)).toMatch(/^Fix: FFmpeg: /);
  });
});

describe("setup-python.cjs: the phases behind the steps", () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [path.join(root, "scripts/setup-python.cjs"), ...args], {
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, FRIDAY_ROOT: mkdtempSync(path.join(tmpdir(), "friday-phases-")) },
    });

  it("--help lists every phase in setup order with the step that runs it, and exits 0 without doing any work", () => {
    const out = run("--help");
    expect(out.status).toBe(0);
    const names = [...out.stdout.matchAll(/^ {2}([a-z-]+)\s/gm)].map((m) => m[1]);
    expect(names).toEqual([
      "runtimes",
      "gpu-libs",
      "engines",
      "ollama-models",
      "local-models",
      "voice-runtimes",
      "voice-packs",
      "voice-models",
    ]);
    // the FRIDAY weight packs are not a setup phase any more (they are hosted by the release and installed from the app)
    expect(names).not.toContain("weights");
    expect(out.stdout).toMatch(/runtimes\s+step 4\s+Python packages and runtimes/);
    expect(out.stdout).toMatch(/gpu-libs\s+step 5\s+GPU libraries/);
    expect(out.stdout).toMatch(/voice-runtimes\s+step 4 \(a check inside runtimes\)/);
    expect(out.stdout).toMatch(/voice-models\s+step 8\s+Voice packs and models/);
    expect(out.stdout).toContain("usage: node scripts/setup-python.cjs [--phase <csv>]");
  });

  it("an unknown phase is refused with exit code 2 and the new list; voice-runtimes is a known phase", () => {
    const bad = run("--phase", "voice-runtimes,nonsense");
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("unknown phase: nonsense");
    expect(bad.stderr).toContain(
      "runtimes, gpu-libs, engines, ollama-models, local-models, voice-runtimes, voice-packs, voice-models",
    );
    expect(bad.stderr).not.toContain("unknown phase: voice-runtimes");
    const empty = run("--phase");
    expect(empty.status).toBe(2);
    expect(empty.stderr).toContain("unknown phase: (empty)");
  });

  it("voice-runtimes is checked here and never handed to prefetch-models.cjs; the phase checks the voice runners and tallies itself", () => {
    expect(setupPython).toContain('const VOICE_RUNTIMES = "voice-runtimes"');
    expect(setupPython).toContain("function voiceRuntimesPhase()");
    expect(setupPython).toMatch(/function finishRun\(\) \{\s*voiceRuntimesPhase\(\);/);
    // the shared phase list never names it, so modelPhaseArgs() cannot pass it on
    const shared = readFileSync(path.join(root, "scripts/python-runtime.cjs"), "utf8");
    expect(shared.slice(shared.indexOf("const PHASES = ["), shared.indexOf("];"))).not.toContain(
      "voice-runtimes",
    );
    for (const runner of ["faster_whisper", "sherpa_onnx", "pymicro_wakeword", "sounddevice"]) {
      expect(setupPython, runner).toContain(`module: "${runner}"`);
    }
    // a missing required runner is a notice (never a stop); the tally and the stamp use the phase name
    expect(setupPython).toContain('id: "package:voice-runtime"');
    expect(setupPython).toMatch(/verifiedStamp\.tally\(\s*VOICE_RUNTIMES,/);
    expect(setupPython).toMatch(/verifiedStamp\.record\(VOICE_RUNTIMES,/);
  });

  it("pip runs under the pip limit of live-console.cjs, so a pip that makes no progress is stopped and the next method is tried", () => {
    expect(live.STEP_LIMITS.pip).toEqual({ idleMs: 90_000, hardMs: 30 * 60_000 });
    expect(setupPython).toMatch(/summary: opts\.summary !== false, limit: "pip"/);
  });
});

describe("setup-windows.ps1 prepares the console and says where a Ctrl+C continues", () => {
  it("turns virtual terminal processing on and UTF-8 for the unicode bars, best effort, and puts both back", () => {
    const body = ps1.slice(
      ps1.indexOf("function Initialize-ConsoleOutput"),
      ps1.indexOf("function Restore-ConsoleOutput"),
    );
    expect(body).toContain("[Console]::IsOutputRedirected");
    expect(body).toContain("$env:FRIDAY_CODEPAGE");
    expect(body).toContain("[FridayConsoleOutput]::EnableVt()");
    expect(body).toContain("[FridayConsoleOutput]::Utf8()");
    expect(body).toMatch(/\} catch \{\s*return \$false\s*\}/);
    expect(fn("Restore-ConsoleOutput")).toContain("[FridayConsoleOutput]::Restore()");
    expect(ps1).toContain("$script:ConsoleOutputPrepared = Initialize-ConsoleOutput");
    const tail = ps1.slice(ps1.lastIndexOf("} finally {"));
    expect(tail).toContain("Restore-ConsoleOutput");
    expect(tail).toContain("Restore-ConsoleQuickEdit $script:ConsoleModeBefore");
    // scripts/console-probe.cjs reads the same variable name
    expect(readFileSync(path.join(root, "scripts/console-probe.cjs"), "utf8")).toContain(
      "FRIDAY_CODEPAGE",
    );
  });

  it("the message of a Ctrl+C is the one live-console.cjs prints, with the step number from FRIDAY_STEP", () => {
    const logged = (live.installTrapHandlers as unknown as { toString(): string }).toString();
    expect(logged).toContain(
      "Ctrl+C: stopped safely, run npm run setup again, it continues at step",
    );
    expect(ps1).toContain(
      "Ctrl+C: stopped safely, run npm run setup again, it continues at step {0}",
    );
    expect(fn("Write-Stage")).toContain('$env:FRIDAY_STEP = "$Number"');
    // a child that was stopped answers 130: setup stops the same way, with no failure table
    const tail = ps1.slice(ps1.lastIndexOf("} catch {"));
    expect(tail.indexOf("exit 130")).toBeGreaterThan(-1);
    expect(tail.indexOf("exit 130")).toBeLessThan(tail.indexOf("SETUP FAIL"));
  });

  it("Windows PowerShell 5.1 safe: 7-bit ASCII, CRLF only, glyphs written as code points", () => {
    const bytes = readFileSync(path.join(root, "scripts/setup-windows.ps1"));
    expect([...bytes].every((b) => b < 128)).toBe(true);
    expect(ps1.replace(/\r\n/g, "").includes("\n")).toBe(false);
    expect(ps1).toContain("[char]0x25AC");
  });
});
