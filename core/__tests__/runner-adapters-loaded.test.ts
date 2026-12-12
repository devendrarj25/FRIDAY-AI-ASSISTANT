/** The runners other than Ollama report what they hold loaded, read-only, from the engine's own model list. */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const { createRunnerAdapters } = require_(
  path.resolve(import.meta.dirname, "../../electron/runner-adapters.cjs"),
);

const make = (row: unknown) =>
  createRunnerAdapters({
    models: {
      ENGINE_CONTROL: { lmstudio: { probe: () => true }, ollama: { probe: () => true } },
      engineStatus: async () => [],
      localEngine: async () => row,
      ollamaRunning: async () => ({ ok: true, models: [] }),
    },
    userData: () => null,
  });

describe("loaded() of a non-Ollama server", () => {
  it("lists only the models the engine says are loaded", async () => {
    const adapters = make({
      online: true,
      models: [
        { id: "a", loaded: true, sizeGb: 2 },
        { id: "b", loaded: false },
        { id: "c", notice: "downloaded, not loaded" },
        { id: "d" },
      ],
    });
    const loaded = await adapters.lmstudio.loaded();
    expect(loaded.map((m: { id: string }) => m.id)).toEqual(["a", "d"]);
    expect(loaded[0].sizeMb).toBe(2048);
  });

  it("is empty when the engine is offline, and Ollama keeps its own reader", async () => {
    expect(await make({ online: false, models: [{ id: "a" }] }).lmstudio.loaded()).toEqual([]);
    expect(await make(null).lmstudio.loaded()).toEqual([]);
    expect(await make({ online: true, models: [] }).ollama.loaded()).toEqual([]);
  });
});
