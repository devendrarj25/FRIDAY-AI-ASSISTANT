/**
 * A due commitment is offered once, by the digest job, through the notification centre: not before it is due, not when
 * Stop everything is on, not when sounds are muted (do not disturb), never twice, never when closed or expired. The
 * whole path: "kal 5 baje Rahul ko call yaad dilana" read from a turn, kept across a restart, offered at its time,
 * closed by "ho gaya".
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CommitmentBook, setCommitmentBookForTests } from "../../src/lib/friday/brain/commitments";
import { captureTurnMemory } from "../../src/lib/friday/brain/memory-capture";
import { observeOpenLoops, resetOpenLoops } from "../../src/lib/friday/brain/open-loops";
import { PeopleMemory, setPeopleMemoryForTests } from "../../src/lib/friday/brain/people-memory";
import { notifications } from "../../src/lib/friday/notifications";
import { preferences } from "../../src/lib/friday/preferences";
import { deliverDueCommitments } from "../../src/lib/friday/proactive-digest";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { backgroundTasks } from "../../src/lib/friday/self/background-tasks";
import { RunbookBook, setRunbookBookForTests } from "../../src/lib/friday/self/runbooks";
import { makeTableWorld } from "./helpers/memory-tables-world";

const HOUR = 3_600_000;
const T0 = new Date(2026, 11, 13, 10, 0, 0).getTime();
const SAID = "kal 5 baje Rahul ko call yaad dilana";
const offered = (id: string) =>
  notifications.getSnapshot().items.filter((item) => item.id === `commitment:${id}`).length;

function setup() {
  const world = makeTableWorld();
  const clock = { now: T0 };
  const make = () => new CommitmentBook({ ...world.deps, now: () => clock.now });
  const book = make();
  setCommitmentBookForTests(book);
  return { world, clock, book, make };
}

beforeEach(() => {
  notifications.clear();
  resetOpenLoops();
  autonomy.update({ halted: false, approvalLevel: "balanced" });
  preferences.setToggle("doNotDisturb", false);
});

afterEach(() => {
  setCommitmentBookForTests(null);
  setPeopleMemoryForTests(null);
  setRunbookBookForTests(null);
  preferences.setToggle("doNotDisturb", false);
  autonomy.update({ halted: false, approvalLevel: "balanced" });
});

describe("offering a due commitment", () => {
  it("offers it once, at its time, through the notification centre", () => {
    const { book } = setup();
    const row = book.captureFromUtterance(SAID, T0)!;
    expect(deliverDueCommitments(T0 + HOUR, book)).toEqual({
      delivered: false,
      reason: "nothing due",
    });
    const out = deliverDueCommitments(row.dueAt! + 60_000, book);
    expect(out).toMatchObject({ delivered: true, ids: [row.id] });
    expect(offered(row.id)).toBe(1);
    expect(book.list()[0]!.surfacedAt).toBe(row.dueAt! + 60_000);
    expect(deliverDueCommitments(row.dueAt! + 120_000, book)).toEqual({
      delivered: false,
      reason: "nothing due",
    });
    expect(offered(row.id)).toBe(1);
  });

  it("waits while Stop everything is on and is offered, still once, after it is off", () => {
    const { book } = setup();
    const row = book.captureFromUtterance(SAID, T0)!;
    const due = row.dueAt! + 1000;
    autonomy.update({ halted: true });
    expect(deliverDueCommitments(due, book)).toEqual({ delivered: false, reason: "halted" });
    expect(offered(row.id)).toBe(0);
    expect(book.list()[0]!.surfacedAt).toBeNull();
    autonomy.update({ halted: false });
    expect(deliverDueCommitments(due + 1000, book)).toMatchObject({ delivered: true });
    expect(deliverDueCommitments(due + 2000, book)).toMatchObject({ delivered: false });
    expect(offered(row.id)).toBe(1);
  });

  it("waits while sounds are muted (do not disturb) and while the digest is switched off", () => {
    const { book } = setup();
    const row = book.captureFromUtterance(SAID, T0)!;
    const due = row.dueAt! + 1000;
    preferences.setToggle("doNotDisturb", true);
    expect(deliverDueCommitments(due, book)).toEqual({ delivered: false, reason: "muted" });
    expect(offered(row.id)).toBe(0);
    preferences.setToggle("doNotDisturb", false);
    preferences.setToggle("proactiveDigest", false);
    expect(deliverDueCommitments(due, book)).toEqual({ delivered: false, reason: "switched off" });
    preferences.setToggle("proactiveDigest", true);
    expect(deliverDueCommitments(due, book)).toMatchObject({ delivered: true });
  });

  it("still offers a reminder the owner set at the Ask every time level, and never a closed or expired one", () => {
    const { book } = setup();
    autonomy.update({ approvalLevel: "strict" });
    const row = book.captureFromUtterance(SAID, T0)!;
    const closed = book.add({ text: "closed one", dueAt: T0 + 1000 }, T0)!;
    const lapsed = book.add({ text: "lapsed one", dueAt: T0 + 1000, expiresAt: T0 + 2000 }, T0)!;
    book.closeMatching("closed one", T0 + 500);
    const out = deliverDueCommitments(row.dueAt! + 1000, book);
    expect(out).toMatchObject({ delivered: true, ids: [row.id] });
    expect(offered(closed.id)).toBe(0);
    expect(offered(lapsed.id)).toBe(0);
    expect(book.list("expired").map((r) => r.id)).toContain(lapsed.id);
  });
});

describe("kal 5 baje Rahul ko call yaad dilana, end to end", () => {
  it("persists across a restart, is offered once at its time, and closes on ho gaya", async () => {
    const { world, clock, book, make } = setup();
    setPeopleMemoryForTests(new PeopleMemory({ ...world.deps, now: () => clock.now }));
    captureTurnMemory(
      { prompt: "Rahul meri bhabhi hai", taskId: "t0", now: T0 },
      { incognito: false },
    );
    observeOpenLoops([{ role: "user", text: SAID }]);
    const row = book.list()[0]!;
    expect(row).toMatchObject({ text: "Rahul ko call", status: "open", who: "Rahul" });
    expect(row.dueAt).toBeGreaterThan(T0);
    expect(row.expiresAt).toBeGreaterThan(row.dueAt!);
    await book.sync();

    // The app restarts: a new book over the same saved state.
    const again = make();
    setCommitmentBookForTests(again);
    expect(again.list().map((r) => r.id)).toEqual([row.id]);
    expect(again.list()[0]!.dueAt).toBe(row.dueAt);
    // The turn is read again after the restart: still one commitment.
    observeOpenLoops([{ role: "user", text: SAID }]);
    expect(again.list()).toHaveLength(1);

    expect(deliverDueCommitments(row.dueAt! - 1, again)).toMatchObject({ delivered: false });
    expect(deliverDueCommitments(row.dueAt! + 1, again)).toMatchObject({ delivered: true });
    expect(deliverDueCommitments(row.dueAt! + 2, again)).toMatchObject({ delivered: false });
    expect(offered(row.id)).toBe(1);

    clock.now = row.dueAt! + 60_000;
    captureTurnMemory({ prompt: "ho gaya", taskId: "t1", now: clock.now }, { incognito: false });
    expect(again.list()[0]).toMatchObject({ status: "done", closedAt: clock.now });
    expect(again.due(clock.now + HOUR)).toHaveLength(0);
  });

  it("the digest job (the shared poller) carries it, with the people, reminders and runbooks synced first", async () => {
    const { world, book } = setup();
    setPeopleMemoryForTests(new PeopleMemory({ ...world.deps }));
    setRunbookBookForTests(new RunbookBook({ ...world.deps }));
    const row = book.add({ text: "poller reminder", dueAt: Date.now() - 1000 }, Date.now() - HOUR)!;
    (globalThis as unknown as { document: unknown }).document = {
      hidden: false,
      hasFocus: () => true,
      fullscreenElement: null,
      addEventListener: () => undefined,
    };
    try {
      const run = await backgroundTasks.runNow("digest");
      expect(run?.ok).toBe(true);
      expect(offered(row.id)).toBe(1);
      expect(world.calls).toContain("memstore.commitments.upsert");
    } finally {
      delete (globalThis as unknown as { document?: unknown }).document;
    }
  });
});
