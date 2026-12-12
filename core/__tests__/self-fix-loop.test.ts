/**
 * The fix loop as one governance item: writable set, check on a copy, apply with a kept restore point, verify,
 * rollback. Fakes stand in for the kernel's dev.check and for the self-maintenance bridge; the queue, the
 * dial and Stop everything are the real ones.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { governance } from "../../src/lib/friday/self/governance";
import { buildFixAction, type FixDeps } from "../../src/lib/friday/self/own-work";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return;
    await tick();
  }
  throw new Error("timed out");
}

const DIFF =
  "--- a/src/lib/friday/brain/pc-awareness.ts\n+++ b/src/lib/friday/brain/pc-awareness.ts\n";
const PATHS = ["src/lib/friday/brain/pc-awareness.ts"];

function fakes(over: Partial<FixDeps> = {}) {
  const calls: string[] = [];
  const deps: FixDeps = {
    checkOnCopy: async () => {
      calls.push("check");
      return { ok: true, verdict: "fixed" };
    },
    apply: async () => {
      calls.push("apply");
      return { ok: true, detail: "applied", backup: "backup-1" };
    },
    verify: async () => {
      calls.push("verify");
      return { ok: true, detail: "health ok" };
    },
    rollback: async (backup) => {
      calls.push(`rollback:${backup}`);
      return { ok: true, detail: "restored" };
    },
    ...over,
  };
  return { deps, calls };
}

const action = (deps: FixDeps, paths = PATHS, id = "fix-1") => ({
  id,
  ...buildFixAction(
    {
      goal: "fix the reader",
      title: "Fix: reader",
      rationale: "test",
      risk: "review",
      paths,
      diff: DIFF,
      level: () => autonomy.getSnapshot().approvalLevel,
      halted: () => autonomy.getSnapshot().halted,
      now: () => Date.now(),
    },
    deps,
  ),
});

beforeEach(() => {
  governance.resetForTests();
  autonomy.reset();
});
afterEach(() => {
  governance.resetForTests();
  autonomy.reset();
});

describe("Balanced asks before anything is written", () => {
  it("checks on a copy first, waits for the owner, then applies, verifies and keeps the undo handle", async () => {
    const { deps, calls } = fakes();
    const settled = governance.submit(action(deps));
    await waitFor(() => governance.get("fix-1")?.stage === "waiting-approval");
    expect(calls).toEqual(["check"]);
    governance.decide("fix-1", true);
    const item = await settled;
    expect(item.stage).toBe("completed");
    expect(calls).toEqual(["check", "apply", "verify"]);
    expect(item.checkpoint).toBe("backup-1");
    expect(item.autoApproved).toBeUndefined();
    expect(item.logs.map((row) => row.line).join(" | ")).toMatch(
      /dry-run passed.*applied.*verified/,
    );
  });

  it("writes nothing when the owner says no", async () => {
    const { deps, calls } = fakes();
    const settled = governance.submit(action(deps));
    await waitFor(() => governance.get("fix-1")?.stage === "waiting-approval");
    governance.decide("fix-1", false);
    expect((await settled).stage).toBe("rejected");
    expect(calls).toEqual(["check"]);
  });
});

describe("a failing check blocks the write", () => {
  it.each(["regressed", "unchanged-fail", "fails"])(
    "a %s verdict never reaches apply",
    async (verdict) => {
      const { deps, calls } = fakes({
        checkOnCopy: async () => ({ ok: true, verdict }),
      });
      const item = await governance.submit(action(deps));
      expect(item.stage).toBe("failed");
      expect(calls).not.toContain("apply");
    },
  );

  it("an unusable check result blocks it too", async () => {
    const { deps, calls } = fakes({ checkOnCopy: async () => ({ ok: false, error: "no copy" }) });
    const item = await governance.submit(action(deps));
    expect(item.stage).toBe("failed");
    expect(item.error).toBe("no copy");
    expect(calls).toEqual([]);
  });
});

describe("a failed verify rolls back to the kept restore point", () => {
  it("restores through the handle and ends rolled back", async () => {
    autonomy.update({ approvalLevel: "full" });
    const { deps, calls } = fakes({
      verify: async () => ({ ok: false, detail: "health check failed" }),
    });
    const item = await governance.submit(action(deps));
    expect(item.stage).toBe("rolled-back");
    expect(calls).toEqual(["check", "apply", "rollback:backup-1"]);
    expect(item.logs.some((row) => /rollback restored/.test(row.line))).toBe(true);
  });

  it("a failed apply with no restore point says so instead of pretending to undo", async () => {
    autonomy.update({ approvalLevel: "full" });
    const { deps } = fakes({ apply: async () => ({ ok: false, detail: "locked file" }) });
    const item = await governance.submit(action(deps));
    expect(item.stage).toBe("failed");
    expect(item.logs.some((row) => /no backup reference/.test(row.line))).toBe(true);
  });
});

describe("what is never written, at any dial", () => {
  it.each(["strict", "balanced", "trusted", "full"] as const)(
    "a protected policy file is refused at %s",
    async (level) => {
      autonomy.update({ approvalLevel: level });
      const { deps, calls } = fakes();
      const item = await governance.submit(
        action(deps, ["src/lib/friday/self/governance.ts"], `p-${level}`),
      );
      expect(item.stage).toBe("failed");
      expect(calls).toEqual([]);
      expect(item.error).toMatch(/not writable/);
    },
  );

  it("a test file is refused, so a failing test cannot be edited away", async () => {
    autonomy.update({ approvalLevel: "full" });
    const { deps, calls } = fakes();
    const item = await governance.submit(action(deps, ["core/__tests__/pc-inventory.test.ts"]));
    expect(item.stage).toBe("failed");
    expect(calls).toEqual([]);
  });
});

describe("Full runs inside a bounded grant, and Stop everything outranks it", () => {
  it("applies without a prompt at Full and marks the item auto-approved", async () => {
    autonomy.update({ approvalLevel: "full" });
    const { deps, calls } = fakes();
    const item = await governance.submit(action(deps));
    expect(item.stage).toBe("completed");
    expect(item.autoApproved).toBe(true);
    expect(calls).toEqual(["check", "apply", "verify"]);
  });

  it("does nothing when Stop everything is on", async () => {
    autonomy.update({ approvalLevel: "full", halted: true });
    const { deps, calls } = fakes();
    const item = await governance.submit(action(deps));
    expect(item.stage).toBe("failed");
    expect(calls).toEqual([]);
  });

  it("stops before verify when Stop everything is thrown after the apply", async () => {
    autonomy.update({ approvalLevel: "full" });
    const { deps, calls } = fakes({
      apply: async () => {
        autonomy.update({ halted: true });
        return { ok: true, detail: "applied", backup: "backup-9" };
      },
    });
    const item = await governance.submit(action(deps));
    expect(calls).toEqual(["check", "rollback:backup-9"]);
    expect(item.stage).toBe("rolled-back");
  });
});
