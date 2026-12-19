/**
 * Progress under the live host is one in-place row, never one line per percent. A child that runs under scripts/live-console.cjs
 * has a pipe for stdout, so it writes FRIDAYPROG records (one per line) and the host, which owns the console, draws; a child
 * on a log prints a line per 25%; one meter (RowMeter) serves every printer.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const board = require_("../../scripts/download-board.cjs") as {
  encodeProgress: (o: Record<string, unknown>) => string;
  encodeDone: (id: string, fields?: Record<string, unknown>) => string;
  encodePlan: (rows: Record<string, unknown>[]) => string;
  decodeProgress: (line: string) => {
    type: string;
    id?: string;
    event?: Record<string, unknown>;
    fields?: Record<string, unknown>;
    rows?: Record<string, unknown>[];
  } | null;
  mayBeRecord: (text: string) => boolean;
  progressMode: (o: { stream?: { isTTY?: boolean }; env?: Record<string, string> }) => string;
  createProgressEmitter: (o: Record<string, unknown>) => {
    plan: (rows: Record<string, unknown>[]) => void;
    progress: (id: string, event: Record<string, unknown>) => boolean;
    done: (id: string, fields?: Record<string, unknown>) => void;
  };
  RowMeter: new () => {
    push: (
      e: Record<string, unknown>,
      at: number,
    ) => { speed: number; eta: number; percent: number };
  };
  LogThrottle: new (o?: Record<string, unknown>) => {
    should: (percent: number | null, bytes: number, at: number) => boolean;
  };
  DownloadBoard: new (o: Record<string, unknown>) => {
    start: (rows: Record<string, unknown>[], o?: Record<string, unknown>) => void;
    settleWaiting: () => void;
    ensure: (id: string, approx?: number) => void;
    update: (id: string, e: Record<string, unknown>) => void;
    finish: (id: string, o: Record<string, unknown>) => void;
    stop: () => void;
    frame: () => string[];
    allSettled: () => boolean;
  };
  renderRow: (row: Record<string, unknown>, idWidth?: number, width?: number) => string;
};
const ui = require_("../../scripts/live-console.cjs") as {
  runLive: (o: Record<string, unknown>) => Promise<{ status: number; ms: number }>;
};
const prefetch = require_("../../scripts/prefetch-models.cjs") as {
  openProgressBoard: (o: Record<string, unknown>) => {
    start: (rows: Record<string, unknown>[]) => void;
    finish: (id: string, fields: Record<string, unknown>) => void;
    stop: () => void;
  };
};
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const MB = 1000 ** 2;

describe("the FRIDAYPROG records", () => {
  it("round-trips a progress record and a closing record", () => {
    const line = board.encodeProgress({
      id: "ExifTool",
      done: 7900,
      total: 11.3 * MB,
      speedBps: 2600,
      phase: "downloading",
      source: "sourceforge",
    });
    expect(
      line.startsWith("FRIDAYPROG\tExifTool\t7900\t11300000\t2600\tdownloading\tsourceforge"),
    ).toBe(true);
    expect(line).not.toMatch(/[\r\n]/);
    const got = board.decodeProgress(line);
    expect(got).toMatchObject({
      type: "progress",
      id: "ExifTool",
      event: { bytesDone: 7900, bytesTotal: 11.3 * MB, source: "sourceforge" },
    });
    expect(got?.event?.["speedMbps"]).toBeCloseTo(0.0026, 6);
    const done = board.decodeProgress(
      board.encodeDone("ExifTool", { bytes: 11.3 * MB, seconds: 160, sha: true, items: "13.10" }),
    );
    expect(done).toMatchObject({
      type: "done",
      id: "ExifTool",
      fields: { ok: true, bytes: 11.3 * MB, seconds: 160, sha: true, items: "13.10" },
    });
  });

  it("keeps tabs and line breaks of a name out of the record, and reads a percent with no sizes", () => {
    const line = board.encodeProgress({ id: "a\tb\nc", percent: 41, phase: "Downloading" });
    expect(line.split("\t")).toHaveLength(8);
    expect(board.decodeProgress(line)).toMatchObject({
      id: "a b c",
      event: { progress: 41, bytesTotal: 0, unknownTotal: false },
    });
  });

  it("ignores anything else, and a damaged record is never drawn", () => {
    for (const text of [
      "",
      "plain text",
      "FRIDAYPROG",
      "FRIDAYPROG\t\t1\t2\t3",
      "FRIDAYPROG\tid\tx\t2\t3\tdownloading",
      "FRIDAYPROG\tid\t-5\t2\t3\tdownloading",
      "FRIDAYDONE\tid\t{not json",
      "FRIDAYDONE\tid\t[1,2]",
      "FRIDAYDONE\t\t{}",
    ]) {
      expect(board.decodeProgress(text)).toBeNull();
    }
    // The first half of a record (the pipe cut it) is held back, a normal line is not.
    expect(board.mayBeRecord("FRIDAYPR")).toBe(true);
    expect(board.mayBeRecord("FRIDAYPROG\tid\t1")).toBe(true);
    expect(board.mayBeRecord("Installing ripgrep")).toBe(false);
  });

  it("a child writes records on a pipe under the host, lines on a log, and draws itself only on a console", () => {
    expect(board.progressMode({ stream: { isTTY: false }, env: { FRIDAY_LIVE_TTY: "1" } })).toBe(
      "protocol",
    );
    expect(board.progressMode({ stream: { isTTY: false }, env: {} })).toBe("log");
    expect(board.progressMode({ stream: { isTTY: true }, env: {} })).toBe("tty");
    expect(board.progressMode({ stream: { isTTY: true }, env: { FRIDAY_PROGRESS: "log" } })).toBe(
      "log",
    );
  });

  it("the emitter writes a record at most once a second for each id, and always at a phase change", () => {
    const out: string[] = [];
    let at = 0;
    const emit = board.createProgressEmitter({
      stream: { write: (t: string) => void out.push(t) },
      now: () => at,
    });
    expect(emit.progress("a", { bytesDone: 1, bytesTotal: 10, speedMbps: 1 })).toBe(true);
    at = 400;
    expect(emit.progress("a", { bytesDone: 2, bytesTotal: 10 })).toBe(false);
    expect(emit.progress("b", { bytesDone: 2, bytesTotal: 10 })).toBe(true);
    at = 500;
    expect(emit.progress("a", { bytesDone: 3, bytesTotal: 10, phase: "verifying" })).toBe(true);
    at = 1600;
    expect(emit.progress("a", { bytesDone: 4, bytesTotal: 10, phase: "verifying" })).toBe(true);
    emit.done("a", { bytes: 10 });
    expect(out.every((text) => text.endsWith("\n"))).toBe(true);
    expect(out.at(-1)).toMatch(/^FRIDAYDONE\ta\t\{/);
  });

  it("round-trips the plan of a phase, keeps only its own fields, and never draws a damaged plan", () => {
    const line = board.encodePlan([
      { id: "smart-turn", approxBytes: 8.7 * MB, present: true, onDisk: true, url: "x" },
      { id: "hindi\tpunct", approxBytes: 234.2 * MB },
      { id: "lekhani-hi", approxBytes: 0, skipped: true },
      { approxBytes: 5 },
    ]);
    expect(line.startsWith("FRIDAYPLAN\t")).toBe(true);
    expect(line.split("\t")).toHaveLength(2);
    expect(line).not.toMatch(/[\r\n]/);
    expect(line).not.toContain("url");
    expect(board.decodeProgress(line)).toEqual({
      type: "plan",
      rows: [
        { id: "smart-turn", approxBytes: 8.7 * MB, present: true, onDisk: true, skipped: false },
        {
          id: "hindi punct",
          approxBytes: 234.2 * MB,
          present: false,
          onDisk: false,
          skipped: false,
        },
        { id: "lekhani-hi", approxBytes: 0, present: false, onDisk: false, skipped: true },
      ],
    });
    // An empty plan is a plan (a phase with nothing to draw); a damaged one is never drawn.
    expect(board.decodeProgress(board.encodePlan([]))).toEqual({ type: "plan", rows: [] });
    for (const text of [
      "FRIDAYPLAN\t{not json",
      "FRIDAYPLAN\t{}",
      'FRIDAYPLAN\t[{"id":""}]',
      'FRIDAYPLAN\t[{"id":"a"},{"id":"a"}]',
      'FRIDAYPLAN\t["a"]',
      'FRIDAYPLAN\t[{"id":"a"}]\textra',
    ])
      expect(board.decodeProgress(text)).toBeNull();
    expect(board.mayBeRecord("FRIDAYPL")).toBe(true);
    expect(board.mayBeRecord('FRIDAYPLAN\t[{"id"')).toBe(true);
  });

  it("a plan that names a row twice still travels: the writer keeps the first row of an id, so the reader never drops it", () => {
    const line = board.encodePlan([
      { id: "a", approxBytes: 10 },
      { id: "b", approxBytes: 20 },
      { id: "a", approxBytes: 30 },
    ]);
    expect(board.decodeProgress(line)).toEqual({
      type: "plan",
      rows: [
        { id: "a", approxBytes: 10, present: false, onDisk: false, skipped: false },
        { id: "b", approxBytes: 20, present: false, onDisk: false, skipped: false },
      ],
    });
  });

  it("a protocol child's board closes its phase on the host when it stops (an empty plan), and only after a plan", () => {
    const sent: string[] = [];
    const child = prefetch.openProgressBoard({
      protocol: true,
      stream: { write: (t: string) => void sent.push(t) },
    });
    child.stop();
    expect(sent).toEqual([]);
    child.start([{ id: "a", approxBytes: 10 }]);
    child.stop();
    child.stop();
    expect(sent.map((t) => board.decodeProgress(t))).toEqual([
      {
        type: "plan",
        rows: [{ id: "a", approxBytes: 10, present: false, onDisk: false, skipped: false }],
      },
      { type: "plan", rows: [] },
    ]);
  });

  it("the emitter announces a plan, and a protocol child's board sends its plan to the host when it starts", () => {
    const out: string[] = [];
    const emit = board.createProgressEmitter({
      stream: { write: (t: string) => void out.push(t) },
    });
    emit.plan([{ id: "a", approxBytes: 10 }]);
    expect(out).toEqual(['FRIDAYPLAN\t[{"id":"a","approxBytes":10}]\n']);
    const sent: string[] = [];
    const child = prefetch.openProgressBoard({
      protocol: true,
      stream: { write: (t: string) => void sent.push(t) },
    });
    child.start([
      { id: "silero-vad", approxBytes: 2.3 * MB, present: true, onDisk: true },
      { id: "hindi-punct", approxBytes: 234.2 * MB },
    ]);
    child.finish("silero-vad", { ok: true, present: true, bytes: 2.2 * MB });
    expect(board.decodeProgress(sent[0]!)).toMatchObject({
      type: "plan",
      rows: [{ id: "silero-vad", present: true }, { id: "hindi-punct" }],
    });
    expect(board.decodeProgress(sent[1]!)).toMatchObject({ type: "done", id: "silero-vad" });
  });
});

describe("one meter for every row (RowMeter)", () => {
  it("never says `0%  7.9 KB/11.3 MB  1h16m left`: no time left before a megabyte or three seconds", () => {
    const meter = new board.RowMeter();
    const first = meter.push(
      { bytesDone: 7900, bytesTotal: 11.3 * MB, speedMbps: 0.0001, etaSeconds: 4560 },
      0,
    );
    expect(first.eta).toBe(0);
    const row = board.renderRow({
      id: "ExifTool",
      state: "running",
      percent: first.percent,
      bytesDone: 7900,
      bytesTotal: 11.3 * MB,
      speed: first.speed,
      eta: first.eta,
    });
    expect(row).not.toMatch(/left|1h16m/);
  });

  it("smooths the speed, derives the time left from it, and holds a running percent at 99", () => {
    const meter = new board.RowMeter();
    meter.push({ bytesDone: 0, bytesTotal: 100 * MB, speedMbps: 10 }, 0);
    const next = meter.push({ bytesDone: 50 * MB, bytesTotal: 100 * MB, speedMbps: 20 }, 5000);
    expect(next.speed).toBeCloseTo(13, 5); // 10 * 0.7 + 20 * 0.3
    expect(next.eta).toBeCloseTo(50 / 13, 3);
    expect(meter.push({ bytesDone: 100 * MB, bytesTotal: 100 * MB }, 9000).percent).toBe(99);
  });
});

describe("a log never gets a line per percent", () => {
  it("prints at 25, 50 and 75 %, never at 0% or 99%, and a heartbeat only while bytes grow", () => {
    const throttle = new board.LogThrottle();
    const printed: number[] = [];
    // A 12 MB file at 33 KB/s: one percent every 3.6 s, 6 minutes in all.
    for (let percent = 0; percent <= 99; percent += 1) {
      const at = Math.round(percent * 3600);
      if (throttle.should(percent, (percent / 100) * 12 * MB, at)) printed.push(percent);
    }
    expect(printed.filter((p) => p % 25 === 0)).toEqual([25, 50, 75]);
    expect(printed).not.toContain(0);
    expect(printed).not.toContain(99);
    // 6 minutes: three steps and at most one heartbeat a minute.
    expect(printed.length).toBeLessThanOrEqual(3 + 6);
    // A stall prints nothing.
    const stalled = new board.LogThrottle();
    expect(stalled.should(10, 5 * MB, 0)).toBe(false);
    expect(stalled.should(10, 5 * MB, 200_000)).toBe(false);
  });

  it("a 6 minute download at 33 KB/s is a handful of lines on a log board, and one closing row", () => {
    let now = 0;
    const lines: string[] = [];
    const b = new board.DownloadBoard({
      tty: false,
      now: () => now,
      log: (line: string) => lines.push(line),
      overall: "auto",
    });
    b.ensure("tessdata hin", 12 * MB);
    for (let percent = 1; percent <= 99; percent += 1) {
      now = percent * 3600;
      b.update("tessdata hin", {
        progress: percent,
        bytesDone: (percent / 100) * 12 * MB,
        bytesTotal: 12 * MB,
        speedMbps: 0.033,
      });
    }
    b.finish("tessdata hin", { ok: true, bytes: 12 * MB, seconds: 360, sha: true });
    b.stop();
    expect(lines.length).toBeLessThanOrEqual(9);
    expect(lines.at(-1)).toMatch(/DONE .*12\.0 MB in 6m00s.*sha256 ok/);
    expect(lines.filter((line) => /DONE/.test(line))).toHaveLength(1);
    // The closing row comes straight after a running one: no `99%` line sits above it.
    expect(lines.some((line) => /\b99%/.test(line))).toBe(false);
    // One file: no `ALL` line adds the same numbers again.
    expect(lines.some((line) => /^ALL /.test(line))).toBe(false);
  });
});

function fakeConsole() {
  const out: string[] = [];
  return { isTTY: true, columns: 100, out, write: (t: string) => void out.push(t) };
}

describe("the host draws what a child reports", () => {
  it("one file under the host is one row redrawn in place: no line per percent, no ALL line, one DONE row", async () => {
    const stream = fakeConsole();
    // The child reports every 150 ms (the host throttles nothing: a child is expected to write at most once a second).
    const script = `
      const enc = (p) => ['FRIDAYPROG','ExifTool',p*100000,10000000,2600,'downloading','sourceforge',p].join('\\t');
      let p = 1;
      const timer = setInterval(() => {
        process.stdout.write(enc(p) + '\\n');
        p += 20;
        if (p > 90) {
          clearInterval(timer);
          process.stdout.write('FRIDAYDONE\\tExifTool\\t' + JSON.stringify({ ok: true, bytes: 10000000, seconds: 5, sha: true, note: 'official installer' }) + '\\n');
          process.stdout.write('FRIDAYPROG\\tbroken\\n');
          setTimeout(() => process.exit(0), 100);
        }
      }, 150);`;
    const result = await ui.runLive({
      label: "toolkit",
      cmd: process.execPath,
      args: ["-e", script],
      stream,
      env: { ...process.env, NO_COLOR: "1" },
    });
    expect(result.status).toBe(0);
    const text = plain(stream.out.join(""));
    // No record is ever printed as text, damaged or not.
    expect(text).not.toMatch(/FRIDAY(PROG|DONE)/);
    // The percent rows are redrawn in place (a cursor move up before each redraw), not stacked: after the cursor rewinds
    // every running frame is overwritten, so the only permanent row is the closing one.
    const frames = stream.out.filter((t) => /ExifTool/.test(t));
    expect(frames.length).toBeGreaterThan(2);
    expect(stream.out.some((t) => /\x1b\[1A/.test(t))).toBe(true);
    expect(text).toMatch(/ExifTool\s+\[#+\]\s+DONE\s+10\.0 MB in 5s/);
    expect(text).not.toMatch(/^ALL /m);
  });

  it("two files are the board: one row each and one ALL line, and other output goes above it", async () => {
    const stream = fakeConsole();
    const script = `
      const enc = (id, p) => ['FRIDAYPROG',id,p*100000,10000000,1000000,'downloading','',p].join('\\t');
      process.stdout.write(enc('one', 10) + '\\n' + enc('two', 20) + '\\n');
      setTimeout(() => { process.stdout.write('[FRIDAY] NOTE     a message while the board is up\\n'); }, 120);
      setTimeout(() => {
        for (const id of ['one','two']) process.stdout.write('FRIDAYDONE\\t' + id + '\\t' + JSON.stringify({ ok: true, bytes: 10000000, seconds: 4, sha: true }) + '\\n');
        setTimeout(() => process.exit(0), 100);
      }, 300);`;
    await ui.runLive({
      label: "pair",
      cmd: process.execPath,
      args: ["-e", script],
      stream,
      env: { ...process.env, NO_COLOR: "1" },
    });
    const text = plain(stream.out.join(""));
    expect(text).toMatch(/ALL .*2\/2 ready/);
    expect(text).toContain("a message while the board is up");
    // The board is redrawn in place, so its last frame is what stays on screen: both files done, one ALL line.
    const last = plain(stream.out.filter((t) => /ALL /.test(t)).at(-1) ?? "");
    expect(last).toMatch(/one\s+\[#+\]\s+DONE/);
    expect(last).toMatch(/two\s+\[#+\]\s+DONE/);
    expect(last.match(/^ALL /gm)).toHaveLength(1);
  });

  it("a phase announced by its plan is ONE board: rows that are KEPT at once and a text line in between never split it", async () => {
    const stream = fakeConsole();
    // The voice-packs phase of the owner's log: three helpers KEPT at once, a message, four files that run, and the last
    // job (lekhani-hi) finishing after the others. One plan record opens the phase.
    const script = `
      const ids = ['smart-turn','silero-vad','wake-embed','hindi-punct','denoise-gtcrn','denoise-dpdfnet','speaker-wespeaker','lekhani-hi'];
      const plan = ids.map((id, at) => ({ id, approxBytes: 1000000 * (at + 1), present: at < 3, onDisk: at < 3 }));
      const done = (id, fields) => process.stdout.write('FRIDAYDONE\\t' + id + '\\t' + JSON.stringify({ ok: true, ...fields }) + '\\n');
      const prog = (id, p) => process.stdout.write(['FRIDAYPROG',id,p*10000,1000000,1000000,'downloading','',p].join('\\t') + '\\n');
      process.stdout.write('FRIDAYPLAN\\t' + JSON.stringify(plan) + '\\n');
      for (const id of ids.slice(0, 3)) done(id, { present: true, bytes: 2200000, note: 'size checked, not downloaded again' });
      process.stdout.write('[FRIDAY] ok       moonshine-en present (size checked); not downloaded again\\n');
      setTimeout(() => { for (const id of ids.slice(3, 7)) prog(id, 40); }, 80);
      setTimeout(() => { for (const id of ids.slice(3, 7)) done(id, { bytes: 1000000, seconds: 2, sha: true }); }, 200);
      setTimeout(() => { done('lekhani-hi', { present: true, bytes: 8000000 }); setTimeout(() => process.exit(0), 100); }, 320);`;
    await ui.runLive({
      label: "voice packs",
      cmd: process.execPath,
      args: ["-e", script],
      stream,
      env: { ...process.env, NO_COLOR: "1" },
    });
    const text = plain(stream.out.join(""));
    expect(text).not.toMatch(/FRIDAY(PROG|DONE|PLAN)/);
    // The text line is printed above the board, never as a reason to close it.
    expect(text).toContain("moonshine-en present (size checked)");
    // No frame ever shows a part of the phase as a board of its own: every ALL line counts the whole phase.
    const alls = [...text.matchAll(/^ALL .*?(\d+)\/(\d+) ready/gm)];
    expect(alls.length).toBeGreaterThan(0);
    for (const all of alls) expect(all[2]).toBe("8");
    // The closing frame holds every row of the phase in one id column, and one ALL line 8/8.
    const last = plain(stream.out.filter((t) => /ALL /.test(t)).at(-1) ?? "");
    expect(last.match(/^ALL /gm)).toHaveLength(1);
    expect(last).toMatch(/ALL .*8\/8 ready/);
    const rows = last.split("\n").filter((line) => /\b(KEPT|DONE)\b/.test(line));
    expect(rows).toHaveLength(8);
    expect(new Set(rows.map((line) => line.indexOf("[")))).toHaveLength(1);
    expect(last).toMatch(/smart-turn\s+\[#+\]\s+KEPT\s+2\.2 MB/);
    expect(last).toMatch(/lekhani-hi\s+\[#+\]\s+KEPT/);
  });

  it("a planned row no record came for leaves no `waiting` row behind when the child ends, and a log gets no extra plan line", async () => {
    const script = `
      process.stdout.write('FRIDAYPLAN\\t' + JSON.stringify([{ id: 'one', approxBytes: 1000000 }, { id: 'two', approxBytes: 1000000 }]) + '\\n');
      process.stdout.write('FRIDAYDONE\\tone\\t' + JSON.stringify({ ok: true, bytes: 1000000, seconds: 1, sha: true }) + '\\n');
      setTimeout(() => process.exit(0), 150);`;
    const stream = fakeConsole();
    await ui.runLive({
      label: "cut short",
      cmd: process.execPath,
      args: ["-e", script],
      stream,
      env: { ...process.env, NO_COLOR: "1" },
    });
    const writes = stream.out.map(plain);
    const lastBoard = writes.filter((t) => /one\s+\[/.test(t)).at(-1) ?? "";
    expect(lastBoard).toMatch(/one\s+\[#+\]\s+DONE/);
    expect(lastBoard).not.toMatch(/two|waiting/);
    const log = fakeConsole();
    await ui.runLive({
      label: "cut short",
      cmd: process.execPath,
      args: ["-e", script],
      stream: { ...log, isTTY: false },
      mode: "log",
      env: { ...process.env, NO_COLOR: "1" },
    });
    const logged = plain(log.out.join(""));
    expect(logged).not.toMatch(/download plan|waiting|FRIDAYPLAN/);
    expect(logged).toMatch(/one\s+\[#+\]\s+DONE/);
  });

  it("the end of a phase (an empty plan) closes the host board at once: what the child prints next is never drawn above it", async () => {
    const script = `
      process.stdout.write('FRIDAYPLAN\\t' + JSON.stringify([{ id: 'one', approxBytes: 1000000 }, { id: 'two', approxBytes: 1000000 }]) + '\\n');
      process.stdout.write('FRIDAYDONE\\tone\\t' + JSON.stringify({ ok: true, bytes: 1000000, seconds: 1, sha: true }) + '\\n');
      process.stdout.write('FRIDAYPLAN\\t[]\\n');
      setTimeout(() => { process.stdout.write('[FRIDAY] ok       the next stage of the child\\n'); }, 80);
      setTimeout(() => process.exit(0), 300);`;
    const stream = fakeConsole();
    await ui.runLive({
      label: "phase end",
      cmd: process.execPath,
      args: ["-e", script],
      stream,
      env: { ...process.env, NO_COLOR: "1" },
    });
    const writes = stream.out.map(plain);
    let lastBoard = -1;
    writes.forEach((t: string, i: number) => {
      if (/one\s+\[/.test(t)) lastBoard = i;
    });
    const next = writes.findIndex((t) => t.includes("the next stage of the child"));
    expect(lastBoard).toBeGreaterThanOrEqual(0);
    expect(next).toBeGreaterThan(lastBoard);
    expect(writes[lastBoard]).toMatch(/one\s+\[#+\]\s+DONE/);
    expect(writes[lastBoard]).not.toMatch(/two|waiting/);
    expect(writes.join("")).not.toMatch(/FRIDAYPLAN/);
  });

  it("a host board settles rows that never started, so its last frame has no `waiting` row", () => {
    const out: string[] = [];
    const b = new board.DownloadBoard({
      stream: { write: (t: string) => void out.push(t) },
      tty: false,
      log: (line: string) => void out.push(line),
      overall: "auto",
    });
    b.start(
      [
        { id: "a", approxBytes: 10 },
        { id: "b", approxBytes: 10 },
      ],
      { announce: false },
    );
    expect(out).toEqual([]);
    b.finish("a", { ok: true, bytes: 10, seconds: 1 });
    expect(b.allSettled()).toBe(false);
    b.settleWaiting();
    expect(b.allSettled()).toBe(true);
    expect(b.frame().join("\n")).not.toMatch(/waiting|\bb\b/);
  });

  it("a legacy child that redraws a row with \\r keeps it open past 1.2 s: the host never turns a frame into a line", async () => {
    const stream = fakeConsole();
    const script = `
      let n = 1;
      const timer = setInterval(() => {
        process.stdout.write('\\rGradle  [###---] ' + n + '%\\x1b[K');
        n += 1;
        if (n > 3) { clearInterval(timer); setTimeout(() => { process.stdout.write('\\rGradle  [######] DONE\\x1b[K\\n'); process.exit(0); }, 1400); }
      }, 1400);`;
    await ui.runLive({
      label: "legacy",
      cmd: process.execPath,
      args: ["-e", script],
      stream,
      env: { ...process.env, NO_COLOR: "1" },
    });
    const all = stream.out.join("");
    // Every frame ends without a newline until the child writes its own: the old timer wrote one after 1200 ms of quiet.
    const beforeDone = all.slice(0, all.indexOf("DONE"));
    expect(beforeDone).toContain("1%");
    expect(beforeDone).toContain("3%");
    expect(beforeDone.slice(beforeDone.indexOf("1%"))).not.toContain("\n");
  }, 20_000);

  it("a legacy row that goes silent for a long time hands the line back: the live line (time, size) returns under it", async () => {
    const stream = fakeConsole();
    const stamped: Array<{ at: number; text: string }> = [];
    const write = stream.write;
    stream.write = (text: string) => {
      stamped.push({ at: Date.now(), text });
      return write(text);
    };
    const script = `
      process.stdout.write('\\rGradle  [###---] 50%\\x1b[K');
      setTimeout(() => process.exit(0), 3000);`;
    const result = await ui.runLive({
      label: "silent",
      cmd: process.execPath,
      args: ["-e", script],
      stream,
      env: { ...process.env, NO_COLOR: "1" },
      // A quiet time shorter than the real 12 s, so the test does not wait that long.
      openRowQuietMs: 600,
    });
    const rowAt = stamped.find((entry) => entry.text.includes("50%"))!.at;
    const endedAt = Date.now() - 500;
    // While the child was still running (before its exit), after the quiet time, the host drew its own live line again.
    const back = stamped.filter(
      (entry) => entry.at > rowAt + 700 && entry.at < endedAt && /silent/.test(plain(entry.text)),
    );
    expect(result.status).toBe(0);
    expect(back.length).toBeGreaterThan(0);
  }, 20_000);
});
