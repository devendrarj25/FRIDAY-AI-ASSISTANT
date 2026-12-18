/**
 * The closing table of `npm run setup`: STAGE | DONE | KEPT | FAILED | NEEDS YOU (no SKIPPED column), then a reasons table
 * STATE | ITEM | WHY | NEXT, the downloaded size through the one byte formatter, and the setup script that starts no doctor,
 * keeps going past a failed notice-tier step and names its run. The table is pure and runs here; the PowerShell script is
 * source-pinned and its helpers run under PowerShell 7 where it exists (visible skip elsewhere). Windows PowerShell 5.1 and
 * the owner's console are unverified.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const notices = require("../../scripts/setup-notices.cjs");
const stamp = require("../../scripts/verified-stamp.cjs");
const table = require("../../scripts/console-table.cjs");

const root = path.resolve(__dirname, "..", "..");
const ps1 = readFileSync(path.join(root, "scripts", "setup-windows.ps1")).toString("latin1");

const NOW = Date.parse("2026-12-04T10:00:00.000Z");
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60000).toISOString();

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-closing-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

type Notice = Record<string, unknown>;
const STAGES = notices.STAGES as { n: number; name: string; stamps: string[] }[];

const tallies = {
  "node-deps": { at: iso(5), counts: { installed: 1, kept: 0, skipped: 0, bytes: 600_000_000 } },
  "agent-tools": {
    at: iso(5),
    counts: { installed: 2, kept: 3, skipped: 1, bytes: 1_000_000_000 },
    skipped: [{ item: "ripgrep", reason: "already current" }],
  },
  runtimes: { at: iso(4), counts: { installed: 12, kept: 340, skipped: 17, bytes: 1_600_000_000 } },
  "voice-models": {
    at: iso(3),
    counts: { installed: 3, kept: 7, skipped: 2, bytes: 0, failed: 1 },
  },
};
const earlier = {
  toolchain: { at: iso(59), by: "setup", counts: { installed: 0, kept: 5, skipped: 0 } },
};
const open: Notice[] = [
  {
    id: "model:qwen3-30b",
    kind: "model",
    label: "Qwen3 30B local model",
    reason: "download failed: HTTP 503 from huggingface.co after 3 tries",
    state: "failed",
    stage: 7,
    installManagerId: "qwen3-30b",
  },
  {
    id: "voice:piper-hi",
    kind: "voice",
    label: "Piper hi_IN-pratham-medium voice",
    reason: "optional, off by default",
    intentional: true,
    stage: 8,
  },
  {
    id: "tool:nvidia-driver",
    kind: "tool",
    label: "NVIDIA driver update",
    reason: "needs a restart after the driver install",
    owner: true,
    repair: "restart Windows, then run npm run setup",
    stage: 2,
  },
];

const lines = (extra: Record<string, unknown> = {}) =>
  notices.resultTable({
    tallies,
    earlier,
    now: NOW,
    notices: open,
    width: 160,
    ...extra,
  }) as string[];

/** The rows of the reasons table as [STATE, ITEM, WHY, NEXT] (the table is wide enough that nothing wraps). */
const reasons = (all: string[]) =>
  all
    .filter((line) => /^(FAILED|SKIPPED|NEEDS YOU|KEPT|NOTICE)\s{2,}/.test(line))
    .map((line) => line.trim().split(/\s{2,}/));

