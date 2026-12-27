/**
 * Chat and voice each have a model choice (settings.voiceRoute). Voice follows chat until the owner gives it its own; the
 * voice mode (Local, Cloud, Hybrid) places the brain on top. Both surfaces are driven through the real
 * `resolveChatModels` of electron/main.cjs, so no place of the turn path can go on reading the chat picks for a spoken turn.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { voiceBrainRouteMode } from "../../src/lib/friday/brain/cognitive-route";
import {
  choiceOf,
  normaliseVoiceRoute,
  ROUTE_MODES,
  VOICE_ROUTE_DEFAULT,
} from "../../src/lib/friday/model-registry";
import { pinKnowledgeClock } from "./helpers/knowledge-clock";

const require_ = createRequire(import.meta.url);
pinKnowledgeClock();
const router = require_("../../electron/model-router.cjs");
const main = readFileSync(resolve(process.cwd(), "electron/main.cjs"), "utf8");

type Settings = Record<string, unknown>;
type Voice = Record<string, unknown> | null;

const local = (tag: string) => ({
  id: `ollama:${tag}`,
  type: "local",
  providerId: "ollama",
  contextK: 32,
  meta: { providerId: "ollama", kind: "local", modelName: tag, connected: true, sizeGb: 3 },
});
const cloud = {
  id: "gemini:gemini-3.5-flash-lite",
  type: "cloud",
  providerId: "gemini",
  providerModelId: "gemini-3.5-flash-lite",
  contextK: 1000,
  meta: {
    providerId: "gemini",
    kind: "cloud",
    modelName: "gemini-3.5-flash-lite",
    connected: true,
  },
};
const MODELS = [local("small:2b"), local("big:9b"), cloud];

/** One top-level function of main.cjs, by its name. */
function sourceOf(head: string): string {
  const from = main.indexOf(head);
  expect(from, head).toBeGreaterThan(0);
  return main.slice(from, main.indexOf("\n}\n", from) + 2);
}

/** The real resolveChatModels and routeChoice of main.cjs over stub stores: the models it would try, in order. */
function resolver(settings: Settings, voice: Voice = null, online = true) {
  const deps: Record<string, unknown> = {
    routableLive: true,
    routableCache: { at: 1, models: MODELS },
    refreshRoutable: async () => ({ models: MODELS }),
    lastHardware: {},
    hardwareBoot: null,
    hardwareBootWaited: true,
    modelRouter: router,
    readSettings: () => settings,
    voicePreferences: () => voice,
    modelRouteMode: () => router.normaliseRouteMode(settings["modelRouteMode"]),
    modelSelection: () => (settings["modelSelection"] as string[]) ?? [],
    modelRouteStrategy: () => "auto",
    modelManualFallback: () => "local-fallback",
    modelQualityTarget: () => "balanced",
    checkNetwork: async () => ({ online }),
    effectiveUsagePolicy: () => "free-only",
    providerHealth: new router.ProviderHealthManager(),
    routingHardwareFacts: () => null,
    modelsApi: { chatPlanNow: () => null, lazyVerifyForRoute: async () => undefined },
    syncKernelModels: async () => undefined,
    withLiveResidents: (models: unknown[]) => models,
    log: () => undefined,
    billingState: () => ({}),
    billingPolicy: { paidUnlocked: () => ({ allowed: false }) },
  };
  const code = `${sourceOf("function routeChoice(surface) {")}\n${sourceOf("async function resolveChatModels(")}\nreturn resolveChatModels;`;
  const build = new Function(...Object.keys(deps), code);
  const resolveChatModels = build(...Object.values(deps)) as (
    requested: string[],
    task: string,
    mode: string | null,
    options: Record<string, unknown>,
  ) => Promise<Array<{ id: string }>>;
  return async (surface: "chat" | "voice", requested: string[] = [], mode: string | null = null) =>
    (await resolveChatModels(requested, "chat", mode, { surface })).map((m) => m.id);
}

const BIG = "ollama:big:9b";
const SMALL = "ollama:small:2b";

describe("one choice per surface, through resolveChatModels", () => {
  it("chat uses the chat choice and never the one of voice", async () => {
    const run = resolver({
      modelRouteMode: "manual",
      modelSelection: [BIG],
      voiceRoute: { follow: false, mode: "manual", ids: [SMALL], manualFallback: "fail-closed" },
    });
    expect((await run("chat"))[0]).toBe(BIG);
  });

  it("voice uses its own choice and never the one of chat", async () => {
    const run = resolver({
      modelRouteMode: "manual",
      modelSelection: [BIG],
      voiceRoute: { follow: false, mode: "manual", ids: [SMALL], manualFallback: "fail-closed" },
    });
    expect(await run("voice")).toEqual([SMALL]);
  });

  it("voice in the cloud while chat stays on this PC, and the reverse", async () => {
    const a = resolver({
      modelRouteMode: "local-only",
      voiceRoute: { follow: false, mode: "cloud-only" },
    });
    expect(await a("voice")).toEqual([cloud.id]);
    expect((await a("chat")).every((id) => id.startsWith("ollama:"))).toBe(true);
    const b = resolver({
      modelRouteMode: "cloud-only",
      voiceRoute: { follow: false, mode: "local-only" },
    });
    expect((await b("voice")).every((id) => id.startsWith("ollama:"))).toBe(true);
    expect(await b("chat")).toEqual([cloud.id]);
  });

  it("a missing or damaged voice choice follows chat, so an older install changes nothing", async () => {
    for (const voiceRoute of [undefined, null, 5, [], { mode: "cloud-only" }, { follow: "no" }]) {
      const run = resolver({ modelRouteMode: "manual", modelSelection: [BIG], voiceRoute });
      expect((await run("voice"))[0], JSON.stringify(voiceRoute)).toBe(BIG);
    }
  });

  it("several models: the picks of that surface are the whole pool", async () => {
    const run = resolver({
      modelRouteMode: "auto",
      voiceRoute: { follow: false, mode: "multi", ids: [SMALL, cloud.id] },
    });
    expect([...(await run("voice"))].sort()).toEqual([cloud.id, SMALL].sort());
  });

  it("the words of one turn still win over the stored choice", async () => {
    const run = resolver({ voiceRoute: { follow: false, mode: "manual", ids: [SMALL] } });
    expect((await run("voice", [BIG], "manual"))[0]).toBe(BIG);
  });
});

