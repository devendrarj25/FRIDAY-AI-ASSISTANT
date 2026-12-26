/**
 * What a turn does about a model that is not loaded (electron/main.cjs settleColdStart and warmAfterSwap, the real text of
 * both): speech never waits, typed chat is answered by the loaded model twice at most while the right one loads behind it,
 * and on a small card a live voice session keeps its brain for the easy typed turns too.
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
    voiceHoldsSmallCard: () => o.smallCard === true,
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

  it("keeps its brain on a small card: easy typed turns use it, hard ones may load, nothing loads behind", () => {
    const r = rig({ smallCard: true });
    for (let i = 0; i < 4; i += 1) expect(r.turn()).toBe(SMALL.id);
    r.ended();
    expect(r.asked).toEqual([]);
    expect(r.turn({ task: "coding" })).toBe(BIG.id);
  });
});