describe("the stage table: five columns, every cell present, numbers right-aligned", () => {
  it("heads the columns STAGE DONE KEPT FAILED NEEDS YOU, in that order, and has no SKIPPED column", () => {
    expect(lines()[0]).toMatch(/^STAGE\s+DONE\s+KEPT\s+FAILED\s+NEEDS YOU$/);
    expect(lines()[0]).not.toMatch(/SKIPPED/);
    expect(lines()[1]).toMatch(/^-+$/);
  });

  it("gives every one of the eleven stages a row with all four count cells", () => {
    const all = lines();
    for (const stage of STAGES) {
      const row = all.find((line) => line.startsWith(stage.name));
      expect(row, stage.name).toBeDefined();
      expect(row as string, stage.name).toMatch(/(\d+)\s+(\d+)\s+(\d+)\s+(\d+)$/);
    }
  });

  it("counts the real numbers: tally counts, the failed tally, the failed notice and the owner notice", () => {
    const row = (name: string) =>
      (lines().find((line) => line.startsWith(name)) as string)
        .slice(name.length)
        .trim()
        .split(/\s+/);
    expect(row("Python packages and runtimes")).toEqual(["12", "340", "0", "0"]);
    // DONE KEPT FAILED NEEDS YOU: the voice models failed once (tally), but voice models are installed later from
    // Install Manager / Models, so the FAILED column stays 0 and the failure is one NOTICE row of that step
    expect(row("Voice packs and models")).toEqual(["3", "7", "0", "0"]);
    expect(
      reasons(lines()).some(
        (cells) => cells[0] === "NOTICE" && cells[1] === "Voice packs and models",
      ),
    ).toBe(true);
    // a failed notice of step 7 (a chat model) is a later install: no FAILED, one NOTICE
    expect(row("Chat models (fast + best)").slice(2)).toEqual(["0", "0"]);
    expect(
      reasons(lines()).some(
        (cells) => cells[0] === "NOTICE" && cells[1] === "Qwen3 30B local model",
      ),
    ).toBe(true);
    // the same failures in a REQUIRED stage are FAILED
    const required = notices.resultModel({
      tallies: {
        runtimes: { at: iso(4), counts: { installed: 1, kept: 0, skipped: 0, failed: 1 } },
      },
      earlier,
      now: NOW,
      notices: [],
    });
    expect(required.stages.find((st: { n: number }) => st.n === 4).failed).toBe(1);
    // an owner notice of step 2 is one NEEDS YOU
    expect(row("Toolchain").slice(3)).toEqual(["1"]);
    // the SKIPPED tally stays in the run record (the totals) and is never a printed column
    expect(
      notices.resultModel({ tallies, earlier, now: NOW, notices: open }).totals.skipped,
    ).toBeGreaterThanOrEqual(17 + 2 + 1);
  });

  it("right-aligns every number column on the same last character", () => {
    const all = lines();
    const ends = STAGES.map((stage) => {
      const row = all.find((line) => line.startsWith(stage.name)) as string;
      const match = new RegExp("(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)$", "d").exec(row);
      return (match as unknown as { indices: [number, number][] }).indices
        .slice(1)
        .map((pair) => pair[1]);
    });
    for (const end of ends) expect(end).toEqual(ends[0]);
  });

  it("keeps every line inside the line width at FRIDAY_COLUMNS 60, 80 and 100, with no ellipsis", () => {
    const dir = temp();
    for (const [name, value] of Object.entries(tallies)) {
      stamp.tally(name, value.counts, { root: dir, now: NOW - 60_000 });
    }
    stamp.record("toolchain", { root: dir, now: NOW - 59 * 60000 });
    for (const entry of open) notices.recordNotice(entry, { root: dir, print: false });
    for (const columns of [60, 80, 100]) {
      const env = { FRIDAY_COLUMNS: String(columns) };
      const limit = table.lineWidth(env, {});
      const out = notices.resultLines({
        root: dir,
        env,
        now: NOW,
        since: iso(10),
      }) as string[];
      expect(out.length).toBeGreaterThan(15);
      for (const line of out) {
        expect(table.displayWidth(line), `${columns} cols: ${line}`).toBeLessThanOrEqual(limit);
        expect(line).not.toContain("…");
        expect(line).not.toContain("...");
      }
    }
  });
});

