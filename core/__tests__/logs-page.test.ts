// @vitest-environment jsdom
/**
 * The Logs page, driven by its own buttons: levels, sources and repeats of the live log, a line with what came around
 * it, the calls one by one and by name, the files on disk, clearing after a question, and the page's states.
 */
import { createElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LogsPage } from "../../src/components/friday/log-view/LogsPage";
import { brain } from "../../src/lib/friday/brain-engine";
import {
  callTotals,
  foldRepeats,
  linesAround,
  stamp,
  telemetryEntryToLine,
} from "../../src/lib/friday/log-stream";
import { byLabel, clearBridge, click, settle } from "./helpers/dom-mount";
import {
  button,
  dialog,
  fill,
  hearToasts,
  openPage,
  preparePage,
  textOf,
  until,
} from "./helpers/press-page";

const AT = new Date(2030, 0, 2, 9, 5, 7, 42).getTime();
const LOGS = [
  { id: "a", at: AT, level: "info", source: "main", message: "window shown" },
  { id: "b", at: AT + 1, level: "info", source: "kernel", message: "tick 1" },
  { id: "c", at: AT + 2, level: "info", source: "kernel", message: "tick 2" },
  { id: "d", at: AT + 3, level: "error", source: "kernel", message: "the model file is gone" },
  { id: "e", at: AT + 4, level: "warn", source: "main", message: "slow start" },
];
const CALLS = [
  { id: "1", at: AT, channel: "tools:detect", ok: true, ms: 900 },
  { id: "2", at: AT, channel: "state:set", ok: true, ms: 2 },
  { id: "3", at: AT, channel: "tools:detect", ok: false, ms: 10, error: "no answer" },
];
const FILES = [
  { rel: "main.log", size: 200_000, mtime: AT },
  { rel: "old/run.log", size: 900, mtime: AT },
];

let calls: Record<string, ReturnType<typeof vi.fn>>;
let feed: { log?: (entry: unknown) => void };
let said: string[];
let copied: string[];
let view: { unmount: () => Promise<void> };

function bridge() {
  feed = {};
  calls = {
    telemetrySnapshot: vi.fn(async () => ({ logs: LOGS, ipc: CALLS, file: "C:/f/logs/main.log" })),
    telemetryFiles: vi.fn(async () => ({ ok: true, dir: "C:/f/logs", files: FILES })),
    telemetryReadFile: vi.fn(async (rel: string) =>
      rel === "main.log"
        ? { ok: true, text: "one start\ntwo boom\nthree end" }
        : { ok: false, error: "That log file is not there." },
    ),
    telemetryClear: vi.fn(async () => ({ ok: true })),
    revealWorkspaceFolder: vi.fn(async () => false),
  };
  const known: Record<string, unknown> = {
    isDesktop: true,
    memoryVault: undefined,
    onTelemetryLog: (cb: (entry: unknown) => void) => {
      feed.log = cb;
      return () => undefined;
    },
    ...calls,
  };
  (window as unknown as { friday?: unknown }).friday = new Proxy(known, {
    get: (target, key) => {
      if (typeof key !== "string") return undefined;
      if (key in target) return target[key];
      return /^on[A-Z]/.test(key) ? () => () => undefined : async () => null;
    },
    has: () => true,
  });
}

const text = () => textOf(document.body);
const press = async (name: string | RegExp, root?: ParentNode) => {
  const found = button(name, root);
  if (!found) throw new Error(`no button ${String(name)}`);
  await click(found);
  await settle(5);
};
const shown = () => document.querySelectorAll("[data-log-line]").length;
const open = async (search = "") => {
  view = await openPage(createElement(LogsPage), `/logs${search}`);
};
const read = () => until(() => shown() > 0, "the live log");
/** A Radix menu opens on the pointer. */
const menu = async (item: RegExp) => {
  button("More")!.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
  );
  await settle(4);
  await press(item);
};

beforeAll(preparePage);
beforeEach(() => {
  bridge();
  said = hearToasts();
  copied = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (words: string) => void copied.push(words) },
  });
});
afterEach(async () => {
  await view?.unmount();
  vi.restoreAllMocks();
  clearBridge();
});

describe("reading a log", () => {
  it("shows the time of this PC's clock, not another time zone's", () => {
    expect(stamp(AT)).toBe("09:05:07.042");
  });

  it("folds only neighbours that say the same, numbers apart", () => {
    const lines = LOGS.map((entry) => telemetryEntryToLine(entry));
    expect(foldRepeats(lines).map((line) => [line.id, line.times])).toEqual([
      ["a", 1],
      ["c", 2],
      ["d", 1],
      ["e", 1],
    ]);
    expect(linesAround(lines, "d", 1).map((line) => line.id)).toEqual(["c", "d", "e"]);
    expect(linesAround(lines, "nope")).toEqual([]);
  });

  it("adds calls up by name, slowest first", () => {
    const rows = callTotals(CALLS.map((call) => ({ ...call, at: "" })));
    expect(rows.map((row) => row.channel)).toEqual(["tools:detect", "state:set"]);
    expect(rows[0]).toMatchObject({ times: 2, failed: 1, typicalMs: 10, slowestMs: 900 });
  });
});

