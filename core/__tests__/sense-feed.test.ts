import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fromSense } from "../../src/lib/friday/self/workflow-triggers";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const feedApi = require("../../electron/sense-feed.cjs") as {
  createSenseFeed: (deps: Record<string, unknown>) => {
    apply: (toggles: Record<string, boolean>, fields?: Record<string, string>) => void;
    stop: () => void;
  };
  FOREGROUND_TITLE_SCRIPT: string;
  readForegroundTitle: (run?: (script: string) => string, platform?: string) => string;
  readForegroundTitleAsync: (
    run?: (script: string) => Promise<string>,
    platform?: string,
  ) => Promise<string>;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const clips = require("../../electron/clipboard-history.cjs") as {
  peek: (input: { text?: string; sourceApp?: string }) => { text: string } | null;
  note: (root: string, text: string, at: number) => { ok: boolean; stored?: boolean };
  load: (root: string) => { text: string }[];
};

type Power = {
  on: (event: string, fn: () => void) => void;
  removeListener: (event: string, fn: () => void) => void;
  emit: (event: string) => void;
  count: (event: string) => number;
};

function fakePower(): Power {
  const map = new Map<string, Array<() => void>>();
  return {
    on(event, fn) {
      const list = map.get(event) ?? [];
      list.push(fn);
      map.set(event, list);
    },
    removeListener(event, fn) {
      map.set(
        event,
        (map.get(event) ?? []).filter((item) => item !== fn),
      );
    },
    emit(event) {
      for (const fn of map.get(event) ?? []) fn();
    },
    count(event) {
      return (map.get(event) ?? []).length;
    },
  };
}

let root: string | null = null;

afterEach(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
  root = null;
});

