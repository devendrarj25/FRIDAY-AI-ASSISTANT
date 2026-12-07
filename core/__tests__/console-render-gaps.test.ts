/**
 * Console rendering gaps: the live line cuts its label at a word with an ellipsis and keeps the sizes whole, a row a command
 * leaves open is closed by its own newline (no frozen spinner frame later), the closing table never cuts a command to copy,
 * the board's ALL line does not call a failed file ready, and every board row shares one layout at 66 to 69 columns.
 * Fake streams and fake clocks only.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ui: any = require_("../../scripts/live-console.cjs");
const table: any = require_("../../scripts/console-table.cjs");
const notices: any = require_("../../scripts/setup-notices.cjs");
const board: any = require_("../../scripts/download-board.cjs");
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const MB = 1000 ** 2;

function drawn(columns: number, label: string, detail: string, progress: number | null) {
  const out: string[] = [];
  const stream = { isTTY: true, columns, write: (t: string) => void out.push(t) };
  const live = new ui.LiveLine({ stream, frames: ["x"], now: () => 0, boardActive: () => false });
  live.start(label);
  live.setDetail(detail);
  live.setProgress(progress);
  live.draw();
  const text = plain(out[out.length - 1]!.replace("\r\x1b[K", ""));
  live.stop();
  return text;
}

describe("the live line when it is too wide", () => {
  const cases: [string, string, number | null][] = [
    ["pip install requirements (kernel venv)", "37.0 MB / 95.0 MB · 4.1 MB/s", 0.39],
    [
      "Downloading qwen2.5-coder-7b-instruct-q4_k_m.gguf from huggingface",
      "1.20 GB / 4.70 GB · 16.4 MB/s",
      0.25,
    ],
    ["Installing Python 3.13 with winget (needs approval...)", "8.1 MB/s", null],
  ];

  it.each([60, 80, 100])("at %i columns the detail stays whole and the line fits", (columns) => {
    for (const [label, detail, progress] of cases) {
      const text = drawn(columns, label, detail, progress);
      expect(table.displayWidth(text), `${columns}: ${text}`).toBeLessThanOrEqual(columns - 1);
      expect(text, text).toContain(detail);
      if (progress !== null) expect(text).toContain(`${Math.round(progress * 100)}%`);
    }
  });

  it("cuts the label at a word with an ellipsis, never inside a size or a speed", () => {
    const text = drawn(60, cases[2]![0], cases[2]![1], null);
    expect(text).toContain("…");
    expect(text).not.toMatch(/ \d*\s*·\s+·/);
    expect(text.split(" · ")[0]).toMatch(/\(needs…$|winget…$|with…$/);
  });
});

describe("a row the command closed", () => {
  it("leaves no frozen spinner frame above the next lines", async () => {
    const out: string[] = [];
    const stream = { isTTY: true, columns: 100, write: (t: string) => void out.push(t) };
    const script =
      "process.stdout.write('\\r  50%');setTimeout(()=>{process.stdout.write('\\r 100%');setTimeout(()=>{process.stdout.write('\\nSuccessfully installed numpy\\n');setTimeout(()=>process.exit(0),1700)},50)},50)";
    await ui.runLive({
      label: "pip install numpy",
      cmd: process.execPath,
      args: ["-e", script],
      stream,
      env: { ...process.env },
      idleMs: null,
    });
    const text = plain(out.join(""));
    // The child's own last frame stays and its newline closes the row; no spinner frame is ever ended by a newline.
    expect(text).toContain(" 100%\n");
    expect(text).not.toMatch(/pip install numpy · \d+s\n(?!.*DONE)/);
    expect(text).toContain("Successfully installed numpy\n");
    expect(text).toContain("DONE");
  }, 20_000);
});

describe("the closing table keeps every command whole", () => {
  const commands = [
    "node scripts/stage-toolchain.cjs",
    "node scripts/prefetch-models.cjs",
    "node scripts/check-environment.cjs --json",
    "node scripts/setup-python.cjs --phase voice-models",
  ];
  const rows = commands.map((next, i) => ({
    state: "FAILED",
    item: `item ${i}`,
    why: "exit 9",
    next,
  }));
  const columns = [
    { key: "state", title: "STATE", cut: "never" },
    { key: "item", title: "ITEM", wrap: true },
    { key: "why", title: "WHY", wrap: true },
    { key: "next", title: "NEXT", wrap: true, hold: true },
  ];

  it.each([60, 66, 69, 80, 100, 120])("at %i columns no word of a command is cut", (width) => {
    const lines: string[] = table
      .renderTable(rows, columns, { width: Math.min(width, 81) })
      .split("\n");
    const words = new Set(commands.flatMap((c) => c.split(" ")));
    for (const command of commands) {
      for (const word of command.split(" ")) {
        expect(
          lines.some((line) => line.split(/\s+/).includes(word)),
          `${width}: ${word}`,
        ).toBe(true);
      }
    }
    for (const line of lines) {
      for (const piece of line.split(/\s+/)) {
        if (/scripts\/|\.cjs$/.test(piece))
          expect(words.has(piece), `${width}: ${piece}`).toBe(true);
      }
    }
  });

  it("puts the command on its own line under the row when the table is too narrow, and keeps the header at width 80", () => {
    const narrow: string[] = table.renderTable(rows, columns, { width: 61 }).split("\n");
    expect(narrow.some((line) => /^\s+NEXT node scripts\/stage-toolchain\.cjs$/.test(line))).toBe(
      true,
    );
    const wide: string[] = table.renderTable(rows, columns, { width: 100 }).split("\n");
    expect(wide[0]).toMatch(/^STATE\s+ITEM\s+WHY\s+NEXT$/);
  });

  it("breaks an over-long path at a separator, not inside a name", () => {
    const lines: string[] = table.wrap("config/training-envs/friday-train-lite.lock.txt", 20);
    expect(lines.join("")).toBe("config/training-envs/friday-train-lite.lock.txt");
    for (const line of lines.slice(0, -1)) expect(line).toMatch(/[/\\.-]$/);
  });

  it("the setup result table keeps the NEXT commands of its reasons whole", () => {
    for (const width of [60, 80]) {
      const text = notices
        .resultTable({
          width: width - 1,
          notices: [
            {
              id: "pack:doctor-packs-that-ship-inside-the-exe",
              kind: "pack",
              label: "packs that ship inside the EXE",
              reason: "exit 9",
              repair: "node scripts/stage-toolchain.cjs",
              stage: 9,
            },
          ],
        })
        .join("\n");
      expect(text, `${width}`).toContain("scripts/stage-toolchain.cjs");
      expect(text, `${width}`).not.toMatch(/stage-toolchain\.\s*\n\s*cjs/);
    }
  });
});

describe("the ALL line of the download board", () => {
  const total = {
    done: 3,
    failed: 1,
    count: 4,
    bytesDone: 5100 * MB,
    bytesTotal: 5100 * MB,
    speed: 0,
    elapsed: 60,
  };

  it("names the failed file and never reads 100%", () => {
    const text = board.renderOverall(total, 100);
    expect(text).toContain("3/4 ready, 1 failed");
    expect(text).not.toContain("100%");
    expect(text).toContain(" 99%");
  });

  it("is unchanged when nothing failed", () => {
    const text = board.renderOverall({ ...total, done: 4, failed: 0 }, 100);
    expect(text).toContain("100%");
    expect(text).toContain("4/4 ready");
    expect(text).not.toContain("failed");
  });
});

describe("one layout for every row at 60 to 70 columns", () => {
  const running = {
    id: "stt-medium-int8",
    state: "running",
    percent: 40,
    bytesDone: 38 * MB,
    bytesTotal: 95 * MB,
    speed: 4.1,
    eta: 14,
  };
  const done = {
    id: "a",
    state: "done",
    bytesTotal: 4700 * MB,
    seconds: 3660,
    speed: 1.2,
    sha: true,
  };

  it.each([60, 66, 67, 68, 69, 70])("at %i columns the bars and the id column line up", (width) => {
    const rows = [running, done].map((row) => board.renderRow(row, 16, width));
    const overall = board.renderOverall(
      {
        done: 1,
        failed: 0,
        count: 2,
        bytesDone: 95 * MB,
        bytesTotal: 190 * MB,
        speed: 4,
        elapsed: 30,
      },
      width,
    );
    const starts = [...rows, overall].map((line) => line.indexOf("["));
    expect(new Set(starts).size, rows.join("\n")).toBe(1);
    const sizes = [...rows, overall].map((line) => /\[([^\]]*)\]/.exec(line)![1]!.length);
    expect(new Set(sizes).size).toBe(1);
  });
});
