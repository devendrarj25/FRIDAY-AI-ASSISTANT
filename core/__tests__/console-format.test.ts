/**
 * The one console helper of setup, Doctor and the build (scripts/console-table.cjs): one width (60..80 columns), one byte
 * format (decimal, one decimal), one duration format, one state vocabulary, one `[FRIDAY]` prefix, number cells that are
 * never cut and a number never split from its unit. Pure functions only: no console, no clock, no network.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const t = require_("../../scripts/console-table.cjs") as {
  PREFIX: string;
  consoleWidth: (env?: Record<string, string>, stream?: { columns?: number } | null) => number;
  lineWidth: (env?: Record<string, string>, stream?: { columns?: number } | null) => number;
  say: (text: string, o?: { width?: number; prefix?: string }) => string;
  renderList: (
    items: Array<{ name: string; reason: string }>,
    o?: { width?: number; indent?: number },
  ) => string;
  formatBytes: (n: unknown) => string;
  formatDuration: (ms: unknown) => string;
  STATES: readonly string[];
  READY_MARKS: readonly string[];
  statusWord: (s: unknown) => string;
  normalizeState: (s: unknown) => string | null;
  countText: (n: number, noun?: string) => string;
  displayWidth: (text: string) => number;
  fitMiddle: (text: string, width: number) => string;
  wrap: (text: string, width: number) => string[];
  renderTable: (
    rows: Array<Record<string, unknown>>,
    columns: Array<Record<string, unknown>>,
    o?: { width?: number; unicode?: boolean },
  ) => string;
};

describe("console width", () => {
  it("clamps the console columns to 61..81 and defaults to 80", () => {
    for (const [cols, want] of [
      [40, 61],
      [61, 61],
      [80, 80],
      [100, 81],
      [200, 81],
    ] as const) {
      expect(t.consoleWidth({}, { columns: cols }), `columns ${cols}`).toBe(want);
    }
    expect(t.consoleWidth({}, {})).toBe(80);
    expect(t.consoleWidth({}, null)).toBe(80);
  });

  it("FRIDAY_COLUMNS wins over the stream, and a bad value falls back", () => {
    expect(t.consoleWidth({ FRIDAY_COLUMNS: "70" }, { columns: 200 })).toBe(70);
    expect(t.consoleWidth({ FRIDAY_COLUMNS: "300" }, { columns: 50 })).toBe(81);
    expect(t.consoleWidth({ FRIDAY_COLUMNS: "abc" }, { columns: 90 })).toBe(81);
    expect(t.consoleWidth({ FRIDAY_COLUMNS: "" }, { columns: 75 })).toBe(75);
  });

  it("the line width is one less and always 60..80", () => {
    for (const cols of [1, 20, 40, 60, 61, 80, 81, 100, 200, 5000]) {
      const width = t.lineWidth({}, { columns: cols });
      expect(width).toBeGreaterThanOrEqual(60);
      expect(width).toBeLessThanOrEqual(80);
      expect(width).toBe(t.consoleWidth({}, { columns: cols }) - 1);
    }
    expect(t.lineWidth({ FRIDAY_COLUMNS: "200" }, {})).toBe(80);
  });
});

describe("bytes", () => {
  it("prints decimal units with one decimal", () => {
    const table: Array<[unknown, string]> = [
      [0, "0 B"],
      [512, "512 B"],
      [999, "999 B"],
      [1000, "1.0 KB"],
      [1500, "1.5 KB"],
      [820_000_000, "820.0 MB"],
      [1_400_000_000, "1.4 GB"],
      [2_500_000_000_000, "2.5 TB"],
    ];
    for (const [input, want] of table) expect(t.formatBytes(input), String(input)).toBe(want);
  });

  it("rounds up into the next unit instead of printing 1000.0", () => {
    expect(t.formatBytes(999_950_000)).toBe("1.0 GB");
    expect(t.formatBytes(999_949_999)).toBe("999.9 MB");
    expect(t.formatBytes(999_950)).toBe("1.0 MB");
  });

  it("an unknown size is a dash, never NaN", () => {
    for (const bad of [null, undefined, "", Number.NaN, "abc", -5, Infinity]) {
      expect(t.formatBytes(bad), String(bad)).toBe("-");
    }
    expect(t.formatBytes("1500")).toBe("1.5 KB");
  });
});

describe("durations", () => {
  it("prints ms, seconds with one decimal, m/s and h/m", () => {
    const table: Array<[number, string]> = [
      [0, "0 ms"],
      [850, "850 ms"],
      [4100, "4.1 s"],
      [59_000, "59.0 s"],
      [60_000, "1m00s"],
      [412_000, "6m52s"],
      [3_780_000, "1h03m"],
    ];
    for (const [ms, want] of table) expect(t.formatDuration(ms), String(ms)).toBe(want);
    expect(t.formatDuration(59_990)).toBe("1m00s");
    expect(t.formatDuration(-1)).toBe("-");
    expect(t.formatDuration(Number.NaN)).toBe("-");
  });
});

describe("one state vocabulary", () => {
  it("lists the eight states (none says skipped: what a PC does not get is not printed) and the three ready marks", () => {
    expect([...t.STATES]).toEqual([
      "DONE",
      "KEPT",
      "UPDATED",
      "FAILED",
      "NEEDS YOU",
      "FIXED",
      "STILL BROKEN",
      "NOTICE",
    ]);
    expect([...t.READY_MARKS]).toEqual(["PASS", "NOTICE", "SKIP"]);
    expect(Object.isFrozen(t.STATES)).toBe(true);
  });

  it("maps every older word to a state", () => {
    const table: Array<[string, string]> = [
      ["ok", "DONE"],
      ["installed", "DONE"],
      ["done", "DONE"],
      ["ready", "DONE"],
      ["PASS", "DONE"],
      ["kept", "KEPT"],
      ["reused", "KEPT"],
      ["verified", "KEPT"],
      ["already", "KEPT"],
      ["updated", "UPDATED"],
      ["skip", "KEPT"],
      ["SKIP", "KEPT"],
      ["skipped", "KEPT"],
      ["left out", "KEPT"],
      ["not needed", "KEPT"],
      ["INFO", "KEPT"],
      ["fail", "FAILED"],
      ["FAIL", "FAILED"],
      ["FAILED", "FAILED"],
      ["MISSING", "FAILED"],
      ["failed", "FAILED"],
      ["WARN", "NOTICE"],
      ["NOTICE", "NOTICE"],
      ["owner", "NEEDS YOU"],
      ["needs you", "NEEDS YOU"],
      ["fixed", "FIXED"],
      ["still broken", "STILL BROKEN"],
      ["  Still_Broken ", "STILL BROKEN"],
    ];
    for (const [legacy, want] of table) expect(t.normalizeState(legacy), legacy).toBe(want);
    // no older word maps to a state called skipped
    expect(t.STATES.some((state) => /skip/i.test(state))).toBe(false);
  });

  it("statusWord always returns one of the states, NOTICE when unknown", () => {
    for (const state of t.STATES) expect(t.statusWord(state)).toBe(state);
    expect(t.statusWord("mystery")).toBe("NOTICE");
    expect(t.statusWord(undefined)).toBe("NOTICE");
    expect(t.normalizeState("mystery")).toBeNull();
  });

  it("counts with a real plural, not item(s)", () => {
    expect(t.countText(1)).toBe("1 item");
    expect(t.countText(0)).toBe("0 items");
    expect(t.countText(7)).toBe("7 items");
    expect(t.countText(2, "notice")).toBe("2 notices");
    expect(t.countText(3, "entry")).toBe("3 entries");
    expect(t.countText(2, "match")).toBe("2 matches");
  });
});

describe("renderTable additions", () => {
  const sizes = [
    { name: "stt-medium-int8", size: "820.0 MB", note: "ok" },
    { name: "qwen3.5:9b", size: "1.4 GB", note: "ok" },
  ];
  const columns = [
    { key: "name", title: "Item", cut: "middle" },
    { key: "size", title: "Size" },
    { key: "note", title: "Note", wrap: true, flex: 1 },
  ];

  it("never cuts the digits of a number column and right-aligns it", () => {
    const text = t.renderTable(sizes, columns, { width: 40 });
    for (const line of text.split("\n")) expect(t.displayWidth(line)).toBeLessThanOrEqual(39);
    expect(text).toContain("820.0 MB");
    expect(text).toContain("1.4 GB");
    const lines = text.split("\n");
    // The two sizes end in the same column: right-aligned.
    const end = (needle: string) =>
      lines.find((l) => l.includes(needle))!.indexOf(needle) + needle.length;
    expect(end("820.0 MB")).toBe(end("1.4 GB"));
  });

  it("cuts an id in the middle so both ends stay readable", () => {
    expect(t.fitMiddle("hinglish-ear-large-v3", 12)).toBe("hingli…ge-v3");
    expect(t.fitMiddle("short", 12)).toBe("short");
    const text = t.renderTable(
      [{ name: "hinglish-ear-large-v3-int8", size: "1", note: "" }],
      columns,
      { width: 30 },
    );
    expect(text).toContain("…");
    expect(text).toMatch(/hing.*int8/);
  });

  it("a cut:never cell keeps its text while others shrink", () => {
    const text = t.renderTable(
      [{ id: "pack-1.2.5.8-win-x64", why: "a long explanation of the reason this row is here" }],
      [
        { key: "id", title: "Id", cut: "never" },
        { key: "why", title: "Why" },
      ],
      { width: 40 },
    );
    expect(text).toContain("pack-1.2.5.8-win-x64");
    for (const line of text.split("\n")) expect(t.displayWidth(line)).toBeLessThanOrEqual(39);
  });

  it("flex gives a wrapping column the room that is left", () => {
    const rows = [{ a: "x", b: "one two three four five six seven eight nine ten eleven twelve" }];
    const narrow = t.renderTable(
      rows,
      [
        { key: "a", title: "A" },
        { key: "b", title: "B", wrap: true, max: 10, flex: 1 },
      ],
      { width: 70 },
    );
    const fixed = t.renderTable(
      rows,
      [
        { key: "a", title: "A" },
        { key: "b", title: "B", wrap: true, max: 10 },
      ],
      { width: 70 },
    );
    expect(narrow.split("\n").length).toBeLessThan(fixed.split("\n").length);
  });

  it("does not split a number from its unit when a cell wraps", () => {
    const rows = [
      { k: "boot", v: "packaged app booted, kernel answered /health in 4.1 s and it was fine" },
    ];
    for (const width of [34, 38, 41, 45, 52]) {
      const text = t.renderTable(
        rows,
        [
          { key: "k", title: "Step" },
          { key: "v", title: "Result", wrap: true },
        ],
        { width },
      );
      expect(text, `width ${width}`).toContain("4.1 s");
      expect(text, `width ${width}`).not.toMatch(/4\.1\n|\n\s*s and/);
    }
    for (const width of [10, 14, 17, 20]) {
      const lines = t.wrap("took 4.1 s and 16.4 MB/s to load", width);
      expect(lines.join("\n"), `width ${width}`).toMatch(/4\.1 s/);
      expect(lines.join("\n"), `width ${width}`).toMatch(/16\.4 MB\/s/);
    }
  });

  it("prints a section row as a heading line over the rows after it", () => {
    const text = t.renderTable(
      [
        { section: "SKIPPED (left out on purpose)" },
        { name: "ripgrep", size: "1.0 KB", note: "kept" },
      ],
      columns,
      { width: 60 },
    );
    const lines = text.split("\n");
    expect(lines[2]).toBe("SKIPPED (left out on purpose)");
    expect(lines[3]).toMatch(/^ripgrep/);
  });

  it("stays within width - 1 from 30 to 100 columns", () => {
    for (let width = 30; width <= 100; width += 7) {
      const text = t.renderTable(sizes, columns, { width });
      for (const line of text.split("\n")) {
        expect(t.displayWidth(line), `width ${width}`).toBeLessThanOrEqual(width - 1);
      }
    }
  });
});

describe("sentences and lists", () => {
  it("say wraps to the line width with the prefix once and a hanging indent", () => {
    const text = t.say(
      "setup and doctor ran in parts 1 and 2 of this build; nothing repeats and the build goes on with the next step",
      { width: 40 },
    );
    const lines = text.split("\n");
    expect(lines.length).toBeGreaterThan(1);
    expect(text.split(t.PREFIX).length - 1).toBe(1);
    expect(lines[0]!.startsWith(`${t.PREFIX} `)).toBe(true);
    for (const line of lines.slice(1))
      expect(line.startsWith(" ".repeat(t.PREFIX.length + 1))).toBe(true);
    for (const line of lines) expect(t.displayWidth(line)).toBeLessThanOrEqual(40);
  });

  it("say uses the line width by default and the prefix can be turned off", () => {
    const long = "word ".repeat(60).trim();
    for (const line of t.say(long).split("\n"))
      expect(t.displayWidth(line)).toBeLessThanOrEqual(80);
    expect(t.PREFIX).toBe("[FRIDAY]");
    expect(t.say("hello", { prefix: "" })).toBe("hello");
    expect(t.say("hello")).toBe("[FRIDAY] hello");
  });

  it("renderList hangs a long reason under its name", () => {
    const text = t.renderList(
      [
        { name: "ripgrep", reason: "already current" },
        {
          name: "Piper hi_IN-pratham-medium voice",
          reason: "optional, off by default; Install Manager adds it",
        },
      ],
      { width: 40 },
    );
    const lines = text.split("\n");
    expect(lines[0]).toBe("  ripgrep  already current");
    expect(lines[1]!.startsWith("  Piper hi_IN-pratham-medium")).toBe(true);
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines.slice(2)) expect(line.startsWith("    ")).toBe(true);
    for (const line of lines) expect(t.displayWidth(line)).toBeLessThanOrEqual(40);
  });

  it("renderList indent is configurable and an empty list prints nothing", () => {
    expect(t.renderList([{ name: "a", reason: "b" }], { indent: 4 })).toBe("    a  b");
    expect(t.renderList([])).toBe("");
  });
});

describe("the download board and the live console use the helper", () => {
  const board = require_("../../scripts/download-board.cjs") as {
    DownloadBoard: new (o: Record<string, unknown>) => {
      start: (planned: Array<{ id: string; approxBytes: number }>) => void;
      finish: (id: string, o: Record<string, unknown>) => void;
      stop: () => void;
    };
    renderOverall: (total: Record<string, number>, width?: number) => string;
  };
  const live = require_("../../scripts/live-console.cjs") as {
    formatBytes: (n: unknown) => string;
    summaryLine: (o: Record<string, unknown>) => string;
  };
  const total = {
    done: 5,
    count: 19,
    bytesDone: 2e9,
    bytesTotal: 7.27e9,
    speed: 4.1,
    elapsed: 330,
  };

  it("the ALL line fits 60..80 columns at every console width", () => {
    for (const columns of [40, 61, 75, 80, 100, 200]) {
      const width = t.lineWidth({}, { columns }) + 1;
      expect(
        t.displayWidth(board.renderOverall(total, width)),
        `columns ${columns}`,
      ).toBeLessThanOrEqual(width - 1);
    }
  });

  it("a log board prints the plan as one [FRIDAY] sentence and its rows with no tag", () => {
    const lines: string[] = [];
    const ui = new board.DownloadBoard({
      tty: false,
      log: (line: string) => lines.push(line),
      env: {},
    });
    ui.start([
      { id: "stt-medium-int8", approxBytes: 820_000_000 },
      { id: "qwen3.5:9b", approxBytes: 1_400_000_000 },
    ]);
    ui.finish("stt-medium-int8", { ok: true, bytes: 820_000_000, seconds: 40, sha: true });
    expect(lines[0]).toBe(
      `${t.PREFIX} download plan (2): stt-medium-int8 820.0 MB, qwen3.5:9b 1.4 GB`,
    );
    for (const line of lines.slice(1)) {
      expect(line.startsWith("[")).toBe(false);
      expect(t.displayWidth(line)).toBeLessThanOrEqual(79);
    }
    ui.stop();
  });

  it("the live console prints sizes with the shared formatter and the shared state words", () => {
    expect(live.formatBytes).toBe(t.formatBytes);
    const plain = (text: string) => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    expect(
      plain(
        live.summaryLine({
          label: "pip",
          ok: true,
          ms: 44_000,
          bytes: 311_000_000,
          speed: 7_100_000,
        }),
      ),
    ).toBe("√ pip  DONE in 44s · 311.0 MB · 7.1 MB/s");
    expect(
      plain(live.summaryLine({ label: "pip", ok: true, ms: 2000, bytes: 0, state: "kept" })),
    ).toBe("√ pip  KEPT in 2s");
    expect(
      plain(live.summaryLine({ label: "pip", ok: true, ms: 9000, bytes: 0, state: "updated" })),
    ).toBe("√ pip  UPDATED in 9s");
  });
});