describe("sense feed", () => {
  it("stays quiet until a switch is on, and the title command reads no keys or pixels", () => {
    const power = fakePower();
    const folders: string[][] = [];
    let polls = 0;
    const feed = feedApi.createSenseFeed({
      powerMonitor: power,
      watchFolders: (list: string[]) => folders.push(list),
      schedule: () => {
        polls += 1;
      },
    });
    feed.apply({}, {});
    expect(power.count("lock-screen")).toBe(0);
    expect(power.count("suspend")).toBe(0);
    expect(polls).toBe(0);
    expect(folders.at(-1)).toEqual([]);
    expect(feedApi.FOREGROUND_TITLE_SCRIPT).toMatch(/GetWindowText/);
    expect(feedApi.FOREGROUND_TITLE_SCRIPT).not.toMatch(
      /SendKeys|keybd_event|screenshot|BitBlt|PrintWindow|GetDC/i,
    );
  });

  it("reads the foreground caption through an injected runner, never the real desktop", () => {
    const seen: string[] = [];
    const run = (script: string) => {
      seen.push(script);
      return "  Notes - FRIDAY\r\n";
    };
    expect(feedApi.readForegroundTitle(run, "win32")).toBe("Notes - FRIDAY");
    expect(seen).toEqual([feedApi.FOREGROUND_TITLE_SCRIPT]);
    // Longer than the limit is cut, and a failing or silent runner yields "".
    expect(feedApi.readForegroundTitle(() => "x".repeat(500), "win32")).toHaveLength(120);
    expect(
      feedApi.readForegroundTitle(() => {
        throw new Error("powershell missing");
      }, "win32"),
    ).toBe("");
    expect(feedApi.readForegroundTitle(() => "", "win32")).toBe("");
    // Off Windows the runner is not even called.
    const never = () => {
      throw new Error("must not run");
    };
    expect(feedApi.readForegroundTitle(never, "linux")).toBe("");
    expect(feedApi.readForegroundTitle(never, "darwin")).toBe("");
  });

  it("listens for lock only while that switch is on", () => {
    const power = fakePower();
    const events: { sense: string; text: string }[] = [];
    const feed = feedApi.createSenseFeed({
      powerMonitor: power,
      now: () => 50,
      watchFolders: () => undefined,
      emit: (raw: { sense: string; text: string }) => events.push(raw),
    });
    feed.apply({ senseLock: true }, {});
    expect(power.count("lock-screen")).toBe(1);
    expect(power.count("unlock-screen")).toBe(1);
    power.emit("lock-screen");
    expect(events).toEqual([{ sense: "lock", text: "locked", at: 50 }]);
    expect(Object.keys(events[0] ?? {})).toEqual(["sense", "at", "text"]);
    feed.stop();
    expect(power.count("lock-screen")).toBe(0);
    power.emit("lock-screen");
    expect(events).toHaveLength(1);
  });

  it("does not read the clipboard while a password manager is in front", () => {
    const ticks: Array<() => unknown> = [];
    let reads = 0;
    const events: { text: string }[] = [];
    const notes: string[] = [];
    const feed = feedApi.createSenseFeed({
      now: () => 80,
      foregroundTitle: () => "1Password",
      readClipboard: () => {
        reads += 1;
        return "hunter2";
      },
      noteClip: (text: string) => notes.push(text),
      watchFolders: () => undefined,
      schedule: (_ms: number, fn: () => unknown) => ticks.push(fn),
      emit: (raw: { text: string }) => events.push(raw),
    });
    feed.apply({ senseClipboard: true }, {});
    expect(ticks).toHaveLength(1);
    ticks[0]?.();
    expect(reads).toBe(0);
    expect(events).toEqual([]);
    expect(notes).toEqual([]);
    expect(clips.peek({ text: "hunter2", sourceApp: "Bitwarden" })).toBeNull();
  });

  it("emits a redacted clipboard line and a title with no screen contents", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-sense-"));
    const ticks: Array<() => void> = [];
    const events: { sense: string; text: string }[] = [];
    const folders: string[][] = [];
    const feed = feedApi.createSenseFeed({
      now: () => 90,
      foregroundTitle: () => "Notes\nbody",
      // Electron answers with a promise.
      readClipboard: async () => "password=hunter2 lunch",
      noteClip: (text: string, at: number) => clips.note(root!, text, at),
      watchFolders: (list: string[]) => folders.push(list),
      schedule: (_ms: number, fn: () => void) => ticks.push(fn),
      emit: (raw: { sense: string; text: string }) => events.push(raw),
    });
    feed.apply(
      { senseClipboard: true, senseForeground: true, senseFolder: true },
      {
        senseFolders: "notes, Desk",
      },
    );
    await Promise.all(ticks.map((tick) => tick()));
    const clip = events.find((event) => event.sense === "clipboard");
    const title = events.find((event) => event.sense === "foreground");
    expect(clip?.text).toBe("[redacted] lunch");
    expect(clip?.text).not.toContain("hunter2");
    expect(folders.at(-1)).toEqual(["notes", "Desk"]);
    expect(title?.text).toBe("Notes body");
    expect(JSON.stringify(title)).not.toMatch(/screenshot|keystroke/i);
    const stored = clips.load(root);
    expect(stored[0]?.text).toBe("[redacted] lunch");
    expect(stored[0]?.text).not.toContain("hunter2");
  });

  it("reads the foreground title without a synchronous spawn, and never throws", async () => {
    const source = fs.readFileSync(path.join(process.cwd(), "electron", "sense-feed.cjs"), "utf8");
    expect(source).toContain("execFile(");
    expect(source).toContain("readForegroundTitleAsync");
    expect(await feedApi.readForegroundTitleAsync(async () => "Notes\r\nbody", "win32")).toBe(
      "Notes body",
    );
    expect(
      await feedApi.readForegroundTitleAsync(async () => {
        throw new Error("powershell missing");
      }, "win32"),
    ).toBe("");
    expect(await feedApi.readForegroundTitleAsync(async () => "x", "linux")).toBe("");
    // The main process hands the feed the asynchronous reader.
    expect(fs.readFileSync(path.join(process.cwd(), "electron", "main.cjs"), "utf8")).toContain(
      "foregroundTitle: () => readForegroundTitleAsync()",
    );
  });

  it("tells when he is back, once, and never as one more quiet moment", async () => {
    const ticks: Array<() => unknown> = [];
    const events: { sense: string; text: string }[] = [];
    let idle = false;
    const feed = feedApi.createSenseFeed({
      now: () => 90,
      idle: () => idle,
      schedule: (_ms: number, fn: () => unknown) => ticks.push(fn),
      emit: (raw: { sense: string; text: string }) => events.push(raw),
    });
    feed.apply({ senseIdle: true }, {});
    for (const next of [false, true, true, false, false]) {
      idle = next;
      ticks[0]!();
    }
    feed.stop();
    expect(events.map(({ sense, text }) => `${sense}:${text}`)).toEqual(["idle:idle", "idle:back"]);
    expect(fromSense(events[0]!)).toBeNull();
    expect(fromSense(events[1]!)).toMatchObject({ kind: "return" });
  });

  it("tells a finished download with its place, and nothing while the switch is off", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-downloads-"));
    const folder = root;
    const events: { sense: string; text: string; path?: string }[] = [];
    const feed = feedApi.createSenseFeed({
      now: () => 91,
      downloadsDir: () => folder,
      settleMs: 20,
      emit: (raw: (typeof events)[number]) => events.push(raw),
    });
    feed.apply({ senseDownloads: true }, {});
    await new Promise((resolve) => setTimeout(resolve, 150));
    fs.writeFileSync(path.join(folder, "bill.pdf"), "%PDF");
    await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 10_000 });
    expect(events[0]).toMatchObject({ sense: "downloads", text: "bill.pdf" });
    const event = fromSense(events[0]!)!;
    expect(event.kind).toBe("download");
    expect(event.data).toMatchObject({ name: "bill.pdf", folder: folder.replace(/\\/g, "/") });
    // Deleted and downloaded a second time, it is told a second time.
    fs.rmSync(path.join(folder, "bill.pdf"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    fs.writeFileSync(path.join(folder, "bill.pdf"), "%PDF again");
    await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 10_000 });
    feed.stop();
    fs.writeFileSync(path.join(folder, "later.pdf"), "%PDF");
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(events).toHaveLength(2);
  });
});
