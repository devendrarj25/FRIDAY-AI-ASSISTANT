/**
 * Q1: the ONE closing table of `npm run setup` (`node scripts/setup-notices.cjs --result setup`), the owner of the closing
 * blocks (FRIDAY_SUMMARY_OWNER), the wrap helper, the intentional and owner flags of a notice, and the verified stamp that
 * carries what a stage did (counts, skipped items) and the GPU in its fingerprint. Temp folders only, no real PC.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const notices = require_(path.join(root, "scripts/setup-notices.cjs"));
const readiness = require_(path.join(root, "scripts/setup-readiness.cjs"));
const stamp = require_(path.join(root, "scripts/verified-stamp.cjs"));

const dirs: string[] = [];
afterEach(() => {
  notices.resetListed();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-result-"));
  dirs.push(dir);
  return dir;
};
const NOW = Date.parse("2026-11-29T10:00:00Z");

describe("the stamp carries what a stage did", () => {
  it("record keeps counts and skipped items; fresh returns the counts; readStamps lists this run", () => {
    const dir = folder();
    expect(
      stamp.record("voice-models", {
        root: dir,
        now: NOW,
        fingerprint: "pc",
        counts: { installed: 3, kept: 5, skipped: 1 },
        skipped: [{ item: "Core", reason: "off by default" }],
      }),
    ).toBe(true);
    const hit = stamp.fresh("voice-models", 360, {
      root: dir,
      now: NOW + 14 * 60000,
      fingerprint: "pc",
    });
    expect(hit).toMatchObject({ minutes: 14, counts: { installed: 3, kept: 5, skipped: 1 } });
    expect(stamp.stageLine("voice-models", hit)).toBe(
      "[FRIDAY] ok  voice-models  verified 14 min ago (8 present)",
    );
    const all = stamp.readStamps({ root: dir, now: NOW + 60000, fingerprint: "pc" });
    expect(all["voice-models"].skipped).toEqual([{ item: "Core", reason: "off by default" }]);
    expect(stamp.readStamps({ root: dir, now: NOW + 60000, fingerprint: "other" })).toEqual({});
    expect(
      stamp.readStamps({ root: dir, since: NOW + 30000, now: NOW + 60000, fingerprint: "pc" }),
    ).toEqual({});
  });

  it("the CLI records counts and skip rows, and --force or FRIDAY_FORCE=1 is never fresh", () => {
    const dir = folder();
    expect(
      stamp.runCli([
        "record",
        "voice-models",
        "--root",
        dir,
        "--installed",
        "2",
        "--kept",
        "4",
        "--skip",
        "Core|off by default",
      ]),
    ).toBe(0);
    const out: string[] = [];
    expect(
      stamp.runCli(["fresh", "voice-models", "360", "--root", dir], (l: string) => out.push(l)),
    ).toBe(0);
    expect(out[0]).toMatch(/^\[FRIDAY\] ok {2}voice-models {2}verified/);
    expect(out[0]).toContain("(6 present)");
    expect(stamp.runCli(["fresh", "voice-models", "360", "--root", dir, "--force"])).toBe(1);
    expect(
      stamp.runCli(["fresh", "voice-models", "360", "--root", dir], () => {}, {
        FRIDAY_FORCE: "1",
      }),
    ).toBe(1);
    expect(stamp.verifiedMinutes({})).toBe(360);
    expect(stamp.verifiedMinutes({ FRIDAY_VERIFIED_MINUTES: "30" })).toBe(30);
  });

  it("the hardware fingerprint includes the GPU: another card invalidates a stamp", () => {
    const a = stamp.hardwareFingerprint({ gpu: "NVIDIA GeForce RTX 2060, 6144" });
    expect(a).toBe(stamp.hardwareFingerprint({ gpu: "NVIDIA GeForce RTX 2060, 6144" }));
    expect(stamp.hardwareFingerprint({ gpu: "NVIDIA GeForce RTX 3060, 12288" })).not.toBe(a);
    expect(stamp.hardwareFingerprint({ gpu: "" })).not.toBe(a);
    const dir = folder();
    stamp.record("runtimes", { root: dir, now: NOW, fingerprint: a });
    expect(stamp.fresh("runtimes", 15, { root: dir, now: NOW, fingerprint: a })).not.toBeNull();
    expect(
      stamp.fresh("runtimes", 15, {
        root: dir,
        now: NOW,
        fingerprint: stamp.hardwareFingerprint({ gpu: "x" }),
      }),
    ).toBeNull();
    expect(stamp.fingerprintOf("a", "b")).not.toBe(stamp.fingerprintOf("a", "c"));
  });
});

describe("the owner of the closing blocks", () => {
  it("only the command that named itself prints the list; every child prints one line", () => {
    expect(notices.summaryOwner({ FRIDAY_SUMMARY_OWNER: "Setup" })).toBe("setup");
    expect(notices.summaryOwner({ FRIDAY_SUMMARY_OWNER: "other" })).toBe("");
    expect(notices.ownsSummary("setup", {})).toBe(true);
    expect(notices.ownsSummary("doctor", { FRIDAY_SUMMARY_OWNER: "setup" })).toBe(false);
    expect(notices.ownsSummary("setup", { FRIDAY_SUMMARY_OWNER: "setup" })).toBe(true);
    const open = [{ id: "model:a", kind: "model", label: "a", reason: "HTTP 404", required: true }];
    const env = { FRIDAY_SUMMARY_OWNER: "setup" };
    expect(notices.summaryLines(open, { env })).toEqual([
      "[FRIDAY] 1 item(s) open, listed at the end",
    ]);
    expect(notices.summaryLinesOnce(open, { env })).toEqual([
      "[FRIDAY] 1 item(s) open, listed at the end",
    ]);
    expect(notices.summaryLines(open, { env, owner: "setup" })[0]).toContain(
      "could not be finished here",
    );
    expect(notices.summaryLines(open, { env: {} })[0]).toContain("could not be finished here");
  });

  it("the children of a command call the owner-aware helpers", () => {
    for (const file of ["setup-python.cjs", "prefetch-models.cjs", "prefetch-toolkit.cjs"]) {
      const text = readFileSync(path.join(root, "scripts", file), "utf8");
      expect(text, file).toMatch(/setupNotices\.summaryLines(Once)?\(/);
    }
  });
});

describe("wrap never cuts a word", () => {
  it("breaks at spaces, indents the continuation, keeps an inner two-space gap and a long word whole", () => {
    const text = `  Label  ${"word ".repeat(30)}`.trimEnd();
    const lines = notices.wrap(text, 40, 4);
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(40);
    for (const line of lines.slice(1)) expect(line.startsWith("    ")).toBe(true);
    expect(lines[0]).toContain("Label  word");
    expect(lines.join(" ").replace(/\s+/g, " ").trim()).toBe(text.replace(/\s+/g, " ").trim());
    expect(notices.wrap("x".repeat(90), 30)).toEqual(["x".repeat(90)]);
    expect(notices.wrap("", 30)).toEqual([""]);
  });
});

/** Every row of the stage table, one per stage (a long stage name wraps onto a second line that holds no numbers). */
const numberRows = (lines: string[]) => lines.filter((l) => /\d+\s+\d+\s+\d+\s+\d+$/.test(l));
const lastFour = (line: string) => line.trim().split(/\s+/).slice(-4);
/** The table at 200 columns, from the files of a folder, so no cell wraps (the CLI follows the console). */
const wide = (dir: string) =>
  notices.resultTable({
    stamps: stamp.readStamps({ root: dir }),
    tallies: stamp.readTally({ root: dir }),
    notices: notices.readNotices(dir),
    width: 200,
  }) as string[];