describe("the reasons table: one row per FAILED, NEEDS YOU and NOTICE item, never a SKIPPED, KEPT or offered row", () => {
  it("counts a stage setup did not run again as KEPT in the stage table and prints no reason row for it", () => {
    const row = (lines().find((line) => line.startsWith("Toolchain")) as string)
      .slice("Toolchain".length)
      .trim()
      .split(/\s+/);
    expect(row[1]).not.toBe("0");
    expect(reasons(lines()).some((cells) => cells[0] === "KEPT")).toBe(false);
    expect(lines().join("\n")).not.toMatch(/verified \d+ min ago/);
  });

  it("says FAILED `not reached: setup stopped at step N` for every stage after the one that stopped", () => {
    const all = lines({ stoppedAt: 4, earlier: {}, failure: "pip made no progress" });
    const rows = reasons(all);
    const failed = rows.filter((cells) => cells[0] === "FAILED");
    // the steps after the stopped one that ran nothing are ONE block (not one block each), named by their numbers
    const unreached = STAGES.filter((s) => s.n > 4 && !s.stamps.some((key) => key in tallies));
    const heading = `Steps ${unreached.map((s) => s.n).join(", ")}  not reached`;
    expect(all.filter((line) => line === heading)).toHaveLength(1);
    const merged = failed.filter((cells) => cells[1] === "these steps");
    expect(merged).toHaveLength(1);
    expect(merged[0]?.[2]).toBe("not reached: setup stopped at step 4");
    for (const stage of unreached)
      expect(failed.map((cells) => cells[1])).not.toContain(stage.name);
    // the stage that stopped carries the reason setup printed on its SETUP FAIL line
    const stopped = failed.find((cells) => cells[1] === STAGES[3]?.name);
    expect(stopped?.[2]).toContain("pip made no progress");
  });

  it("gives a FAILED and a NEEDS YOU notice one row each, with a NEXT that is not a bare doctor, and prints a planned decision nowhere", () => {
    const rows = reasons(lines());
    const find = (state: string, item: string) =>
      rows.find((cells) => cells[0] === state && cells[1] === item);
    // a chat model is installed later from FRIDAY > Install Manager / Models: its failed download is a NOTICE that says so
    const failed = find("NOTICE", "Qwen3 30B local model");
    expect(find("FAILED", "Qwen3 30B local model")).toBeUndefined();
    expect(failed?.[3]).toContain("later: install from FRIDAY > Install Manager / Models");
    // a planned decision is data of the run record (resultModel): no table row, no offered line, no word of it
    const all = lines();
    expect(all.join("\n")).not.toMatch(/Piper|optional|offered|skipped|off by default/i);
    expect(find("SKIPPED", "Piper hi_IN-pratham-medium voice")).toBeUndefined();
    expect(
      notices
        .resultModel({ tallies, earlier, now: NOW, notices: open })
        .reasons.some(
          (r: { item: string; state: string }) => r.state === "SKIPPED" && /Piper/.test(r.item),
        ),
    ).toBe(true);
    const owner = find("NEEDS YOU", "NVIDIA driver update");
    for (const row of [failed, owner]) {
      expect(row).toBeDefined();
      expect(row?.[2]).toBeTruthy();
      expect(row?.[3]).toBeTruthy();
      expect((row?.[3] ?? "").trim().toLowerCase()).not.toBe("npm run doctor");
    }
    expect(failed?.[2]).toContain("HTTP 503");
    expect(owner?.[3]).toContain("restart Windows");
    // the item is named in words, never by its install id
    expect(JSON.stringify(rows)).not.toContain("qwen3-30b");
  });

  it("keeps a skipped row of a stage tally in the record, prints it nowhere, and never as a failure", () => {
    const rows = reasons(lines());
    expect(lines().join("\n")).not.toContain("ripgrep");
    expect(
      notices
        .resultModel({ tallies, earlier, now: NOW, notices: open })
        .reasons.filter((r: { item: string }) => r.item === "ripgrep"),
    ).toHaveLength(1);
    expect(rows.some((cells) => cells[1] === "ripgrep" && cells[0] === "FAILED")).toBe(false);
  });

  it("prints no reasons table when every stage ran and nothing needs a word", () => {
    const every = Object.fromEntries(
      STAGES.flatMap((stage) => stage.stamps).map((name) => [
        name,
        { at: iso(5), counts: { installed: 1, kept: 2, skipped: 0, bytes: 0 } },
      ]),
    );
    const quiet = notices.resultTable({
      tallies: every,
      earlier: {},
      now: NOW,
      notices: [],
      width: 160,
    }) as string[];
    expect(quiet.some((line) => /^STATE\s+ITEM/.test(line))).toBe(false);
    expect(quiet).toHaveLength(2 + STAGES.length);
  });

  it("heads the reasons table STATE ITEM WHY NEXT", () => {
    expect(lines().some((line) => /^STATE\s+ITEM\s+WHY\s+NEXT$/.test(line))).toBe(true);
  });
});

