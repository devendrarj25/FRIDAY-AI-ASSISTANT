/**
 * One state word per item in setup's closing output: an optional item that is not a blocker is NOTICE (never FAILED) in the
 * stage table, the reasons table, the count and the closing line, with a NEXT command that can really finish it; one row per
 * item (a model named by its job id and by its row name is one row); and what a step announces as open is what the table
 * lists, with the same word the final check printed. Synthetic notice lists only: no network, no clock, no Windows.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const notices = require("../../scripts/setup-notices.cjs");

type Entry = Record<string, unknown>;
const model = (list: Entry[], extra: Entry = {}) =>
  notices.resultModel({ notices: list, now: 0, ...extra });
const ort: Entry = {
  id: "package:onnxruntime-gpu",
  kind: "package",
  label: "ONNX Runtime GPU build",
  reason: "no matching wheel for this Python",
  installManagerId: "onnxruntime",
};

describe("G47: an optional item that is not a blocker is NOTICE everywhere", () => {
  it("the ONNX Runtime GPU build is a NOTICE, not FAILED, with the command that retries it", () => {
    expect(notices.itemState(ort)).toBe("NOTICE");
    const m = model([ort]);
    expect(m.totals.failed).toBe(0);
    expect(m.totals.notices).toBe(1);
    const reason = m.reasons.find((r: { item: string }) => r.item === "ONNX Runtime GPU build");
    expect(reason.state).toBe("NOTICE");
    expect(reason.next).toBe("node scripts/setup-python.cjs --phase gpu-libs");
    expect(reason.at).toBe(5);
  });

  it("--count notice and --count failed give the two numbers of the SETUP PASS line", () => {
    const logs: string[] = [];
    const seen = (flag: string) => {
      logs.length = 0;
      notices.runCli(["--result", "setup", "--count", flag, "--root", "/nonexistent-friday-root"], {
        log: (l: string) => logs.push(l),
        env: {},
      });
      return logs;
    };
    expect(seen("notice")).toEqual(["0"]);
    expect(seen("failed")).toEqual(["0"]);
  });

  it("is announced as open (the step line counts it) and listed by the table", () => {
    expect(notices.isRealFailure(ort)).toBe(true);
    expect(model([ort]).reasons.map((r: { item: string }) => r.item)).toContain(
      "ONNX Runtime GPU build",
    );
  });
});

describe("G48: one row per item", () => {
  it("a model named by its job id in the tally and by its row name in a notice is one SKIPPED row", () => {
    const m = model(
      [
        {
          id: "model:stt-medium",
          kind: "model",
          label: "Speech model: medium (accurate)",
          reason: "skipped: the plan chose another size",
          intentional: true,
        },
      ],
      {
        tallies: {
          "voice-models": {
            counts: { installed: 0, kept: 0, skipped: 2 },
            skipped: [
              { item: "stt-medium", reason: "not needed on this PC" },
              { item: "stt-large-v3", reason: "not needed on this PC" },
            ],
          },
        },
      },
    );
    const items = m.reasons.map((r: { item: string }) => r.item);
    expect(items.filter((i: string) => /medium/i.test(i))).toEqual([
      "Speech model: medium (accurate)",
    ]);
    expect(items.filter((i: string) => /large-v3/i.test(i))).toEqual([
      "Speech model: large-v3 (most accurate)",
    ]);
    expect(items).not.toContain("stt-medium");
    expect(items).not.toContain("stt-large-v3");
  });
});

describe("G49: what a step announces as open is what the table lists, with the final check's word", () => {
  const finalCheck: Entry = {
    id: "voice:hinglish-ear-pro",
    kind: "voice",
    label: "Voice model: Hinglish Pro ear",
    reason: "skipped on this PC: no pinned conversion; wanted the ear",
    state: "notice",
  };

  it("a row the final check printed as NOTICE stays open and NOTICE, whatever its reason says", () => {
    expect(notices.isRealFailure(finalCheck)).toBe(true);
    expect(notices.itemState(finalCheck)).toBe("NOTICE");
    const row = model([finalCheck]).reasons.find(
      (r: { item: string }) => r.item === "Voice model: Hinglish Pro ear",
    );
    expect(row.state).toBe("NOTICE");
  });

  it("every item the step line counts as open appears in the reasons table", () => {
    const list: Entry[] = [
      finalCheck,
      {
        id: "voice:wake-embed",
        kind: "voice",
        label: "Voice model: wake-word embedding",
        reason: "download failed: HTTP 503",
      },
      {
        id: "voice:lekhani-hi",
        kind: "voice",
        label: "Lekhani",
        reason: "optional",
        optional: true,
      },
    ];
    const open = notices.dedupeNotices(list).filter(notices.isRealFailure);
    const listed = model(list).reasons.map((r: { item: string }) => r.item);
    expect(open).toHaveLength(2);
    for (const entry of open) expect(listed).toContain(entry.label);
  });
});

describe("G42: the training kit belongs to step 10", () => {
  it("is its own step (the tuning kits), after the packs for the EXE, and an item of the kit is attributed to step 10", () => {
    const stage = (notices.STAGES as { n: number; name: string; stamps: string[] }[])[9];
    expect(stage?.name).toBe("Tuning kits");
    expect(stage?.stamps).toEqual(["training-envs"]);
    expect(notices.stageOf({ id: "tool:training-friday-train-brain", kind: "tool" })).toBe(10);
    const m = model([], {
      tallies: {
        "training-envs": { counts: { installed: 2, kept: 0, skipped: 1 } },
        "exe-packs": { counts: { installed: 3, kept: 1, skipped: 0 } },
      },
    });
    const row = m.stages[9];
    expect([row.done, row.kept, row.skipped]).toEqual([2, 0, 1]);
    const packs = m.stages[8];
    expect([packs.done, packs.kept, packs.skipped]).toEqual([3, 1, 0]);
    expect(m.stages[7].done).toBe(0);
  });
});