describe("intentional and owner notices", () => {
  it("survive the record; an intentional one is not a failure, never FAILED and never a printed row", () => {
    const dir = folder();
    notices.recordNotice(
      {
        id: "model:core",
        kind: "model",
        label: "FRIDAY Core",
        reason: "left out",
        intentional: true,
      },
      { root: dir, print: false },
    );
    notices.recordNotice(
      { id: "tool:wsl", kind: "tool", label: "WSL", reason: "restart Windows first", owner: true },
      { root: dir, print: false },
    );
    notices.recordNotice(
      { id: "model:real", kind: "model", label: "Hindi ear", reason: "HTTP 404" },
      { root: dir, print: false },
    );
    const list = notices.readNotices(dir);
    expect(list.find((n: { id: string }) => n.id === "model:core").intentional).toBe(true);
    expect(list.find((n: { id: string }) => n.id === "tool:wsl").owner).toBe(true);
    expect(notices.isRealFailure(list.find((n: { id: string }) => n.id === "model:core"))).toBe(
      false,
    );
    const lines = wide(dir);
    // one reasons row each: the failed chat model is a later install (NOTICE, never FAILED), the owner item NEEDS YOU; the
    // planned decision is in no line
    expect(lines.filter((l) => /^NOTICE\s+Hindi ear\s+HTTP 404/.test(l))).toHaveLength(1);
    expect(lines.some((l) => /^FAILED\s+Hindi ear/.test(l))).toBe(false);
    expect(lines.some((l) => /FRIDAY Core|left out|offered/i.test(l))).toBe(false);
    expect(lines.some((l) => /^SKIPPED\s+FRIDAY Core/.test(l))).toBe(false);
    expect(lines.filter((l) => /^NEEDS YOU\s+WSL\s+restart Windows first/.test(l))).toHaveLength(1);
    expect(lines.some((l) => /^FAILED\s+FRIDAY Core/.test(l))).toBe(false);
    expect(lines.join("\n")).not.toContain("Could not be finished");
  });

  it("nothing failed: a planned decision prints nothing and there is no FAILED and no NEEDS YOU row", () => {
    const every = Object.fromEntries(
      notices.STAGES.flatMap((stage: { stamps: string[] }) => stage.stamps).map((name: string) => [
        name,
        { at: "2026-11-29T10:00:00Z", counts: { kept: 1 } },
      ]),
    );
    const lines = notices.resultTable({
      tallies: every,
      notices: [{ id: "a", kind: "model", label: "a", reason: "x", intentional: true }],
      width: 200,
    }) as string[];
    expect(lines.some((l) => /^\s+- a: x|SKIPPED|Offered/.test(l))).toBe(false);
    expect(lines.some((l) => /^(FAILED|NEEDS YOU)\s/.test(l))).toBe(false);
    expect(notices.resultTotals({ root: folder(), env: {} })).toMatchObject({ failed: 0 });
  });
});

