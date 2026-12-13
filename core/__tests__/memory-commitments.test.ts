/**
 * The commitment book: "kal 5 baje Rahul ko call yaad dilana" becomes a row with a due time and a 30-day expiry that
 * survives a restart (the saved state, and the kernel copy when the saved state is gone), it closes on "ho gaya", an
 * open one expires, and a closed one is archived once the review window has passed. All on an injected clock.
 */
import { describe, expect, it } from "vitest";

import {
  COMMITMENT_REVIEW_MS,
  COMMITMENT_TTL_MS,
  CommitmentBook,
  commitmentRow,
  promisesIn,
  reminderSubject,
} from "../../src/lib/friday/brain/commitments";
import { makeTableWorld } from "./helpers/memory-tables-world";

const DAY = 86_400_000;
const T0 = new Date(2026, 11, 13, 10, 0, 0).getTime();
const SAID = "kal 5 baje Rahul ko call yaad dilana";

function book(world = makeTableWorld(), clock = { now: T0 }) {
  return { world, clock, book: new CommitmentBook({ ...world.deps, now: () => clock.now }) };
}

describe("a reminder becomes a commitment", () => {
  it("keeps the subject, the due time of tomorrow and a 30 day expiry", () => {
    const { book: b } = book();
    const row = b.captureFromUtterance(SAID, T0)!;
    expect(row.text).toBe("Rahul ko call");
    expect(row.status).toBe("open");
    const due = new Date(row.dueAt!);
    expect(due.getDate()).toBe(14);
    expect([5, 17]).toContain(due.getHours());
    expect(row.expiresAt).toBe(T0 + COMMITMENT_TTL_MS);
    expect(row.surfacedAt).toBeNull();
  });

  it("strips the time words and the remind phrase from the subject", () => {
    expect(reminderSubject("remind me to pay the rent at 6 pm")).toBe("pay the rent");
    expect(reminderSubject("kal subah 8 baje doodh lena yaad dilana")).toBe("doodh lena");
  });

  it("ignores a sentence that asks for no reminder, and one that is far too long", () => {
    const { book: b } = book();
    expect(b.captureFromUtterance("kal Rahul se milna hai", T0)).toBeNull();
    expect(b.captureFromUtterance(`yaad dilana ${"x ".repeat(300)}`, T0)).toBeNull();
    expect(b.list()).toHaveLength(0);
  });

  it("stores the same sentence once, even when the history is read again after it was closed", () => {
    const { book: b } = book();
    const first = b.captureFromUtterance(SAID, T0)!;
    expect(b.captureFromUtterance(SAID, T0 + 5)!.id).toBe(first.id);
    b.closeFromUtterance("Rahul ko call ho gaya", T0 + 10);
    expect(b.captureFromUtterance(SAID, T0 + 20)!.id).toBe(first.id);
    expect(b.list()).toHaveLength(1);
    expect(b.list()[0]!.status).toBe("done");
  });

  it("keeps promisesIn pure", () => {
    expect(promisesIn("Sure. I will remind you tomorrow about the form.")).toHaveLength(1);
    expect(promisesIn("> I will remind you tomorrow")).toHaveLength(0);
  });
});

describe("it survives a restart", () => {
  it("is read back from the saved state by a new book", () => {
    const { world, book: b } = book();
    const row = b.captureFromUtterance(SAID, T0)!;
    const again = new CommitmentBook({ ...world.deps, now: () => T0 + 1 });
    expect(again.list().map((r) => r.id)).toEqual([row.id]);
    expect(again.list()[0]!.dueAt).toBe(row.dueAt);
  });

  it("is rebuilt from the kernel copy when the saved state was lost", async () => {
    const { world, book: b } = book();
    const row = b.captureFromUtterance(SAID, T0)!;
    await b.sync();
    expect(world.kernel.get("commitments")!.get(row.id)).toMatchObject({
      text: "Rahul ko call",
      status: "open",
      due_at: row.dueAt,
    });
    world.saved.clear();
    const fresh = new CommitmentBook({ ...world.deps, now: () => T0 + 2 });
    expect(fresh.list()).toHaveLength(0);
    await fresh.sync();
    expect(fresh.list()[0]).toMatchObject({ id: row.id, text: "Rahul ko call", dueAt: row.dueAt });
  });

  it("replays a write the kernel missed when it answers again", async () => {
    const { world, book: b } = book();
    world.state.down = true;
    const row = b.captureFromUtterance(SAID, T0)!;
    expect(await b.sync()).toBeUndefined();
    expect(world.kernel.get("commitments")?.size ?? 0).toBe(0);
    world.state.down = false;
    await b.sync();
    expect(world.kernel.get("commitments")!.has(row.id)).toBe(true);
  });
});

