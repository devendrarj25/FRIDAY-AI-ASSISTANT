/**
 * Who speaks and who writes, on every PC, in every mode, for every kind of turn: the real plan (setup-plan.cjs) feeds
 * the real router (model-router.cjs). Rules, not tags: the rows of config/chat-tiers.json may change, these stay true.
 *   - an installed chat model always answers unless the mode or a firewall forbids it
 *   - the voice and chat models never get worse when a PC gets more memory or a bigger card
 *   - the voice brain is quick, ordinary chat is written at reading speed, hard work goes to the biggest model
 *   - a private, offline or Local turn never has a cloud leg
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { nvidia, noGpu, other, type Facts } from "./helpers/synthetic-pcs";
import { pinKnowledgeClock } from "./helpers/knowledge-clock";

const require_ = createRequire(import.meta.url);
pinKnowledgeClock();
const router = require_("../../electron/model-router.cjs");
const setup = require_("../../electron/setup-plan.cjs");
const library = require_("../../electron/local-library.cjs");
const TIERS = require_("../../config/chat-tiers.json");
const weights = require_("../../electron/voice-weights.cjs");

type Placed = {
  tag: string;
  device: "gpu" | "hybrid" | "cpu";
  tokPerS: number;
  firstWordMs: number;
  numCtx: number;
  gpuShare: number;
};
type Brain = Placed & { order: Placed[]; slowFirstWordMs: number; sizeGb: number };
type Plan = {
  tag: string;
  numCtx: number;
  chatOrder: string[];
  hardOrder: string[];
  placement: { tokPerS: number; kind: string };
  voiceBrain: Brain;
  fastModel: { tag: string; sizeGb: number; needGb: number };
  bestModel: { tag: string; sizeGb: number } | null;
};

const planOf = (facts: Facts, options: Record<string, unknown> = {}): Plan =>
  setup.chatModelFor(facts, options);
const quality = (tag: string): number => setup.qualityOf(tag, TIERS);

const PCS: Array<[string, Facts]> = [
  ["no card, 8 GB", noGpu(8)],
  ["no card, 12 GB", noGpu(12)],
  ["no card, 16 GB", noGpu(16)],
  ["no card, 16 GB, weak processor", noGpu(16, { cpuClass: "low" })],
  ["no card, 16 GB, no AVX2", noGpu(16, { cpu: { avx2: false } })],
  ["no card, 16 GB, quick processor", noGpu(16, { cpuClass: "high" })],
  ["no card, 32 GB, quick processor", noGpu(32, { cpuClass: "high" })],
  ["no card, 64 GB", noGpu(64)],
  ["4 GB card, 16 GB", nvidia(4, 3.7, { ramGb: 16 })],
  ["4 GB card, 8 GB", nvidia(4, 3.7, { ramGb: 8 })],
  // 8 cores and 16 threads count as a mid processor (electron/hardware.cjs cpuClassOf)
  ["6 GB card, 16 GB (the owner's)", nvidia(6, 5.4, { ramGb: 15.8 })],
  ["6 GB card, 8 GB", nvidia(6, 5.4, { ramGb: 8 })],
  ["6 GB card, 32 GB", nvidia(6, 5.4, { ramGb: 32 })],
  ["8 GB card, 16 GB", nvidia(8, 7.5, { ramGb: 16 })],
  ["10 GB card, 32 GB", nvidia(10, 9.4, { ramGb: 32 })],
  ["12 GB card, 32 GB", nvidia(12, 11.4, { ramGb: 32 })],
  ["12 GB AMD card, 32 GB", other("amd", 12, {}, { ramGb: 32 })],
  ["16 GB card, 32 GB", nvidia(16, 15.4, { ramGb: 32 })],
  ["16 GB card, 64 GB", nvidia(16, 15.4, { ramGb: 64 })],
  ["24 GB card, 64 GB", nvidia(24, 23.4, { ramGb: 64 })],
  ["32 GB card, 64 GB", nvidia(32, 31, { ramGb: 64 })],
  ["48 GB card, 128 GB", nvidia(48, 47, { ramGb: 128 })],
];

const gbOf = (tag: string): number => {
  for (const tier of TIERS.tiers)
    for (const pin of [tier.fastPin, tier.bestPin, tier.upgrade])
      if (pin?.ollamaTag === tag) return pin.downloadGb;
  return 3;
};
const ollama = (tag: string, extra: Record<string, unknown> = {}) => ({
  id: `ollama:${tag}`,
  type: "local",
  providerId: "ollama",
  provider: "ollama",
  contextK: 32,
  meta: {
    providerId: "ollama",
    kind: "local",
    modelName: tag,
    connected: true,
    sizeGb: gbOf(tag),
    // What Ollama itself declares for these models.
    capabilities: ["completion", "vision", "tools", "thinking"],
    ...extra,
  },
});
/** A cloud model whose price the pinned pricing knowledge proves: one on a free tier, one that costs. */
const cloud = (access: "free" | "paid" = "free") => {
  const [provider, id] =
    access === "free" ? ["gemini", "gemini-3.5-flash-lite"] : ["groq", "openai/gpt-oss-20b"];
  return {
    id: `${provider}:${id}`,
    type: "cloud" as const,
    contextK: 128,
    providerId: provider,
    providerModelId: id,
    meta: { providerId: provider, kind: "cloud", modelName: id, connected: true },
  };
};