describe("the voice mode really places the brain", () => {
  const parts = (word: string) => ({
    earMode: word,
    speakerMode: word,
    stageModes: { brain: word },
  });

  it("Local, Cloud and Hybrid move it; Auto leaves the choice of the surface", async () => {
    const settings = { modelRouteMode: "auto" };
    const at = (word: string) => resolver(settings, parts(word))("voice");
    expect((await at("local")).every((id) => id.startsWith("ollama:"))).toBe(true);
    expect(await at("cloud")).toEqual([cloud.id]);
    const hybrid = await at("hybrid");
    expect(hybrid[0]!.startsWith("ollama:")).toBe(true);
    expect(hybrid).toContain(cloud.id);
    expect((await at("auto"))[0]!.startsWith("ollama:")).toBe(true);
    // Typed chat never moves with it.
    expect((await resolver(settings, parts("cloud"))("chat"))[0]!.startsWith("ollama:")).toBe(true);
  });

  it("Custom sets the brain alone, and offline never sends a cloud brain", async () => {
    const custom = { earMode: "local", speakerMode: "local", stageModes: { brain: "cloud" } };
    expect(await resolver({}, custom)("voice")).toEqual([cloud.id]);
    expect(await resolver({}, custom, false)("voice")).toEqual([]);
  });

  it("the page and the main process read every stored voice mode the same way", () => {
    const words = ["auto", "local", "cloud", "hybrid", undefined, "nonsense"];
    let seen = 0;
    for (const brain of words)
      for (const earMode of words)
        for (const speakerMode of words)
          for (const privacyMode of [false, true]) {
            const voice = {
              ...(earMode ? { earMode } : {}),
              ...(speakerMode ? { speakerMode } : {}),
              ...(brain ? { stageModes: { brain } } : {}),
              privacyMode,
            };
            expect(router.voiceStageMode(voice) ?? undefined, JSON.stringify(voice)).toBe(
              voiceBrainRouteMode(voice, "voice"),
            );
            seen += 1;
          }
    expect(seen).toBe(432);
    // Keep speech on this PC beats a cloud brain.
    expect(router.voiceStageMode({ stageModes: { brain: "cloud" }, privacyMode: true })).toBe(
      "local-only",
    );
  });
});

describe("the stored value has one shape on both sides", () => {
  it("normalises the same way in the page and in the main process", () => {
    const samples: unknown[] = [
      undefined,
      null,
      "x",
      [],
      { follow: true, mode: "multi", ids: ["a"] },
      { follow: false },
      { follow: false, mode: "manual", ids: [" a ", "b", 3, ""], strategy: "race" },
      { follow: false, mode: "nope", ids: "a", strategy: "nope", manualFallback: "nope" },
      ...ROUTE_MODES.map((mode) => ({ follow: false, mode, ids: ["a", "a", "b"] })),
    ];
    for (const raw of samples)
      expect(router.normaliseVoiceRoute(raw), JSON.stringify(raw)).toEqual(
        normaliseVoiceRoute(raw),
      );
    expect(router.normaliseVoiceRoute(null)).toEqual(VOICE_ROUTE_DEFAULT);
  });

  it("all six modes can be given to voice alone", () => {
    for (const mode of ROUTE_MODES) {
      const state = {
        routeMode: "auto" as const,
        selected: ["chat-pick"],
        strategy: "auto" as const,
        manualFallback: "local-fallback" as const,
        voiceRoute: normaliseVoiceRoute({ follow: false, mode, ids: ["voice-pick"] }),
      };
      expect(choiceOf(state, "voice")).toMatchObject({ mode, ids: ["voice-pick"] });
      expect(choiceOf(state, "chat")).toMatchObject({ mode: "auto", ids: ["chat-pick"] });
      const mine = router.routeChoiceFor("voice", {
        chat: { mode: "auto", ids: ["chat-pick"] },
        voiceRoute: { follow: false, mode, ids: ["voice-pick"] },
      });
      expect(mine).toMatchObject({ mode, ids: ["voice-pick"], follow: false });
    }
  });

  it("no turn path of the main process reads the chat picks or mode past the surface", () => {
    for (const head of [
      "async function resolveChatModels(",
      "function settleColdStart(",
      "function reportNoModel(",
      "async function startChatTurn(",
      "async function runPlannedChat(",
      "async function streamOnceRaw(",
    ]) {
      const body = sourceOf(head);
      expect(body, head).not.toMatch(
        /modelSelection\(\)|modelRouteMode\(\)|modelRouteStrategy\(\)|modelManualFallback\(\)/,
      );
    }
  });
});