describe("--result setup prints ONE table", () => {
  const seed = (dir: string) => {
    const fingerprint = stamp.hardwareFingerprint();
    stamp.record("runtimes", {
      root: dir,
      now: Date.now(),
      fingerprint,
      counts: { installed: 3, kept: 9, skipped: 0 },
    });
    stamp.record("voice-models", {
      root: dir,
      now: Date.now(),
      fingerprint,
      counts: { installed: 2, kept: 6, skipped: 1 },
      skipped: [{ item: "Turbo final decoder", reason: "optional on a CPU-only PC" }],
    });
    notices.recordNotice(
      { id: "tool:wsl", kind: "tool", label: "WSL", reason: "restart Windows first", owner: true },
      { root: dir, print: false },
    );
    notices.recordNotice(
      { id: "model:real", kind: "model", label: "Hindi ear", reason: "HTTP 404" },
      { root: dir, print: false },
    );
    notices.recordNotice(
      {
        id: "model:core",
        kind: "model",
        label: "FRIDAY Core",
        reason: "off by default",
        intentional: true,
      },
      { root: dir, print: false },
    );
  };
  const out = (dir: string, env: Record<string, string> = {}) => {
    const lines: string[] = [];
    expect(
      notices.runCli(["--result", "setup", "--root", dir], {
        log: (l: string) => lines.push(l),
        env,
      }),
    ).toBe("result");
    return lines;
  };

  it("one row per stage with the counts of this run, then the reasons for what failed, or needs you", () => {
    const dir = folder();
    seed(dir);
    const lines = out(dir);
    expect(lines[0]).toMatch(/^STAGE\s+DONE\s+KEPT\s+FAILED\s+NEEDS YOU$/);
    const stages = numberRows(lines);
    expect(stages).toHaveLength(11);
    expect(stages.map((l) => l.slice(0, 12).trim())).toEqual(
      notices.STAGES.map((s: { name: string }) => s.name.slice(0, 12).trim()),
    );
    const python = stages.find((l) => l.startsWith("Python packages and runtimes"))!;
    expect(lastFour(python)).toEqual(["3", "9", "0", "0"]);
    // the voice models: this run's stamp; the Hindi ear is a failed model of step 7 (the chat models), not of this row
    const voice = stages.find((l) => l.startsWith("Voice packs and models"))!;
    expect(lastFour(voice)).toEqual(["2", "6", "0", "0"]);
    const chat = stages.find((l) => l.startsWith("Chat models"))!;
    // the Hindi ear is a chat model installed later from Install Manager / Models: a NOTICE, so FAILED stays 0
    expect(lastFour(chat).slice(2)).toEqual(["0", "0"]);
    // No tally and no stamp: the toolchain stage has no count and no word; never "not run". WSL 2 is an agent tool (step 3),
    // so the owner's WSL item is counted there and not under the toolchain.
    const toolchain = stages.find((l) => l.startsWith("Toolchain"))!;
    expect(lastFour(toolchain)).toEqual(["0", "0", "0", "0"]);
    expect(lastFour(stages.find((l) => l.startsWith("Agent tools"))!)[3]).toBe("1");
    expect(toolchain).not.toContain("not run");
    const text = wide(dir).join("\n");
    // what the voice models stamp left out and the planned Core are data of the run record, in no printed line
    expect(text).not.toMatch(
      /Turbo final decoder|FRIDAY Core|optional|off by default|offered|skipped/i,
    );
    expect(
      notices
        .resultModel({
          tallies: stamp.readTally({ root: dir }),
          stamps: stamp.readStamps({ root: dir }),
          notices: notices.readNotices(dir),
        })
        .reasons.filter((r: { state: string }) => r.state === "SKIPPED").length,
    ).toBeGreaterThan(0);
    expect(text).toMatch(/NEEDS YOU\s+WSL\s+restart Windows first/);
    expect(text).toMatch(/NOTICE\s+Hindi ear\s+HTTP 404/);
    expect(text).not.toMatch(/FAILED\s+Hindi ear/);
    expect(lines.join("\n").match(/STAGE\s+DONE/g)).toHaveLength(1);
  });

  it("each failure is listed once in the reasons table, and a second call prints the same table", () => {
    const dir = folder();
    seed(dir);
    const first = out(dir).join("\n");
    expect(first).not.toContain("Could not be finished");
    expect(first.match(/Hindi ear/g)).toHaveLength(1);
    expect(out(dir).join("\n")).toBe(first);
  });

  it("with nothing open there is no 'could not be finished' block", () => {
    const dir = folder();
    stamp.record("runtimes", { root: dir, counts: { installed: 1, kept: 0, skipped: 0 } });
    expect(out(dir).join("\n")).not.toContain("Could not be finished");
  });

  it("a stage with no tally and no stamp shows zeros, never a dash or a word; an old stamp (outside this run) is left out", () => {
    const dir = folder();
    stamp.record("runtimes", {
      root: dir,
      now: Date.now() - 3 * 86400000,
      counts: { installed: 9, kept: 9, skipped: 9 },
    });
    const rows = numberRows(out(dir));
    expect(rows).toHaveLength(11);
    for (const row of rows) {
      expect(lastFour(row)).toEqual(["0", "0", "0", "0"]);
      expect(row).not.toMatch(/\b9\b/);
      expect(row).not.toContain("not run");
    }
  });

  it("step 9 is the packs for the EXE and step 10 the tuning kits (no FRIDAY weights), and the candidates left out print nothing", () => {
    expect(notices.STAGES[8]).toEqual({ n: 9, name: "Packs for the EXE", stamps: ["exe-packs"] });
    expect(notices.STAGES[9]).toEqual({ n: 10, name: "Tuning kits", stamps: ["training-envs"] });
    expect(JSON.stringify(notices.STAGES)).not.toMatch(/weights/i);
    const dir = folder();
    stamp.tally(
      "candidates",
      { skipped: 1 },
      {
        root: dir,
        now: Date.now(),
        skippedRows: [
          {
            item: "Candidates (about 13.7 GB; FRIDAY_SETUP_CANDIDATES=1)",
            reason: "optional, not fetched unless you ask for it",
          },
        ],
      },
    );
    expect(out(dir).some((line: string) => line.startsWith("Tuning kits"))).toBe(true);
    expect(wide(dir).join("\n")).not.toMatch(/Candidates|optional|not fetched|offered|skipped/i);
  });

  it("a stage that ran with a tally shows its counts (the agent-tools stage: 4 installed, 28 kept)", () => {
    const dir = folder();
    stamp.tally("agent-tools", { installed: 4, kept: 28, skipped: 0 }, { root: dir });
    const rows = numberRows(out(dir));
    const tools = rows.find((l) => l.startsWith("Agent tools"))!;
    expect(lastFour(tools)).toEqual(["4", "28", "0", "0"]);
    expect(tools).not.toContain("not run");
    // the other ten stages did not run: no row, no word for them (the record keeps the reason)
    expect(wide(dir).join("\n")).not.toMatch(/SKIPPED|no result was recorded/);
  });

  it("a failed phase (tally only, no clean-pass stamp) still shows its counts, and its stamp-less row is not skipped", () => {
    const dir = folder();
    stamp.tally("voice-models", { installed: 1, kept: 2, skipped: 3 }, { root: dir });
    notices.recordNotice(
      { id: "voice:x", kind: "voice", label: "Hindi voice", reason: "HTTP 500", owner: true },
      { root: dir, print: false },
    );
    const voice = numberRows(out(dir)).find((l) => l.startsWith("Voice packs and models"))!;
    expect(lastFour(voice)).toEqual(["1", "2", "0", "1"]);
    expect(voice).not.toContain("not run");
  });

  it("a tally wins over a clean-pass stamp of the same stage", () => {
    const dir = folder();
    stamp.record("runtimes", { root: dir, counts: { installed: 9, kept: 9, skipped: 9 } });
    stamp.tally("runtimes", { installed: 1, kept: 2, skipped: 3 }, { root: dir });
    const python = numberRows(out(dir)).find((l) => l.startsWith("Python packages and runtimes"))!;
    expect(lastFour(python)).toEqual(["1", "2", "0", "0"]);
  });

  it("resultLines ends with the READY line, counts the open items in NOT READY, and never prints SETUP PASS itself", () => {
    const clean = folder();
    stamp.tally(
      "agent-tools",
      { installed: 4, kept: 28, skipped: 0, bytes: 1_500_000_000 },
      { root: clean },
    );
    const ready = notices.resultLines({ root: clean, env: { FRIDAY_PLAN_BYTES: "2000000000" } });
    expect(ready.at(-1)).toBe("READY TO BUILD  npm run build:win");
    expect(ready.at(-2)).toBe("Downloaded this run 1.5 GB (plan 2.0 GB)");
    expect(ready.join("\n")).not.toContain("SETUP PASS");

    const open = folder();
    seed(open);
    // only later items are open (WSL, a model): READY TO BUILD, with one Later line before it
    const later = notices.resultLines({ root: open, env: {} });
    expect(later.at(-1)).toBe("READY TO BUILD  npm run build:win");
    // WSL is an item only the owner can finish, so the line says so (the same words Doctor uses)
    expect(later.at(-2)).toBe(
      "Later: 2 items wait for you or install from FRIDAY > Install Manager / Models",
    );
    expect(later.at(-3)).toBe("Downloaded this run 0 B");
    // a REQUIRED item open (a toolchain owner item) is NOT READY FOR BUILD with its fix, and the verdict is persisted
    notices.recordNotice(
      {
        id: "tool:git",
        kind: "tool",
        label: "Git",
        reason: "restart Windows first",
        owner: true,
        repair: "restart Windows",
      },
      { root: open, print: false },
    );
    const not = notices.resultLines({ root: open, env: {} });
    expect(not.at(-2)).toBe("NOT READY FOR BUILD  1 required item open (listed above)");
    expect(not.at(-1)).toBe("Fix: Git: restart Windows");
    expect(not.join("\n")).not.toContain("SETUP PASS");
    expect(not.join("\n")).not.toContain("READY TO BUILD");
    expect(readiness.readRecord({ root: open })).toMatchObject({
      state: "not-ready",
      ready: false,
      blockers: [{ label: "Git" }],
    });
  });

  it("ignores any other word after --result, and never throws on a missing root", () => {
    expect(notices.runCli(["--result", "nonsense"])).toBe("ignored");
    expect(() =>
      notices.resultLines({ root: path.join(tmpdir(), "friday-no-such-root") }),
    ).not.toThrow();
  });
});