const installedOf = (plan: Plan) => [
  ...new Set([plan.fastModel.tag, plan.bestModel?.tag ?? plan.tag, plan.voiceBrain.tag]),
];
const MODES = ["auto", "local-only", "cloud-only", "hybrid", "manual", "multi"] as const;
type Turn = {
  name: string;
  surface: "chat" | "voice";
  task: string;
  lane?: "quick" | "full";
  requirements?: Record<string, unknown>;
  hard?: boolean;
};
const TURNS: Turn[] = [
  { name: "chat", surface: "chat", task: "chat" },
  { name: "hard chat", surface: "chat", task: "reasoning", hard: true },
  { name: "code", surface: "chat", task: "coding", hard: true },
  { name: "research", surface: "chat", task: "research", hard: true },
  {
    name: "a picture",
    surface: "chat",
    task: "vision",
    requirements: { vision: true },
    hard: true,
  },
  {
    name: "a long text",
    surface: "chat",
    task: "chat",
    requirements: { contextK: 20 },
  },
  { name: "voice, full lane", surface: "voice", task: "chat", lane: "full" },
  { name: "voice, quick lane", surface: "voice", task: "chat", lane: "quick" },
  { name: "hard voice", surface: "voice", task: "reasoning", lane: "full" },
];

const route = (
  models: unknown[],
  plan: Plan,
  facts: Facts,
  turn: Turn,
  options: Record<string, unknown> = {},
) =>
  router.routeRequest(models, {
    task: turn.task,
    surface: turn.surface,
    ...(turn.lane ? { lane: turn.lane } : {}),
    ...(turn.requirements ? { requirements: turn.requirements } : {}),
    policy: "free-only",
    hardware: facts,
    plan,
    limit: 4,
    ...options,
  });

