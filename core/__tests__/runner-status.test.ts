/** The runner status data helpers (src/lib/friday/runner-status.ts): rows, lines and live events, as pure functions. */
import { describe, expect, it } from "vitest";
import {
  applyRunnerEvent,
  loadingNow,
  runnerLine,
  runnerRouteLine,
  visibleRunners,
  type RunnerRow,
  type RunnerStatus,
} from "../../src/lib/friday/runner-status";

const row = (over: Partial<RunnerRow> = {}): RunnerRow => ({
  id: "ollama",
  name: "Ollama",
  family: "server",
  state: "idle",
  enabled: true,
  installed: true,
  running: true,
  refs: 0,
  idleClass: "resident",
  expiresInMs: null,
  breaker: "closed",
  failures: 0,
  retryInMs: 0,
  lastError: null,
  resident: [],
  formats: ["gguf"],
  tasks: ["chat"],
  coldMs: null,
  lastProbeAt: null,
  ...over,
});
const status = (runners: RunnerRow[]): RunnerStatus => ({
  ok: true,
  at: 1,
  halted: false,
  runners,
  resident: [],
  loading: [],
  queue: {},
  route: {
    at: 1,
    task: "chat",
    model: "qwen3:4b",
    runner: "ollama",
    order: ["ollama"],
    reason: "cheapest resident server",
    pcClass: "cpu-only",
    ok: true,
    progressive: null,
  },
});

describe("runner status helpers", () => {
  it("shows installed, running and failed runners only", () => {
    const rows = [
      row(),
      row({ id: "vllm", name: "vLLM", installed: false, running: false, state: "cold" }),
      row({ id: "jan", installed: false, running: false, state: "failed" }),
    ];
    expect(visibleRunners({ runners: status(rows) } as never).map((r) => r.id)).toEqual([
      "ollama",
      "jan",
    ]);
    expect(visibleRunners(null)).toEqual([]);
  });

  it("writes one plain line per runner", () => {
    expect(
      runnerLine(row({ resident: [{ id: "a", state: "ready", sizeMb: 1, lastUsedAt: 0 }] })),
    ).toBe("Running, idle · 1 model loaded");
    expect(runnerLine(row({ breaker: "open", failures: 3, retryInMs: 30_000 }))).toMatch(
      /paused after 3 failures, retry in 30 s/,
    );
    expect(runnerLine(row({ state: "cold", lastError: "port busy" }))).toBe(
      "Not running · port busy",
    );
  });

  it("reports the model loading now and the reason of the last route", () => {
    const s = status([row()]);
    const folded = applyRunnerEvent(s, {
      type: "runner-load",
      id: "ollama",
      model: "qwen3:4b",
      phase: "loading",
      at: 2,
    });
    expect(loadingNow({ runners: folded } as never)).toEqual({
      runner: "ollama",
      model: "qwen3:4b",
    });
    const done = applyRunnerEvent(folded, {
      type: "runner-load",
      id: "ollama",
      model: "qwen3:4b",
      phase: "ready",
      at: 3,
    });
    expect(loadingNow({ runners: done } as never)).toBeNull();
    expect(runnerRouteLine({ runners: s } as never)).toBe("Ollama: cheapest resident server");
  });

  it("folds state, breaker and kill-switch events", () => {
    let s = status([row()]) as RunnerStatus | null;
    s = applyRunnerEvent(s, { type: "runner-state", id: "ollama", state: "starting", at: 2 });
    expect(s?.runners[0]?.state).toBe("warming");
    s = applyRunnerEvent(s, {
      type: "runner-breaker",
      id: "ollama",
      state: "open",
      retryInMs: 15_000,
      at: 3,
    });
    expect(s?.runners[0]).toMatchObject({ breaker: "open", retryInMs: 15_000 });
    s = applyRunnerEvent(s, { type: "runner-halt", why: "stop", at: 4 });
    expect(s?.halted).toBe(true);
    expect(applyRunnerEvent(null, { type: "runner-resume", at: 5 })).toBeNull();
  });
});
