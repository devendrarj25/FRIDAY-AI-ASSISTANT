/**
 * The older Multi-model panel in the models engine drives the real router
 * store: a Local answer choice becomes a route strategy, Parallel switches
 * between a parallel and a fallback shape, and a pick with no live row warns
 * instead of pretending. Majority vote has no executor and says so.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { models } from "../../src/lib/friday/models-engine";
import { modelRegistry } from "../../src/lib/friday/model-registry";

const flush = async () => {
  // The selection-mode module loads on first use; wait for it, then for the store writes behind it.
  await import("../../src/lib/friday/model-modes");
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};
const strategy = () => modelRegistry.getSnapshot().strategy;
const lastLog = () => models.state.log[0]?.line ?? "";

beforeEach(async () => {
  await modelRegistry.setStrategy("auto");
  await modelRegistry.setRouteMode("auto");
  modelRegistry.setSelection([]);
});

describe("Local answer choices run as route strategies", () => {
  it("show all, first good and judged each set the strategy the router reads", async () => {
    models.setLocalAnswer("first-good");
    await flush();
    expect(strategy()).toBe("race");
    models.setLocalAnswer("judged");
    await flush();
    expect(strategy()).toBe("candidate-judge");
    models.setLocalAnswer("show-all");
    await flush();
    expect(strategy()).toBe("parallel");
  });

  it("majority vote keeps the strategy and the log says it is not wired", async () => {
    models.setLocalAnswer("first-good");
    await flush();
    models.setLocalAnswer("majority");
    await flush();
    expect(strategy()).toBe("race");
    expect(models.state.localAnswer).toBe("majority");
    expect(lastLog()).toMatch(/not wired/i);
  });
});

describe("Parallel execution", () => {
  it("on moves a fallback to parallel, off moves a parallel back to fallback", async () => {
    await modelRegistry.setStrategy("fallback");
    models.setParallel(true);
    await flush();
    expect(strategy()).toBe("parallel");
    models.setParallel(false);
    await flush();
    expect(strategy()).toBe("fallback");
  });

  it("leaves a role strategy alone", async () => {
    await modelRegistry.setStrategy("primary-critic");
    models.setParallel(true);
    await flush();
    expect(strategy()).toBe("primary-critic");
    models.setParallel(false);
    await flush();
    expect(strategy()).toBe("primary-critic");
  });
});

describe("a catalog pick without a live row", () => {
  it("is kept in the panel but warns that chat cannot use it, and changes no router pick", async () => {
    models.state.multiModel = [];
    models.toggleMulti("qwen2.5-32b");
    await flush();
    expect(models.state.multiModel).toContain("qwen2.5-32b");
    expect(modelRegistry.getSnapshot().selected).toEqual([]);
    expect(lastLog()).toMatch(/no live router row/);
    models.toggleMulti("qwen2.5-32b");
    expect(models.state.multiModel).not.toContain("qwen2.5-32b");
  });
});