describe("every PC, every mode, every kind of turn", () => {
  it.each(PCS)("%s: an installed model answers and each role goes to its model", (_name, facts) => {
    const plan = planOf(facts);
    const tags = installedOf(plan);
    const locals = tags.map((tag) => ollama(tag));
    const free = cloud();
    for (const mode of MODES)
      for (const turn of TURNS) {
        const say = `${mode}, ${turn.name}`;
        const preferred =
          mode === "manual"
            ? [`ollama:${plan.tag}`]
            : mode === "multi"
              ? [`ollama:${plan.tag}`, free.id]
              : [];
        const out = route([...locals, free], plan, facts, turn, { mode, preferred });
        const first = out.models[0];
        expect(first, `${say}: nobody answers`).toBeTruthy();
        if (mode === "cloud-only") {
          expect(
            out.models.every((m: { type: string }) => m.type === "cloud"),
            say,
          ).toBe(true);
          continue;
        }
        if (mode === "local-only")
          expect(
            out.models.every((m: { type: string }) => m.type === "local"),
            say,
          ).toBe(true);
        if (mode === "manual" || mode === "multi") {
          expect(first.id, say).toBe(`ollama:${plan.tag}`);
          continue;
        }
        // A long text is hard work only where the everyday writer's window is too small for it.
        const window = plan.voiceBrain.order.find((o) => o.tag === plan.chatOrder[0])?.numCtx ?? 0;
        const hard =
          turn.hard || (Number(turn.requirements?.["contextK"]) || 0) > (window || Infinity) / 1000;
        const slow = plan.voiceBrain.firstWordMs > plan.voiceBrain.slowFirstWordMs;
        if (turn.surface === "voice" && mode === "auto" && slow)
          expect(first.type, say).toBe("cloud");
        else
          expect(first.id, say).toBe(
            `ollama:${
              turn.surface === "voice"
                ? plan.voiceBrain.tag
                : hard
                  ? plan.hardOrder[0]
                  : plan.chatOrder[0]
            }`,
          );
      }
  });

  it.each(PCS)("%s: private, offline and Local turns have no cloud leg", (_name, facts) => {
    const plan = planOf(facts);
    const models = [...installedOf(plan).map((tag) => ollama(tag)), cloud()];
    for (const turn of TURNS)
      for (const closed of [
        { requirements: { privacy: "private" } },
        { offline: true },
        { mode: "local-only" },
      ]) {
        const out = route(models, plan, facts, turn, closed);
        expect(out.models.length, turn.name).toBeGreaterThan(0);
        expect(
          out.models.every((m: { type: string }) => m.type === "local"),
          turn.name,
        ).toBe(true);
      }
  });
});

describe("the pick of every PC class", () => {
  const E2 = "gemma4:e2b-it-qat";
  const E4 = "gemma4:e4b-it-qat";
  const G12 = "gemma4:12b-it-qat";
  const Q27 = "qwen3.8:27b-q4_K_M";
  const G26 = "gemma4:26b-a4b-it-qat";
  // [card, RAM, who speaks, who writes, who takes the hard work, the ear on the card]
  const WANT: Array<[number, number, string, string, string, boolean]> = [
    [0, 8, "qwen3.5:2b-q4_K_M", "qwen3.5:2b-q4_K_M", "qwen3.5:2b-q4_K_M", false],
    [0, 16, E2, E4, E4, false],
    [0, 32, E2, G26, G26, false],
    [4, 8, "qwen3.5:2b-q4_K_M", "qwen3.5:4b", "qwen3.5:4b", false],
    [4, 16, E2, E4, E4, false],
    [4, 32, E2, E4, E4, false],
    [6, 16, E4, E4, "qwen3.5:9b", false],
    [6, 32, E4, E4, G26, false],
    [8, 16, E4, "qwen3.5:9b", "qwen3.5:9b", false],
    [8, 32, E4, "qwen3.5:9b", "qwen3.5:9b", false],
    [10, 16, G12, G12, G12, false],
    [10, 32, G12, G12, G26, false],
    [12, 16, G12, G12, G12, true],
    [12, 32, G12, G12, G26, true],
    [16, 32, G12, G12, G26, true],
    [24, 64, Q27, Q27, Q27, true],
    [32, 64, Q27, Q27, Q27, true],
    [48, 64, "qwen3.8:27b-q8_0", "qwen3.8:27b-q8_0", "qwen3.8:27b-q8_0", true],
  ];
  it.each(WANT)("%i GB card, %i GB RAM", (vram, ram, speaks, writes, hard, earOnCard) => {
    for (const cpuClass of ["mid", "high"]) {
      const facts = vram
        ? nvidia(vram, vram - 0.6, { ramGb: ram, cpuClass })
        : noGpu(ram, { cpuClass });
      const plan = planOf(facts);
      expect([plan.voiceBrain.tag, plan.chatOrder[0], plan.hardOrder[0]], cpuClass).toEqual([
        speaks,
        writes,
        hard,
      ]);
      // On a card the brain that speaks is whole on it, beside the ear where the ear sits there too.
      if (vram) expect(plan.voiceBrain.device, cpuClass).toBe("gpu");
      const ear = weights.budgetFor(ram, 0, vram, { cudaRuntimeReady: vram > 0 }, {});
      expect(ear.sttDevice, cpuClass).toBe(earOnCard ? "cuda" : "cpu");
      const steps = TIERS.rules.voiceBrain.earVramGb as [number, number][];
      const kept = steps.reduce((gb, [from, need]) => (vram >= from ? need : gb), 0);
      expect(kept > 0, "the plan keeps room for exactly the ear that runs there").toBe(earOnCard);
    }
  });

  it("the one everyday model of 6 GB leaves room on the card for the picture part and the display", () => {
    const plan = planOf(nvidia(6, 5.4, { ramGb: 15.8 }));
    const row = plan.voiceBrain.order[0]!;
    expect(row).toMatchObject({ tag: E4, device: "gpu", numCtx: 16384 });
    // weights less the table, both windows, buffer and picture part: under what the display leaves of the card
    expect(plan.fastModel.needGb).toBeLessThanOrEqual(6 - TIERS.rules.voiceBrain.displayGb);
    expect(plan.voiceBrain.order.map((o) => o.tag)).toContain("qwen3.5:4b"); // the way back
  });
});

