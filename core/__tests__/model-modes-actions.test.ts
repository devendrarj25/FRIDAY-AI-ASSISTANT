/**
 * The write path of the selection modes: one function per owner action, each
 * writing the registry store the router bridge reads. Run without a desktop
 * bridge, the local choice stands, which is what the browser preview does too.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { modelRegistry } from "../../src/lib/friday/model-registry";
import {
  applySelectionMode,
  modeContextFromRegistry,
  pinManualModel,
  resolveSelection,
  setManualFallbackPolicy,
  setMultiPicks,
  setMultiStrategy,
  toggleMultiPick,
  useAutomatic,
} from "../../src/lib/friday/model-modes";

const state = () => modelRegistry.getSnapshot();

beforeEach(async () => {
  await modelRegistry.setRouteMode("auto");
  modelRegistry.setSelection([]);
  await modelRegistry.setStrategy("auto");
  await modelRegistry.setManualFallback("local-fallback");
});

describe("selection mode actions", () => {
  it("pinning a model switches to Manual with that one pick", async () => {
    await pinManualModel("gemini:flash");
    expect(state().routeMode).toBe("manual");
    expect(state().selected).toEqual(["gemini:flash"]);
  });

  it("Multi keeps every pick, also when it was reached from Manual", async () => {
    await pinManualModel("gemini:flash");
    await setMultiPicks(["gemini:flash", "groq:llama", "ollama:llama3.1"]);
    expect(state().routeMode).toBe("multi");
    expect(state().selected).toEqual(["gemini:flash", "groq:llama", "ollama:llama3.1"]);
  });

  it("toggling adds a model and removes it again", async () => {
    await toggleMultiPick("gemini:flash");
    await toggleMultiPick("groq:llama");
    expect(state().routeMode).toBe("multi");
    expect(state().selected).toEqual(["gemini:flash", "groq:llama"]);
    await toggleMultiPick("gemini:flash");
    expect(state().selected).toEqual(["groq:llama"]);
  });

  it("going from Multi to Manual keeps the first pick only", async () => {
    await setMultiPicks(["a:1", "b:2", "c:3"]);
    await applySelectionMode("manual");
    expect(state().routeMode).toBe("manual");
    expect(state().selected).toEqual(["a:1"]);
  });

  it("Automatic and Hybrid clear the picks, Local only and Cloud only keep them", async () => {
    await setMultiPicks(["a:1", "b:2"]);
    await applySelectionMode("local-only");
    expect(state().selected).toEqual(["a:1", "b:2"]);
    await applySelectionMode("cloud-only");
    expect(state().selected).toEqual(["a:1", "b:2"]);
    await applySelectionMode("hybrid");
    expect(state().selected).toEqual([]);
    await setMultiPicks(["a:1", "b:2"]);
    await useAutomatic();
    expect(state().routeMode).toBe("auto");
    expect(state().selected).toEqual([]);
  });

  it("the strategy and the manual fallback policy are stored values", async () => {
    await setMultiStrategy("candidate-judge");
    expect(state().strategy).toBe("candidate-judge");
    await setManualFallbackPolicy("fail-closed");
    expect(state().manualFallback).toBe("fail-closed");
    await setManualFallbackPolicy("nonsense" as never);
    expect(state().manualFallback).toBe("local-fallback");
  });

  it("the dry run reads the same store the controls write", async () => {
    await setMultiPicks(["a:1", "b:2"]);
    await setMultiStrategy("race");
    const ctx = modeContextFromRegistry();
    expect(ctx.mode).toBe("multi");
    expect(ctx.picks).toEqual(["a:1", "b:2"]);
    expect(ctx.strategy).toBe("race");
    expect(resolveSelection(ctx).lines.length).toBeGreaterThan(0);
  });
});