describe("the Logs page", () => {
  it("counts in its tiles what a press on them shows, and a live line joins the list", async () => {
    await open();
    await read();
    expect(shown()).toBe(5);
    await press(/^Errors: 1,/);
    expect(shown()).toBe(1);
    await press(/^Lines: 5,/);
    feed.log!({ id: "f", at: AT + 9, level: "error", source: "main", message: "again" });
    await until(() => shown() === 6, "the live line");
    expect(button(/^Errors: 2,/)).not.toBeNull();
  });

  it("copies exactly what the filters show, and has nothing to copy when nothing is shown", async () => {
    await open();
    await read();
    await fill(byLabel(document, "Search the live log"), "tick");
    await until(() => shown() === 2, "the search");
    await press("Copy");
    expect(copied[0]!.split("\n")).toHaveLength(2);
    expect(said).toContain("success: 2 lines copied.");
    await fill(byLabel(document, "Search the live log"), "zzz");
    await until(() => text().includes("No line matches"), "the empty state");
    expect(button("Copy")!.disabled).toBe(true);
    await press("Clear filters");
    expect(shown()).toBe(5);
  });

  it("opens a line with what came around it, narrows to its source, and asks about it", async () => {
    await open("?status=error");
    await read();
    await click(document.querySelector("[data-log-line]"));
    await settle(5);
    expect(textOf(dialog())).toContain("Error from kernel");
    expect(textOf(dialog())).toContain("window shown");
    await press("Copy with context", dialog()!);
    expect(copied[0]).toContain("slow start");
    await press("Only kernel", dialog()!);
    expect(dialog()).toBeNull();
    expect(shown()).toBe(1);
    await press("All (3)");
    expect(shown()).toBe(3);
    const send = vi.spyOn(brain, "send").mockReturnValue({ accepted: true, runId: "r" } as never);
    await click(document.querySelector('[data-log-line="d"]'));
    await settle(5);
    await press("Ask FRIDAY about it", dialog()!);
    expect(send).toHaveBeenCalledWith(
      expect.stringContaining("the model file is gone"),
      expect.objectContaining({ promptOrigin: "typed" }),
    );
  });

  it("lists failed calls with their reason, and every name once", async () => {
    await open();
    await read();
    await press(/^Failed calls: 1,/);
    expect(text()).toContain("Failed: no answer");
    expect(document.querySelectorAll("tbody tr")).toHaveLength(1);
    await press("Clear filters");
    const select = [...document.querySelectorAll("select")].at(-1)!;
    await fill(select, "name");
    await settle(3);
    expect(document.querySelectorAll("tbody tr")).toHaveLength(2);
  });

  it("reads the end of a file, searches in it, and says why another cannot be read", async () => {
    await open("?section=files");
    await until(() => button(/^main\.log/), "the files");
    await press(/^main\.log/);
    await until(() => text().includes("two boom"), "the file");
    expect(text()).toContain("the last 78.1 KB of 195.3 KB");
    await fill(byLabel(document, "Search in this file"), "boom");
    await settle(3);
    expect(byLabel(document, "The end of main.log")!.textContent).toBe("two boom");
    await press(/^old\/run\.log/);
    await until(() => text().includes("That log file is not there."), "the reason");
    await press("Open folder");
    expect(said.at(-1)).toMatch(/^error: The logs folder could not be opened/);
  });

  it("clears the live log only after a yes", async () => {
    await open();
    await read();
    await menu(/^Clear the live log/);
    await press("Cancel", dialog()!);
    expect(calls["telemetryClear"]).not.toHaveBeenCalled();
    await menu(/^Clear the live log/);
    await press("Clear the live log", dialog()!);
    expect(calls["telemetryClear"]).toHaveBeenCalledTimes(1);
  });

  it("says that it could not read and reads again on Retry; in a browser it shows no sample lines", async () => {
    calls["telemetrySnapshot"]!.mockRejectedValueOnce(new Error("the ring is gone"));
    await open();
    await until(() => text().includes("the ring is gone"), "the error");
    expect(button(/^Errors: —/)).not.toBeNull();
    await press("Retry");
    await read();
    await view.unmount();
    clearBridge();
    await open();
    expect(text()).toContain("Logs are in the desktop app");
    expect(shown()).toBe(0);
  });
});