describe("a PC gains from its size", () => {
  const VRAM = [4, 6, 8, 10, 12, 16, 20, 24, 32, 48];
  const RAM = [8, 12, 16, 24, 32, 48, 64];

  it.each(PCS)(
    "%s: hard work goes to the biggest model, ordinary chat to one worth reading",
    (name, facts) => {
      const plan = planOf(facts);
      const rules = TIERS.rules.everyday;
      expect(plan.hardOrder[0]).toBe(plan.tag);
      for (const tag of [plan.voiceBrain.tag, plan.chatOrder[0]!])
        expect(quality(plan.tag), name).toBeGreaterThanOrEqual(quality(tag));
      const writer = plan.chatOrder[0]!;
      // Two chat models per PC: the everyday writer is one of them, never a third download.
      expect([plan.tag, plan.fastModel.tag], name).toContain(writer);
      if (writer !== plan.tag) {
        expect(writer).toBe(plan.voiceBrain.tag);
        // Either the best model writes slowly here, or its experts sit in RAM beside a card, where it reads slowly.
        if (plan.placement.kind !== "hybrid" || !/-a\d+b/.test(plan.tag)) {
          expect(plan.placement.tokPerS).toBeLessThan(rules.comfortTokPerS);
          expect(plan.voiceBrain.tokPerS).toBeGreaterThan(plan.placement.tokPerS);
          expect(quality(writer) / quality(plan.tag)).toBeGreaterThanOrEqual(rules.minQualityShare);
        } else expect(plan.voiceBrain.device).toBe("gpu");
      }
      // The spoken answer is never slower than the written one of the same PC's best model by more than the ear costs.
      expect(plan.voiceBrain.tokPerS, name).toBeGreaterThanOrEqual(
        Math.min(plan.placement.tokPerS, 15) * TIERS.rules.voiceBrain.oneModelRatio,
      );
    },
  );

  it("no PC with 12 GB of RAM and a normal processor speaks with a model that cannot read Hindi", () => {
    for (const [name, facts] of PCS) {
      if (Number(facts["ramGb"]) < 12) continue;
      expect(planOf(facts).voiceBrain.tag, name).not.toMatch(/^qwen3\.5:(0\.8b|2b)/);
    }
  });

  it("a bigger card never speaks or writes with a lower model", () => {
    for (const ram of [16, 32, 64])
      for (const cpuClass of ["mid", "high"]) {
        let voice = 0;
        let writes = 0;
        for (const vram of VRAM) {
          const plan = planOf(nvidia(vram, vram - 0.5, { ramGb: ram, cpuClass }));
          const say = `${vram} GB card, ${ram} GB RAM, ${cpuClass}: ${plan.voiceBrain.tag} / ${plan.chatOrder[0]}`;
          expect(quality(plan.voiceBrain.tag), say).toBeGreaterThanOrEqual(voice);
          expect(quality(plan.chatOrder[0]!), say).toBeGreaterThanOrEqual(writes);
          expect(quality(plan.tag), say).toBeGreaterThanOrEqual(quality(plan.chatOrder[0]!));
          voice = quality(plan.voiceBrain.tag);
          writes = quality(plan.chatOrder[0]!);
        }
        // The point of the rule: a 24 GB card does not speak with the model of a 4 GB one.
        expect(voice).toBeGreaterThan(20);
      }
  });

  it("more RAM never speaks with a lower model on a PC without a card", () => {
    for (const cpuClass of ["low", "mid", "high"]) {
      let voice = 0;
      for (const ram of RAM) {
        const plan = planOf(noGpu(ram, { cpuClass }));
        expect(quality(plan.voiceBrain.tag), `${ram} GB, ${cpuClass}`).toBeGreaterThanOrEqual(
          voice,
        );
        voice = quality(plan.voiceBrain.tag);
      }
    }
  });

  it("the voice brain lives beside the live ear and the display, fast enough to talk with", () => {
    const rules = TIERS.rules.voiceBrain;
    for (const vram of VRAM) {
      const plan = planOf(nvidia(vram, vram - 0.5, { ramGb: 32 }));
      const v = plan.voiceBrain;
      const floor = rules.minTokPerS[v.device];
      expect(v.tokPerS, `${vram} GB: ${v.tag}`).toBeGreaterThanOrEqual(floor * rules.oneModelRatio);
      // On any card she starts to speak within the time Auto calls slow.
      expect(v.firstWordMs, `${vram} GB: ${v.tag}`).toBeLessThan(rules.slowFirstWordMs);
    }
  });

  it("the first word is judged by what a spoken turn reads: it decides where Auto starts, never who speaks", () => {
    const at = (facts: Facts) => planOf(facts).voiceBrain;
    const starts = (facts: Facts) =>
      at(facts).firstWordMs > at(facts).slowFirstWordMs ? "cloud" : "here";
    // A mid processor reads a spoken turn within the time Auto calls slow; a weak one does not.
    for (const ram of [8, 12, 16, 32, 64]) expect(starts(noGpu(ram)), `${ram} GB`).toBe("here");
    expect(starts(noGpu(16, { cpuClass: "low" }))).toBe("cloud");
    // With the old long prompt the same models spoke, and every PC without a card opened on the cloud.
    const long = structuredClone(TIERS);
    long.rules.voiceBrain.promptTokens = 900;
    for (const [name, facts] of PCS) {
      const then = planOf(facts, { tiers: long }).voiceBrain;
      expect(then.tag, name).toBe(at(facts).tag);
      expect(then.firstWordMs, name).toBeGreaterThan(at(facts).firstWordMs);
    }
    expect(planOf(noGpu(16), { tiers: long }).voiceBrain.firstWordMs).toBeGreaterThan(3000);
  });

  it("a smaller measured ear leaves room for a better brain, never for a worse one", () => {
    for (const vram of VRAM) {
      const facts = nvidia(vram, vram - 0.5, { ramGb: 32 });
      const planned = quality(planOf(facts).voiceBrain.tag);
      expect(quality(planOf(facts, { earVramGb: 1.2 }).voiceBrain.tag)).toBeGreaterThanOrEqual(
        planned,
      );
      expect(quality(planOf(facts, { earVramGb: 3.2 }).voiceBrain.tag)).toBeLessThanOrEqual(
        planned,
      );
    }
  });

  it("only two chat models per PC, and the pair fits the free disk", () => {
    for (const [name, facts] of PCS) {
      const plan = planOf(facts);
      const pair = new Set([plan.fastModel.tag, plan.tag]);
      expect(pair.has(plan.voiceBrain.tag), name).toBe(true);
      const tight = planOf({ ...facts, diskFreeGb: 12 });
      if (!tight.tag) continue;
      const gb =
        tight.fastModel.tag === tight.tag
          ? gbOf(tight.tag)
          : tight.fastModel.sizeGb + (tight.bestModel?.sizeGb ?? 0);
      expect(gb * TIERS.rules.diskFactor, `${name}, 12 GB free`).toBeLessThanOrEqual(12);
    }
  });

  it("one window for a model that serves chat and voice, and it fits beside the ear", () => {
    const plan = planOf(nvidia(24, 23, { ramGb: 64 }));
    expect(plan.voiceBrain.tag).toBe(plan.tag);
    expect(plan.voiceBrain.numCtx).toBe(plan.numCtx);
    const alone = planOf(nvidia(24, 23, { ramGb: 64 }), { earVramGb: 0.01 });
    expect(alone.numCtx).toBeGreaterThanOrEqual(plan.numCtx);
  });
});

