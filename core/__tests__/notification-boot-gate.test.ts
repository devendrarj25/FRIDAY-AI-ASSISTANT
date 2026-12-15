/**
 * Nothing user-facing before FRIDAY has completely started: the gate needs the boot screen gone AND the start-up flow's
 * background stages over; the store holds what arrives until then; failures are held as well; the sources start only
 * once the gate is open and run one settle scan.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoticeGate, startupComplete } from "../../src/lib/friday/notification-policy";
import { installRejectionToast } from "../../src/lib/friday/rejection-toast";
import { decidePopup, type PopupInput } from "../../src/lib/friday/toast-bridge";

vi.mock("../../src/lib/friday/settings-runtime", () => ({
  notificationAllowed: () => true,
  alertsAudible: () => false,
  playAlertSound: () => undefined,
  prefOn: () => false,
  showDesktopToast: () => undefined,
}));
vi.mock("../../src/lib/friday/desktop", () => ({
  isBootHolding: () => false,
  whenBootDone: () => () => undefined,
  isDesktopApp: () => false,
}));

describe("the gate", () => {
  it("opens only when the boot screen is gone and the background stages are over", () => {
    const gate = new NoticeGate(true);
    const opened = vi.fn();
    gate.whenOpen(opened);
    gate.markBootDone();
    expect(gate.isOpen).toBe(false);
    gate.markStartup({ background: true }); // essential stage only
    expect(gate.isOpen).toBe(false);
    expect(opened).not.toHaveBeenCalled();
    gate.markStartup({ background: false });
    expect(gate.isOpen).toBe(true);
    expect(opened).toHaveBeenCalledTimes(1);
    gate.whenOpen(opened);
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it("a failed flow report (no background flag) counts as complete, and the browser preview has no start-up flow", () => {
    expect(startupComplete({})).toBe(true);
    expect(startupComplete(null)).toBe(false);
    const preview = new NoticeGate(false);
    preview.markBootDone();
    expect(preview.isOpen).toBe(true);
  });
});

describe("popups while starting", () => {
  const base: PopupInput = {
    level: "error",
    hasAction: false,
    sinceInputMs: Infinity,
    booting: true,
    sinceBootMs: Infinity,
    sinceSameMs: Infinity,
    recentBurst: 0,
  };
  it("holds errors, warnings and notices with a button while booting, and releases them afterwards", () => {
    for (const level of ["error", "warn"] as const) {
      expect(decidePopup({ ...base, level })).toBe(false);
      expect(decidePopup({ ...base, level, booting: false })).toBe(true);
    }
    expect(decidePopup({ ...base, level: "info", hasAction: true })).toBe(false);
  });

  it("source: the popup mirror treats the closed gate as booting and sends popups through the queue", () => {
    const bridge = readFileSync("src/lib/friday/toast-bridge.ts", "utf8");
    expect(bridge).toContain("booting: isBootHolding() || !noticeGate.isOpen");
    expect(bridge).toContain("queue.enqueue(");
    expect(bridge).toContain("NOISE_ID.test(id)");
  });
});

describe("the store holds until the gate opens", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it("keeps pushes in memory while held, then records them through the normal rules", async () => {
    const { notifications } = await import("../../src/lib/friday/notifications");
    notifications.setEnabled(true);
    notifications.clear();
    notifications.hold();
    notifications.push({
      id: "task:1:failed",
      level: "error",
      title: "Task failed",
      source: "Tasks",
    });
    expect(notifications.getSnapshot().items).toHaveLength(0);
    expect(notifications.getSnapshot().unread).toBe(0);
    notifications.push({
      id: "toast:reloaded-skills",
      level: "success",
      title: "skills reloaded",
      source: "App",
    });
    notifications.release();
    const items = notifications.getSnapshot().items;
    expect(items.map((i) => i.id)).toEqual(["task:1:failed"]);
    expect(notifications.diag.map((d) => d.id)).toContain("toast:reloaded-skills");
  });

  it("internal noise never reaches the list or the badge", async () => {
    const { notifications } = await import("../../src/lib/friday/notifications");
    notifications.setEnabled(true);
    notifications.clear();
    notifications.push({
      id: "doctor:w64devkit:Missing",
      level: "error",
      title: "w64devkit — Missing",
      source: "Doctor",
    });
    expect(notifications.getSnapshot().items).toHaveLength(0);
    expect(notifications.getSnapshot().unread).toBe(0);
  });
});

describe("the sources start after the gate", () => {
  const wiring = readFileSync("src/lib/friday/notification-wiring.ts", "utf8");
  it("wireNotifications holds the store, mirrors popups, and starts the sources only when the gate opens", () => {
    const body = wiring.slice(
      wiring.indexOf("export function wireNotifications"),
      wiring.indexOf("function startSources"),
    );
    expect(body.indexOf("startNoticeGate()")).toBeGreaterThan(-1);
    expect(body.indexOf("startNoticeGate()")).toBeLessThan(body.indexOf("installToastMirror()"));
    expect(body).toContain("noticeGate.whenOpen(startSources)");
    expect(body).not.toContain("doctor.subscribe");
  });
  it("exactly one settle scan runs, then rows the scan did not confirm are swept", () => {
    expect(wiring.match(/doctor\.scan\(/g)).toHaveLength(1);
    expect(wiring).toContain("notifications.sweepStale()");
  });
});

describe("a late answer from the main process while starting", () => {
  const budget = new Error("ipc budget expired: quick (self:index)");

  const harness = (booting: () => boolean) => {
    let handler: ((event: Event) => void) | null = null;
    const shown: string[] = [];
    installRejectionToast(
      {
        addEventListener: (_type: string, fn: EventListenerOrEventListenerObject) =>
          void (handler = fn as (event: Event) => void),
        removeEventListener: () => undefined,
      },
      (_title, description) => shown.push(description),
      () => 0,
      booting,
    );
    return {
      shown,
      fire: (reason: unknown) => handler?.({ reason } as unknown as Event),
    };
  };

  it("gives no toast for a budget expiry before the boot screen has gone", () => {
    const { shown, fire } = harness(() => true);
    fire(budget);
    expect(shown).toEqual([]);
  });

  it("still toasts a real unexpected rejection while starting, and a budget expiry afterwards", () => {
    const starting = harness(() => true);
    starting.fire(new Error("Kernel said no"));
    expect(starting.shown).toEqual(["Kernel said no"]);
    const started = harness(() => false);
    started.fire(budget);
    expect(started.shown).toEqual(["ipc budget expired: quick (self:index)"]);
  });
});
