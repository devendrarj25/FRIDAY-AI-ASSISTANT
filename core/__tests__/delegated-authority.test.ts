/**
 * The delegated grant behind Full autonomy: bounded, expiring, step by step, revalidated each time, and halted
 * by Stop everything. Below Full there is no grant at all.
 */
import { describe, expect, it } from "vitest";
import {
  FIX_GRANT_MAX_MS,
  issueDelegatedGrant,
  spendGrantStep,
} from "../../src/lib/friday/self/autonomy";
import { buildFixAction } from "../../src/lib/friday/self/own-work";

const base = {
  goal: "tidy the pc-awareness reader",
  payload: "--- a/x\n+++ b/x\n",
  paths: ["src/lib/friday/brain/pc-awareness.ts"],
  level: "full" as const,
  halted: false,
  now: 1_000_000,
};
const here = (now: number, extra = {}) => ({
  now,
  halted: false,
  payload: base.payload,
  paths: base.paths,
  ...extra,
});

function issue(over: Partial<Parameters<typeof issueDelegatedGrant>[0]> = {}) {
  const made = issueDelegatedGrant({ ...base, ...over });
  if (!made.ok) throw new Error(made.reason);
  return made.grant;
}

describe("issuing a grant", () => {
  it("is Full only, never below it", () => {
    for (const level of ["strict", "balanced", "trusted"] as const) {
      expect(issueDelegatedGrant({ ...base, level })).toEqual({
        ok: false,
        reason: "needs Full autonomy",
      });
    }
    expect(issueDelegatedGrant(base).ok).toBe(true);
  });

  it("needs a named goal, named files, and a running (not stopped) assistant", () => {
    expect(issueDelegatedGrant({ ...base, goal: "  " }).ok).toBe(false);
    expect(issueDelegatedGrant({ ...base, paths: [] }).ok).toBe(false);
    expect(issueDelegatedGrant({ ...base, halted: true })).toEqual({ ok: false, reason: "halted" });
  });

  it("is capped in time even when a longer life is asked for", () => {
    const grant = issue({ ttlMs: 10 * 24 * 3_600_000 });
    expect(grant.expiresAt - base.now).toBe(FIX_GRANT_MAX_MS);
  });
});

describe("spending a grant", () => {
  it("covers check, apply and verify once each and in that order", () => {
    let grant = issue();
    const early = spendGrantStep(grant, "apply", here(base.now + 1));
    expect(early).toEqual({ ok: false, reason: "check has not run yet" });
    for (const step of ["check", "apply", "verify"] as const) {
      const spent = spendGrantStep(grant, step, here(base.now + 1));
      if (!spent.ok) throw new Error(spent.reason);
      grant = spent.grant;
      expect(spendGrantStep(grant, step, here(base.now + 2))).toMatchObject({ ok: false });
    }
  });

  it("refuses an expired grant, a changed diff and a changed file set", () => {
    const grant = issue({ ttlMs: 60_000 });
    expect(spendGrantStep(grant, "check", here(base.now + 61_000)).ok).toBe(false);
    expect(spendGrantStep(grant, "check", here(base.now + 1, { payload: "other" }))).toEqual({
      ok: false,
      reason: "arguments changed",
    });
    expect(
      spendGrantStep(grant, "check", here(base.now + 1, { paths: ["electron/main.cjs"] })),
    ).toEqual({ ok: false, reason: "target changed" });
  });

  it("stops the moment Stop everything is on, even mid-grant", () => {
    const grant = issue();
    const first = spendGrantStep(grant, "check", here(base.now + 1));
    if (!first.ok) throw new Error(first.reason);
    expect(spendGrantStep(first.grant, "apply", here(base.now + 2, { halted: true }))).toEqual({
      ok: false,
      reason: "halted",
    });
  });
});

describe("the gate a fix runs through", () => {
  const make = (level: () => "balanced" | "full", halted = () => false, now = () => base.now) => {
    const calls: string[] = [];
    const action = buildFixAction(
      {
        goal: base.goal,
        title: "t",
        rationale: "r",
        risk: "review",
        paths: base.paths,
        diff: base.payload,
        level,
        halted,
        now,
      },
      {
        checkOnCopy: async () => ({ ok: true, verdict: "passes" }),
        apply: async () => {
          calls.push("apply");
          return { ok: true, detail: "ok", backup: "b" };
        },
        verify: async () => ({ ok: true, detail: "ok" }),
        rollback: async () => ({ ok: true, detail: "ok" }),
      },
    );
    return { action, calls };
  };

  it("passes every step below Full, because the owner's yes at the queue is the approval", async () => {
    const { action } = make(() => "balanced");
    expect((await action.dryRun!()).ok).toBe(true);
    expect((await action.apply()).ok).toBe(true);
    expect((await action.verify!()).ok).toBe(true);
  });

  it("at Full spends one step at a time, in order, once each", async () => {
    const { action, calls } = make(() => "full");
    expect(await action.apply()).toMatchObject({ ok: false, detail: "check has not run yet" });
    expect((await action.dryRun!()).ok).toBe(true);
    expect((await action.dryRun!()).ok).toBe(false);
    expect((await action.apply()).ok).toBe(true);
    expect((await action.verify!()).ok).toBe(true);
    expect(calls).toEqual(["apply"]);
  });

  it("lets the grant lapse with time, and halts at any dial", async () => {
    let stopped = false;
    let clock = base.now;
    const { action, calls } = make(
      () => "full",
      () => stopped,
      () => clock,
    );
    expect((await action.dryRun!()).ok).toBe(true);
    clock += 11 * 60_000;
    expect(await action.apply()).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
    stopped = true;
    const below = make(
      () => "balanced",
      () => stopped,
    );
    expect(await below.action.dryRun!()).toEqual({ ok: false, detail: "halted" });
  });
});
