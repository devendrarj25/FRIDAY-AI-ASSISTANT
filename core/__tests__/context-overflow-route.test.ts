/**
 * A turn that is too long for a model's window is the size of that request, not the model's health: it is classified
 * from the exact Ollama and llama.cpp (FRIDAY Core) words, cools nothing down, is retried once compacted on the same
 * model, and the owner hears "too long for <model>'s <N>k window", never "couldn't connect to an available AI model".
 * Auto puts a measurably faster free cloud lane first only with three samples on both sides, local first on a tie.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyFailure } from "../../src/lib/friday/failure-guard";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const router = require_(path.join(root, "electron/model-router.cjs"));

// Ollama llm/llama_server.go promptTooLongMessage and llama.cpp tools/server ERROR_TYPE_EXCEED_CONTEXT_SIZE (read
// 2026-12-20).
const OLLAMA =
  "HTTP 400: the prompt is longer than the context length currently available to the model; shorten the prompt, adjust the context length in settings, or use a model with a longer context length";
const LLAMA =
  "HTTP 400: request (6100 tokens) exceeds the available context size (4096 tokens), try increasing it";
const LLAMA_INPUT = "input (9000 tokens) is larger than the max context size (8192 tokens)";
const KERNEL_AFTER_TRIM =
  "Ollama · qwen3.5:2b: context window exceeded (8192 tokens) even after trimming: HTTP 400: the prompt is longer than the context length";

describe("a context error is the request's size", () => {
  it("is classified from the exact engine words, before the 400 rule, with no cooldown", () => {
    for (const text of [OLLAMA, LLAMA, LLAMA_INPUT, KERNEL_AFTER_TRIM]) {
      const row = router.classifyError({ status: 400, message: text });
      expect(row.category, text).toBe("context_overflow");
      expect(row.cooldownMs, text).toBe(0);
      expect(row.retryable, text).toBe(false);
    }
  });

  it("the renderer's failure guard reads the same words", () => {
    for (const text of [OLLAMA, LLAMA, LLAMA_INPUT]) {
      expect(classifyFailure(text), text).toBe("context-length");
    }
  });

  it("never cools the model down, counts no failure and adds no recency penalty", () => {
    const health = new router.ProviderHealthManager();
    const noted = health.noteFailure("ollama:qwen3.5:2b", { message: OLLAMA, kind: "local" }, 1000);
    expect(noted.category).toBe("context_overflow");
    expect(noted.cooldownMs).toBe(0);
    expect(health.isCoolingDown("ollama:qwen3.5:2b", 1001)).toBe(false);
    expect(health.get("ollama:qwen3.5:2b").failures).toBe(0);
    expect(health.get("ollama:qwen3.5:2b").lastFailureAt || 0).toBe(0);
  });

  it("is retried once on the same model with the last two turns, then other models may answer", () => {
    const history = [1, 2, 3, 4, 5].map((n) => ({ role: "user", text: `t${n}` }));
    const first = router.compactRetry({ category: "context_overflow", history });
    expect(first.retry).toBe(true);
    expect(first.history).toEqual(history.slice(-2));
    expect(router.compactRetry({ category: "context_overflow", compacted: true }).retry).toBe(
      false,
    );
    expect(router.compactRetry({ category: "timeout", history }).retry).toBe(false);
    expect(router.fallbackAdvances("context_overflow", { compacted: true })).toBe(true);
  });

  it("skips the desktop retry when the kernel already retried this model compacted", () => {
    const history = [1, 2, 3].map((n) => ({ role: "user", text: `t${n}` }));
    const again = router.compactRetry({
      category: "context_overflow",
      history,
      error: KERNEL_AFTER_TRIM,
    });
    expect(again.retry).toBe(false);
    expect(again.history).toBe(history);
  });

  it("gives the next model the whole turn again: only the model that refused it was squeezed", () => {
    const full = [1, 2, 3, 4, 5].map((n) => ({ role: "user", text: `t${n}` }));
    const request: { history: unknown; fullHistory?: unknown; compacted?: boolean } = {
      history: full,
    };
    const squeeze = router.compactRetry({ category: "context_overflow", history: full });
    request.fullHistory = request.history;
    request.compacted = true;
    request.history = squeeze.history;
    router.restoreCompacted(request);
    expect(request.compacted).toBe(false);
    expect(request.history).toBe(full);
    expect("fullHistory" in request).toBe(false);
    // a request that was never compacted is left as it is
    const plain = { history: full };
    expect(router.restoreCompacted(plain)).toEqual({ history: full });
  });

  it("both chat walks in main.cjs retry compacted per model, restore the turn, and the kernel is told to compact", () => {
    const main = readFileSync(path.join(root, "electron/main.cjs"), "utf8");
    expect(main.match(/modelRouter\.compactRetry\(/g)?.length).toBe(2);
    expect(main.match(/compacted: model\.compactTried === true,/g)?.length).toBe(2);
    expect(main.match(/modelRouter\.restoreCompacted\(request\);/g)?.length).toBe(2);
    expect(main).toContain("request.compacted = true;");
    expect(main).toContain("...(request.compacted === true ? { compact: true } : {})");
  });

  it("says the turn was too long for the model's window, never that no model could connect", () => {
    const failures = [
      { label: "Ollama · qwen3.5:2b", category: "context_overflow", error: KERNEL_AFTER_TRIM },
    ];
    const explained = router.explainFailure({ failures, checked: ["Local models"] });
    expect(explained).toBe(
      "That was too long for Ollama · qwen3.5:2b's 8k window even after trimming. Start a new chat or use a larger model.",
    );
    expect(explained).not.toMatch(/couldn't connect/);
    const spoken = router.blockedSummary({
      failures: [{ label: "FRIDAY Core", category: "context_overflow", error: LLAMA }],
    });
    expect(spoken).toMatch(/^That was too long for FRIDAY Core's 4k window even after trimming\./);
    // a mix with a real outage keeps the outage wording
    const mixed = router.explainFailure({
      failures: [...failures, { label: "Groq", category: "network", error: "fetch failed" }],
    });
    expect(mixed).toMatch(/couldn't connect/);
  });
});

describe("Auto orders the lanes on measured speed", () => {
  const local = (over: Record<string, unknown> = {}) => ({
    id: "ollama:qwen3.5:2b",
    type: "local",
    kind: "local",
    provider: "ollama",
    status: "ready",
    meta: { providerId: "ollama", kind: "local", loaded: true },
    ...over,
  });
  const cloud = (over: Record<string, unknown> = {}) => ({
    id: "groq:fast",
    type: "cloud",
    kind: "cloud",
    provider: "groq",
    access: "free",
    status: "ready",
    meta: { providerId: "groq", kind: "cloud" },
    ...over,
  });

  it("puts a clearly faster free cloud model first only with three samples on both sides", () => {
    const slow = local({ tpsP50: 8, tpsCount: 5 });
    const fast = cloud({ tpsP50: 120, tpsCount: 5 });
    expect(router.measuredLaneOrder([slow, fast], "chat")).toBe("cloud");
    expect(router.decideLane([slow, fast], { mode: "auto", surface: "chat" }).lane).toBe(
      "cloud-free",
    );
    expect(router.measuredLaneOrder([slow, cloud({ tpsP50: 120, tpsCount: 2 })], "chat")).toBe(
      null,
    );
    expect(
      router.decideLane([slow, cloud({ tpsP50: 120, tpsCount: 2 })], { mode: "auto" }).lane,
    ).toBe("local");
  });

  it("keeps local first on a tie, never for a paid or unknown-cost model, and never for hybrid or private", () => {
    const quick = local({ tpsP50: 40, tpsCount: 5 });
    expect(router.measuredLaneOrder([quick, cloud({ tpsP50: 50, tpsCount: 5 })], "chat")).toBe(
      "local",
    );
    const paid = cloud({ access: "paid", tpsP50: 500, tpsCount: 9 });
    expect(router.measuredLaneOrder([quick, paid], "chat")).toBe(null);
    const fast = cloud({ tpsP50: 500, tpsCount: 9 });
    expect(router.decideLane([quick, fast], { mode: "hybrid" }).lane).toBe("local");
    expect(
      router.decideLane([quick, fast], { mode: "auto", requirements: { privacy: "private" } }).lane,
    ).toBe("local");
    expect(router.decideLane([quick, fast], { mode: "local-only" }).lane).toBe("local");
  });

  it("never puts a cloud model that is cooling down first", () => {
    const slow = local({ tpsP50: 8, tpsCount: 5 });
    expect(
      router.measuredLaneOrder(
        [slow, cloud({ tpsP50: 120, tpsCount: 5, available: false })],
        "chat",
      ),
    ).toBe(null);
  });

  it("voice compares measured time to first words", () => {
    const slowEar = local({ ttftMs: 1800, ttftCount: 4 });
    const quickCloud = cloud({ ttftMs: 400, ttftCount: 4 });
    expect(router.measuredLaneOrder([slowEar, quickCloud], "voice")).toBe("cloud");
    expect(
      router.measuredLaneOrder([local({ ttftMs: 500, ttftCount: 4 }), quickCloud], "voice"),
    ).toBe("local");
  });

  it("typed chat scores the measured answer speed, voice does not", () => {
    const base = {
      id: "m",
      role: "brain",
      type: "local",
      capabilities: {},
      failures: 0,
      qualityProfile: {},
    };
    const fast = router.scoreModel({ ...base, tpsP50: 60, tpsCount: 5 }, { surface: "chat" });
    const slow = router.scoreModel({ ...base, tpsP50: 5, tpsCount: 5 }, { surface: "chat" });
    const unmeasured = router.scoreModel({ ...base, tpsP50: 60, tpsCount: 1 }, { surface: "chat" });
    expect(fast).toBeGreaterThan(unmeasured);
    expect(slow).toBeLessThan(unmeasured);
    const vFast = router.scoreModel({ ...base, tpsP50: 60, tpsCount: 5 }, { surface: "voice" });
    const vSlow = router.scoreModel({ ...base, tpsP50: 5, tpsCount: 5 }, { surface: "voice" });
    expect(vFast).toBe(vSlow);
  });
});

describe("a typed turn's system text is bounded on the desktop too", () => {
  it("caps the evidence and keeps every answer-shaping note plus the last four trace notes", async () => {
    const brain = await import("../../src/lib/friday/brain/core-brain");
    const long = "fact ".repeat(5000);
    const capped = brain.capChatEvidence(long);
    expect(capped.length).toBeLessThanOrEqual(brain.CHAT_EVIDENCE_CHARS);
    expect(brain.capChatEvidence("short")).toBe("short");
    const notes = [
      "trace 1",
      "web search failed: say so",
      "trace 2",
      "trace 3",
      "trace 4",
      "trace 5",
      "trace 6",
    ];
    const out = brain.chatNotes(notes).split("\n");
    expect(out).toEqual([
      "Note: web search failed: say so",
      "Note: trace 3",
      "Note: trace 4",
      "Note: trace 5",
      "Note: trace 6",
    ]);
  });
});