describe("the closing lines: one byte formatter and the verdict", () => {
  it("prints the downloaded size and the plan through formatBytes, the same bytes as the same text", () => {
    const sum = { a: { counts: { bytes: 3_200_000_000 } } };
    const out = notices.closingLines({
      tallies: sum,
      notices: [],
      env: { FRIDAY_PLAN_BYTES: "3200000000" },
    }) as string[];
    expect(out[0]).toBe(
      `Downloaded this run ${table.formatBytes(3_200_000_000)} (plan ${table.formatBytes(3_200_000_000)})`,
    );
    expect(out[0]).toBe("Downloaded this run 3.2 GB (plan 3.2 GB)");
    const none = notices.closingLines({ tallies: {}, notices: [], env: {} }) as string[];
    expect(none[0]).toBe(`Downloaded this run ${table.formatBytes(0)}`);
  });

  it("prints the engines' measured bytes of this run, and the stages' disk growth only when there is no record", () => {
    const place = temp();
    mkdirSync(path.join(place, "runtime"), { recursive: true });
    writeFileSync(
      path.join(place, "runtime", "run-bytes.json"),
      JSON.stringify({ runId: "run-7", total: 1_500_000_000, engines: {}, samples: [] }),
    );
    const sum = { a: { counts: { bytes: 3_200_000_000 } } };
    const line = (env: Record<string, string>) =>
      (notices.closingLines({ tallies: sum, notices: [], env, root: place }) as string[])[0];
    expect(line({ FRIDAY_RUN_ID: "run-7" })).toBe(
      `Downloaded this run ${table.formatBytes(1_500_000_000)}`,
    );
    // another run's record, or a run without an id, is not this run's measurement
    expect(line({ FRIDAY_RUN_ID: "run-8" })).toBe(
      `Downloaded this run ${table.formatBytes(3_200_000_000)}`,
    );
    expect(line({})).toBe(`Downloaded this run ${table.formatBytes(3_200_000_000)}`);
  });

  it("says READY TO BUILD, or NOT READY with the owner items, or NOT READY with the step setup stopped at", () => {
    const ready = notices.closingLines({ tallies: {}, notices: [], env: {} }) as string[];
    expect(ready[1]).toBe("READY TO BUILD  npm run build:win");
    const owner = notices.closingLines({ tallies: {}, notices: open, env: {} }) as string[];
    // the open owner item is REQUIRED (the toolchain): NOT READY FOR BUILD with its fix; the later Qwen model is one Later line
    const verdictOf = (list: string[]) =>
      list.find((line) => /^(READY TO BUILD|NOT READY FOR BUILD)/.test(line));
    expect(verdictOf(owner)).toBe("NOT READY FOR BUILD  1 required item open (listed above)");
    expect(
      owner.some((line) => /^Later: 1 item installs from FRIDAY > Install Manager/.test(line)),
    ).toBe(true);
    expect(owner.some((line) => /^Fix: NVIDIA driver update: restart Windows/.test(line))).toBe(
      true,
    );
    expect(owner.join("\n")).not.toContain("READY TO BUILD");
    const stopped = notices.closingLines({
      tallies: {},
      notices: [],
      env: {},
      stoppedAt: 4,
    }) as string[];
    expect(stopped[1]).toContain("NOT READY FOR BUILD");
    expect(stopped[1]).toContain("step 4");
  });
});