describe("an install that never fetched the planned voice brain", () => {
  const facts = nvidia(6, 5.4, { ramGb: 15.8 });
  const plan = planOf(facts);

  it("speaks with the best one it has, in both lanes, and warms that same one", () => {
    const tags = ["qwen3.5:2b", "qwen3.5:9b"].filter((t) => t !== plan.voiceBrain.tag);
    const models = tags.map((tag) => ollama(tag));
    const heir = plan.voiceBrain.order.find((o) => tags.includes(o.tag))!.tag;
    for (const lane of ["quick", "full"] as const) {
      const out = route(models, plan, facts, { name: "", surface: "voice", task: "chat", lane });
      expect(out.models[0].id).toBe(`ollama:${heir}`);
    }
    expect(library.installedChatModel(tags, { facts })?.tag).toBe(heir);
  });

  it("setup keeps it and names the better one instead of pulling it", () => {
    const chat = setup.buildSetupPlan(facts, {
      installedModels: ["qwen3.5:2b", "qwen3.5:9b"],
    }).chat;
    expect(chat.fastModel.tag).toBe("qwen3.5:2b");
    expect(chat.voiceBrain).toMatchObject({
      tag: "qwen3.5:2b",
      offer: { tag: plan.voiceBrain.tag },
    });
    expect(chat.voiceBrain.offer.sizeGb).toBeGreaterThan(0);
    // A new PC gets the planned one at once and has nothing to offer.
    const fresh = setup.buildSetupPlan(facts, { installedModels: [] }).chat;
    expect(fresh.fastModel.tag).toBe(plan.voiceBrain.tag);
    expect(fresh.voiceBrain.offer).toBeUndefined();
  });

  it("a model nobody planned still answers when it is the only one", () => {
    const only = [ollama("some-owner-model:7b")];
    for (const turn of TURNS) {
      const out = route(only, plan, facts, turn, { mode: "local-only" });
      expect(out.models[0]?.id, turn.name).toBe("ollama:some-owner-model:7b");
    }
  });
});