describe("due, surfaced, closed", () => {
  it("is due only at its time, offered once, never when expired", () => {
    const { book: b } = book();
    const row = b.captureFromUtterance(SAID, T0)!;
    expect(b.due(T0 + 1000)).toHaveLength(0);
    expect(b.due(row.dueAt! + 1)).toHaveLength(1);
    b.markSurfaced(row.id, row.dueAt! + 1);
    expect(b.due(row.dueAt! + 60_000)).toHaveLength(0);
    const other = b.add({ text: "second", dueAt: T0 + 1000, expiresAt: T0 + 2000 }, T0)!;
    expect(b.due(T0 + 3000).map((r) => r.id)).not.toContain(other.id);
  });

  it("closes on ho gaya: by name, or the last one offered when the sentence names none", () => {
    const { book: b } = book();
    const call = b.captureFromUtterance(SAID, T0)!;
    const milk = b.captureFromUtterance("kal doodh lena yaad dilana", T0)!;
    expect(b.closeFromUtterance("ho gaya", T0 + 1)).toHaveLength(0);
    b.markSurfaced(milk.id, T0 + 2);
    expect(b.closeFromUtterance("ho gaya", T0 + 3).map((r) => r.id)).toEqual([milk.id]);
    const closed = b.closeFromUtterance("Rahul ko call done", T0 + 4);
    expect(closed.map((r) => r.id)).toEqual([call.id]);
    expect(b.list("done")).toHaveLength(2);
    expect(b.list("done")[0]!.closedAt).toBeGreaterThan(0);
  });

  it("can be dropped by the owner", () => {
    const { book: b } = book();
    const row = b.captureFromUtterance(SAID, T0)!;
    expect(b.drop(row.id, T0 + 1)!.status).toBe("dropped");
    expect(b.drop(row.id, T0 + 2)).toBeNull();
  });
});

describe("review", () => {
  it("expires an open row past its expiry and archives a closed one after the review window", () => {
    const { world, book: b } = book();
    const open = b.add({ text: "never closed" }, T0)!;
    const done = b.captureFromUtterance(SAID, T0)!;
    b.closeFromUtterance("Rahul ko call ho gaya", T0 + DAY);
    expect(b.review(T0 + DAY)).toEqual({ expired: 0, archived: 0 });
    const late = T0 + DAY + COMMITMENT_REVIEW_MS + 1;
    expect(b.review(late)).toEqual({ expired: 0, archived: 1 });
    expect(b.list().map((r) => r.id)).toEqual([open.id]);
    expect(b.archive().map((r) => r.id)).toEqual([done.id]);
    expect(b.review(T0 + COMMITMENT_TTL_MS + 1)).toEqual({ expired: 1, archived: 0 });
    expect(b.list("expired").map((r) => r.id)).toEqual([open.id]);
    // The archived sentence is still known, so reading the old turn again does not bring it back.
    expect(b.captureFromUtterance(SAID, late)!.id).toBe(done.id);
    expect(b.list().map((r) => r.id)).not.toContain(done.id);
    expect(world.saved.has("friday.memory.commitments.archive.v1")).toBe(true);
  });
});

describe("forgetting", () => {
  it("removes the rows, the archive and the kernel copy", async () => {
    const { world, book: b } = book();
    const row = b.captureFromUtterance(SAID, T0)!;
    await b.sync();
    expect(b.forgetAll()).toBe(1);
    await b.sync();
    expect(b.list()).toHaveLength(0);
    expect(world.kernel.get("commitments")!.has(row.id)).toBe(false);
    expect(commitmentRow({ id: "x", text: "y", status: "bogus" })).toBeNull();
  });
});
