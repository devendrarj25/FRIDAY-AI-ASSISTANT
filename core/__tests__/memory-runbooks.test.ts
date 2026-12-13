/**
 * Per-app runbooks: learned only from verified runs of the owner's own request (two of the same sequence), never from
 * web, screen or tool text, kept as a procedural memory row, a table row and a Markdown file; two failures demote it;
 * and focusing the app recalls it. All on injected stores, no desktop.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { memory } from "../../src/lib/friday/self/memory-engine";
import {
  RunbookBook,
  appOfSteps,
  cleanStep,
  isArchived,
  learnFromDesktopRun,
  setRunbookBookForTests,
} from "../../src/lib/friday/self/runbooks";
import { createFakeDesktop, runComputerUse } from "../../src/lib/friday/self/computer-use";
import { makeTableWorld } from "./helpers/memory-tables-world";

const T = 1_800_000_000_000;
const STEPS = ["launch Notepad", "focus Notepad"];

function setup() {
  const world = makeTableWorld();
  const clock = { now: T };
  const book = new RunbookBook({ ...world.deps, now: () => clock.now });
  setRunbookBookForTests(book);
  return { world, clock, book };
}

const good = (patch: Record<string, unknown> = {}) => ({
  request: "launch Notepad then focus Notepad",
  steps: STEPS,
  success: true,
  verified: true,
  promptAuthor: "owner",
  contextKinds: [] as string[],
  ...patch,
});

beforeEach(() => {
  memory.resetForTests();
  setRunbookBookForTests(null);
});

describe("steps and apps", () => {
  it("keeps only the kind and target of an action, and the app must be a known profile", () => {
    expect(cleanStep("type Body")).toBe("type Body");
    expect(cleanStep("clipboard-read Body")).toBeNull();
    expect(cleanStep("type password hunter2 into Login")).toBeNull();
    expect(appOfSteps(STEPS)).toEqual({ id: "notes", name: "Notepad" });
    expect(appOfSteps(["launch Totally Unknown App"])).toBeNull();
  });
});

describe("learning needs two verified runs of the owner's own request", () => {
  it("learns on the second, and writes the three copies", async () => {
    const { world, book } = setup();
    const first = book.observeRun(good());
    expect(first).toEqual({ kept: false, reason: "seen 1 of 2 verified runs" });
    const second = book.observeRun(good());
    expect(second).toMatchObject({ kept: true, learned: true });
    const row = book.active("notes")!;
    expect(row.steps).toEqual(STEPS);
    expect(row.failCount).toBe(0);
    expect(row.lastVerifiedAt).toBe(T);
    const stored = memory.getSnapshot().items.filter((item) => item.tags.includes("runbook:notes"));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ kind: "procedural", tier: "semantic" });
    expect(stored[0]!.text).toContain("launch Notepad -> focus Notepad");
    await book.sync();
    expect(world.kernel.get("runbooks")!.get("notes")).toMatchObject({
      app_id: "notes",
      fail_count: 0,
    });
    await book.mirror();
    expect(world.mirrored.runbooks.map((entry) => entry["app_id"])).toEqual(["notes"]);
  });

  it("refuses a run that was not verified, not the owner's, or had outside text in its context", () => {
    const { book } = setup();
    expect(book.observeRun(good({ verified: false }))).toMatchObject({ kept: false });
    expect(book.observeRun(good({ success: false }))).toMatchObject({ kept: false });
    expect(book.observeRun(good({ promptAuthor: "tool" }))).toEqual({
      kept: false,
      reason: "the request was not the owner's own",
    });
    for (const kind of ["web", "screen", "mcp", "file"]) {
      expect(book.observeRun(good({ contextKinds: [kind] }))).toEqual({
        kept: false,
        reason: "outside text was in the context",
      });
    }
    expect(
      book.observeRun(good({ steps: ["launch Notepad", "type password hunter2 into Login"] })),
    ).toMatchObject({
      kept: false,
    });
    expect(book.observeRun(good({ steps: ["launch Mystery"] }))).toEqual({
      kept: false,
      reason: "no known app in the steps",
    });
    // None of those counted as a run: one verified run is still only one.
    expect(book.observeRun(good())).toMatchObject({ kept: false });
    expect(book.list()).toHaveLength(0);
    expect(memory.getSnapshot().items.some((item) => item.tags.includes("runbook"))).toBe(false);
  });

  it("a different verified sequence replaces it only after two runs", () => {
    const { book } = setup();
    book.observeRun(good());
    book.observeRun(good());
    const other = good({ steps: ["launch Notepad", "type Body", "close Notepad"] });
    expect(book.observeRun(other)).toMatchObject({ kept: false });
    expect(book.active("notes")!.steps).toEqual(STEPS);
    expect(book.observeRun(other)).toMatchObject({ kept: true, learned: true });
    expect(book.active("notes")!.steps).toEqual(["launch Notepad", "type Body", "close Notepad"]);
    expect(memory.getSnapshot().items.filter((i) => i.tags.includes("runbook:notes"))).toHaveLength(
      1,
    );
  });
});

describe("two failures demote it", () => {
  it("archives it, stops recalling it, and needs two verified runs to stand again", () => {
    const { book } = setup();
    book.observeRun(good());
    book.observeRun(good());
    expect(book.onAppFocus({ exe: "notepad.exe" })?.line).toContain(
      "launch Notepad -> focus Notepad",
    );
    expect(book.observeFailure("notes")!.failCount).toBe(1);
    expect(book.active("notes")).not.toBeNull();
    const down = book.observeFailure("notes")!;
    expect(isArchived(down)).toBe(true);
    expect(book.active("notes")).toBeNull();
    expect(book.onAppFocus({ exe: "notepad.exe" })).toBeNull();
    const row = memory.getSnapshot().items.find((item) => item.tags.includes("runbook:notes"))!;
    expect(row.tier).toBe("archived");
    expect(book.observeRun(good())).toMatchObject({ kept: false });
    expect(book.observeRun(good())).toMatchObject({ kept: true, learned: true });
    expect(book.active("notes")!.failCount).toBe(0);
  });

  it("a failed desktop run of a known app demotes; one that ended on the owner does not", () => {
    const { book } = setup();
    book.observeRun(good());
    book.observeRun(good());
    const failed = {
      request: "launch Notepad",
      done: [],
      checked: [],
      ok: false,
      needsOwner: false,
      promptAuthor: "owner",
      planned: ["launch Notepad"],
    };
    learnFromDesktopRun({ ...failed, needsOwner: true }, book);
    expect(book.active("notes")!.failCount).toBe(0);
    learnFromDesktopRun(failed, book);
    learnFromDesktopRun(failed, book);
    expect(book.active("notes")).toBeNull();
  });
});

describe("focus recall", () => {
  it("is offered when the app takes focus, by exe, name or window title, and not for another app", () => {
    const { book } = setup();
    book.observeRun(good());
    book.observeRun(good());
    for (const window of [
      { exe: "notepad.exe" },
      { name: "Notepad" },
      { title: "Untitled - Notepad" },
    ]) {
      expect(book.onAppFocus(window)?.appId).toBe("notes");
    }
    expect(book.onAppFocus({ exe: "calc.exe" })).toBeNull();
    expect(book.recall("notes")!.line).toMatch(/^Runbook for Notepad \(verified 2 steps\)/);
  });

  it("a verified two-run sequence on the fake desktop becomes a runbook and the next launch recalls it", async () => {
    const { book } = setup();
    const run = async (request = "launch Notepad\nfocus Notepad") => {
      const report = await runComputerUse({
        request,
        level: "full",
        halted: false,
        source: "task",
        desktop: createFakeDesktop({ windows: [] }),
      });
      learnFromDesktopRun(
        {
          request,
          done: report.evidence.map((item) => item.done),
          checked: report.evidence.map((item) => item.checked),
          ok: report.ok,
          needsOwner: report.needsOwner,
          promptAuthor: "owner",
          planned: ["launch Notepad", "focus Notepad"],
        },
        book,
      );
      return report;
    };
    const first = await run();
    expect(first.ok).toBe(true);
    expect(first.lines.join("\n")).not.toContain("Runbook for");
    await run();
    expect(book.active("notes")?.steps).toEqual(STEPS);
    const third = await run();
    expect(third.lines.some((line) => line.startsWith("Runbook for Notepad"))).toBe(true);
    // The recalled line comes before the result line, so the summary stays the last line.
    expect(third.lines[third.lines.length - 1]).toMatch(/^Done\./);
  });
});

describe("forgetting", () => {
  it("removes the row, the memory row, the kernel copy and the file", async () => {
    const { world, book } = setup();
    book.observeRun(good());
    book.observeRun(good());
    await book.sync();
    expect(book.forget("notes")).toBe(1);
    await book.sync();
    await book.mirror();
    expect(book.list()).toHaveLength(0);
    expect(world.kernel.get("runbooks")!.size).toBe(0);
    expect(world.mirrored.runbooks).toEqual([]);
    expect(memory.getSnapshot().items.some((item) => item.tags.includes("runbook:notes"))).toBe(
      false,
    );
    const restarted = new RunbookBook({ ...world.deps, now: () => T });
    expect(restarted.list()).toHaveLength(0);
  });
});
