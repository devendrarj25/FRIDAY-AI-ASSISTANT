// @vitest-environment jsdom
/**
 * The first screen reads the voice session through a small stand-in until the session is there. It must look like a
 * session at rest, know the mode he left, start the real one by itself after the first frame, and follow it from then.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  delete (window as { friday?: unknown }).friday;
});
afterEach(() => vi.useRealTimers());

const live = () => import("../../src/lib/friday/assistant-live");

it("looks exactly like a session at rest", async () => {
  const { ASSISTANT_AT_REST, assistantLive } = await live();
  expect(assistantLive.engine()).toBeNull();
  const { assistantMode } = await import("../../src/lib/friday/assistant-mode");
  expect(ASSISTANT_AT_REST).toEqual(assistantMode.state);
}, 60_000);

it("opens in the mode the owner left, before the session is there", async () => {
  localStorage.setItem("friday.assistant.mode", '"manual"');
  const { assistantLive } = await live();
  expect(assistantLive.getSnapshot().mode).toBe("manual");
  expect(assistantLive.getSnapshot()).toBe(assistantLive.getSnapshot());
});

it("starts the session after the first frame, wakes its readers, and hands them the running one", async () => {
  localStorage.setItem("friday.assistant.mode", '"manual"');
  const { assistantLive } = await live();
  const seen = vi.fn();
  const stop = assistantLive.subscribe(seen);
  expect(assistantLive.engine()).toBeNull();
  await vi.waitFor(() => expect(assistantLive.engine()).not.toBeNull(), { timeout: 50_000 });
  expect(seen).toHaveBeenCalled();
  const session = assistantLive.engine()!;
  expect(assistantLive.getSnapshot()).toBe(session.getSnapshot());
  expect(assistantLive.getSnapshot().mode).toBe("manual");
  seen.mockClear();
  session.show({ kind: "list", title: "x", items: [] });
  expect(seen).toHaveBeenCalled();
  stop();
  seen.mockClear();
  session.show({ kind: "list", title: "y", items: [] });
  expect(seen).not.toHaveBeenCalled();
}, 60_000);

it("does not wait for a frame that a hidden window never draws", async () => {
  const { afterFirstPaint } = await import("../../src/lib/friday/defer-effect");
  vi.useFakeTimers();
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 0);
  const work = vi.fn();
  afterFirstPaint(work);
  expect(work).not.toHaveBeenCalled();
  vi.advanceTimersByTime(200);
  expect(work).toHaveBeenCalledTimes(1);
  raf.mockRestore();
});
