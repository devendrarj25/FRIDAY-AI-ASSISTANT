/**
 * A retrying node waits its retryDelayMs before it runs again. The clock is fake: no test waits for real time.
 * Pause and cancel still act at once during the wait, and the wait the failure itself asked for (recovery.delayMs)
 * beats the generic backoff.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { autonomy } from "../../src/lib/friday/self/autonomy";
import {
  configureTaskGraph,
  resetTaskGraphStore,
  TaskGraphEngine,
  withRetryDelayScale,
} from "../../src/lib/friday/self/task-graph";

let engine: TaskGraphEngine;
let tries = 0;

/** A runner whose first attempt fails with `firstError` and whose later attempts succeed. */
function failOnce(firstError = "not yet"): void {
  engine.registerRunner("goal", async () => {
    tries += 1;
    if (tries === 1) return { ok: false, result: firstError };
    return { result: "done", checked: true };
  });
}

const submit = () =>
  engine.submit("check the report", {
    maxAttempts: 3,
    nodes: [{ title: "check report", instruction: "check the report" }],
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-05T10:00:00Z"));
  resetTaskGraphStore();
  autonomy.reset();
  tries = 0;
  engine = new TaskGraphEngine();
});

afterEach(() => {
  configureTaskGraph({ retryDelayScale: 1 });
  vi.useRealTimers();
  vi.restoreAllMocks();
  autonomy.reset();
});

describe("a retrying node waits its delay", () => {
  it("does not re-run a retrying node before retryDelayMs", async () => {
    failOnce();
    const { id } = submit();
    await vi.advanceTimersByTimeAsync(0);
    const node = engine.get(id)!.nodes[0]!;
    expect(tries).toBe(1);
    expect(node.state).toBe("retrying");
    expect(node.retryDelayMs).toBe(2000);
    await vi.advanceTimersByTimeAsync(1999);
    expect(tries).toBe(1);
    expect(engine.get(id)!.nodes[0]!.state).toBe("retrying");
  });

  it("runs it after the delay", async () => {
    failOnce();
    const { id } = submit();
    await vi.advanceTimersByTimeAsync(2000);
    expect(tries).toBe(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.get(id)!.state).toBe("completed");
  });

  it("pause and cancel act during the delay", async () => {
    failOnce();
    const paused = submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.get(paused.id)!.nodes[0]!.state).toBe("retrying");
    engine.pause(paused.id);
    expect(engine.get(paused.id)!.state).toBe("paused");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tries).toBe(1);
    engine.resume(paused.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.get(paused.id)!.state).toBe("completed");
    expect(tries).toBe(2);

    tries = 0;
    const cancelled = submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.get(cancelled.id)!.nodes[0]!.state).toBe("retrying");
    engine.cancel(cancelled.id);
    expect(engine.get(cancelled.id)!.state).toBe("cancelled");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tries).toBe(1);
    expect(engine.get(cancelled.id)!.state).toBe("cancelled");
  });

  it("uses recovery.delayMs when the failure asked for a wait", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    failOnce("ECONNRESET while calling the tool");
    const { id } = submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.get(id)!.nodes[0]!.retryDelayMs).toBe(1600);
    await vi.advanceTimersByTimeAsync(1599);
    expect(tries).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(tries).toBe(2);
  });

  it("another graph is not held up while one waits for its delay", async () => {
    failOnce();
    const slow = submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.get(slow.id)!.nodes[0]!.state).toBe("retrying");
    const other = engine.submit("tidy desk", {
      nodes: [{ title: "tidy desk", instruction: "tidy the desk" }],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.get(other.id)!.state).toBe("completed");
    expect(tries).toBe(2);
  });

  it("a delay scale of 0 retries at once but still records the delay", async () => {
    configureTaskGraph({ retryDelayScale: 0 });
    failOnce();
    const { id } = submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(tries).toBe(2);
    expect(engine.get(id)!.state).toBe("completed");
    expect(engine.get(id)!.nodes[0]!.retryDelayMs).toBe(2000);
  });
});

/** One node per graph; the node title picks the script. A "flaky" title fails its first call and then succeeds. */
const calls = new Map<string, number>();
const oneNode = (title: string) =>
  engine.submit(title, {
    maxAttempts: 3,
    nodes: [{ title, instruction: title.toLowerCase() }],
  });

