/**
 * The Doctor table and its closing list (owner log 2026-11-28):
 *  - the STATE | STEP | WHAT HAPPENED table lines up (one state word per row) and a long row wraps on word boundaries;
 *  - the "N item(s) could not be finished" list is printed ONCE per command, with the real count after the dedupe;
 *  - B4: only a real failure turns a reused row into a NOTICE (an item that is off by default or optional does not);
 *  - B1: a step that setup or an earlier Doctor verified minutes ago on this PC prints one line, not its block again.
 * Fake steps, a fake notice record and a fake stamp store: no network, no real PC.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const doctor = require_(path.join(root, "scripts/doctor.cjs"));
const notices = require_(path.join(root, "scripts/setup-notices.cjs"));
const stamp = require_(path.join(root, "scripts/verified-stamp.cjs"));

type Entry = {
  id: string;
  kind: string;
  label: string;
  reason: string;
  installManagerId?: string;
  optional?: boolean;
};
const entry = (id: string, reason = "did not finish", kind = "model", extra = {}): Entry => ({
  id,
  kind,
  label: id,
  reason,
  ...extra,
});
const ok = () => ({ status: 0 });
const bad = () => ({ status: 1 });
const noStamps = { fresh: () => null, record: () => true, clear: () => true };
const run = async (
  steps: unknown[],
  open: Entry[] = [],
  env: Record<string, string> = {},
  deps: Record<string, unknown> = {},
) => {
  const lines: string[] = [];
  const result = await doctor.runDoctor(steps, (line: string) => lines.push(line), env, {
    readNotices: () => open,
    recordNotice: () => {},
    clearNotice: () => {},
    stamps: noStamps,
    // The table logic needs no machine probe: a real one is slow on a loaded Windows runner.
    probe: async () => [],
    ...deps,
  });
  return { lines, result };
};

describe("the status column lines up", () => {
  const STATE_ROW = /^(KEPT|FIXED|STILL BROKEN|NOTICE)\s/;

  it("every row starts with one state word of the shared vocabulary, and the step column lines up", async () => {
    const { lines } = await run(
      [
        { name: "alpha", run: ok, tier: "blocker" },
        { name: "beta", run: bad, tier: "notice" },
        { name: "gamma", run: ok, windowsOnly: true, tier: "notice" },
      ],
      [],
      {},
      { platform: "linux" },
    );
    const rows = lines.filter((line) => STATE_ROW.test(line));
    expect(rows).toHaveLength(3);
    // The longest state word is STILL BROKEN (12) and the table pads to it: the step starts in one column.
    const column = rows.map((line) => line.search(/\b(alpha|beta|gamma)\b/));
    expect(new Set(column).size).toBe(1);
    expect(rows.find((line) => line.startsWith("KEPT"))).toMatch(/^KEPT\s+alpha\s+checked/);
    expect(rows.find((line) => line.startsWith("NOTICE"))).toMatch(/^NOTICE\s+beta\s+exit 1/);
    expect(rows.find((line) => /\bgamma\b/.test(line))).toMatch(/^KEPT\s+gamma\s+Windows only/);
    expect(rows.some((line) => line.startsWith("SKIPPED"))).toBe(false);
    expect(lines.some((line) => /^STATE\s+STEP\s+WHAT HAPPENED$/.test(line))).toBe(true);
  });

  it("a long row wraps at spaces only, under the WHAT HAPPENED column, with no cut word", async () => {
    const words = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
    const { lines } = await run([
      { name: "voice stack", run: () => ({ status: 3, error: words }), tier: "notice" },
    ]);
    const start = lines.findIndex((line) => /^NOTICE\s+voice stack/.test(line));
    expect(start).toBeGreaterThan(-1);
    const column = lines[start]!.indexOf("exit 3");
    const body = lines.slice(
      start,
      lines.findIndex((l, i) => i > start && /^-+$/.test(l)),
    );
    expect(body.length).toBeGreaterThan(1);
    for (const line of body.slice(1)) expect(line.startsWith(" ".repeat(column))).toBe(true);
    expect(body.join(" ").replace(/\s+/g, " ")).toContain(words);
    expect(body.join("")).not.toContain("…");
  });
});

describe("the list of open items is printed once, with the real count", () => {
  it("dedupes by id and by label and reason, and counts what is left", () => {
    const list = notices.dedupeNotices([
      entry("model:a", "download failed"),
      entry("model:a", "download failed"),
      { ...entry("voice:b", "download failed"), label: "model:a" },
      entry("model:c", "other"),
    ]);
    expect(list.map((item: Entry) => item.id)).toEqual(["model:a", "model:c"]);
  });

  it("the first call lists every item; the second call of the same command prints one line", () => {
    notices.resetListed();
    const open = [entry("model:a", "download failed"), entry("model:a", "download failed")];
    const first = notices.summaryLinesOnce(open, { env: {} });
    expect(first[0]).toContain("1 item(s) could not be finished here");
    expect(first).toHaveLength(2);
    const second = notices.summaryLinesOnce(open, { env: {} });
    expect(second).toHaveLength(1);
    expect(second[0]).toContain("1 item(s) still open (listed above)");
    notices.resetListed();
  });

  it("a child process of the same command shares the list through FRIDAY_NOTICE_LIST_FILE", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-list-"));
    try {
      const env = { FRIDAY_NOTICE_LIST_FILE: path.join(dir, "listed.json") };
      const open = [entry("model:a", "download failed")];
      notices.resetListed();
      expect(notices.summaryLinesOnce(open, { env })[0]).toContain("could not be finished here");
      expect(existsSync(env.FRIDAY_NOTICE_LIST_FILE)).toBe(true);
      notices.resetListed(); // another process: its own memory is empty, the file is not
      expect(notices.summaryLinesOnce(open, { env })[0]).toContain("still open (listed above)");
      // a new item that was not listed yet makes the full list appear again
      notices.resetListed();
      const more = [...open, entry("model:z", "new")];
      expect(notices.summaryLinesOnce(more, { env })[0]).toContain(
        "2 item(s) could not be finished here",
      );
    } finally {
      notices.resetListed();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Doctor's closing count is the deduped real count", async () => {
    const { lines } = await run(
      [{ name: "alpha", run: ok, tier: "blocker" }],
      [
        entry("model:a", "download failed"),
        entry("model:a", "download failed"),
        entry("friday-core-e4b-model", "missing"),
        entry("model:opt", "not needed here", "model", { state: "skipped" }),
      ],
    );
    // The one later item (model:a, twice recorded) is one line of the later list, never a notice.
    expect(lines.filter((line) => /\d+ notices? open:/.test(line))).toHaveLength(0);
    expect(lines.filter((line) => line.includes("- ") && line.includes("(a)"))).toHaveLength(1);
    expect(
      lines.filter((line) => line.includes("Later, in FRIDAY > Install Manager / Models:")),
    ).toHaveLength(1);
    expect(lines.join(" ").replace(/\s+/g, " ")).toContain(
      "DOCTOR PASS - FRIDAY is ready to build and run: every required item is fine. 1 item installs later from FRIDAY > Install Manager / Models.",
    );
    // the decisions (an optional model, a skipped one) are no count and no line
    expect(lines.join("\n")).not.toMatch(/optional item|are off or not needed|skipped/i);
  });

  it("the Doctor command shares one list file with its steps", () => {
    const source = readFileSync(path.join(root, "scripts/doctor.cjs"), "utf8");
    expect(source).toContain("FRIDAY_NOTICE_LIST_FILE");
    const setup = readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");
    expect(setup).toContain("setupNotices.summaryLinesOnce(");
  });
});

describe("B4: only a real failure turns a reused row into a NOTICE", () => {
  // A fresh stamp makes the row a reused one (verified minutes ago); an open model item then decides its state.
  const reused = [
    { name: "speech, voice and chat models", run: ok, stamp: "models", tier: "notice" },
  ];
  const stamps = {
    fresh: () => ({ minutes: 3, by: "setup" }),
    record: () => true,
    clear: () => true,
    line: () => "[FRIDAY] verified",
  };

  it("Core off, an optional item or a skip on purpose leave the row KEPT", async () => {
    for (const open of [
      [entry("friday-core-e4b-model", "missing")],
      [entry("model:x", "did not finish", "model", { optional: true })],
      [entry("model:y", "not enough memory for it", "model", { state: "skipped" })],
      [entry("voice:z", "not on disk", "voice", { optional: true })],
    ]) {
      const { result } = await run(reused, open, {}, { stamps });
      expect(result.rows[0]).toMatchObject({ ok: true, reused: true, state: "KEPT" });
      expect(result.rows[0].notice).toBeUndefined();
    }
  });

  it("a model that failed to download still makes the reused row a NOTICE", async () => {
    const { result, lines } = await run(reused, [entry("model:real", "HTTP 404")], {}, { stamps });
    expect(result.rows[0].notice).toBe(true);
    expect(result.rows[0].state).toBe("NOTICE");
    expect(lines.some((line) => /^NOTICE\s+speech, voice and chat models/.test(line))).toBe(true);
  });

  it("isRealFailure reads the entry", () => {
    expect(notices.isRealFailure(entry("model:a", "HTTP 404"))).toBe(true);
    // The decision is read from the fields, never from the words of the reason.
    expect(notices.isRealFailure(entry("model:a", "Off by default"))).toBe(true);
    expect(notices.isRealFailure(entry("model:a", "x", "model", { state: "skipped" }))).toBe(false);
    expect(notices.isRealFailure(entry("model:a", "x", "model", { optional: true }))).toBe(false);
    expect(notices.isRealFailure(null)).toBe(false);
  });

  it("an optional flag survives the record", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-opt-"));
    try {
      notices.recordNotice(
        { id: "model:o", kind: "model", label: "o", reason: "x", optional: true },
        { root: dir, print: false },
      );
      expect(notices.readNotices(dir)[0].optional).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("B1: a step verified minutes ago on this PC prints one line", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const folder = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-stamp-"));
    dirs.push(dir);
    return dir;
  };

  it("fresh answers only inside the window, on the same hardware", () => {
    const dir = folder();
    const now = Date.parse("2026-11-29T10:00:00Z");
    expect(stamp.record("models", { root: dir, by: "setup", now, fingerprint: "pc-a" })).toBe(true);
    const at = (minutes: number, fingerprint = "pc-a") =>
      stamp.fresh("models", 15, { root: dir, now: now + minutes * 60000, fingerprint });
    expect(at(3)).toMatchObject({ minutes: 3, by: "setup" });
    expect(at(15)).not.toBeNull();
    expect(at(16)).toBeNull();
    expect(at(3, "pc-b")).toBeNull();
    expect(at(-5)).toBeNull();
    expect(stamp.fresh("voice-files", 15, { root: dir, now, fingerprint: "pc-a" })).toBeNull();
    expect(stamp.line(at(3))).toContain("verified by setup 3 min ago");
    expect(stamp.line(at(0))).toContain("verified by setup a moment ago");
  });

  it("clear forgets a stamp; a missing root and a broken file read as not verified", () => {
    const dir = folder();
    stamp.record("environment", { root: dir, by: "x", fingerprint: "p" });
    expect(stamp.clear("environment", { root: dir })).toBe(true);
    expect(stamp.fresh("environment", 15, { root: dir, fingerprint: "p" })).toBeNull();
    expect(stamp.clear("environment", { root: dir })).toBe(false);
    expect(stamp.record("", { root: dir })).toBe(false);
    expect(readFileSync(stamp.stampFile(dir), "utf8")).toContain("{}");
  });

  it("the CLI answers with its exit code (for setup-windows.ps1 and the build)", () => {
    const dir = folder();
    const out: string[] = [];
    expect(stamp.runCli(["fresh", "models", "--root", dir], (l: string) => out.push(l))).toBe(1);
    expect(stamp.runCli(["record", "models", "--by", "setup", "--root", dir])).toBe(0);
    expect(stamp.runCli(["fresh", "models", "15", "--root", dir], (l: string) => out.push(l))).toBe(
      0,
    );
    expect(out.join("\n")).toContain("verified by setup");
    expect(stamp.runCli(["nonsense"])).toBe(1);
  });

  const stampSteps = (log: string[]) => [
    {
      name: "environment check and repair",
      stamp: "environment",
      run: () => (log.push("ran"), { status: 0 }),
      tier: "blocker",
    },
  ];
  const store = (hit: unknown) => {
    const calls: string[] = [];
    return {
      calls,
      fresh: () => hit,
      record: (name: string, opts: { by: string }) => calls.push(`record ${name} ${opts.by}`),
      clear: (name: string) => calls.push(`clear ${name}`),
      line: () => "[FRIDAY] ok       verified by setup 4 min ago",
    };
  };

  it("a fresh stamp skips the step and prints the one line", async () => {
    const ran: string[] = [];
    const stamps = store({ minutes: 4, by: "setup" });
    const { lines, result } = await run(stampSteps(ran), [], {}, { stamps });
    expect(ran).toEqual([]);
    expect(lines.filter((line) => line.startsWith("[FRIDAY] ok"))).toHaveLength(1);
    expect(lines.join(" ")).toMatch(
      /KEPT\s+environment check and repair.*verified by the last run 4 min/,
    );
    expect(result.rows[0]).toMatchObject({ ok: true, reused: true, state: "KEPT" });
  });

  it("FRIDAY_DOCTOR_FULL=1 runs the step in full and a clean pass is stamped", async () => {
    const ran: string[] = [];
    const stamps = store({ minutes: 4, by: "setup" });
    await run(stampSteps(ran), [], { FRIDAY_DOCTOR_FULL: "1" }, { stamps });
    expect(ran).toEqual(["ran"]);
    expect(stamps.calls).toEqual(["record environment doctor"]);
  });

  it("a failed step clears an older stamp and an open real failure is not stamped", async () => {
    const failing = [{ name: "x", stamp: "environment", run: bad, tier: "notice" }];
    const a = store(null);
    await run(failing, [], {}, { stamps: a });
    expect(a.calls).toEqual(["clear environment"]);
    const b = store(null);
    await run(stampSteps([]), [entry("model:real", "HTTP 404")], {}, { stamps: b });
    expect(b.calls).toEqual(["clear environment"]);
  });

  it("setup and the environment check record their clean passes", () => {
    const setup = readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");
    expect(setup).toContain('stampIfClean("models")');
    expect(setup).toContain('stampIfClean("voice-files")');
    const env = readFileSync(path.join(root, "scripts/check-environment.cjs"), "utf8");
    expect(env).toContain('record("environment"');
  });
});
