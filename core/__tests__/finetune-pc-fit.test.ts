/**
 * The fine-tune of THIS PC at its highest level (owner run, 2026-12-20: a 6 GB RTX 2060 was refused the PC's own 4B chat
 * model by a fixed 3B ceiling). The ceiling, the base and the rank, batch and sequence length are measured from the PC
 * (video memory, memory, the card) through trainers.pcFit of config/training-envs.json; nothing is a fixed size.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/friday/self/governance", () => ({
  governance: { submit: vi.fn() },
}));

import { governance } from "../../src/lib/friday/self/governance";
import { proposeFinetune, type FinetunePlan } from "../../src/lib/friday/self/finetune";

const requireCjs = createRequire(import.meta.url);
const ft = requireCjs("../../electron/finetune.cjs");
const repo = path.resolve(__dirname, "..", "..");
const manifest = JSON.parse(readFileSync(path.join(repo, "config", "training-envs.json"), "utf8"));
const registry = ft.trainerRegistry();
const byId = (id: string) => registry.find((d: { id: string }) => d.id === id);

const pc = (gpu: Record<string, unknown> | null, ramGb: number) => ({
  platform: "win32",
  ramTotalMb: Math.round(ramGb * 1024),
  ramFreeMb: Math.round(ramGb * 600),
  gpu: gpu ?? { nvidia: false, vramMb: 0, vramFreeMb: 0, computeCap: 0 },
});
const rtx2060 = { nvidia: true, vramMb: 6144, vramFreeMb: 5600, computeCap: 7.5 };
const rtx4090 = { nvidia: true, vramMb: 24564, vramFreeMb: 23000, computeCap: 8.9 };
const owner = pc(rtx2060, 15.8);
const bases = [
  { role: "best", tag: "qwen3.5:4b", base: "unsloth/Qwen3.5-4B", paramsB: 4 },
  { role: "fast", tag: "qwen3.5:2b", base: "unsloth/Qwen3.5-2B", paramsB: 2 },
];
const job = (paramsB: number, adapterType = "qlora") => ({ method: "sft", adapterType, paramsB });

describe("the pcFit table is data with its source", () => {
  it("names the official source, the date it was read, and the Unsloth QLoRA and LoRA rows", () => {
    const fit = manifest.trainers.pcFit;
    expect(fit.source).toMatch(/^https:\/\/docs\.unsloth\.ai\//);
    expect(fit.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(fit.qloraVramGb).toContainEqual([3, 3.5]);
    expect(fit.qloraVramGb).toContainEqual([7, 5]);
    expect(fit.qloraVramGb).toContainEqual([8, 6]);
    expect(fit.loraVramGb).toContainEqual([7, 19]);
    for (const rows of [fit.qloraVramGb, fit.loraVramGb]) {
      const sizes = rows.map((r: number[]) => r[0]);
      expect([...sizes].sort((a: number, b: number) => a - b)).toEqual(sizes);
    }
  });
});

describe("the ceiling of the PC (pcMaxParamsB)", () => {
  it("a 6 GB card with 16 GB of memory takes the PC's own 4B chat model on Unsloth and refuses a 9B one with the reason", () => {
    expect(ft.supportsJob(byId("unsloth"), job(4), owner)).toEqual({ ok: true });
    const nine = ft.supportsJob(byId("unsloth"), job(9), owner);
    expect(nine.ok).toBe(false);
    expect(nine.reason).toMatch(/9B base needs more/);
    expect(nine.reason).toMatch(/up to \d+(\.\d)?B fits/);
  });

  it("the card's table decides when memory is plenty: 4-bit QLoRA fits more than 16-bit LoRA", () => {
    const big = pc(rtx2060, 128);
    const q = ft.pcMaxParamsB(byId("unsloth"), job(1), big);
    expect(q.by).toBe("vram");
    expect(q.maxParamsB).toBeGreaterThan(7);
    expect(q.maxParamsB).toBeLessThan(8);
    const l = ft.pcMaxParamsB(byId("friday-own"), job(1, "lora"), big);
    // 16-bit LoRA of the table's first row (3B) needs 8 GB: a 6 GB card fits only a smaller base, and far less than QLoRA.
    expect(l.by).toBe("vram");
    expect(l.maxParamsB).toBeGreaterThan(1);
    expect(l.maxParamsB).toBeLessThan(3);
    expect(l.maxParamsB).toBeLessThan(q.maxParamsB / 2);
    const wide = ft.pcMaxParamsB(byId("unsloth"), job(1), pc(rtx4090, 256));
    expect(wide.maxParamsB).toBeGreaterThan(25);
  });

  it("a CPU-only PC is capped by its memory (the run's own headroom rule), and more memory fits more", () => {
    const small = ft.pcMaxParamsB(byId("friday-own"), job(1, "lora"), pc(null, 16));
    const large = ft.pcMaxParamsB(byId("friday-own"), job(1, "lora"), pc(null, 64));
    expect(small.by).toBe("ram");
    expect(small.how).toMatch(/CPU/);
    expect(small.maxParamsB).toBeGreaterThan(1.5);
    expect(small.maxParamsB).toBeLessThan(3);
    expect(large.maxParamsB).toBeGreaterThan(small.maxParamsB * 3);
    expect(ft.supportsJob(byId("friday-own"), job(4, "lora"), pc(null, 16)).ok).toBe(false);
    expect(ft.supportsJob(byId("friday-own"), job(4, "lora"), pc(null, 64)).ok).toBe(true);
  });

  it("a base smaller than the table's first row needs less than that row, so a small base is never refused by the table's start", () => {
    // 16-bit LoRA: the table starts at 3B (8 GB); a 0.8B or 1B base on a 6 GB card fits, a 3B one does not.
    expect(ft.supportsJob(byId("friday-own"), job(0.8, "lora"), owner)).toEqual({ ok: true });
    expect(ft.supportsJob(byId("friday-own"), job(1, "lora"), owner)).toEqual({ ok: true });
    const three = ft.supportsJob(byId("friday-own"), job(3, "lora"), owner);
    expect(three.ok).toBe(false);
    expect(three.reason).toMatch(/video memory/);
    // A tiny card still refuses with a measured ceiling, never a negative or NaN figure.
    const tiny = ft.pcMaxParamsB(
      byId("friday-own"),
      job(1, "lora"),
      pc({ nvidia: true, vramMb: 512, vramFreeMb: 400, computeCap: 7.5 }, 16),
    );
    expect(tiny.maxParamsB).toBeGreaterThanOrEqual(0);
    expect(tiny.maxParamsB).toBeLessThan(0.5);
    // The ceiling grows with the card at every size (the need rises with the base).
    let last = -1;
    for (const vramMb of [3072, 4096, 6144, 8192, 12288, 24576, 49152]) {
      const got = ft.pcMaxParamsB(
        byId("unsloth"),
        job(1),
        pc({ ...rtx2060, vramMb }, 512),
      ).maxParamsB;
      expect(got).toBeGreaterThan(last);
      last = got;
    }
  });

  it("a PC that was not measured keeps the descriptor's own ceiling", () => {
    expect(ft.pcMaxParamsB(byId("friday-own"), job(1), {})).toBeNull();
    expect(ft.supportsJob(byId("friday-own"), job(7, "lora")).ok).toBe(false);
  });
});

describe("the best fine-tune of each kind for this PC (finetunePlan)", () => {
  it("the owner's PC: Unsloth, 4-bit QLoRA on the card, the best chat model (4B) as the base", () => {
    const plan = ft.finetunePlan(owner, { bases });
    expect(plan.chat).toMatchObject({
      backend: "unsloth",
      device: "cuda",
      adapterType: "qlora",
      base: "unsloth/Qwen3.5-4B",
      baseParamsB: 4,
      baseTag: "qwen3.5:4b",
    });
    expect(plan.chat.maxParamsB).toBeGreaterThanOrEqual(4);
    expect(plan.chat.batchSize * plan.chat.gradientAccumulation).toBe(
      manifest.trainers.pcFit.effectiveBatch,
    );
    expect(plan.embed.device).toBe("cuda");
    expect(plan.voice.device).toBe("cuda");
  });

  it("without bitsandbytes the plan measures 16-bit LoRA on the card and picks a base that run can train", () => {
    const plan = ft.finetunePlan(owner, { bases, quantised: false }).chat;
    expect(plan).toMatchObject({ device: "cuda", adapterType: "lora", base: "unsloth/Qwen3.5-2B" });
    expect(plan.maxParamsB).toBeLessThan(ft.finetunePlan(owner, { bases }).chat.maxParamsB);
    // The plan's base passes the same check the run makes for that adapter type.
    const desc = byId(plan.backend);
    expect(ft.supportsJob(desc, job(plan.baseParamsB, "lora"), owner)).toEqual({ ok: true });
  });

  it("a big card raises the level: a higher rank, a bigger batch and a longer sequence for the same base", () => {
    const low = ft.finetunePlan(owner, { bases }).chat;
    const high = ft.finetunePlan(pc(rtx4090, 64), { bases }).chat;
    expect(high.base).toBe(low.base);
    expect(high.rank).toBeGreaterThan(low.rank);
    expect(high.batchSize).toBeGreaterThan(low.batchSize);
    expect(high.maxLength).toBeGreaterThan(low.maxLength);
    expect(ft.finetunePlan(pc(rtx4090, 64), { bases }).embed.batchSize).toBeGreaterThan(
      ft.finetunePlan(pc(null, 16), { bases }).embed.batchSize,
    );
  });

  it("a CPU-only 16 GB PC trains plain LoRA on its fast model when the best one does not fit", () => {
    const plan = ft.finetunePlan(pc(null, 16), { bases }).chat;
    expect(plan).toMatchObject({
      backend: "friday-own",
      device: "cpu",
      adapterType: "lora",
      base: "unsloth/Qwen3.5-2B",
    });
    expect(plan.reason).toMatch(/fast chat model/);
  });

  it("names why there is no base: nothing recorded, or nothing that fits", () => {
    expect(ft.finetunePlan(owner, { bases: [] }).chat).toMatchObject({ base: null });
    expect(ft.finetunePlan(owner, { bases: [] }).chat.reason).toMatch(/run Setup/);
    const huge = [{ role: "best", tag: "x:70b", base: "org/X-70B", paramsB: 70 }];
    expect(ft.finetunePlan(owner, { bases: huge }).chat.base).toBeNull();
    expect(ft.finetunePlan(owner, { bases: huge }).chat.reason).toMatch(
      /none of this PC's chat models fits/,
    );
  });

  it("the chat bases come from the recorded plan and the tier table, best first, their own weights not the GGUF", () => {
    const got = ft.chatBases({
      plan: {
        specs: [
          { role: "fast", id: "qwen3.5:2b" },
          { role: "best", id: "qwen3.5:4b" },
        ],
      },
    });
    expect(got.map((b: { base: string }) => b.base)).toEqual([
      "unsloth/Qwen3.5-4B",
      "unsloth/Qwen3.5-2B",
    ]);
    expect(got[0].paramsB).toBe(4);
    expect(ft.chatBases({ plan: null })).toEqual([]);
    expect(ft.chatBases({ plan: { specs: [{ role: "best", id: "unknown:1b" }] } })).toEqual([]);
  });

  it("paramsOfName reads the size out of a model name", () => {
    expect(ft.paramsOfName("unsloth/Qwen3.5-0.8B")).toBe(0.8);
    expect(ft.paramsOfName("Qwen3.5-35B-A3B")).toBe(35);
    expect(ft.paramsOfName("/models/llama-3.2-1b-instruct")).toBe(1);
    expect(ft.paramsOfName("phi")).toBeNull();
    expect(ft.paramsOfName("google/gemma-4-E4B-it")).toBe(8);
  });

  it("a build trained for 4 bits is trained further on its own full weights, not on its GGUF repository", () => {
    const [row] = ft.chatBases({
      plan: { specs: [{ role: "best", id: "gemma4:12b-it-qat" }] },
    });
    expect(row.base).toBe("google/gemma-4-12B-it-qat-q4_0-unquantized");
    expect(row.paramsB).toBe(12);
  });
});

describe("the plan fills only what the owner did not choose (withPlanDefaults)", () => {
  const plan = ft.finetunePlan(pc(rtx4090, 64), { bases }).chat;

  it("no base: the plan's base, its size, and the level's rank, batch, accumulation and length", () => {
    const out = ft.withPlanDefaults({}, plan, false);
    expect(out).toMatchObject({
      base: "unsloth/Qwen3.5-4B",
      baseParamsB: 4,
      rank: plan.rank,
      batchSize: plan.batchSize,
      gradientAccumulation: plan.gradientAccumulation,
      maxLength: plan.maxLength,
    });
  });

  it("an owner value always wins, and a named base gets its size from its name", () => {
    const out = ft.withPlanDefaults({ base: "org/Model-7B", rank: 8, batchSize: 1 }, plan, false);
    expect(out).toMatchObject({ base: "org/Model-7B", baseParamsB: 7, rank: 8, batchSize: 1 });
  });

  it("a preference run keeps the trainer's own batch unless the plan's batch is 2 or more", () => {
    const one = { ...plan, batchSize: 1, gradientAccumulation: 8 };
    expect(ft.withPlanDefaults({}, one, true).batchSize).toBeUndefined();
    expect(ft.withPlanDefaults({}, plan, true).batchSize).toBe(plan.batchSize);
  });

  it("the job carries the batch and the accumulation to the trainer, and LLaMA-Factory reads them", () => {
    const built = ft.buildJob({
      id: "ft-x",
      options: { base: "b", batchSize: 4, gradientAccumulation: 2, maxLength: 2048, rank: 64 },
      vetted: { dropped: [], scrubbed: 0 },
      readiness: { quantised: true },
      desc: byId("friday-own"),
      dataset: "d.jsonl",
      heldOut: null,
      output: "out",
    });
    expect(built).toMatchObject({
      batchSize: 4,
      gradientAccumulation: 2,
      maxLength: 2048,
      rank: 64,
    });
    const yaml = ft.llamafactoryYaml(built, "ds", "dir");
    expect(yaml).toMatch(/per_device_train_batch_size: 4/);
    expect(yaml).toMatch(/gradient_accumulation_steps: 2/);
    const plain = ft.buildJob({
      id: "ft-y",
      options: { base: "b" },
      vetted: { dropped: [], scrubbed: 0 },
      readiness: { quantised: true },
      desc: byId("friday-own"),
      dataset: "d.jsonl",
      heldOut: null,
      output: "out",
    });
    expect(plain.batchSize).toBeUndefined();
    expect(ft.llamafactoryYaml(plain, "ds", "dir")).toMatch(/per_device_train_batch_size: 1/);
  });
});

describe("the page proposes on the PC's own base when none is chosen", () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({
    prompt: `Question ${i}`,
    response: `Answer ${i}`,
    dataClass: "chat",
    provenance: {
      promptAuthor: "owner",
      contextKinds: [] as string[],
      responseModel: "local" as const,
    },
  }));
  const send = async (plan: FinetunePlan | undefined, base?: string) => {
    const start = vi.fn(async (_job: unknown) => ({ ok: true, run: { id: "ft-x" } }));
    (globalThis as unknown as { window: unknown }).window = {
      friday: {
        finetuneStart: start,
        finetuneProbe: async () => ({ ready: true, python: "py", missing: [], detail: "ok", plan }),
      },
    };
    vi.mocked(governance.submit).mockImplementation((async (item: {
      title: string;
      apply: () => Promise<unknown>;
    }) => {
      await item.apply();
      return { stage: "completed", title: item.title };
    }) as unknown as typeof governance.submit);
    try {
      const out = await proposeFinetune({
        ...(base ? { base } : {}),
        adaptersEnabled: true,
        gate: { idle: true, onAc: true, inVoiceTurn: false, leaseGranted: true },
        rows,
        classesAccepted: ["chat"],
        classify: async () => ({ level: "public" }),
      });
      return { out, job: start.mock.calls[0]?.[0] as Record<string, unknown> | undefined };
    } finally {
      delete (globalThis as unknown as { window?: unknown }).window;
    }
  };
  const plan = ft.finetunePlan(owner, { bases }) as FinetunePlan;

  it("no base chosen: the plan's base and its size go to the trainer", async () => {
    const { out, job } = await send(plan);
    expect(out.started).toBe(true);
    expect(job).toMatchObject({ base: "unsloth/Qwen3.5-4B", baseParamsB: 4 });
  });

  it("an owner base wins over the plan", async () => {
    const { job } = await send(plan, "org/Mine-1B");
    expect(job?.["base"]).toBe("org/Mine-1B");
    expect(job?.["baseParamsB"]).toBeUndefined();
  });

  it("no base and no plan base: nothing starts, and the plan's reason is said", async () => {
    const none = ft.finetunePlan(owner, { bases: [] }) as FinetunePlan;
    const { out, job } = await send(none);
    expect(out.started).toBe(false);
    expect(out.reason).toMatch(/No base model is chosen, and no chat model is recorded/);
    expect(job).toBeUndefined();
  });
});

describe("a run measures the plan for the adapter type it will really train", () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({
    prompt: `Question number ${i}`,
    response: `Answer number ${i}`,
    dataClass: "chat",
    provenance: { promptAuthor: "owner", contextKinds: [] as string[], responseModel: "local" },
  }));
  const run = async (quantised: boolean, adapterType?: string) => {
    const seen: unknown[] = [];
    ft.init({
      classify: async () => ({ level: "public" }),
      probe: async () => ({ ready: true, python: "py", missing: [], quantised, detail: "" }),
      facts: async () => owner,
      finetunePlan: (facts: unknown, deps: unknown) => {
        seen.push(deps);
        return { chat: { base: null, reason: "no chat model is recorded for this PC yet" } };
      },
    });
    try {
      const out = await ft.start({
        adaptersEnabled: true,
        classesAccepted: ["chat"],
        examples: rows,
        ...(adapterType ? { adapterType } : {}),
      });
      return { out, seen };
    } finally {
      ft.init({ classify: undefined, probe: undefined, facts: undefined, finetunePlan: undefined });
    }
  };

  it("no bitsandbytes: the plan is asked for 16-bit LoRA; with it, 4-bit QLoRA; an owner's LoRA wins", async () => {
    const plain = await run(false);
    expect(plain.seen).toEqual([{ quantised: false }]);
    expect(plain.out.ok).toBe(false);
    expect(plain.out.error).toMatch(/No base model was selected, and no chat model is recorded/);
    expect((await run(true)).seen).toEqual([{ quantised: true }]);
    expect((await run(true, "lora")).seen).toEqual([{ quantised: false }]);
  });
});
