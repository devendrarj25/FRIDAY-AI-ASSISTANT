// @vitest-environment jsdom
/**
 * The live blocks of the Models page (Router health, Usage and spend) say loading, offline or error (with Retry)
 * instead of false zeros. The counts and "No model has been used yet" appear only after a read really succeeded.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, createElement } from "react";
import { byLabel, click, mount } from "./helpers/dom-mount";

/** The shared poller starts its first read on a timer: let timers and promises run, nothing waits on the clock. */
async function settle(rounds = 4) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const NONE_YET = "No model has been used yet";

const liveReply = (requests = 0) => ({
  at: 1_000,
  models: [],
  totals: { requests, tokens: 0, todayTokens: 0 },
  decisions: [],
});

async function panel() {
  vi.resetModules();
  const { RouterHealth } = await import("@/components/friday/models/RouterHealth");
  return mount(createElement(RouterHealth));
}

async function usage() {
  vi.resetModules();
  const { UsageSpend } = await import("@/components/friday/models/UsageSpend");
  return mount(createElement(UsageSpend));
}

function bridge(modelLiveStatus?: () => Promise<unknown>) {
  (window as unknown as { friday?: unknown }).friday = modelLiveStatus
    ? { modelLiveStatus }
    : undefined;
}

beforeEach(() => {
  bridge();
});

afterEach(() => {
  document.body.innerHTML = "";
  delete (window as unknown as { friday?: unknown }).friday;
});

describe("Router health states", () => {
  it("offline: no bridge shows the offline state and no zeros", async () => {
    const view = await panel();
    await settle(3);
    const text = view.container.textContent ?? "";
    expect(view.container.querySelector("[data-models-live-state='offline']")).not.toBeNull();
    // Offline is a calm status with a Retry, not a red error.
    const offline = view.container.querySelector("[data-models-live-state='offline']");
    expect(offline?.querySelector('[role="status"]')).not.toBeNull();
    expect(offline?.querySelector('[role="alert"]')).toBeNull();
    expect(
      [...(offline?.querySelectorAll("button") ?? [])].some((b) =>
        b.textContent?.includes("Retry"),
      ),
    ).toBe(true);
    expect(text).toContain("Offline");
    expect(text).not.toContain(NONE_YET);
    expect(text).not.toContain("Requests");
    expect(text).not.toContain("Tokens today");
    expect(text).not.toContain("0 requests");
    await view.unmount();
  });

  it("loading: the first read pending shows the loading state, not zeros", async () => {
    bridge(() => new Promise(() => undefined));
    const view = await panel();
    await settle(3);
    const state = view.container.querySelector("[data-models-live-state='loading']");
    expect(state).not.toBeNull();
    expect(state?.querySelector('[aria-busy="true"]')).not.toBeNull();
    const text = view.container.textContent ?? "";
    expect(text).not.toContain(NONE_YET);
    expect(text).not.toContain("0 requests");
    await view.unmount();
  });

  it("error: a failed read shows the message with a named Retry that reads again", async () => {
    const read = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("kernel unreachable"))
      .mockResolvedValue(liveReply(0));
    bridge(read);
    const view = await panel();
    await settle(4);
    const alert = view.container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("kernel unreachable");
    expect(view.container.textContent).not.toContain(NONE_YET);
    await click(byLabel(view.container, "Retry"));
    await settle(4);
    expect(read).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    expect(view.container.textContent).toContain(NONE_YET);
    await view.unmount();
  });

  it("ready: a successful read with zero usage shows the existing empty text and the real counts", async () => {
    bridge(async () => liveReply(0));
    const view = await panel();
    await settle(4);
    const text = view.container.textContent ?? "";
    expect(view.container.querySelector("[data-models-live-state]")).toBeNull();
    expect(text).toContain(NONE_YET);
    expect(text).toContain("Requests");
    await view.unmount();
  });
});

describe("Usage and spend states", () => {
  it("offline: no bridge shows the offline state, no counts and no reset button", async () => {
    const view = await usage();
    await settle(3);
    const text = view.container.textContent ?? "";
    expect(view.container.querySelector("[data-models-live-state='offline']")).not.toBeNull();
    expect(text).not.toContain("0 requests");
    expect(view.container.querySelector('[aria-label="Reset all usage counts"]')).toBeNull();
    await view.unmount();
  });

  it("loading: the first read pending shows the loading state, not zeros", async () => {
    bridge(() => new Promise(() => undefined));
    const view = await usage();
    await settle(3);
    expect(view.container.querySelector("[data-models-live-state='loading']")).not.toBeNull();
    expect(view.container.textContent).not.toContain("0 requests");
    await view.unmount();
  });

  it("error: a failed read shows the message with a named Retry that reads again", async () => {
    const read = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("kernel unreachable"))
      .mockResolvedValue(liveReply(0));
    bridge(read);
    const view = await usage();
    await settle(4);
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain(
      "kernel unreachable",
    );
    await click(byLabel(view.container, "Retry"));
    await settle(4);
    expect(read).toHaveBeenCalledTimes(2);
    expect(view.container.textContent).toContain("0 requests");
    await view.unmount();
  });

  it("ready: shows the real counts and a Reset all usage counts button", async () => {
    bridge(async () => liveReply(7));
    const view = await usage();
    await settle(4);
    expect(view.container.querySelector("[data-models-live-state]")).toBeNull();
    expect(view.container.textContent).toContain("7 requests");
    expect(byLabel(view.container, "Reset all usage counts")).not.toBeNull();
    await view.unmount();
  });
});
