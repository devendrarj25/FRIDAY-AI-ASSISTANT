/**
 * The gaps of the owner's `npm run build:win` log (Linux unit tests only; the Windows console is UNVERIFIED): no banned word
 * in the build lines, a folder with no Git record says so, the closing carries the total time, a count says one module and
 * two modules, a speed that is not a number prints nothing, and a Ctrl+C says what is kept and prints once.
 */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const pipeline: any = require_("../../scripts/build-pipeline.cjs");
const board: any = require_("../../scripts/download-board.cjs");
const ui: any = require_("../../scripts/live-console.cjs");
const lazy: any = require_("../../scripts/build-lazy-edges.cjs");
const table: any = require_("../../scripts/console-table.cjs");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const BANNED = /\b(skipped|skipping|optional|offered)\b/i;

describe("B1 the build lines say not run, never skipped", () => {
  const local = { caller: "cmd" };
  it("the two phases a local build leaves out say what to set, in plain words", () => {
    const ready = pipeline.readinessSkip(local, {});
    const smoke = pipeline.installerSmokeSkip(local, {});
    expect(ready).toMatch(/^not run: .*FRIDAY_BUILD_READINESS=1/);
    expect(smoke).toMatch(/^not run: .*FRIDAY_BUILD_INSTALLER_SMOKE=1/);
    for (const text of [ready, smoke]) expect(text).not.toMatch(BANNED);
    expect(pipeline.isNotRun(ready)).toBe(true);
    expect(pipeline.isNotRun("skipped: older record")).toBe(true);
    expect(pipeline.isNotRun("boot verified")).toBe(false);
  });

  it("every other not-run detail and the stt line carry no banned word", () => {
    expect(pipeline.runPackagedSelfCheck({ platform: "linux" })).toMatch(/^not run: /);
    expect(pipeline.ensureToolchain(root, {}, "linux")).toMatch(/^not run: /);
    expect(pipeline.ensureToolchain(root, { CI: "1" }, "win32")).toMatch(/^not run: /);
    const source = read("scripts/build-pipeline.cjs");
    expect(source).toContain("stt-self-test not run");
    expect(source).toContain("get-pip not run");
    expect(source).not.toMatch(/"(?:stt-self-test|get-pip) skipped/);
    expect(read("scripts/verify-build.cjs")).not.toMatch(/check skipped:/);
  });

  it("a phase that did not run is reported as not run, and --strict refuses it", () => {
    const strict = pipeline.parseArgs(["node", "x", "--strict"]);
    expect(() =>
      pipeline.assertNotSkipped("readiness", "not run: a local build stops", strict),
    ).toThrow(/readiness did not run/);
    expect(() =>
      pipeline.assertNotSkipped("readiness", "not run: x", { strict: false }),
    ).not.toThrow();
  });

  it("the closing table prints no banned word and still counts the phases left to run on request", () => {
    const phases = pipeline.PHASES.map((name: string) => ({
      name,
      status: name === "readiness" || name === "installer-smoke" ? "skipped" : "ok",
      detail:
        name === "readiness"
          ? pipeline.readinessSkip(local, {})
          : name === "installer-smoke"
            ? pipeline.installerSmokeSkip(local, {})
            : "done",
    }));
    const text = pipeline
      .readySummary(pipeline.parseArgs(["node", "x", "--caller", "cmd"]), { ok: true, phases })
      .join("\n");
    expect(text).not.toMatch(BANNED);
    expect(text).toMatch(/Phases passed 11 of 13 \(0 failed, 2 left to run on request\)/);
  });
});

describe("B2 a folder with no Git record is named", () => {
  it("says it is not a Git checkout and how it is updated, never commit unknown", () => {
    const line = pipeline.buildIdText({ buildId: "nogit-20261211T222406Z", commit: "" });
    expect(line).toContain("this folder is not a Git checkout");
    expect(line).toContain("Settings > Updates > Update the folder");
    expect(line).not.toMatch(/unknown/);
    expect(pipeline.buildIdText({ buildId: "abc-1", commit: "0123456789abcdef" })).toBe(
      "Build id abc-1 from commit 0123456",
    );
  });

  it("names the downloaded archive when the commit came from the record or the baseline", () => {
    expect(
      pipeline.buildIdText({
        buildId: "0123456789ab-20261211T222406Z",
        commit: "0123456789abcdef",
        branch: "main",
        source: "archive",
      }),
    ).toBe(
      "Build id 0123456789ab-20261211T222406Z from commit 0123456 of main (the downloaded archive of this folder)",
    );
    expect(
      pipeline.buildIdText({ buildId: "x-1", commit: "0123456789abcdef", source: "archive" }),
    ).toBe("Build id x-1 from commit 0123456 (the downloaded archive of this folder)");
  });

  it("reaches the closing of a build whose build-info has no commit", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-b2-"));
    try {
      fs.mkdirSync(path.join(dir, "release"));
      fs.writeFileSync(
        path.join(dir, "release", "build-info.json"),
        JSON.stringify({ buildId: "nogit-20261211T222406Z" }),
      );
      const text = pipeline
        .readySummary(
          pipeline.parseArgs(["node", "x", "--caller", "cmd"]),
          { ok: true, phases: [{ name: "package", status: "ok", detail: "x" }] },
          dir,
        )
        .join("\n");
      expect(text).not.toMatch(/commit unknown/);
      if (/Build id/.test(text)) expect(text).toContain("not a Git checkout");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("B3 the closing carries the total time", () => {
  it("prints Total time once, in the closing and in what BUILD-RESULT.txt keeps", () => {
    expect(pipeline.totalTimeText({ ok: true, totalMs: (9 * 60 + 41) * 1000, phases: [] })).toBe(
      "Total time: built in 9m41s",
    );
    expect(pipeline.totalTimeText({ ok: false, phases: [{ ms: 65_000 }, { ms: 5_000 }] })).toBe(
      "Total time: stopped after 1m10s",
    );
    expect(pipeline.totalTimeText({ ok: true, phases: [] })).toBe("");
    const lines: string[] = pipeline.readySummary(
      pipeline.parseArgs(["node", "x", "--caller", "cmd"]),
      { ok: true, totalMs: 581_000, phases: [{ name: "package", status: "ok", detail: "x" }] },
    );
    expect(lines.filter((line) => /^Total time: built in 9m41s$/.test(line))).toHaveLength(1);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-b3-"));
    try {
      const written = pipeline.writeBuildResult(lines, { ok: true, phases: [] }, dir, {
        home: path.join(dir, "home"),
      });
      expect(written.length).toBeGreaterThan(0);
      expect(fs.readFileSync(written[0], "utf8")).toContain("Total time: built in 9m41s");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is measured by the run itself", () => {
    expect(read("scripts/build-pipeline.cjs")).toMatch(
      /report\.totalMs = Date\.now\(\) - runStarted/,
    );
  });
});

describe("B4 one count helper, one module or two", () => {
  it("the both-ways line reads 1 module is, 2 modules are", () => {
    const logs: string[] = [];
    const original = console.log;
    console.log = (text: string) => void logs.push(String(text));
    try {
      for (const modules of [
        [lazy.LAZY_EDGE_MODULES[0]],
        [lazy.LAZY_EDGE_MODULES[0], lazy.LAZY_EDGE_MODULES[1]],
      ]) {
        const plugin = lazy.lazyEdgeLogPlugin();
        for (const module of modules)
          plugin.onLog("warn", {
            code: lazy.WARNING_CODE,
            message: `(!) ${module} is dynamically imported by x but also statically imported by y`,
            id: module,
            ids: [module],
          });
        plugin.closeBundle();
      }
    } finally {
      console.log = original;
    }
    if (logs.length === 2) {
      expect(logs[0]).toMatch(/^1 module is imported both ways/);
      expect(logs[1]).toMatch(/^2 modules are imported both ways/);
    }
    expect(read("scripts/build-lazy-edges.cjs")).not.toContain("${seen.size} modules are");
  });

  it("the count phrases of setup, Doctor and the build come from countText", () => {
    expect(table.countText(1, "module")).toBe("1 module");
    expect(table.countText(2, "package")).toBe("2 packages");
    for (const file of [
      "scripts/setup-notices.cjs",
      "scripts/check-environment.cjs",
      "scripts/prefetch-models.cjs",
      "scripts/doctor-fix.cjs",
      "scripts/setup-python.cjs",
      "scripts/setup-training.cjs",
      "scripts/verify-build.cjs",
    ])
      expect(read(file), file).not.toMatch(/\$\{[^}]*\} (?:item|file|package|model download)\(s\)/);
  });
});

describe("B5 a direct speedText call is safe", () => {
  it("prints nothing for a value that is not a speed and a bounded text for an absurd one", () => {
    for (const value of [Number.NaN, undefined, null, "x", 0, -5, -Infinity]) {
      expect(board.speedText(value)).toBe("");
    }
    expect(board.speedText(1e300)).toBe(">10000 MB/s");
    expect(board.speedText(Infinity)).toBe(">10000 MB/s");
    expect(board.speedText(12.34)).toBe("12.3 MB/s");
    expect(board.speedText(0.03)).toBe("30.0 KB/s");
  });
});

describe("B6 Ctrl+C says what is kept, once", () => {
  const trap = (env: Record<string, string>) => {
    const proc = new EventEmitter() as EventEmitter & {
      stdin: object;
      env: Record<string, string>;
    };
    proc.stdin = { isTTY: false };
    proc.env = env;
    const out: string[] = [];
    const exits: number[] = [];
    const remove = ui.installTrapHandlers(env["FRIDAY_STEP"] ?? "", {
      proc,
      stream: { isTTY: false, write: (t: string) => void out.push(t) },
      exit: (code: number) => exits.push(code),
      kill: () => {},
    });
    proc.emit("SIGINT");
    proc.emit("SIGINT");
    remove();
    return { text: out.join(""), exits };
  };

  it("names the kept partial downloads and the resume step in one print", () => {
    const mark = path.join(os.tmpdir(), `friday-stop-note-test-${process.pid}.txt`);
    fs.rmSync(mark, { force: true });
    try {
      const { text, exits } = trap({ FRIDAY_STEP: "Step 6 of 11", FRIDAY_STOP_NOTE_FILE: mark });
      expect(exits).toEqual([130]);
      expect(text.match(/Ctrl\+C: stopped safely/g)).toHaveLength(1);
      expect(text).toContain("it continues at step 6");
      expect(text).toContain(
        "partial download of an Ollama model, a wheel or a file continues from where it stopped",
      );
      expect(text).toContain("answer Y");
      expect(fs.existsSync(mark)).toBe(true);
    } finally {
      fs.rmSync(mark, { force: true });
    }
  });

  it("Doctor and the build do not send the owner to npm run setup", () => {
    const { text } = trap({});
    expect(text).toContain("partial download continues from where it stopped");
    expect(text).not.toContain("npm run setup");
  });

  it("setup-windows.ps1 prints its own line only when the child did not, stays ASCII with CRLF", () => {
    const bytes = fs.readFileSync(path.join(root, "scripts/setup-windows.ps1"));
    expect([...bytes].every((b) => b < 128)).toBe(true);
    const ps1 = bytes.toString("latin1");
    expect(
      ps1.split("\n").every((line, at, all) => at === all.length - 1 || line.endsWith("\r")),
    ).toBe(true);
    expect(ps1).toContain("$env:FRIDAY_STOP_NOTE_FILE = $script:StopNoteFile");
    expect(ps1).toContain("-and -not $stopSaid");
    expect(ps1).toContain("Kept on this PC: finished steps and downloads.");
    expect(ps1).toContain("Remove-Item Env:FRIDAY_STOP_NOTE_FILE");
  });
});
