import { describe, expect, it } from "vitest";
import { hearingTruthRows } from "../../src/lib/friday/voice-diagnostics-rows";

const budget = {
  ok: true,
  profile: "quality",
  sttSize: "large-v3-turbo",
  sttDevice: "cuda",
  maxResidentModels: 3,
  speechBudgetGb: 4,
  idleUnloadMs: 600000,
  notes: [],
};

const byLabel = (rows: ReturnType<typeof hearingTruthRows>) =>
  Object.fromEntries(rows.map((row) => [row.label, row]));

describe("Voice diagnostics: one row of truth for hearing", () => {
  it("names the engine, model, device, precision, stage, the language asked and the last one heard", () => {
    const rows = byLabel(
      hearingTruthRows({
        facts: {
          engine: "faster-whisper",
          model: "large-v3-turbo",
          device: "cuda",
          computeType: "int8_float16",
          stage: "ready",
          planned: { device: "cuda", size: "large-v3-turbo" },
        },
        budget,
        language: "auto",
        last: { language: "en", probability: 0.934, route: "cue-en" },
      }),
    );
    expect(rows["hearing"]?.value).toBe(
      "faster-whisper large-v3-turbo · GPU int8_float16 · ready · language auto (last: en 0.93, route cue-en)",
    );
    expect(rows["plan"]?.value).toBe("quality · large-v3-turbo on GPU");
    expect(rows["actual"]?.value).toBe("as planned");
    expect(rows["GPU speech"]?.value).toBe("not blocked");
  });

  it("one plan row and one actual row that says why the CPU runs, with the block time, cause and kind", () => {
    const rows = hearingTruthRows({
      facts: {
        engine: "faster-whisper",
        model: "small",
        device: "cpu",
        stage: "loading",
        stageSeconds: 9,
        planned: { device: "cuda", size: "large-v3-turbo" },
        cudaBlock: {
          at: "2026-12-21T01:07:00Z",
          cause: "the CUDA libraries did not load",
          kind: "cuda-libs",
        },
        substitute: { wanted: "small", used: "base", why: "small not installed" },
        loadStages: { queueMs: 1200, openMs: 3400, warmMs: 800 },
      },
      budget,
      language: "hi-IN",
    });
    expect(rows.filter((row) => row.label === "plan")).toHaveLength(1);
    const map = byLabel(rows);
    expect(map["hearing"]?.value).toContain("· CPU · loading 9 s · language hi-IN");
    expect(map["actual"]?.value).toBe(
      "CPU because the CUDA libraries did not load · substitute: small not installed, base used (small not installed)",
    );
    expect(map["actual"]?.bad).toBe(true);
    expect(map["GPU speech"]?.value).toBe(
      "blocked since 2026-12-21 01:07:00 · cuda-libs · the CUDA libraries did not load (Retry on GPU clears it)",
    );
    expect(map["load timeline"]?.value).toBe("queue 1200 ms · open 3400 ms · warm 800 ms");
  });

  it("the browser preview says where the facts are read", () => {
    expect(hearingTruthRows({ facts: null, budget: null, language: "auto" })).toEqual([
      { label: "hearing", value: "shown in the installed FRIDAY app" },
    ]);
  });

  it("the diagnostics panel shows these rows and calls the speaking route by its name", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const panel = readFileSync(
      path.resolve(import.meta.dirname, "../../src/components/friday/VoiceDiagnostics.tsx"),
      "utf8",
    );
    expect(panel).toContain("...hearingTruthRows({");
    expect(panel).toContain('{ label: "speaking route", value: liveVoiceRuntimeLine(voice) }');
    expect(panel).not.toContain('{ label: "route", value:');
  });
});
