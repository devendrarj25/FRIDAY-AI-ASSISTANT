/**
 * A run the owner stopped must stay stopped: a late tool check, repair or baseline answer of that run cannot finish
 * it, send a repair turn, or clear the ids of the run that replaced it. A loaded chat shows no engine from the chat
 * that was open before. No kernel, no network.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const globals = globalThis as unknown as { window?: unknown; friday?: unknown };
globals.window ??= globalThis;
for (const name of ["addEventListener", "removeEventListener"] as const) {
  (globalThis as unknown as Record<string, unknown>)[name] ??= () => undefined;
}
const sendChat = vi.fn(() => "x");
globals.friday = { isDesktop: true, sendChat, abortChat: () => undefined };

const { brain } = await import("../../src/lib/friday/brain-engine");

type Run = { id: string; prompt: string; state: string; stages: unknown[]; agents: unknown[] };
type Inner = {
  state: Record<string, unknown> & { runs: Run[]; activeRunId: string | null; messages: unknown[] };
  activeRequestId: string | null;
  finish: (run: Run) => void;
  tryRepair: (run: Run, by: string | null) => boolean;
};
const inner = brain as unknown as Inner;

const run = (id: string, state: string): Run => ({
  id,
  prompt: "p",
  state,
  stages: [],
  agents: [],
});

beforeEach(() => {
  sendChat.mockClear();
});
// A finished run asks for the voice part with import(); the file ends only when that is there.
afterAll(async () => {
  await import("../../src/lib/friday/assistant-mode");
});

describe("a stopped run stays stopped", () => {
  it("a late finish of the old run leaves the new run's ids alone", () => {
    const stopped = run("run-a", "failed");
    const next = run("run-b", "running");
    inner.state.runs = [next, stopped];
    inner.state.activeRunId = next.id;
    inner.activeRequestId = "chat-run-b";
    inner.finish(stopped);
    expect(stopped.state).toBe("failed");
    expect(inner.state.activeRunId).toBe("run-b");
    expect(inner.activeRequestId).toBe("chat-run-b");
    expect(next.state).toBe("running");
  });

  it("a stopped run is never repaired", () => {
    const stopped = run("run-c", "failed");
    inner.state.runs = [stopped];
    inner.state.activeRunId = null;
    expect(inner.tryRepair(stopped, null)).toBe(false);
    expect(sendChat).not.toHaveBeenCalled();
  });

  it("loading a saved chat clears the strip of the chat that was open", () => {
    inner.state.runs = [run("run-d", "done")];
    inner.state.activeRunId = null;
    expect(brain.loadConversation([])).toBe(true);
    expect(inner.state.runs).toHaveLength(0);
  });
});

describe("streamed words are published in bursts", () => {
  it("many tokens give far fewer listener calls, and the last state is exact", () => {
    vi.useFakeTimers();
    try {
      const store = brain as unknown as {
        emitDelta: () => void;
        emit: (persist?: boolean) => void;
        state: { messages: { text: string }[] };
      };
      let calls = 0;
      const off = brain.subscribe(() => (calls += 1));
      vi.advanceTimersByTime(1000);
      calls = 0;
      for (let at = 0; at < 1000; at += 1) store.emitDelta();
      expect(calls).toBeLessThanOrEqual(2);
      vi.advanceTimersByTime(100);
      expect(calls).toBeLessThanOrEqual(3);
      store.emitDelta();
      store.emit(false);
      const before = calls;
      vi.advanceTimersByTime(500);
      expect(calls).toBe(before);
      off();
    } finally {
      vi.useRealTimers();
    }
  });
});
