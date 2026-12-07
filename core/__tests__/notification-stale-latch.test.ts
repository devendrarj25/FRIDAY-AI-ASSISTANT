/**
 * A notice about a live condition that was true last session is not known to be true now. It comes back from disk
 * hidden (no row, no badge); the settle scan either confirms it or deletes it, and a condition that cleared removes
 * every status variant of its row. An acknowledged condition stays quiet across launches.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const saved: { value: unknown } = { value: null };

vi.mock("../../src/lib/friday/persist", () => ({
  readLocalState: () => saved.value,
  restoreFromDisk: () => undefined,
  writeState: (_ns: string, value: unknown) => {
    saved.value = JSON.parse(JSON.stringify(value));
  },
}));
vi.mock("../../src/lib/friday/settings-runtime", () => ({
  notificationAllowed: () => true,
  alertsAudible: () => false,
  playAlertSound: () => undefined,
  prefOn: () => false,
  showDesktopToast: () => undefined,
}));

const previousSession = (extra: object = {}) => ({
  enabled: true,
  items: [
    {
      id: "doctor:kernel:Warning",
      key: "doctor:doctor:kernel",
      level: "warn",
      title: "Python kernel bridge — Warning",
      detail: "closed",
      source: "Doctor",
      at: 1,
      read: false,
      condition: true,
    },
    {
      id: "task:9:failed",
      key: "tasks:task:9",
      level: "error",
      title: "Task failed — build",
      detail: "",
      source: "Tasks",
      at: 1,
      read: false,
    },
  ],
  ...extra,
});

async function freshStore() {
  vi.resetModules();
  (globalThis as { window?: unknown }).window = {};
  const mod = await import("../../src/lib/friday/notifications");
  mod.notifications.subscribe(() => undefined); // hydrates
  return mod.notifications;
}

describe("stale latches", () => {
  beforeEach(() => {
    saved.value = previousSession();
  });

  it("a condition row from the last session is hidden and not counted until the scan confirms it", async () => {
    const store = await freshStore();
    const ids = store.getSnapshot().items.map((i) => i.id);
    expect(ids).toEqual(["task:9:failed"]); // history stays; the kernel warning waits
    expect(store.getSnapshot().unread).toBe(1);
  });

  it("the settle scan deletes what it did not confirm", async () => {
    const store = await freshStore();
    store.sweepStale();
    expect(saved.value).toMatchObject({ items: [{ id: "task:9:failed" }] });
    expect((saved.value as { items: unknown[] }).items).toHaveLength(1);
  });

  it("the settle scan keeps what it confirmed, under the same condition even with another status", async () => {
    const store = await freshStore();
    store.push({
      id: "doctor:kernel:Missing",
      level: "error",
      title: "Local AI service is not running",
      source: "Doctor",
    });
    store.sweepStale();
    const items = store.getSnapshot().items;
    expect(items.filter((i) => i.key === "doctor:doctor:kernel")).toHaveLength(1);
    expect(items.find((i) => i.key === "doctor:doctor:kernel")?.id).toBe("doctor:kernel:Missing");
    expect(items.some((i) => i.stale)).toBe(false);
  });

  it("a healthy row removes the notice in every status variant", async () => {
    const store = await freshStore();
    store.push({
      id: "doctor:kernel:Warning",
      level: "warn",
      title: "Python kernel bridge — Warning",
      source: "Doctor",
    });
    store.push({
      id: "self:doctor:kernel:warning",
      level: "warn",
      title: "Services — kernel",
      source: "FRIDAY",
    });
    store.resolve("doctor:kernel");
    store.resolve("self:doctor:kernel");
    expect(store.getSnapshot().items.map((i) => i.id)).toEqual(["task:9:failed"]);
  });

  it("an acknowledged condition is not raised again after a restart, unless it got worse", async () => {
    let store = await freshStore();
    store.push({
      id: "doctor:voice:Warning",
      level: "warn",
      title: "Voice — Warning",
      source: "Doctor",
    });
    store.dismiss("doctor:voice:Warning");
    store = await freshStore();
    store.push({
      id: "doctor:voice:Warning",
      level: "warn",
      title: "Voice — Warning",
      source: "Doctor",
    });
    expect(store.getSnapshot().items.some((i) => i.id.startsWith("doctor:voice"))).toBe(false);
    store.push({
      id: "doctor:voice:Error",
      level: "error",
      title: "Voice — Error",
      source: "Doctor",
    });
    expect(store.getSnapshot().items.some((i) => i.id === "doctor:voice:Error")).toBe(true);
  });

  it("a detail-only change updates the row in place without a new alert", async () => {
    const store = await freshStore();
    store.push({
      id: "gov:1:proposed",
      level: "action",
      title: "Approval needed — x",
      detail: "11 waiting",
      source: "Self-management",
    });
    store.markRead("gov:1:proposed");
    store.push({
      id: "gov:1:proposed",
      level: "action",
      title: "Approval needed — x",
      detail: "12 waiting",
      source: "Self-management",
    });
    const row = store.getSnapshot().items.find((i) => i.id === "gov:1:proposed");
    expect(row?.detail).toBe("12 waiting");
    expect(row?.read).toBe(true);
  });
});
