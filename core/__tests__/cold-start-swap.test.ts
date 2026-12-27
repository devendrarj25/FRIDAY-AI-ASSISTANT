/**
 * What a turn does about a model that is not loaded (electron/main.cjs settleColdStart and warmAfterSwap, the real text of
 * both): speech never waits, typed chat is answered by the loaded model twice at most while the right one loads behind it,
 * and on a PC that holds one model at a time a live voice session keeps its brain for every typed turn too.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const router = require_("../../electron/model-router.cjs");
const prewarm = require_("../../electron/model-prewarm.cjs");
const main = readFileSync(resolve(process.cwd(), "electron/main.cjs"), "utf8");

function sourceOf(head: string): string {
  const from = main.indexOf(head);
  expect(from, head).toBeGreaterThan(0);
  return main.slice(from, main.indexOf("\n}\n", from) + 2);
}

const row = (tag: string) => ({
  id: `ollama:${tag}`,
  type: "local",
  label: tag,
  meta: { providerId: "ollama", modelName: tag },
});
const BIG = row("big:9b");
const SMALL = row("small:4b");

type Turn = { surface?: "chat" | "voice"; task?: string; prompt?: string; wanted?: string[] };

function rig(o: { smallCard?: boolean; picks?: string[]; brain?: string } = {}) {
  const loaded = new Set(["small:4b"]);
  const sent: Array<{ channel: string }> = [];
  const asked: Array<{ trigger: string; tag: string; role: string }> = [];
  const deps: Record<string, unknown> = {
    residentModelTag: (tag: string) => loaded.has(tag),
    routeChoice: () => ({ ids: o.picks ?? [] }),
    voiceHoldsTheMemory: () => o.smallCard === true,
    voiceBrainTag: () => o.brain ?? "small:4b",
    modelRouter: router,
    coldLoadStats: { median: () => null },
    swapMemory: prewarm.createSwapMemory(),
    chatsInFlight: new Set(),
    modelPrewarm: { request: (r: (typeof asked)[number]) => asked.push(r) },
    send: (channel: string) => sent.push({ channel }),
    require: (name: string) => require_(name.replace("./", "../../electron/")),
  };
  const code = `${sourceOf("function settleColdStart(")}\n${sourceOf("function warmAfterSwap() {")}\nreturn { settleColdStart, warmAfterSwap };`;
  const built = new Function(...Object.keys(deps), code)(...Object.values(deps));
  const turn = (t: Turn = {}, candidates = [BIG, SMALL]) =>
    built.settleColdStart({
      candidates,
      request: { requestId: "r", routingSurface: t.surface ?? "chat" },
      task: t.task ?? "chat",
      wanted: t.wanted ?? [],
      prompt: t.prompt ?? "hello",
    })[0].id as string;
  return {
    turn,
    ended: () => built.warmAfterSwap(),
    loaded,
    sent,
    asked,
    memory: deps["swapMemory"],
  };
}

describe("typed chat", () => {
  it("is answered by the loaded model twice, and the right one loads behind each answer", () => {
    const r = rig();
    for (let i = 0; i < 2; i += 1) {
      expect(r.turn()).toBe(SMALL.id);
      r.ended();
    }
    expect(r.asked).toEqual([
      { trigger: "after-swap", tag: "big:9b", role: "best" },
      { trigger: "after-swap", tag: "big:9b", role: "best" },
    ]);
    // The third turn waits for the better model and says so.
    expect(r.turn()).toBe(BIG.id);
    expect(r.sent).toEqual([{ channel: "chat:model-loading" }]);
    r.ended();
    expect(r.asked).toHaveLength(2);
    // Once it is loaded it simply answers.
    r.loaded.add("big:9b");
    expect(r.turn()).toBe(BIG.id);
  });

  it("a hard question and a model he picked himself are never swapped", () => {
    expect(rig().turn({ task: "reasoning" })).toBe(BIG.id);
    expect(rig({ picks: [BIG.id] }).turn()).toBe(BIG.id);
    expect(rig().turn({ wanted: [BIG.id] })).toBe(BIG.id);
  });
});

describe("speech", () => {
  it("never waits for a load, however often, and its brain loads behind the answer", () => {
    const r = rig({ brain: "big:9b" });
    for (let i = 0; i < 5; i += 1) expect(r.turn({ surface: "voice" })).toBe(SMALL.id);
    r.ended();
    expect(r.asked).toEqual([{ trigger: "after-swap", tag: "big:9b", role: "fast" }]);
  });

  it("keeps its brain where one model fits: every typed turn uses it, nothing bigger loads, his own pick still does", () => {
    const r = rig({ smallCard: true });
    for (let i = 0; i < 4; i += 1) expect(r.turn()).toBe(SMALL.id);
    r.ended();
    expect(r.asked).toEqual([]);
    // the bigger model never loads during a voice session, whatever the question
    for (const task of ["coding", "reasoning", "vision"]) expect(r.turn({ task })).toBe(SMALL.id);
    expect(r.sent).toEqual([]);
    expect(r.turn({ task: "coding", wanted: [BIG.id] })).toBe(BIG.id);
    // the brain that is still loading takes the turn too, instead of a second model beside it
    r.loaded.clear();
    expect(r.turn({ task: "coding" })).toBe(SMALL.id);
  });

  it("asks the plan which PCs hold one model at a time", () => {
    const held = (vramGb: number, kind: string, live = true) =>
      new Function(
        "residency",
        "routingHardwareFacts",
        "modelsApi",
        `${sourceOf("function voiceHoldsTheMemory() {")}\nreturn voiceHoldsTheMemory();`,
      )({ voiceSessionLive: () => live }, () => ({ vramGb }), {
        chatPlanNow: () => ({ placement: { kind } }),
      });
    expect(held(0, "cpu")).toBe(true);
    expect(held(6, "hybrid")).toBe(true);
    expect(held(8, "gpu")).toBe(true);
    expect(held(12, "hybrid")).toBe(true); // the 26b with its experts in RAM
    expect(held(12, "gpu")).toBe(false);
    expect(held(6, "hybrid", false)).toBe(false);
  });
});

describe("the voice brain that made room for a model he picked himself", () => {
  const rigged = (
    o: { live?: boolean; held?: string[]; busy?: boolean; running?: boolean } = {},
  ) => {
    const warmed: string[] = [];
    const deps: Record<string, unknown> = {
      chatsInFlight: new Set(o.busy ? ["r"] : []),
      voiceHoldsTheMemory: () => o.live !== false,
      voiceBrainTag: () => "small:4b",
      modelsApi: { mainRunnerServes: () => true, ollamaUnload: () => undefined },
      mainRunner: {
        service: {
          isRunning: () => o.running !== false,
          residents: () => (o.held ?? ["big:9b"]).map((id) => ({ id })),
        },
      },
      modelRouter: router,
      loadLeases: { runLoad: async (_lane: string, run: () => unknown) => run() },
      warmAndPrime: (tag: string) => warmed.push(tag),
    };
    const code = `${sourceOf("function voiceBrainBack() {")}\nreturn voiceBrainBack;`;
    new Function(...Object.keys(deps), code)(...Object.values(deps))();
    return warmed;
  };

  it("comes back when that answer has ended, and only while the talk goes on", () => {
    expect(rigged()).toEqual(["small:4b"]);
    expect(rigged({ live: false })).toEqual([]);
    expect(rigged({ busy: true })).toEqual([]);
    expect(rigged({ held: ["small:4b"] })).toEqual([]);
    // Nothing was loaded in its place (Stop, or a server he closed): nothing is loaded by itself.
    expect(rigged({ held: [] })).toEqual([]);
    expect(rigged({ running: false })).toEqual([]);
    expect(main).toMatch(/warmAfterSwap\(\);\s*voiceBrainBack\(\);/);
  });
});

describe("a job of the Install Manager on llama.cpp", () => {
  const job = async (id: string, action: string) => {
    const steps: string[] = [];
    const deps: Record<string, unknown> = {
      toolchain: {
        toolById: (name: string) => ({ id: name === "llama-cpp" ? "llama.cpp" : name }),
        runJob: async () => steps.push("job"),
      },
      mainRunner: {
        service: { stop: async () => steps.push("stop") },
        filesChanged: async () => steps.push("look again"),
      },
      paths: { root: () => "/r" },
      getWorkspaceRoot: () => "/r",
      send: () => undefined,
    };
    const code = `${sourceOf("async function runToolJob(")}\nreturn runToolJob;`;
    await new Function(...Object.keys(deps), code)(...Object.values(deps))(id, action);
    return steps;
  };

  it("ends the server before its files go, and the main runner sees a new build at once", async () => {
    expect(await job("llama-cpp", "uninstall")).toEqual(["stop", "job", "look again"]);
    expect(await job("llama.cpp", "update")).toEqual(["job", "look again"]);
    expect(await job("Ollama", "uninstall")).toEqual(["job"]);
  });
});