describe("held graphs never stall or lose the others", () => {
  beforeEach(() => {
    calls.clear();
  });

  it("runs a queued graph while another graph waits for its retry delay", async () => {
    engine.registerRunner("goal", async ({ node }) => {
      const n = (calls.get(node.title) ?? 0) + 1;
      calls.set(node.title, n);
      if (node.title === "flaky A" && n === 1) return { ok: false, result: "not yet" };
      return { result: "done", checked: true };
    });
    const a = oneNode("flaky A");
    const b = oneNode("steady B");
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.get(b.id)!.state).toBe("completed");
    expect(engine.get(a.id)!.nodes[0]!.state).toBe("retrying");
    expect(calls.get("flaky A")).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(engine.get(a.id)!.state).toBe("completed");
  });

  it("retries the third held graph", async () => {
    engine.registerRunner("goal", async ({ node }) => {
      const n = (calls.get(node.title) ?? 0) + 1;
      calls.set(node.title, n);
      if (n === 1) return { ok: false, result: "not yet" };
      return { result: "done", checked: true };
    });
    // Held until 2.0 s, 2.5 s and 3.0 s after the first submit, nothing else open.
    const first = oneNode("flaky one");
    await vi.advanceTimersByTimeAsync(500);
    const second = oneNode("flaky two");
    await vi.advanceTimersByTimeAsync(500);
    const third = oneNode("flaky three");
    await vi.advanceTimersByTimeAsync(0);
    for (const row of [first, second, third]) {
      expect(engine.get(row.id)!.nodes[0]!.state).toBe("retrying");
    }
    await vi.advanceTimersByTimeAsync(4000);
    expect([...calls.values()]).toEqual([2, 2, 2]);
    for (const row of [first, second, third]) {
      expect(engine.get(row.id)!.state).toBe("completed");
    }
  });

  it("does not lose a retry timer that fires while another graph is pumping", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    engine.registerRunner("goal", async ({ node }) => {
      const n = (calls.get(node.title) ?? 0) + 1;
      calls.set(node.title, n);
      if (node.title === "Send the weekly mail") {
        await gate;
        return { ok: false, result: "connection reset by peer" };
      }
      if (n === 1) return { ok: false, result: "not yet" };
      return { result: "done", checked: true };
    });
    const a = oneNode("flaky A");
    await vi.advanceTimersByTimeAsync(1500);
    const mail = oneNode("Send the weekly mail");
    // A's timer (2.0 s) fires while the mail step is still running: that wake-up must survive.
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.get("flaky A")).toBe(1);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.get(mail.id)!.nodes[0]!.state).toBe("waiting");
    expect(calls.get("flaky A")).toBe(2);
    expect(engine.get(a.id)!.state).toBe("completed");
  });

  it("retries a graph whose wait is zero after the due check instead of failing it", async () => {
    engine.registerRunner("goal", async ({ node }) => {
      const n = (calls.get(node.title) ?? 0) + 1;
      calls.set(node.title, n);
      if (n === 1) return { ok: false, result: "not yet" };
      return { result: "done", checked: true };
    });
    const a = oneNode("flaky A");
    await vi.advanceTimersByTimeAsync(0);
    const retryAt = engine.get(a.id)!.nodes[0]!.retryAt!;
    // The clock ticks 1 ms per read: the two due checks of the step (reads 2 and 3) still see the delay,
    // the wait computed right after (read 4) is zero.
    let reads = 0;
    vi.spyOn(Date, "now").mockImplementation(() => {
      reads += 1;
      return retryAt - 4 + reads;
    });
    (engine as unknown as { heldUntil: Map<string, number> }).heldUntil.clear();
    await engine.pump();
    vi.restoreAllMocks();
    expect(engine.get(a.id)!.state).not.toBe("failed");
    expect(calls.get("flaky A")).toBe(2);
  });
});

