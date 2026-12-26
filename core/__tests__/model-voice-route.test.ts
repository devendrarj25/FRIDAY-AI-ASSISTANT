/**
 * Voice can have a model choice of its own. Until the owner gives it one it follows chat, and a spoken turn then carries
 * its own mode, picks and strategy without touching what chat uses.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import {
  modelRegistry,
  normaliseVoiceRoute,
  VOICE_ROUTE_DEFAULT,
} from "../../src/lib/friday/model-registry";
import {
  applySelectionMode,
  modeContextFromRegistry,
  pinManualModel,
  setManualFallbackPolicy,
  setMultiPicks,
  setMultiStrategy,
  toggleMultiPick,
} from "../../src/lib/friday/model-modes";
import { withRoutingDefaults } from "../../src/lib/friday/brain-engine";
import { inspectCrossModeSync } from "../../src/lib/friday/cross-mode-sync";
import { brainTile } from "../../src/lib/friday/models-strip";

const router = createRequire(import.meta.url)("../../electron/model-router.cjs");
const voice = { surface: "voice" } as const;

beforeEach(async () => {
  await modelRegistry.setRouteMode("auto");
  modelRegistry.setSelection([]);
  await modelRegistry.setStrategy("auto");
  await modelRegistry.setManualFallback("local-fallback");
  await modelRegistry.setVoiceRoute({ follow: true });
});

describe("the model choice of voice", () => {
  it("follows chat until it gets its own", async () => {
    await applySelectionMode("local-only");
    expect(modelRegistry.choiceFor("voice")).toMatchObject({ follow: true, mode: "local-only" });
    expect(withRoutingDefaults({ routingSurface: "voice" }).routeMode).toBe("local-only");
  });

  it("goes its own way while chat keeps its mode, and the reverse", async () => {
    await applySelectionMode("local-only");
    await pinManualModel("gemini:flash", voice);
    expect(modelRegistry.getSnapshot()).toMatchObject({ routeMode: "local-only", selected: [] });
    const spoken = withRoutingDefaults({ routingSurface: "voice" });
    expect(spoken).toMatchObject({ routeMode: "manual", modelIds: ["gemini:flash"] });
    expect(spoken.routingContract?.selectedModelIds).toEqual(["gemini:flash"]);
    const typed = withRoutingDefaults({ routingSurface: "chat" });
    expect(typed.routeMode).toBe("local-only");
    expect(typed.modelIds).toBeUndefined();

    await applySelectionMode("cloud-only");
    await applySelectionMode("local-only", voice);
    expect(withRoutingDefaults({}).routeMode).toBe("cloud-only");
    expect(withRoutingDefaults({ routingSurface: "voice" }).routeMode).toBe("local-only");
  });

  it("starts its own choice from what voice did until now", async () => {
    await pinManualModel("a:1");
    await modelRegistry.setVoiceRoute({ follow: false });
    expect(modelRegistry.choiceFor("voice")).toMatchObject({
      follow: false,
      mode: "manual",
      ids: ["a:1"],
    });
  });

  it("has its own several models, strategy and fallback", async () => {
    await setMultiPicks(["a:1", "b:2"], voice);
    await toggleMultiPick("c:3", voice);
    await setMultiStrategy("race", voice);
    await setManualFallbackPolicy("fail-closed", voice);
    expect(modelRegistry.getSnapshot()).toMatchObject({
      routeMode: "auto",
      strategy: "auto",
      manualFallback: "local-fallback",
      selected: [],
    });
    expect(modeContextFromRegistry(voice)).toMatchObject({
      mode: "multi",
      picks: ["a:1", "b:2", "c:3"],
      strategy: "race",
      manualFallback: "fail-closed",
    });
    expect(modeContextFromRegistry().mode).toBe("auto");
  });

  it("goes back to the chat choice when he says so", async () => {
    await applySelectionMode("cloud-only", voice);
    await modelRegistry.setVoiceRoute({ follow: true });
    expect(modelRegistry.getSnapshot().voiceRoute).toEqual({ ...VOICE_ROUTE_DEFAULT, ids: [] });
  });

  it("reads a stored value exactly as the main process does", () => {
    for (const raw of [
      null,
      "cloud",
      [],
      { follow: true, mode: "manual", ids: ["x"] },
      { follow: false, mode: "manual", ids: ["x", "y"] },
      { follow: false, mode: "nope", ids: [" a ", "a", 3, ""], strategy: "race" },
      { follow: false, mode: "multi", ids: Array.from({ length: 30 }, (_, i) => `m:${i}`) },
    ])
      expect(normaliseVoiceRoute(raw)).toEqual(router.normaliseVoiceRoute(raw));
  });

  it("is no drift between chat and voice", async () => {
    await applySelectionMode("cloud-only", voice);
    const report = inspectCrossModeSync();
    expect(report.drifts.filter((d) => d.id.startsWith("model-"))).toEqual([]);
  });

  it("shows both models in the strip when they differ", () => {
    const order = [{ id: "a", label: "Alpha", place: "This PC", role: "", why: "" }];
    const input = {
      loaded: true,
      bridge: true,
      resolution: { order, problems: [], fansOut: false },
      routeMode: "auto",
      models: [],
    } as never as Parameters<typeof brainTile>[0];
    expect(brainTile({ ...input, voiceLead: "Beta" })).toMatchObject({
      value: "Chat: Alpha",
      sub: "Voice: Beta",
    });
    expect(brainTile({ ...input, voiceLead: "" }).value).toBe("Alpha");
  });
});

describe("a shape chosen for several models", () => {
  it("does not go on shaping Auto after Multi, and one chosen in Auto stays", async () => {
    for (const options of [{}, voice]) {
      await setMultiPicks(["a:1", "b:2"], options);
      await setMultiStrategy("race", options);
      await applySelectionMode("auto", options);
      expect(modelRegistry.choiceFor(options === voice ? "voice" : "chat").strategy).toBe("auto");
      await setMultiStrategy("cascade", options);
      await applySelectionMode("hybrid", options);
      expect(modelRegistry.choiceFor(options === voice ? "voice" : "chat").strategy).toBe(
        "cascade",
      );
    }
  });
});
