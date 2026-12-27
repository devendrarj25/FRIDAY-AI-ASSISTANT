/**
 * Background work steps aside for a talk, the page hears that the window is on another panel, and the long index is
 * saved without holding the window. Clocks, timers and displays are fakes.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { TEMP_RM_OPTIONS } from "./helpers/temp-dir";

const req = createRequire(import.meta.url);
type Turn = {
  open: () => boolean;
  noteCall: (channel: string) => void;
  noteState: (state: unknown) => void;
  whenQuiet: (o?: { maxMs?: number }) => Promise<boolean>;
};
const turnApi = req("../../electron/voice-turn.cjs") as {
  TURN_CHANNELS: Set<string>;
  HOLD_MS: number;
  createVoiceTurn: (o?: object) => Turn;
};
const main = fs.readFileSync(path.join(__dirname, "../../electron/main.cjs"), "utf8");

function rig() {
  const clock = { t: 1000 };
  const due: { at: number; work: () => void }[] = [];
  const turn = turnApi.createVoiceTurn({
    now: () => clock.t,
    setTimer: (work: () => void, ms: number) => due.push({ at: clock.t + ms, work }),
  });
  /** Moves the clock, running each timer at its own time. */
  const go = async (ms: number) => {
    const end = clock.t + ms;
    for (;;) {
      due.sort((a, b) => a.at - b.at);
      if (!due.length || due[0]!.at > end) break;
      const next = due.shift()!;
      clock.t = next.at;
      next.work();
      await Promise.resolve();
    }
    clock.t = end;
    await Promise.resolve();
  };
  return { turn, go };
}

describe("a voice turn", () => {
  it("is open from the ear's first call until a while after the last sign, and holds a scan that long", async () => {
    const { turn, go } = rig();
    expect(await turn.whenQuiet()).toBe(true);
    turn.noteCall("voice:stt-stream-open");
    const scan = vi.fn();
    void turn.whenQuiet().then(scan);
    await go(turnApi.HOLD_MS - 1);
    expect(turn.open()).toBe(true);
    turn.noteCall("voice:neural-speak-pcm");
    await go(turnApi.HOLD_MS - 1);
    expect(scan).not.toHaveBeenCalled();
    await go(100);
    expect(scan).toHaveBeenCalledWith(true);
  });

  it("stays open while she speaks, and never holds work for ever", async () => {
    const { turn, go } = rig();
    turn.noteState({ mode: "auto", speaking: true });
    const scan = vi.fn();
    void turn.whenQuiet({ maxMs: 60_000 }).then(scan);
    await go(59_000);
    expect(scan).not.toHaveBeenCalled();
    await go(2_000);
    expect(scan).toHaveBeenCalledWith(false);
    turn.noteState({ mode: "auto", speaking: false });
    expect(turn.open()).toBe(true);
    await go(turnApi.HOLD_MS);
    expect(turn.open()).toBe(false);
  });

  it("is not opened by other calls, and every channel it knows exists", () => {
    const { turn } = rig();
    turn.noteCall("capabilities:list");
    turn.noteState({ mode: "manual", speaking: true });
    expect(turn.open()).toBe(false);
    const table = req("../../electron/ipc-budget-table.cjs") as {
      CHANNEL_CLASS: Record<string, string>;
    };
    for (const channel of turnApi.TURN_CHANNELS) expect(table.CHANNEL_CLASS[channel]).toBeTruthy();
  });

  it("is asked before a rescan, the index rebuild, the source scan and the daily refresh", () => {
    expect(main).toContain("voiceTurn.noteCall(channel);");
    expect(main).toContain("voiceTurn.noteState(state);");
    const waits = main
      .split("voiceTurn")
      .slice(1)
      .map((part) => part.replace(/\s+/g, " "));
    for (const work of [
      "rescan(root || getWorkspaceRoot())",
      "rebuildRootIndexes(root, { ms: bootMs })",
      "connectivityGraph.connectivityAsync(",
      'runCatalogueRefresh("interval")',
    ])
      expect(waits.some((part) => /^\s*\.whenQuiet\(\)/.test(part) && part.includes(work))).toBe(
        true,
      );
  });
});

describe("a window on another panel", () => {
  it("tells the page once the drag has rested, and only when the panel is another one", () => {
    const { createPanelWatch } = req("../../electron/perf-profile.cjs") as {
      createPanelWatch: (o: object) => { moved: () => void };
    };
    let id: number | null = 1;
    let rest = () => {};
    const onPanel = vi.fn();
    const watch = createPanelWatch({
      displayId: () => id,
      onPanel,
      trailing: (run: () => void) => ({ call: () => (rest = run), cancel: () => undefined }),
    });
    watch.moved();
    rest();
    id = 2;
    watch.moved();
    watch.moved();
    expect(onPanel).not.toHaveBeenCalled();
    rest();
    rest();
    id = null;
    rest();
    expect(onPanel).toHaveBeenCalledTimes(1);
    expect(main).toMatch(/win\.on\("move", panel\.moved\)/);
    expect(main).toContain('pushPerfProfile("a move to another panel")');
  });
});

describe("the saved capability index", () => {
  it("reads back the same whether it was written at once or in slices", async () => {
    const idx = req("../../electron/capability-index.cjs") as {
      writeSnapshot: (dir: string, s: object) => boolean;
      writeSnapshotAsync: (dir: string, s: object) => Promise<boolean>;
      readSnapshot: (dir: string, r: object) => object | null;
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-snapshot-"));
    try {
      const snapshot = {
        appRoot: "/a",
        workspaceRoot: null,
        fingerprint: "f",
        app: [{ id: "tools/a", text: 'quote " and \u2028' }],
        workspace: [],
        shadows: [["x", "y"]],
        savedAt: 5,
      };
      const roots = { appRoot: "/a", workspaceRoot: null };
      expect(idx.writeSnapshot(dir, snapshot)).toBe(true);
      const once = idx.readSnapshot(dir, roots);
      const sync = [vi.spyOn(fs, "writeFileSync"), vi.spyOn(fs, "renameSync")];
      expect(await idx.writeSnapshotAsync(dir, snapshot)).toBe(true);
      for (const spy of sync) expect(spy).not.toHaveBeenCalled();
      vi.restoreAllMocks();
      expect(once).not.toBeNull();
      expect(idx.readSnapshot(dir, roots)).toEqual(once);
    } finally {
      fs.rmSync(dir, TEMP_RM_OPTIONS);
    }
  });
});