describe("the roles bend to what is measured and loaded", () => {
  const facts = nvidia(6, 5.4, { ramGb: 15.8 });
  const plan = planOf(facts);
  const voiceTag = plan.voiceBrain.tag;
  const hard: Turn = { name: "", surface: "voice", task: "reasoning", lane: "full" };

  it("a hard spoken question goes to the best model only when it is loaded and whole on the card", () => {
    const cold = [ollama(voiceTag, { resident: true }), ollama(plan.tag)];
    expect(route(cold, plan, facts, hard).models[0].id).toBe(`ollama:${voiceTag}`);
    const warm = [ollama(voiceTag, { resident: true }), ollama(plan.tag, { resident: true })];
    // the 9b of this PC is split between the card and RAM: never in a talk, also when it is still loaded
    expect(plan.placement.kind).toBe("hybrid");
    expect(route(warm, plan, facts, hard).models[0].id).toBe(`ollama:${voiceTag}`);
    const whole = { ...plan, placement: { ...plan.placement, kind: "gpu" } };
    expect(route(warm, whole, facts, hard).models[0].id).toBe(`ollama:${plan.tag}`);
    const easy = { ...hard, task: "chat" };
    expect(route(warm, plan, facts, easy).models[0].id).toBe(`ollama:${voiceTag}`);
  });

  it("a best model that measured too slow on this PC leaves hard typed work to the next one", () => {
    const health = new router.ProviderHealthManager();
    for (let i = 0; i < 4; i += 1) health.noteTtft(`ollama:${plan.tag}`, "chat", 900, 1.5);
    const models = [ollama(voiceTag), ollama(plan.tag)];
    const code: Turn = { name: "", surface: "chat", task: "coding" };
    expect(route(models, plan, facts, code).models[0].id).toBe(`ollama:${plan.tag}`);
    expect(route(models, plan, facts, code, { health }).models[0].id).toBe(`ollama:${voiceTag}`);
  });

  it("a plan recorded before there was a list for hard work sends it to the best model as before", () => {
    const { hardOrder: _none, ...older } = { ...plan, chatOrder: [plan.tag, voiceTag] };
    const roles = router.planRoles([ollama(voiceTag), ollama(plan.tag)], older);
    expect(roles).toMatchObject({ best: `ollama:${plan.tag}`, hard: `ollama:${plan.tag}` });
  });

  it("without the best model hard work stays with the writer that is here", () => {
    const code: Turn = { name: "", surface: "chat", task: "coding" };
    expect(route([ollama(voiceTag)], plan, facts, code).models[0].id).toBe(`ollama:${voiceTag}`);
  });
});

