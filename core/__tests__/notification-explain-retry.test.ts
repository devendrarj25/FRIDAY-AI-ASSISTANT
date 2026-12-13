// @vitest-environment jsdom
/**
 * "Explain" on an alert: a failed ask is shown once from the panel's own state and never stored as the alert's
 * explanation, so the same Sparkles button asks again and a restart never brings the failure back.
 */
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { byLabel, click, mountInRouter, settle } from "./helpers/dom-mount";

const askVerified = vi.fn();
vi.mock("@/lib/friday/ask", () => ({
  askVerified: (...args: unknown[]) => askVerified(...args),
  canAsk: () => true,
}));
vi.mock("@/lib/friday/notification-wiring", () => ({ wireNotifications: () => undefined }));

let seq = 0;
const EXPLAIN = "Ask FRIDAY to explain and fix this";
const FAILURE = "I could not reach a model to explain this: offline";

async function open() {
  const { notifications } = await import("@/lib/friday/notifications");
  notifications.release();
  notifications.setEnabled(true);
  notifications.clear();
  notifications.push({
    id: `n-${(seq += 1)}`,
    level: "warn",
    title: "Kernel slow",
    source: "Kernel",
  });
  const { NotificationCenter } = await import("@/components/friday/NotificationCenter");
  const view = await mountInRouter(createElement(NotificationCenter));
  await click(view.container.querySelector<HTMLElement>('[aria-haspopup="dialog"]'));
  await settle();
  const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement;
  return { notifications, view, dialog };
}

beforeEach(() => {
  askVerified.mockReset();
});

describe("notification Explain failure", () => {
  it("keeps item.advice unset and shows the failure sentence from local state", async () => {
    askVerified.mockRejectedValue(new Error("offline"));
    const { notifications, view, dialog } = await open();
    await click(byLabel(dialog(), EXPLAIN));
    await settle();
    expect(notifications.getSnapshot().items[0]?.advice).toBeUndefined();
    expect(dialog().textContent).toContain(FAILURE);
    await view.unmount();
  });

  it("still offers the explain button and a second click retries and stores the answer", async () => {
    askVerified.mockRejectedValueOnce(new Error("offline"));
    askVerified.mockResolvedValueOnce({ answer: "1. Restart the kernel", attempts: [] });
    const { notifications, view, dialog } = await open();
    await click(byLabel(dialog(), EXPLAIN));
    await settle();
    expect(byLabel(dialog(), EXPLAIN)).not.toBeNull();
    await click(byLabel(dialog(), EXPLAIN));
    await settle();
    expect(askVerified).toHaveBeenCalledTimes(2);
    expect(notifications.getSnapshot().items[0]?.advice).toBe("1. Restart the kernel");
    expect(dialog().textContent).not.toContain(FAILURE);
    expect(byLabel(dialog(), EXPLAIN)).toBeNull();
    await view.unmount();
  });

  it("treats an empty answer as a failure and never persists the failure text", async () => {
    askVerified.mockResolvedValue({ answer: "", attempts: [{ error: "no key" }] });
    const { notifications, view, dialog } = await open();
    await click(byLabel(dialog(), EXPLAIN));
    await settle();
    expect(dialog().textContent).toContain("I could not reach a model to explain this: no key");
    const stored =
      JSON.stringify(notifications.getSnapshot()) + JSON.stringify({ ...localStorage });
    expect(stored).not.toContain("I could not reach a model");
    expect(notifications.getSnapshot().items[0]?.advice).toBeUndefined();
    await view.unmount();
  });
});
