import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const models = require("../../electron/models.cjs") as {
  ollamaKeepAlive: (o?: { env?: Record<string, string>; tiers?: unknown }) => string | number;
  ollamaWarmBody: (
    m: string,
    k?: string | number,
    o?: { ramGb?: number; env?: Record<string, string>; tiers?: unknown },
  ) => { keep_alive: string | number };
  ollamaPrimeBody: (
    m: string,
    head: string,
    k?: string | number,
    o?: { ramGb?: number; env?: Record<string, string>; tiers?: unknown },
  ) => Record<string, unknown>;
};

const plan = (keep: unknown) => ({ ollamaSettings: { keep_alive: keep } });

describe("Ollama warm-up keep_alive follows the shared plan", () => {
  it("uses the plan value, env first, then 20m", () => {
    expect(models.ollamaKeepAlive({ env: {}, tiers: plan("45m") })).toBe("45m");
    expect(
      models.ollamaKeepAlive({ env: { FRIDAY_OLLAMA_KEEP_ALIVE: "10m" }, tiers: plan("45m") }),
    ).toBe("10m");
    expect(
      models.ollamaKeepAlive({ env: { FRIDAY_OLLAMA_KEEP_ALIVE: "0" }, tiers: plan("45m") }),
    ).toBe(0);
    expect(models.ollamaKeepAlive({ env: {}, tiers: null })).toBe("20m");
    expect(models.ollamaKeepAlive({ env: {}, tiers: plan(true) })).toBe("20m");
  });

  it("the warm body defaults to the plan and an explicit value still wins", () => {
    const opts = { ramGb: 16, env: {}, tiers: plan("45m") };
    expect(models.ollamaWarmBody("m", undefined, opts).keep_alive).toBe("45m");
    expect(models.ollamaWarmBody("m", "5m", opts).keep_alive).toBe("5m");
  });
  it("junk values fall back instead of passing through", () => {
    for (const bad of ["abc", "--5", "5 m", "5x", "1.5", "٣", "5m;x"]) {
      expect(
        models.ollamaKeepAlive({ env: { FRIDAY_OLLAMA_KEEP_ALIVE: bad }, tiers: plan("45m") }),
      ).toBe("45m");
      expect(models.ollamaKeepAlive({ env: {}, tiers: plan(bad) })).toBe("20m");
    }
    expect(
      models.ollamaKeepAlive({ env: { FRIDAY_OLLAMA_KEEP_ALIVE: "500ms" }, tiers: null }),
    ).toBe("500ms");
    expect(models.ollamaKeepAlive({ env: { FRIDAY_OLLAMA_KEEP_ALIVE: "-1" }, tiers: null })).toBe(
      -1,
    );
  });

  it("the main-process warm call passes no hard-coded duration", () => {
    const src = readFileSync(path.join(process.cwd(), "electron/main.cjs"), "utf8");
    expect(src).not.toMatch(/ollamaWarm\(tag, "5m"\)/);
    // The hold comes from the residency rules; no call writes a time of its own.
    expect(src).not.toMatch(/ollamaWarm\([^()]*"\d+[smh]"/);
  });
});

describe("the hold of a live voice session reaches Ollama and leaves with it", () => {
  const main = readFileSync(path.join(__dirname, "../../electron/main.cjs"), "utf8");

  it("every turn, the load before it and the warm-up carry the hold of the residency rules", () => {
    expect(main).toMatch(
      /keepAlive: residency\.keepAliveFor\(residencySpecOf\(ollamaTagOfRow\(model\)\)\)/,
    );
    expect(main).toMatch(
      /modelsApi\.ollamaWarm\(tag, residency\.keepAliveFor\(residencySpecOf\(tag\)\)\)/,
    );
    expect(main).toMatch(/const keepAlive = residency\.keepAliveFor\(residencySpecOf\(tag\)\);/);
  });

  it("leaving Auto, un-pinning a model and closing FRIDAY give the model its own time back", () => {
    expect(main).toMatch(
      /if \(wasLive !== residency\.voiceSessionLive\(\)\) \{[\s\S]{0,160}refreshOllamaHold\(\[brain\]\)/,
    );
    expect(main).toMatch(/applyKeepLoaded\(\);\s*void refreshOllamaHold\(/);
    const step = main.slice(main.indexOf("lifeSteps.kernel = async () => {"));
    expect(step.indexOf("releaseOllamaHolds()")).toBeGreaterThan(0);
    expect(step.indexOf("releaseOllamaHolds()")).toBeLessThan(step.indexOf("stopKernel("));
    // The refresh never loads a model that is not there.
    const refresh = main.slice(main.indexOf("async function refreshOllamaHold("));
    expect(refresh.indexOf("if (!residentModelTag(tag)) continue;")).toBeLessThan(
      refresh.indexOf("ollamaWarm("),
    );
  });

  it("reading the fixed head ahead uses the turn's own window, no thinking and one word", () => {
    const body = models.ollamaPrimeBody("m:2b", "You are FRIDAY.", -1, {
      ramGb: 16,
      env: { FRIDAY_OLLAMA_NUM_CTX: "4096" },
      tiers: null,
    });
    expect(body).toEqual({
      model: "m:2b",
      messages: [{ role: "system", content: "You are FRIDAY." }],
      stream: false,
      think: false,
      keep_alive: -1,
      options: { num_ctx: 4096, num_predict: 1 },
    });
  });
});