describe("a retry delay is a per-engine setting", () => {
  it("an engine with its own scale retries at once while another keeps its delay", async () => {
    const quick = new TaskGraphEngine({ retryDelayScale: 0 });
    const shared = engine;
    for (const target of [quick, shared]) {
      let n = 0;
      target.registerRunner("goal", async () => {
        n += 1;
        return n === 1 ? { ok: false, result: "not yet" } : { result: "done", checked: true };
      });
    }
    const q = quick.submit("check", {
      maxAttempts: 3,
      nodes: [{ title: "check", instruction: "check" }],
    });
    const s = shared.submit("check", {
      maxAttempts: 3,
      nodes: [{ title: "check", instruction: "check" }],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(quick.get(q.id)!.state).toBe("completed");
    expect(shared.get(s.id)!.nodes[0]!.state).toBe("retrying");
  });

  it("engines built inside withRetryDelayScale keep that scale, the module value is untouched", async () => {
    let scoped!: TaskGraphEngine;
    await withRetryDelayScale(0, async () => {
      scoped = new TaskGraphEngine();
    });
    const after = new TaskGraphEngine();
    for (const target of [scoped, after]) {
      let n = 0;
      target.registerRunner("goal", async () => {
        n += 1;
        return n === 1 ? { ok: false, result: "not yet" } : { result: "done", checked: true };
      });
    }
    const a = scoped.submit("check", {
      maxAttempts: 3,
      nodes: [{ title: "check", instruction: "check" }],
    });
    const b = after.submit("check", {
      maxAttempts: 3,
      nodes: [{ title: "check", instruction: "check" }],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(scoped.get(a.id)!.state).toBe("completed");
    expect(after.get(b.id)!.nodes[0]!.state).toBe("retrying");
  });
});

describe("an owner graph that waits for its retry delay still counts as owner work", () => {
  beforeEach(() => {
    calls.clear();
  });

  it("an owner graph waiting for its retry delay keeps idle graphs from starting", async () => {
    const order: string[] = [];
    engine.registerRunner("goal", async ({ node }) => {
      const n = (calls.get(node.title) ?? 0) + 1;
      calls.set(node.title, n);
      order.push(`${node.title}#${n}`);
      if (node.title === "owner flaky" && n === 1) return { ok: false, result: "not yet" };
      return { result: "done", checked: true };
    });
    const owner = oneNode("owner flaky");
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.get(owner.id)!.nodes[0]!.state).toBe("retrying");
    // The idle grace is long over (the engine saw no owner message), so only the held owner graph keeps it out.
    const idle = engine.submit("idle tidy", {
      priority: "idle",
      nodes: [{ title: "idle tidy", instruction: "idle tidy" }],
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(order).toEqual(["owner flaky#1"]);
    expect(engine.get(idle.id)!.state).not.toBe("completed");
    await vi.advanceTimersByTimeAsync(1500);
    expect(engine.get(owner.id)!.state).toBe("completed");
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["owner flaky#1", "owner flaky#2", "idle tidy#1"]);
    expect(engine.get(idle.id)!.state).toBe("completed");
  });
});

describe("Stop and cancel clear the hold and its timer", () => {
  const failFirst = () => {
    engine.registerRunner("goal", async ({ node }) => {
      const n = (calls.get(node.title) ?? 0) + 1;
      calls.set(node.title, n);
      if (n === 1) return { ok: false, result: "not yet" };
      return { result: "done", checked: true };
    });
  };
  beforeEach(() => {
    calls.clear();
  });

  it("Stop everything while a graph is held starts nothing when the hold ends", async () => {
    failFirst();
    const held = oneNode("held one");
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.get(held.id)!.nodes[0]!.state).toBe("retrying");
    autonomy.update({ halted: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.get("held one")).toBe(1);
    expect(engine.get(held.id)!.state).not.toBe("failed");
    expect(engine.get(held.id)!.nodes[0]!.state).not.toBe("failed");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancelling a held graph clears its hold and the retry timer", async () => {
    failFirst();
    const only = oneNode("held only");
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    engine.cancel(only.id);
    expect(vi.getTimerCount()).toBe(0);
    expect((engine as unknown as { heldUntil: Map<string, number> }).heldUntil.size).toBe(0);
  });

  it("cancelling one held graph keeps the timer of the others", async () => {
    failFirst();
    const first = oneNode("held first");
    await vi.advanceTimersByTimeAsync(500);
    const second = oneNode("held second");
    await vi.advanceTimersByTimeAsync(0);
    engine.cancel(first.id);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(4000);
    expect(engine.get(second.id)!.state).toBe("completed");
    expect(calls.get("held first")).toBe(1);
  });

  it("a cancelled held graph never runs its node after the delay", async () => {
    failFirst();
    const only = oneNode("held cancelled");
    await vi.advanceTimersByTimeAsync(0);
    engine.cancel(only.id);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.get("held cancelled")).toBe(1);
    expect(engine.get(only.id)!.state).toBe("cancelled");
  });

  it("dispose clears every timer and hold, and a later pump starts nothing", async () => {
    failFirst();
    oneNode("held a");
    await vi.advanceTimersByTimeAsync(300);
    oneNode("held b");
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect((engine as unknown as { heldUntil: Map<string, number> }).heldUntil.size).toBe(0);
    await engine.pump();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.get("held a")).toBe(1);
    expect(calls.get("held b")).toBe(1);
  });
});