describe("Auto opens a slow PC's spoken turn on a verified free cloud model", () => {
  const facts = noGpu(16, { cpuClass: "low" });
  const plan = planOf(facts);
  const voice: Turn = { name: "", surface: "voice", task: "chat", lane: "full" };
  const local = ollama(plan.voiceBrain.tag);

  it("and says why; a fast PC stays local first", () => {
    const out = route([local, cloud()], plan, facts, voice);
    expect(out.models[0].type).toBe("cloud");
    expect(out.reason).toMatch(/first spoken word/);
    const card = nvidia(8, 7.5, { ramGb: 16 });
    const quick = planOf(card);
    const near = route([ollama(quick.voiceBrain.tag), cloud()], quick, card, voice);
    expect(near.models[0].type).toBe("local");
  });

  it("never for typed chat, a paid or unverified model, Hybrid, or a PC that measured fast", () => {
    const chat: Turn = { name: "", surface: "chat", task: "chat" };
    const free = cloud();
    expect(route([local, free], plan, facts, chat).models[0].type).toBe("local");
    expect(route([local, cloud("paid")], plan, facts, voice).models[0].type).toBe("local");
    expect(route([local, free], plan, facts, voice, { mode: "hybrid" }).models[0].type).toBe(
      "local",
    );
    const health = new router.ProviderHealthManager();
    for (let i = 0; i < 3; i += 1) health.noteTtft(local.id, "voice", 900);
    expect(route([local, free], plan, facts, voice, { health }).models[0].type).toBe("local");
  });
});

describe("the load manager books each model where the plan puts it", () => {
  it("the voice brain has its own place on the card beside a best model whose experts sit in RAM", () => {
    const plan = setup.chatModelFor(nvidia(6, 5.4, { ramGb: 32 }));
    const rows = setup.specsFromPlan({ chat: plan, pc: { ramGb: 32 } });
    const speaks = rows.find((r: { id: string }) => r.id === plan.voiceBrain.tag);
    const writes = rows.find((r: { id: string }) => r.id === plan.tag);
    expect(plan.placement.kind).toBe("hybrid");
    expect(writes.placement.nCpuMoe).toBeTruthy();
    expect(plan.voiceBrain).toMatchObject({ tag: "gemma4:e4b-it-qat", device: "gpu" });
    expect(speaks.placement).toMatchObject({ kind: "gpu" });
    expect(speaks.placement.nCpuMoe).toBeUndefined();
  });
});
