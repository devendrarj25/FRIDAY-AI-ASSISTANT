/**
 * The "Python kernel bridge" row and the notice it may raise. A kernel that is only starting is `Starting` and raises
 * nothing. The notice needs every condition at once: boot done, down over 45 s, no recovery in flight, and the
 * automatic restart failed or the Setup "Python pending" mark still set. Each condition is tested alone.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { doctorNotice } from "../../src/lib/friday/notification-wiring";
import type { DoctorCheck } from "../../src/lib/friday/doctor-engine";

const require_ = createRequire(import.meta.url);
const { kernelBridgeCheck, KERNEL_NOTICE_GRACE_MS } = require_(
  path.resolve(import.meta.dirname, "../../electron/diagnostics.cjs"),
);

const GOOD = {
  bootDone: true,
  bootPending: false,
  recovering: false,
  downForMs: KERNEL_NOTICE_GRACE_MS + 1000,
  autoRestartFailed: true,
  setupPending: false,
};
const row = (state: object | undefined, over: object = {}) =>
  kernelBridgeCheck({
    port: 8765,
    portOpen: false,
    running: false,
    state: state && { ...GOOD, ...state },
    ...over,
  });

describe("the kernel row", () => {
  it("answers Running when the port is open, and never raises", () => {
    const check = kernelBridgeCheck({ port: 8765, portOpen: true, running: true, state: GOOD });
    expect(check.status).toBe("Running");
    expect(check.meta.notice).toBe(false);
  });

  it("is Starting, information only, while the boot or a recovery is in flight, or in the grace period", () => {
    for (const state of [
      { bootDone: false },
      { bootPending: true },
      { recovering: true },
      { downForMs: 10_000, autoRestartFailed: false },
    ]) {
      const check = row(state);
      expect(check.status, JSON.stringify(state)).toBe("Starting");
      expect(check.meta.notice).toBe(false);
      expect(check.fixable).toBe(false);
    }
  });

  it("without kernel state (an old caller) keeps its previous statuses and raises nothing", () => {
    expect(row(undefined).status).toBe("Missing");
    expect(row(undefined, { running: true }).status).toBe("Warning");
    expect(row(undefined).meta.notice).toBe(false);
  });
});

describe("the notice conditions", () => {
  it("raises when every condition holds, with the plan's text", () => {
    const notice = doctorNotice(row({}) as DoctorCheck);
    expect(notice).toMatchObject({
      level: "error",
      title: "Local AI service is not running",
      detail:
        "FRIDAY tried to restart it automatically and it did not come back. Repair Python in Setup & Doctor.",
      route: "/doctor?section=checks&item=kernel",
    });
    // The Setup mark alone is enough when no restart was tried yet.
    expect(
      doctorNotice(row({ autoRestartFailed: false, setupPending: true }) as DoctorCheck),
    ).not.toBeNull();
  });

  it.each([
    ["boot not done", { bootDone: false }],
    ["down for less than 45 s", { downForMs: KERNEL_NOTICE_GRACE_MS - 1 }],
    ["down for exactly the grace", { downForMs: KERNEL_NOTICE_GRACE_MS }],
    ["recovery in flight", { recovering: true }],
    ["boot pending", { bootPending: true }],
    ["no failed restart and no Setup mark", { autoRestartFailed: false, setupPending: false }],
    ["down time unknown", { downForMs: null }],
  ])("%s: no notice", (_name, state) => {
    expect(doctorNotice(row(state) as DoctorCheck)).toBeNull();
  });

  it("a Starting row of any service never raises", () => {
    expect(
      doctorNotice({ id: "x", label: "X", group: "g", status: "Starting", detail: "" }),
    ).toBeNull();
  });
});