describe("the notice record and the CLI", () => {
  it("record --owner --state failed stores both fields and the stage", () => {
    const dir = temp();
    const outcome = notices.runCli(
      [
        "record",
        "--id",
        "voice:voice-models",
        "--kind",
        "voice",
        "--label",
        "Voice models",
        "--reason",
        "setup-python exit 1",
        "--owner",
        "--state",
        "failed",
        "--stage",
        "10",
        "--root",
        dir,
      ],
      { log: () => {}, env: {} },
    );
    expect(outcome).toBe("recorded");
    const [saved] = notices.readNotices(dir);
    expect(saved).toMatchObject({ owner: true, state: "failed", stage: 10 });
  });

  it("keeps a state the record does not know out, and an old entry reads as before", () => {
    const dir = temp();
    notices.recordNotice({ id: "tool:a", label: "A", state: "bogus" }, { root: dir, print: false });
    expect(notices.readNotices(dir)[0].state).toBeUndefined();
  });

  it("--result setup --count failed prints only the number of FAILED rows (a stopped run counts the stage)", () => {
    const dir = temp();
    for (const entry of open) notices.recordNotice(entry, { root: dir, print: false });
    const out: string[] = [];
    notices.runCli(["--result", "setup", "--count", "failed", "--root", dir], {
      log: (text: string) => out.push(text),
      env: { FRIDAY_RUN_STARTED: iso(10) },
    });
    // FAILED counts REQUIRED items only: the open Qwen model is a later install and the driver item is NEEDS YOU
    expect(out).toEqual(["0"]);
    for (const [count, expected] of [
      ["required", "1"],
      ["later", "1"],
    ]) {
      const got: string[] = [];
      notices.runCli(["--result", "setup", "--count", count, "--root", dir], {
        log: (text: string) => got.push(text),
        env: { FRIDAY_RUN_STARTED: iso(10) },
      });
      expect(got, count).toEqual([expected]);
    }
  });

  it("--result setup --stopped-at N --failure TEXT prints the failure on the stopped stage", () => {
    const dir = temp();
    const out: string[] = [];
    notices.runCli(
      [
        "--result",
        "setup",
        "--stopped-at",
        "4",
        "--failure",
        "pip made no progress",
        "--root",
        dir,
      ],
      { log: (text: string) => out.push(text), env: { FRIDAY_COLUMNS: "120" } },
    );
    const text = out.join("\n");
    // the reasons table is wrapped at the console width: the pieces are named, the verdict is one line
    expect(text).toContain("setup stopped here:");
    // the cell wraps at the console width: the words stay in order
    expect(text).toMatch(/pip[\s\S]*made[\s\S]*no[\s\S]*progress/);
    expect(text).toContain("not reached: setup");
    expect(text).toMatch(/NOT READY FOR BUILD {2}setup stopped at step 4/);
    expect(text).not.toContain("READY TO BUILD");
  });

  it("the verified-stamp tally keeps a `failed` count, and writes none when there is none", () => {
    const dir = temp();
    stamp.tally("engines", { installed: 1, kept: 0, skipped: 0, failed: 2 }, { root: dir });
    stamp.tally("runtimes", { installed: 1 }, { root: dir });
    const all = stamp.readTally({ root: dir });
    expect(all.engines.counts.failed).toBe(2);
    expect(all.runtimes.counts.failed).toBeUndefined();
    expect(stamp.runCli(["--tally", "voice-packs", "--failed", "3", "--root", dir])).toBe(0);
    expect(stamp.readTally({ root: dir })["voice-packs"].counts.failed).toBe(3);
  });
});

