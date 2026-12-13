/**
 * Doctor lists what FRIDAY installs later (models, optional tools, voice packs) as its own short list, apart from the open
 * items: no failure wording, no command, never counted in the NOTICE or STILL BROKEN totals, and the closing sentence says
 * the required items are fine. hinglish-ear-pro (no pinned conversion) is one of them and is never FAILED or NOTICE.
 * Linux unit tests only; the Windows console is unverified.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const notices = require_(path.join(root, "scripts/setup-notices.cjs"));
const doctorMod = require_(path.join(root, "scripts/doctor.cjs"));
const engine = require_(path.join(root, "scripts/doctor-fix.cjs"));

const WHERE = "FRIDAY > Install Manager / Models";
const quiet = { stamps: { fresh: () => null, record: () => true, clear: () => true } };
const ok = () => ({ status: 0 });
const steps = [{ name: "dependencies", run: ok, tier: "blocker" }];
const run = async (list: object[], env: Record<string, string> = {}) => {
  const lines: string[] = [];
  const result = await doctorMod.runDoctor(steps, (l: string) => lines.push(l), env, {
    readNotices: () => list,
    platform: "linux",
    ...quiet,
  });
  return { lines, text: lines.join("\n"), flat: lines.join(" ").replace(/\s+/g, " "), result };
};
const later = (id: string, label: string, extra: object = {}) => ({
  id,
  kind: "model",
  label,
  reason: "HTTP 404 from the server",
  ...extra,
});

describe("setup-notices laterLines", () => {
  it("names each item with its Install Manager id and nothing else", () => {
    const lines: string[] = notices.laterLines(
      [
        later("voice:hinglish-ear-pro", "Hinglish Pro ear", {
          installManagerId: "hinglish-ear-pro",
        }),
        later("tool:libreoffice", "LibreOffice"),
      ],
      { env: { FRIDAY_COLUMNS: "80" } },
    );
    expect(lines[0]).toBe(`[FRIDAY] Later, in ${WHERE}:`);
    expect(lines[1]).toBe("[FRIDAY]   - Hinglish Pro ear (hinglish-ear-pro)");
    expect(lines[2]).toBe("[FRIDAY]   - LibreOffice (libreoffice)");
    expect(lines.join("\n")).not.toMatch(
      /HTTP 404|FAILED|NOTICE|skipped|optional|offered|npm run/i,
    );
    expect(notices.laterLines([])).toEqual([]);
  });
});

describe("a pending Windows restart is a later item the owner finishes", () => {
  const restart = {
    id: "restart-pending",
    kind: "other",
    label: "Windows restart pending",
    reason: "Windows is waiting for a restart",
    state: "needs-you",
    owner: true,
  };
  it("names the action, not an Install Manager id", () => {
    const lines: string[] = notices.laterLines([restart], { env: { FRIDAY_COLUMNS: "100" } });
    expect(lines[0]).toBe("[FRIDAY] Waiting for you:");
    expect(lines[1]).toBe(
      "[FRIDAY]   - Windows restart pending: restart Windows, then start the build",
    );
    expect(lines.join("\n")).not.toContain("Install Manager");
    const mixed: string[] = notices.laterLines([
      restart,
      later("voice:wake-embed", "Wake word model"),
    ]);
    expect(mixed[0]).toBe(`[FRIDAY] Later, in ${WHERE}:`);
    expect(mixed.join("\n")).toContain("- Wake word model (wake-embed)");
    expect(notices.isOwnerOnly(later("model:a", "A", { owner: true }))).toBe(false);
  });
  it("Doctor passes and says it waits for the owner, with no NOTICE row for a slice of later items only", async () => {
    const { text, flat, result } = await run([restart]);
    expect(text).toContain("restart Windows, then start the build");
    expect(flat).toContain(
      "DOCTOR PASS - FRIDAY is ready to build and run: every required item is fine. 1 item waits for you (listed above).",
    );
    expect(flat).not.toContain("installs later");
    expect(result.ok).toBe(true);
  });
});

describe("Doctor with later items only", () => {
  it("prints the later list, counts no notice, and says the required items are fine", async () => {
    const { text, flat, result } = await run([
      later("voice:hinglish-ear-pro", "Hinglish Pro ear", { state: "notice" }),
      later("voice:wake-embed", "Wake word model"),
      later("model:stt-large-v3", "Speech model: large-v3"),
    ]);
    expect(text).toContain(`[FRIDAY] Later, in ${WHERE}:`);
    expect(text).toContain("- Hinglish Pro ear (hinglish-ear-pro)");
    expect(text).not.toMatch(/\d+ (blockers?|notices?)\b/);
    expect(text).not.toMatch(/STILL BROKEN|DOCTOR FAIL/);
    expect(text).not.toContain("HTTP 404");
    expect(flat).toContain(
      `DOCTOR PASS - FRIDAY is ready to build and run: every required item is fine. 3 items install later from ${WHERE}.`,
    );
    expect(result.ok).toBe(true);
    expect(result.left).toBe(3);
  });

  it("a required item still open is a blocker and the later items stay out of its counts", async () => {
    const { text } = await run([
      later("ollama-running", "Ollama service", { state: "failed" }),
      later("voice:wake-embed", "Wake word model"),
    ]);
    expect(text).toContain("1 blocker still broken open:");
    expect(text).not.toMatch(/blocker still broken, \d+ notice/);
    expect(text).toContain("DOCTOR FAIL - 1 blocker still broken: Ollama service");
    expect(text).toContain("- Wake word model (wake-embed)");
  });

  it("a Doctor started by the build or setup leaves the later list to its owner and still states the count", async () => {
    const { text, flat } = await run([later("voice:wake-embed", "Wake word model")], {
      FRIDAY_SUMMARY_OWNER: "build",
    });
    expect(text).not.toContain("Later, in");
    expect(flat).toContain(`1 item installs later from ${WHERE}.`);
  });
});

describe("hinglish-ear-pro is a later item everywhere", () => {
  const entry = later("voice:hinglish-ear-pro", "Hinglish Pro ear", {
    state: "failed",
    reason: "no pinned conversion is known for this model",
  });
  it("is never FAILED, a blocker or a required item, and its NEXT is the Install Manager", () => {
    const cats = require_(path.join(root, "scripts/setup-categories.cjs"));
    const readiness = require_(path.join(root, "scripts/setup-readiness.cjs"));
    expect(cats.blocksBuild(entry)).toBe(false);
    expect(notices.itemState(entry)).toBe("NOTICE");
    const verdict = readiness.assessNotices([entry]);
    expect(verdict.ready).toBe(true);
    expect(verdict.blockers).toEqual([]);
    expect(notices.reasonOfNotice(entry).next).toContain("FRIDAY > Install Manager / Models");
  });

  it("the Doctor ledger table neither shows nor counts a later row", () => {
    const ledger = {
      rows: [
        {
          id: "voice:hinglish-ear-pro",
          name: "Hinglish Pro ear",
          state: "STILL BROKEN",
          blocker: false,
          why: "w",
          next: "n",
        },
        {
          id: "ollama-running",
          name: "Ollama service",
          state: "STILL BROKEN",
          blocker: false,
          why: "w",
          next: "n",
        },
      ],
    };
    const table = engine.closingTable(ledger, { width: 81, optionalAsNotice: true });
    expect(table).not.toContain("Hinglish Pro ear");
    expect(table.split("\n").at(-1)).toBe("FIXED 0  STILL BROKEN 0  NOTICE 1  NEEDS YOU 0");
  });
});

describe("the step row and the closing table agree with the later list (owner log 2026-12-13)", () => {
  const row = (id: string, name: string, extra: object = {}) => ({
    id,
    name,
    state: "NEEDS YOU",
    blocker: false,
    why: "w",
    next: "n",
    ...extra,
  });
  const LINE = `LATER 1  (installs from ${WHERE}, listed below)`;

  it("a wanted model that is missing is a NOTICE step row that does not fail the run; a restart stays KEPT", () => {
    const wanted = doctorMod.sliceOutcome([row("hindi-ear", "Voice model: Hindi ear")], {
      strict: false,
    });
    expect(wanted).toMatchObject({ state: "NOTICE", ok: true, notice: false });
    const restart = doctorMod.sliceOutcome([row("restart-pending", "Windows restart pending")], {
      strict: false,
    });
    expect(restart).toMatchObject({ state: "SKIPPED", ok: true, notice: false });
  });

  it("the closing table names the later count before the unchanged counts line, which stays last", () => {
    const text: string = engine.closingTable(
      { rows: [row("hindi-ear", "Voice model: Hindi ear")] },
      { width: 100, optionalAsNotice: true },
    );
    const out = text.split("\n");
    expect(out).toEqual([LINE, "FIXED 0  STILL BROKEN 0  NOTICE 0  NEEDS YOU 0"]);
    expect(text).not.toContain("Hindi ear");
  });

  it("with a visible row too, LATER comes right before the counts and the table keeps its rows", () => {
    const text: string = engine.closingTable(
      {
        rows: [
          row("hindi-ear", "Voice model: Hindi ear"),
          row("electron-binary", "Electron binary", { state: "STILL BROKEN", blocker: true }),
        ],
      },
      { width: 100, optionalAsNotice: true },
    );
    const out = text.split("\n");
    expect(out.at(-2)).toBe(LINE);
    expect(out.at(-1)).toBe("FIXED 0  STILL BROKEN 1  NOTICE 0  NEEDS YOU 0");
    expect(text).toMatch(/^STILL BROKEN\s+Electron binary/m);
  });

  it("an owner-only item (a restart) is no LATER line, and nothing changes without optionalAsNotice", () => {
    const rows = [row("restart-pending", "Windows restart pending")];
    expect(engine.closingTable({ rows }, { width: 100, optionalAsNotice: true })).toBe(
      "FIXED 0  STILL BROKEN 0  NOTICE 0  NEEDS YOU 0",
    );
    expect(engine.closingTable({ rows: [] }, { width: 100, optionalAsNotice: true })).toBe(
      "FIXED 0  STILL BROKEN 0  NOTICE 0  NEEDS YOU 0",
    );
  });

  it("the LATER line wraps inside a narrow console", () => {
    const text: string = engine.closingTable(
      { rows: [row("hindi-ear", "Voice model: Hindi ear")] },
      { width: 40, optionalAsNotice: true },
    );
    // The counts line is the engine's own fixed line; every line before it fits.
    for (const line of text.split("\n").slice(0, -1)) expect(line.length).toBeLessThan(40);
    expect(text.replace(/\s+/g, " ")).toContain(LINE.replace(/\s+/g, " "));
  });
});
