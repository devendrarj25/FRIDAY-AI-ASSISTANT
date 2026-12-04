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
      "[friday] ok  voice-models  verified 14 min ago (8 present)",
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
        "weights",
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
      stamp.runCli(["fresh", "weights", "360", "--root", dir], (l: string) => out.push(l)),
    ).toBe(0);
    expect(out[0]).toMatch(/^\[friday\] ok {2}weights {2}verified/);
    expect(out[0]).toContain("(6 present)");
    expect(stamp.runCli(["fresh", "weights", "360", "--root", dir, "--force"])).toBe(1);
    expect(
      stamp.runCli(["fresh", "weights", "360", "--root", dir], () => {}, { FRIDAY_FORCE: "1" }),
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
    const open = [{ id: "model:a", kind: "model", label: "a", reason: "HTTP 404" }];
    const env = { FRIDAY_SUMMARY_OWNER: "setup" };
    expect(notices.summaryLines(open, { env })).toEqual([
      "[friday] 1 item(s) open, listed at the end",
    ]);
    expect(notices.summaryLinesOnce(open, { env })).toEqual([
      "[friday] 1 item(s) open, listed at the end",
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

describe("intentional and owner notices", () => {
  it("survive the record; an intentional one is not a failure and not in 'could not be finished'", () => {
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
    const closing = notices.couldNotBeFinished(list, { env: {} });
    expect(closing[0]).toBe("Could not be finished (1) -> FRIDAY > Install Manager / Models");
    expect(closing.join("\n")).toContain("Hindi ear");
    expect(closing.join("\n")).not.toContain("FRIDAY Core");
    expect(closing.join("\n")).not.toContain("WSL");
    expect(notices.couldNotBeFinished(list, { env: {} })).toEqual([]);
  });

  it("nothing open: no 'could not be finished' block at all", () => {
    expect(notices.couldNotBeFinished([], { env: {} })).toEqual([]);
    expect(
      notices.couldNotBeFinished(
        [{ id: "a", kind: "model", label: "a", reason: "x", intentional: true }],
        { env: {} },
      ),
    ).toEqual([]);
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

  it("one row per stage with the counts of this run, then the skipped and the needs-you rows", () => {
    const dir = folder();
    seed(dir);
    const lines = out(dir);
    expect(lines[0]).toMatch(/^STAGE\s+INSTALLED\s+KEPT\s+SKIPPED\s+NEEDS YOU$/);
    const stages = lines.slice(2, 13);
    expect(stages).toHaveLength(11);
    expect(stages.map((l) => l.slice(0, 20).trim())).toEqual(
      notices.STAGES.map((s: { name: string }) => s.name.slice(0, 20).trim()),
    );
    const python = stages.find((l) => l.startsWith("Python + GPU libraries"))!;
    expect(python.trim().split(/\s+/).slice(-4)).toEqual(["3", "9", "0", "-"]);
    const voice = stages.find((l) => l.startsWith("Voice models"))!;
    expect(voice.trim().split(/\s+/).slice(-4)).toEqual(["2", "6", "1", "-"]);
    const toolchain = stages.find((l) => l.startsWith("Toolchain"))!;
    // No tally, no stamp, no earlier stamp: the three count columns read "not run" (never a dash), the needs-you cell stays.
    expect(toolchain.trim().split(/\s+/).slice(-3)).toEqual(["not", "run", "1"]);
    expect(toolchain).not.toMatch(/\s-\s/);
    const text = lines.join("\n");
    expect(text).toContain("SKIPPED (left out on purpose");
    expect(text).toContain("  Turbo final decoder  optional on a CPU-only PC");
    expect(text).toContain("  FRIDAY Core  off by default");
    expect(text).toContain("NEEDS YOU\n  WSL  restart Windows first");
    expect(text.match(/STAGE\s+INSTALLED/g)).toHaveLength(1);
  });

  it("'Could not be finished' follows once, for the real failures only, and never twice in one command", () => {
    const dir = folder();
    seed(dir);
    const env = {};
    const first = out(dir, env).join("\n");
    expect(first).toContain("Could not be finished (1) -> FRIDAY > Install Manager / Models");
    expect(first).toContain("  Hindi ear  HTTP 404");
    const second = out(dir, env).join("\n");
    expect(second).not.toContain("Could not be finished");
  });

  it("with nothing open there is no 'could not be finished' block", () => {
    const dir = folder();
    stamp.record("runtimes", { root: dir, counts: { installed: 1, kept: 0, skipped: 0 } });
    expect(out(dir).join("\n")).not.toContain("Could not be finished");
  });

  it("a stage with no tally and no stamp says 'not run'; an old stamp (outside this run) is left out", () => {
    const dir = folder();
    stamp.record("runtimes", {
      root: dir,
      now: Date.now() - 3 * 86400000,
      counts: { installed: 9, kept: 9, skipped: 9 },
    });
    const lines = out(dir);
    const rows = lines.slice(2, 13);
    expect(rows).toHaveLength(11);
    for (const row of rows) {
      expect(row).toMatch(/\s+not run\s+-$/);
      expect(row).not.toMatch(/\s-\s+-\s+-\s+-$/);
      expect(row).not.toMatch(/\b9\b/);
    }
  });

  it("step 5 is 'Packs for the EXE' (no FRIDAY weights), and the candidates SKIPPED row shows when they are off", () => {
    expect(notices.STAGES[4]).toEqual({ n: 5, name: "Packs for the EXE", stamps: ["exe-packs"] });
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
    const lines = out(dir);
    expect(lines.some((line: string) => line.startsWith("Packs for the EXE"))).toBe(true);
    expect(lines.join("\n")).toMatch(
      /Candidates \(about 13\.7 GB; FRIDAY_SETUP_CANDIDATES=1\)\s+optional, not fetched/,
    );
  });

  it("a stage that ran with a tally shows its counts (the agent-tools stage: 4 installed, 28 kept, 0 skipped)", () => {
    const dir = folder();
    stamp.tally("agent-tools", { installed: 4, kept: 28, skipped: 0 }, { root: dir });
    const rows = out(dir).slice(2, 13);
    const tools = rows.find((l) => l.startsWith("Agent tools"))!;
    expect(tools.trim().split(/\s+/).slice(-5)).toEqual(["tools", "4", "28", "0", "-"]);
    expect(tools).not.toContain("not run");
    // the other ten stages did not run
    expect(rows.filter((l) => /\snot run\s/.test(l))).toHaveLength(10);
  });

  it("a failed phase (tally only, no clean-pass stamp) still shows its counts, and its stamp-less row is not 'not run'", () => {
    const dir = folder();
    stamp.tally("voice-models", { installed: 1, kept: 2, skipped: 3 }, { root: dir });
    notices.recordNotice(
      { id: "voice:x", kind: "voice", label: "Hindi voice", reason: "HTTP 500", owner: true },
      { root: dir, print: false },
    );
    const voice = out(dir)
      .slice(2, 13)
      .find((l) => l.startsWith("Voice models"))!;
    expect(voice.trim().split(/\s+/).slice(-4)).toEqual(["1", "2", "3", "1"]);
    expect(voice).not.toContain("not run");
  });

  it("a tally wins over a clean-pass stamp of the same stage", () => {
    const dir = folder();
    stamp.record("runtimes", { root: dir, counts: { installed: 9, kept: 9, skipped: 9 } });
    stamp.tally("runtimes", { installed: 1, kept: 2, skipped: 3 }, { root: dir });
    const python = out(dir)
      .slice(2, 13)
      .find((l) => l.startsWith("Python + GPU libraries"))!;
    expect(python.trim().split(/\s+/).slice(-4)).toEqual(["1", "2", "3", "-"]);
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
    const not = notices.resultLines({ root: open, env: {} });
    expect(not.at(-1)).toBe("NOT READY  1 item(s) need you (listed above)");
    expect(not.at(-2)).toMatch(/^Downloaded this run 0\.0 GB$/);
    expect(not.join("\n")).not.toContain("SETUP PASS");
    expect(not.join("\n")).not.toContain("READY TO BUILD");
  });

  it("ignores any other word after --result, and never throws on a missing root", () => {
    expect(notices.runCli(["--result", "nonsense"])).toBe("ignored");
    expect(() =>
      notices.resultLines({ root: path.join(tmpdir(), "friday-no-such-root") }),
    ).not.toThrow();
  });
});