describe("scripts/setup-windows.ps1: no doctor, a run id, a notice and no version pin", () => {
  const stageText = (n: number) => {
    const start = ps1.indexOf(`Write-Stage ${n} '`);
    const next = ps1.indexOf(`Write-Stage ${n + 1} '`, start);
    return ps1.slice(start, next < 0 ? ps1.indexOf("} catch {", start) : next);
  };

  it("starts no doctor anywhere", () => {
    expect(ps1).not.toContain("doctor.cjs");
    expect(ps1).not.toContain("FRIDAY Doctor did not pass.");
    expect(ps1).not.toContain("FRIDAY_SETUP_RUN");
  });

  it("step 11 reports the environment and prints setup's own closing table", () => {
    const last = stageText(11);
    expect(last).toContain("check-environment.cjs --summary --in-setup");
    expect(last).toContain("setup-notices.cjs --result setup");
    expect(last.indexOf("check-environment.cjs")).toBeLessThan(
      last.indexOf("setup-notices.cjs --result setup"),
    );
  });

  it("begins the run right after the Node.js check and marks it done or failed", () => {
    expect(fn("Start-RunState")).toContain("run-state.cjs begin --by setup");
    const flow = ps1.indexOf("\r\n  Initialize-NodeRuntime\r\n");
    const start = ps1.indexOf("\r\n  Start-RunState\r\n");
    expect(flow).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(flow);
    expect(start).toBeLessThan(ps1.indexOf("Write-Stage 1 '"));
    expect(fn("Set-RunState")).toContain(
      "'scripts\\run-state.cjs', 'mark', 'setup', '--state', $State, '--exit', \"$Code\"",
    );
    // the verdict is kept in the run record: ready 1 with no blocker, or ready 0 with the required count
    expect(fn("Set-RunState")).toContain("'--ready'");
    expect(fn("Set-RunState")).toContain("'--blockers'");
    expect(ps1).toContain("Set-RunState 'done' 0 1 0 $laterCount");
    expect(ps1).toContain("Set-RunState 'failed' 1 0 $requiredCount $laterCount");
    expect(ps1).toContain("Set-RunState 'failed' ");
    // a toolchain-only run (the build's) keeps out of the run record
    expect(fn("Start-RunState")).toContain("if ($ToolchainOnly) { return }");
  });

  it("reads no pin of config/toolchain-versions.json: the resolver answers for Tesseract and its data", () => {
    expect(ps1).not.toMatch(/installerPins|tessdataHin|tessdataBest|installerNext/);
    expect(ps1).toContain("pin-resolver.cjs");
    for (const id of [
      "Tesseract OCR",
      "Tesseract data fast hin",
      "Tesseract data best hin",
      "Tesseract data best eng",
    ]) {
      expect(ps1, id).toContain(id);
    }
    expect(ps1).toMatch(/'resolve'/);
    expect(ps1).toMatch(/'download'/);
    expect(ps1).toMatch(/'record'/);
  });

  it("takes the Node.js line and the Python series from the versions file, never an alias", () => {
    expect(ps1).toContain("$Versions.nodeLine");
    expect(ps1).toContain("$Versions.pythonPrefer");
    expect(ps1).toContain("$Versions.pythonFallback");
    expect(ps1).not.toContain("pythonNever");
    expect(ps1).not.toMatch(/\/latest\/|node-latest|nodejs\.org\/dist\/latest/);
  });

  it("goes on past a failed notice-tier step: a FAILED notice, never a throw, from step 5 to 8", () => {
    const body = fn("Stop-OrFailed");
    expect(body).toContain("Record-Notice $Id $Label $line '' 'failed' $script:CurrentStage");
    expect(body).toContain("throw 'stopped with Ctrl+C'");
    expect(fn("Record-Notice")).toContain("'--state'");
    expect(fn("Record-Notice")).toContain("'--stage'");
    for (const [n, message] of [
      [5, "The GPU libraries could not be set up"],
      [6, "Ollama and llama.cpp could not be set up"],
      [7, "The chat models could not be set up"],
      [8, "The voice packs could not be set up"],
      [8, "The voice models could not be set up"],
    ] as const) {
      const text = stageText(n);
      expect(text, `step ${n}`).toContain(message);
      expect(text, `step ${n}`).toContain("Stop-OrFailed");
      expect(text, `step ${n}`).not.toMatch(new RegExp(`throw '${message}`));
    }
    // a blocker still stops: the Python environment, the runtime folders and the final environment check
    expect(stageText(4)).toMatch(/throw 'Python environment setup failed/);
    expect(stageText(4)).toMatch(/throw 'FRIDAY runtime initialization failed\.'/);
    expect(stageText(11)).toMatch(/throw 'A required component is still missing/);
  });

  it("passes only with nothing REQUIRED open: later items are counted on SETUP PASS, a required one is SETUP FAIL with exit 1", () => {
    expect(ps1).toContain("[FRIDAY] SETUP PASS - FRIDAY is ready to test, build and run.");
    expect(ps1).toMatch(
      /SETUP PASS - FRIDAY is ready to build and run\. \$laterWords later from FRIDAY > Install Manager \/ Models\./,
    );
    // PASS never sits beside the word failed, and a required item open never prints PASS
    expect(ps1).not.toMatch(/SETUP PASS - [^\r\n]*failed/);
    expect(ps1).not.toContain("npm run doctor fixes them");
    expect(ps1).toContain("--count required");
    expect(ps1).toContain("--count later");
    const closing = stageText(11);
    expect(closing).toMatch(/SETUP FAIL - NOT READY FOR BUILD: \$requiredWords still open/);
    // the failing branch ends setup with exit 1 before any PASS line can print
    expect(closing.indexOf("NOT READY FOR BUILD: $requiredWords")).toBeLessThan(
      closing.indexOf("SETUP PASS"),
    );
    expect(closing.slice(closing.indexOf("$requiredCount -gt 0"))).toMatch(
      /exit 1[\s\S]*SETUP PASS/,
    );
  });

  it("passes the stopped step and the failure to the table when setup stops", () => {
    const failure = ps1.slice(ps1.indexOf("function Write-FailureResult"));
    expect(failure.slice(0, 900)).toContain("--stopped-at");
    expect(failure.slice(0, 900)).toContain("--failure");
  });

  it("wraps Write-Step, Write-Notice and Write-FollowUps at the line width", () => {
    expect(ps1).toContain("function Get-LineWidth");
    expect(ps1).toContain("function Format-Wrapped");
    for (const name of ["Write-Step", "Write-Notice", "Write-FollowUps"]) {
      const start = ps1.indexOf(`function ${name}`);
      const end = ps1.indexOf("\r\n}\r\n", start);
      expect(ps1.slice(start, end), name).toContain("Format-Wrapped");
    }
    expect(ps1).toContain("[Math]::Min(80, [Math]::Max(60,");
  });

  it("keeps every Write-Step sentence at 76 columns or less", () => {
    const long: string[] = [];
    for (const line of ps1.split("\r\n")) {
      const at = line.indexOf("Write-Step ");
      if (at < 0 || line.trimStart().startsWith("#") || line.includes("function Write-Step"))
        continue;
      let rest = line.slice(at + "Write-Step ".length).replace(/^\(\s*/, "");
      const quote = rest[0];
      if (quote !== "'" && quote !== '"') continue;
      rest = rest.slice(1);
      let text = "";
      for (let i = 0; i < rest.length; i += 1) {
        if (rest[i] === quote) {
          if (quote === "'" && rest[i + 1] === "'") {
            text += "'";
            i += 1;
            continue;
          }
          break;
        }
        text += rest[i];
      }
      if (text.length > 76) long.push(`${text.length}: ${text}`);
    }
    expect(long).toEqual([]);
  });

  it("stays 7-bit ASCII with CRLF line ends and no bare LF", () => {
    expect([...Buffer.from(ps1, "latin1")].every((byte) => byte < 0x80)).toBe(true);
    expect(ps1.includes("\r\n")).toBe(true);
    expect(ps1.replace(/\r\n/g, "").includes("\n")).toBe(false);
  });
});

function findPwsh(): string | null {
  const own = process.env["FRIDAY_PWSH"];
  if (own && existsSync(own)) return own;
  const prefix = process.env["FRIDAY_PWSH_PREFIX"] ?? "/tmp/pwsh-prefix";
  if (existsSync(prefix)) {
    for (const version of readdirSync(prefix)) {
      const exe = path.join(prefix, version, "pwsh");
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}
const pwsh = findPwsh();
const fn = (name: string) =>
  ps1.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^}\\r?$`, "m"))?.[0] ?? "";

describe("the PowerShell helpers, run under PowerShell 7 (Windows PowerShell 5.1 is unverified)", () => {
  const live = pwsh !== null && process.platform !== "win32";

  function run(script: string, env: Record<string, string> = {}): string {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-ps-"));
    try {
      const file = path.join(dir, "run.ps1");
      writeFileSync(file, script.replace(/\r/g, ""));
      const out = spawnSync(pwsh as string, ["-NoProfile", "-File", file], {
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, ...env },
      });
      return `${out.stdout}${out.stderr}`;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const header = [
    "$ErrorActionPreference = 'Stop'",
    "$ToolchainOnly = $false",
    "$script:StageTotal = 11",
    ...["Get-LineWidth", "Format-Wrapped", "Write-Step", "Test-LiveConsole", "Write-Stage"].map(fn),
  ].join("\n");

  it.runIf(live)(
    "Write-Stage prints a header of 79 columns or less for every step, at 80 and 60 columns",
    () => {
      for (const columns of ["80", "60"]) {
        const calls = STAGES.map((s) => `Write-Stage ${s.n} '${s.name.replace(/'/g, "''")}'`);
        const out = run([header, ...calls].join("\n"), { FRIDAY_COLUMNS: columns }).split("\n");
        const heads = out.filter((line) => line.includes("Step "));
        expect(heads.length).toBeGreaterThanOrEqual(11);
        const limit = Math.min(80, Math.max(60, Number(columns) - 1));
        for (const line of heads)
          expect(line.trimEnd().length, `${columns}: ${line}`).toBeLessThanOrEqual(limit);
        expect(heads[0]).toContain("Step 1 of 11");
      }
    },
  );

  it.runIf(live)("Write-Step wraps a long sentence under the prefix and loses no word", () => {
    const text = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
    const out = run(`${header}\nWrite-Step '${text}'`, { FRIDAY_COLUMNS: "80" })
      .split("\n")
      .filter((line) => line.trim());
    expect(out.length).toBeGreaterThan(2);
    expect(out[0]).toMatch(/^\[FRIDAY\] word0 /);
    for (const line of out) expect(line.length).toBeLessThanOrEqual(79);
    for (const line of out.slice(1)) expect(line.startsWith("         ")).toBe(true);
    expect(
      out
        .join(" ")
        .replace(/\[FRIDAY\]/g, "")
        .split(/\s+/)
        .filter(Boolean),
    ).toEqual(text.split(" "));
  });

  it.runIf(live)("Format-Size follows formatBytes: decimal units, one decimal", () => {
    const script = [
      fn("Format-Size"),
      ...[0, 512, 1500, 820000000, 1400000000, 999950000].map((n) => `Format-Size ${n}`),
    ].join("\n");
    const out = run(script).split("\n").filter(Boolean);
    expect(out).toEqual(
      [0, 512, 1500, 820000000, 1400000000, 999950000].map((n) => table.formatBytes(n)),
    );
  });

  it("records the Tesseract installer with its own path: the hash and the path name the same file", () => {
    const body = fn("Install-ResolvedTesseract");
    expect(body).toContain("Save-DataRow 'Tesseract OCR' $found $file");
    expect(body).not.toContain("Get-TesseractExe");
    expect(body.indexOf("Install-Package")).toBeLessThan(body.indexOf("Save-DataRow"));
    // the record passes the hash of the download and the path given to it, which the resolver compares
    expect(fn("Save-DataRow")).toContain("'--sha256', \"$($got.sha256)\", '--path', $Target");
  });
});
