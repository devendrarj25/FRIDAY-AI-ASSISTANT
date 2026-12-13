/**
 * The billing store mirrors the main-process record. The main process pushes `models:billing` (the bridge's
 * onBillingState) when a one-shot grant is spent, the kill switch trips, or pricing refreshes, so the store listens
 * while anyone watches it and re-reads the record on each push.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { billing } from "../../src/lib/friday/billing";

type Billing = {
  paidAccess: boolean;
  autoPaidUsage: boolean;
  killSwitch: boolean;
  grantScope: "off" | "request" | "session" | "until";
  grantUntil: number;
  grantedAt: number;
};

const off: Billing = {
  paidAccess: true,
  autoPaidUsage: false,
  killSwitch: false,
  grantScope: "off",
  grantUntil: 0,
  grantedAt: 0,
};

let pushed: (() => void) | null = null;
let subscribeCalls = 0;
let unsubscribeCalls = 0;
let record: Billing = { ...off, grantScope: "request" };
let policyReads = 0;

function installBridge() {
  vi.stubGlobal("window", {
    friday: {
      billingPolicy: async () => {
        policyReads += 1;
        return { billing: record, policy: "free-preferred", summary: "ok" };
      },
      providerAccessTiers: async () => ({}),
      onBillingState: (cb: () => void) => {
        subscribeCalls += 1;
        pushed = cb;
        return () => {
          unsubscribeCalls += 1;
          pushed = null;
        };
      },
    },
  });
}

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

beforeEach(() => {
  pushed = null;
  subscribeCalls = 0;
  unsubscribeCalls = 0;
  policyReads = 0;
  record = { ...off, grantScope: "request" };
  installBridge();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("billing store listens to the main process", () => {
  it("refreshes when onBillingState fires", async () => {
    const stop = billing.subscribe(() => undefined);
    await settle();
    expect(billing.getSnapshot().billing.grantScope).toBe("request");
    record = { ...off, grantScope: "off" };
    expect(pushed).toBeTypeOf("function");
    pushed?.();
    await settle();
    expect(billing.getSnapshot().billing.grantScope).toBe("off");
    stop();
  });

  it("subscribes once for many listeners", async () => {
    const stops = [1, 2, 3].map(() => billing.subscribe(() => undefined));
    await settle();
    expect(subscribeCalls).toBe(1);
    stops.forEach((s) => s());
  });

  it("unsubscribes when the last listener leaves, and not before", async () => {
    const a = billing.subscribe(() => undefined);
    const b = billing.subscribe(() => undefined);
    await settle();
    a();
    expect(unsubscribeCalls).toBe(0);
    expect(pushed).toBeTypeOf("function");
    b();
    expect(unsubscribeCalls).toBe(1);
    expect(pushed).toBeNull();
  });

  it("reads the record again when a new listener arrives after everyone left", async () => {
    const first = billing.subscribe(() => undefined);
    await settle();
    first();
    const readsBefore = policyReads;
    const again = billing.subscribe(() => undefined);
    await settle();
    expect(policyReads).toBeGreaterThan(readsBefore);
    expect(subscribeCalls).toBe(2);
    again();
  });

  it("still works without the push method (older shell): one first-subscribe read", async () => {
    vi.stubGlobal("window", {
      friday: {
        billingPolicy: async () => {
          policyReads += 1;
          return { billing: record, policy: "free-preferred", summary: "ok" };
        },
      },
    });
    const stop = billing.subscribe(() => undefined);
    await settle();
    expect(policyReads).toBeGreaterThanOrEqual(1);
    stop();
  });
});
