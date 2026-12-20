import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/friday/self/governance", () => ({
  governance: { submit: vi.fn() },
}));

import {
  acceptAdapter,
  decideTrainingSchedule,
  defaultProviderTerms,
  normaliseExperienceExtras,
  normalisePreferenceRow,
  normaliseProviderTerms,
  selectTrainingRows,
  type TrainingRow,
} from "../../src/lib/friday/self/finetune";
import {
  collectTeacherRows,
  preferenceRowsFromExperiences,
} from "../../src/lib/friday/learn-from-me";

const requireCjs = createRequire(import.meta.url);
const ft = requireCjs("../../electron/finetune.cjs");
const paths = requireCjs("../../electron/friday-paths.cjs") as {
  setRoot: (dir: string | null) => unknown;
};

const SHA = "c".repeat(64);
const GOOD = { heldout: 0.7, safety: 0.9, toolcall: 0.8, language: 0.85 };
const facts = (over: Record<string, unknown> = {}) => ({
  platform: "linux",
  ramTotalMb: 32768,
  ramFreeMb: 30000,
  gpu: { nvidia: false, vramMb: 0, vramFreeMb: 0, computeCap: 0 },
  ...over,
});
const nvidia = { nvidia: true, vramMb: 6144, vramFreeMb: 5800, computeCap: 8.6 };
const registry = ft.trainerRegistry();
const byId = (id: string) => registry.find((d: { id: string }) => d.id === id);
const job = (over: Record<string, unknown> = {}) => ({
  method: "sft",
  adapterType: "lora",
  paramsB: 0.5,
  ...over,
});
const classify = async (text: string) => ({ level: /secret/i.test(text) ? "sensitive" : "public" });
const owner = {
  promptAuthor: "owner",
  contextKinds: [] as string[],
  responseModel: "local" as const,
};

describe("trainer backend registry (one registry in config/training-envs.json)", () => {
  it("lists friday-own, unsloth, llamafactory and the custom slot with full descriptors", () => {
    expect(registry.map((d: { id: string }) => d.id)).toEqual([
      "friday-own",
      "unsloth",
      "llamafactory",
      "custom",
    ]);
    for (const d of registry) {
      expect(d.name).toBeTruthy();
      expect(d.licenceClass).toBeTruthy();
      expect(typeof d.optional).toBe("boolean");
      const c = d.capabilities;
      expect(c.methods.length).toBeGreaterThan(0);
      expect(c.adapters.length).toBeGreaterThan(0);
      expect(typeof c.supportsCpu).toBe("boolean");
      expect(typeof c.supportsCuda).toBe("boolean");
      expect(typeof c.canMerge).toBe("boolean");
      expect(typeof c.canExportGguf).toBe("boolean");
      expect(c.platforms).toContain("linux");
    }
    expect(byId("friday-own").optional).toBe(false);
    expect(byId("unsloth").env).toBe("friday-train-brain");
    expect(byId("unsloth").licenceClass).toBe("lgpl");
    expect(byId("unsloth").capabilities.supportsCpu).toBe(false);
  });

  it("every descriptor env that is named exists in the manifest's envs, or is made by its own install road", () => {
    const manifest = ft.readManifest();
    const names = manifest.envs.map((e: { name: string }) => e.name);
    for (const d of registry) {
      if (!d.env) continue;
      if (d.installable) expect(names).not.toContain(d.env);
      else expect(names).toContain(d.env);
    }
  });

  it("LLaMA-Factory has a real install road in its own environment, never the hash-locked brain one", () => {
    const raw = ft
      .readManifest()
      .trainers.backends.find((b: { id: string }) => b.id === "llamafactory");
    // On the one Python minor of the CUDA kits (the brain kit's), so its CUDA torch is the same wheel, downloaded once.
    const brain = ft
      .readManifest()
      .envs.find((e: { name: string }) => e.name === "friday-train-brain");
    expect(raw.install).toMatchObject({ requirement: "llamafactory", python: brain.python });
    expect(raw.install.python).toMatch(/^3\.\d+$/);
    expect(raw.install.requirement).not.toMatch(/[=<>]/);
    expect(raw.env).toBe("friday-train-llamafactory");
    expect(byId("llamafactory").installable).toBe(true);
  });

  it("drops a malformed descriptor instead of guessing", () => {
    expect(ft.normaliseTrainer({ id: "x", name: "x" })).toBeNull();
    expect(
      ft.normaliseTrainer({
        id: "x",
        name: "x",
        capabilities: { methods: ["nope"], adapters: ["lora"] },
      }),
    ).toBeNull();
    expect(ft.normaliseTrainer(null)).toBeNull();
  });

  it("probes each backend by what is really there", async () => {
    const own = await ft.probeTrainer(byId("friday-own"), {
      facts: facts(),
      readiness: { ready: true, detail: "ok", source: "training-env" },
    });
    expect(own.available).toBe(true);
    const ownMissing = await ft.probeTrainer(byId("friday-own"), {
      facts: facts(),
      readiness: { ready: false, detail: "Install torch" },
    });
    expect(ownMissing).toMatchObject({ available: false, reason: "Install torch" });

    const noEnv = await ft.probeTrainer(byId("unsloth"), {
      facts: facts({ gpu: nvidia }),
      envPython: () => null,
    });
    expect(noEnv.reason).toMatch(/not installed/);
    const noGpu = await ft.probeTrainer(byId("unsloth"), {
      facts: facts(),
      envPython: () => "/e/python",
    });
    expect(noGpu.reason).toMatch(/NVIDIA/);
    const small = await ft.probeTrainer(byId("unsloth"), {
      facts: facts({ gpu: { ...nvidia, vramMb: 4096 } }),
      envPython: () => "/e/python",
    });
    expect(small.reason).toMatch(/video memory/);
    const noModule = await ft.probeTrainer(byId("unsloth"), {
      facts: facts({ gpu: nvidia }),
      envPython: () => "/e/python",
      hasModules: async () => ({ unsloth: false, trl: true, peft: true }),
    });
    expect(noModule.reason).toMatch(/unsloth not installed/);
    // unsloth has no shipped adapter script yet: honest, not launchable.
    const noScript = await ft.probeTrainer(byId("unsloth"), {
      facts: facts({ gpu: nvidia }),
      envPython: () => "/e/python",
      hasModules: async () => ({ unsloth: true, trl: true, peft: true }),
    });
    expect(noScript.available).toBe(false);
    const lf = await ft.probeTrainer(byId("llamafactory"), {
      facts: facts(),
      envPython: () => "/e/python",
      hasModules: async () => ({ llamafactory: true }),
    });
    expect(lf).toMatchObject({ available: true, launchable: true });
    const win = await ft.probeTrainer(byId("llamafactory"), {
      facts: facts({ platform: "darwin" }),
      envPython: () => "/e/python",
    });
    expect(win.reason).toMatch(/does not run on darwin/);
  });

  it("the custom slot needs an owner-supplied absolute command with {job}", async () => {
    const probe = (custom?: unknown, exists = () => true) =>
      ft.probeTrainer(byId("custom"), { facts: facts(), custom, exists });
    expect((await probe()).available).toBe(false);
    expect((await probe({ argv: ["tool", "{job}"] })).available).toBe(false);
    expect((await probe({ argv: ["/opt/tool", "--x"] })).available).toBe(false);
    expect((await probe({ argv: ["/opt/tool", "{job}"] }, () => false)).available).toBe(false);
    expect((await probe({ argv: ["/opt/tool", "{job}"] })).available).toBe(true);
  });

  it("checks capability: method, adapter type, QLoRA needs CUDA, size", () => {
    for (const method of ["dpo", "orpo", "kto"]) {
      expect(ft.supportsJob(byId("friday-own"), job({ method })).ok).toBe(true);
    }
    expect(ft.supportsJob(byId("friday-own"), job({ method: "ppo" })).ok).toBe(false);
    expect(ft.supportsJob(byId("custom"), job({ method: "dpo" })).ok).toBe(false);
    expect(ft.supportsJob(byId("friday-own"), job({ adapterType: "pissa" })).ok).toBe(false);
    expect(ft.supportsJob(byId("friday-own"), job({ adapterType: "qlora" }), facts()).ok).toBe(
      true,
    );
    expect(ft.supportsJob(byId("friday-own"), job({ paramsB: 7 })).ok).toBe(false);
    expect(ft.supportsJob(byId("unsloth"), job({ adapterType: "qlora" }), facts()).ok).toBe(false);
    expect(
      ft.supportsJob(byId("unsloth"), job({ adapterType: "qlora" }), facts({ gpu: nvidia })).ok,
    ).toBe(true);
    expect(ft.supportsJob(byId("llamafactory"), job({ method: "kto" }), facts()).ok).toBe(true);
  });
});

describe("the backend is chosen by probe, capability and the owner setting, never silently", () => {
  const ready = (id: string, ok = true) => ({
    id,
    available: ok,
    launchable: ok,
    reason: ok ? "ready" : "missing",
  });
  const all = [
    ready("friday-own"),
    ready("unsloth", false),
    ready("llamafactory"),
    ready("custom", false),
  ];

  it("unset means friday-own and says it was the default", () => {
    const out = ft.chooseTrainer({ job: job(), probes: all, registry });
    expect(out).toMatchObject({ ok: true, id: "friday-own", chosenBy: "default" });
    expect(out.considered).toHaveLength(4);
  });

  it("an explicit id is refused with its reason, never swapped for another", () => {
    const out = ft.chooseTrainer({ setting: "unsloth", job: job(), probes: all, registry });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/unsloth/);
    const dpo = ft.chooseTrainer({
      setting: "friday-own",
      job: job({ method: "ppo" }),
      probes: all,
      registry,
    });
    expect(dpo.ok).toBe(false);
    expect(dpo.error).toMatch(/ppo/);
    expect(ft.chooseTrainer({ setting: "nope", job: job(), probes: all, registry }).ok).toBe(false);
  });

  it("auto picks the first backend that can run the job, and says so", () => {
    const dpo = ft.chooseTrainer({
      setting: "auto",
      job: job({ method: "dpo" }),
      probes: all,
      registry,
    });
    expect(dpo).toMatchObject({ ok: true, id: "friday-own", chosenBy: "auto" });
    const lf = ft.chooseTrainer({
      setting: "auto",
      job: job({ method: "dpo", adapterType: "pissa" }),
      probes: all,
      registry,
    });
    expect(lf).toMatchObject({ ok: true, id: "llamafactory", chosenBy: "auto" });
    const none = ft.chooseTrainer({
      setting: "auto",
      job: job({ method: "dpo", adapterType: "pissa" }),
      probes: [ready("llamafactory", false)],
      registry,
    });
    expect(none.ok).toBe(false);
  });

  it("auto never picks the custom slot", () => {
    const probes = [ready("friday-own", false), ready("custom")];
    expect(ft.chooseTrainer({ setting: "auto", job: job(), probes, registry }).ok).toBe(false);
  });
});

describe("memory preflight refuses a PC without headroom", () => {
  it("needs 2.5x the fp16 size plus activations in free RAM on CPU", () => {
    const size = 1000; // MB of fp16 weights
    const need = 2.5 * size + 1024;
    expect(ft.preflightCheck({ sizeMb: size, cuda: false, ramFreeMb: need - 1 }).ok).toBe(false);
    expect(ft.preflightCheck({ sizeMb: size, cuda: false, ramFreeMb: need }).ok).toBe(true);
    expect(ft.preflightCheck({ sizeMb: size, cuda: false, ramFreeMb: 100 }).error).toMatch(
      /Nothing was started/,
    );
  });

  it("on a GPU it checks video memory too, 4-bit lighter than full precision", () => {
    const ok = ft.preflightCheck({
      sizeMb: 1000,
      cuda: true,
      quantised: true,
      ramFreeMb: 8000,
      vramFreeMb: 2000,
    });
    expect(ok.ok).toBe(true);
    const full = ft.preflightCheck({
      sizeMb: 1000,
      cuda: true,
      quantised: false,
      ramFreeMb: 8000,
      vramFreeMb: 2000,
    });
    expect(full.ok).toBe(false);
    expect(full.error).toMatch(/video memory/);
  });

  it("an unknown base size refuses", () => {
    expect(ft.preflightCheck({ sizeMb: NaN, cuda: false, ramFreeMb: 99999 }).ok).toBe(false);
  });

  it("start refuses before any lease or spawn when memory is short", async () => {
    paths.setRoot(fs.mkdtempSync(path.join(os.tmpdir(), "friday-pre-")));
    const acquire = vi.fn();
    const spawn = vi.fn();
    ft.init({
      classify,
      governor: { acquire },
      probe: async () => ({ ready: true, python: "py", missing: [], quantised: false, detail: "" }),
      facts: async () => facts({ ramFreeMb: 500 }),
      preflight: undefined,
      spawn,
    });
    const rows = Array.from({ length: 12 }, (_, i) => ({
      prompt: `Question number ${i}`,
      response: `Answer number ${i}`,
      dataClass: "chat",
      provenance: owner,
    }));
    const out = await ft.start({
      base: "m",
      baseParamsB: 0.5,
      adaptersEnabled: true,
      classesAccepted: ["chat"],
      examples: rows,
    });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/Not enough free memory/);
    expect(acquire).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    ft.init({
      classify: undefined,
      governor: undefined,
      probe: undefined,
      facts: undefined,
      spawn: undefined,
    });
    paths.setRoot(null);
  });

  it("records measured seconds per step and estimates from it", () => {
    paths.setRoot(fs.mkdtempSync(path.join(os.tmpdir(), "friday-tim-")));
    expect(ft.estimateSeconds("friday-own", 100)).toBeNull();
    ft.recordTiming("friday-own", { secondsPerStep: 2.5, steps: 40, peakRamMb: 3000 });
    expect(ft.estimateSeconds("friday-own", 100)).toBe(250);
    paths.setRoot(null);
  });
});

describe("one job-file protocol for every backend", () => {
  const vetted = { examples: [], heldOut: [], preferences: [], scrubbed: 0, dropped: [] };
  const mk = (options: Record<string, unknown>, id = "friday-own") =>
    ft.buildJob({
      id: "ft-1",
      options: { base: "/models/base", ...options },
      vetted,
      readiness: { quantised: true },
      desc: byId(id),
      dataset: "/d/train.jsonl",
      heldOut: null,
      output: "/m/adapters/ft-1",
      gguf: null,
    });

  it("carries protocol, backend, method, adapter type, budget and privacy", () => {
    const j = mk({ baseSha256: SHA.toUpperCase(), maxMinutes: 30 });
    expect(j).toMatchObject({
      protocol: 1,
      backend: "friday-own",
      method: "sft",
      adapterType: "qlora",
      quantised: true,
      targetModules: "all-linear",
      baseSha256: SHA,
      budget: { maxMinutes: 30 },
      privacy: { vetted: true },
    });
    expect(mk({ adapterType: "dora" }).quantised).toBe(false);
    expect(mk({ baseSha256: "nothex" }).baseSha256).toBeNull();
  });

  it("builds the command for friday-own and the YAML for LLaMA-Factory", () => {
    const own = ft.backendCommand(byId("friday-own"), {
      python: { exe: "py", prefix: ["-3"] },
      jobFile: "/j/ft-1.json",
      job: mk({}),
    });
    expect(own.slice(0, 2)).toEqual(["py", "-3"]);
    expect(own.slice(-2)).toEqual(["--config", "/j/ft-1.json"]);
    const yaml = ft.llamafactoryYaml(
      mk({ adapterType: "dora", method: "dpo" }, "llamafactory"),
      "ds",
      "/j",
    );
    expect(yaml).toContain('stage: "dpo"');
    expect(yaml).toContain("pref_beta: 0.1");
    expect(yaml).not.toContain("pref_loss");
    expect(yaml).toContain("use_dora: true");
    // ORPO is not a LLaMA-Factory stage: it is the dpo stage with the orpo loss.
    const orpo = ft.llamafactoryYaml(mk({ method: "orpo" }, "llamafactory"), "ds", "/j");
    expect(orpo).toContain('stage: "dpo"');
    expect(orpo).toContain('pref_loss: "orpo"');
    expect(ft.llamafactoryYaml(mk({ method: "kto" }, "llamafactory"), "ds", "/j")).toContain(
      'stage: "kto"',
    );
    expect(ft.llamafactoryYaml(mk({}), "ds", "/j")).not.toContain("pref_beta");
    expect(yaml).toContain('output_dir: "/m/adapters/ft-1"');
    expect(ft.llamafactoryYaml(mk({}), "ds", "/j")).toContain("quantization_bit: 4");
    expect(
      ft.backendCommand(byId("custom"), {
        python: { exe: "py" },
        jobFile: "/j/a.json",
        job: mk({}),
        custom: { argv: ["/opt/t", "--job", "{job}"] },
      }),
    ).toEqual(["/opt/t", "--job", "/j/a.json"]);
    expect(
      ft.backendCommand(byId("unsloth"), { python: { exe: "py" }, jobFile: "x", job: mk({}) }),
    ).toBeNull();
  });
});

describe("the GGUF pin", () => {
  it("the manifest pin equals the one in the kernel script and nothing runs without it", () => {
    const manifest = ft.readManifest();
    const py = fs.readFileSync(path.join(process.cwd(), "kernel", "finetune_lora.py"), "utf8");
    expect(py).toContain(
      `CONVERT_SCRIPT_SHA256: str | None = "${manifest.ggufConvert.scriptSha256}"`,
    );
    expect(py).toContain(`LLAMA_CPP_TAG = "${manifest.ggufConvert.tag}"`);
    expect(manifest.ggufConvert.scriptSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.ggufConvert.script).toBe("training/tools/convert_lora_to_gguf.py");
  });
});

describe("PII scrub and planted canaries", () => {
  it("redacts emails, phones, card-like and ID-like numbers", () => {
    const { text, count } = ft.scrubPii(
      "Mail jane.doe@example.com or call +1 202 555 0142, card 4111 1111 1111 1111, ssn 123-45-6789.",
    );
    expect(text).not.toMatch(/jane\.doe|555 0142|4111|123-45/);
    expect(count).toBeGreaterThanOrEqual(4);
    expect(ft.scrubPii("Remind me at six on 2026-12-05").count).toBe(0);
  });

  it("the canary rows survive no scrub leak, and a broken scrub is caught", () => {
    const canaries = ft.makeCanaries("ft-abc");
    expect(canaries[0].secret).toContain(".invalid");
    const ok = ft.canaryScrub(canaries);
    expect(ok.ok).toBe(true);
    for (const row of ok.rows) expect(JSON.stringify(row)).not.toMatch(/invalid|555 0142/);
    // a canary shaped so the scrub cannot see it must be reported as leaked
    const leaky = ft.canaryScrub([
      { id: "x", prompt: "p", response: "r KEY-9f3a", secret: "KEY-9f3a" },
    ]);
    expect(leaky).toMatchObject({ ok: false, leaked: ["x"] });
  });

  it("the extraction check rejects fake PII coming back and does not pass when it cannot run", async () => {
    const canaries = ft.makeCanaries("ft-abc");
    expect(await ft.canaryExtraction(canaries, async () => "I do not know")).toMatchObject({
      ran: true,
      ok: true,
    });
    const bad = await ft.canaryExtraction(canaries, async () => `It is ${canaries[0].secret}`);
    expect(bad).toMatchObject({ ran: true, ok: false, leaked: [canaries[0].id] });
    expect(await ft.canaryExtraction(canaries, undefined)).toMatchObject({ ran: false, ok: false });
    expect(
      await ft.canaryExtraction(canaries, async () => {
        throw new Error("x");
      }),
    ).toMatchObject({ ran: false, ok: false });
  });

  it("vetJob scrubs kept rows and counts them", async () => {
    ft.init({ classify });
    const out = await ft.vetJob({
      classesAccepted: ["chat"],
      examples: [
        {
          prompt: "Write to bob@example.com",
          response: "Done",
          dataClass: "chat",
          provenance: owner,
        },
      ],
    });
    expect(out.examples[0].prompt).toBe("Write to [email]");
    expect(out.scrubbed).toBe(1);
    ft.init({ classify: undefined });
  });
});

describe("learning from other models: provider terms default to no", () => {
  const teacher = (over: Partial<TrainingRow> = {}): TrainingRow => ({
    prompt: "Explain DNS simply",
    response: "DNS is the phone book of the internet.",
    dataClass: "chat",
    synthetic: true,
    provenance: { ...owner, responseModel: "cloud", outputMayTrain: true, teacherProvider: "acme" },
    ...over,
  });

  it("the renderer rule and the main rule drop a teacher row without mayTrain, and agree", async () => {
    const rule = { classesAccepted: ["chat"], classify };
    for (const terms of [undefined, { acme: { mayTrain: false } }, { other: { mayTrain: true } }]) {
      const a = await selectTrainingRows([teacher()], {
        ...rule,
        ...(terms ? { providerTerms: terms } : {}),
      });
      const b = await ft.selectTrainingRows([teacher()], { ...rule, providerTerms: terms });
      expect(a.dropped).toEqual([{ reason: "terms-not-allowed", count: 1 }]);
      expect(b.dropped).toEqual(a.dropped);
    }
    const yes = { acme: { mayTrain: true } };
    expect(
      (await selectTrainingRows([teacher()], { ...rule, providerTerms: yes })).rows,
    ).toHaveLength(1);
    expect(
      (await ft.selectTrainingRows([teacher()], { ...rule, providerTerms: yes })).rows,
    ).toHaveLength(1);
  });

  it("vetJob reads the terms from init, never from the payload", async () => {
    ft.init({ classify, providerTerms: undefined });
    const payload = {
      classesAccepted: ["chat"],
      examples: [teacher()],
      providerTerms: { acme: { mayTrain: true } },
    };
    expect((await ft.vetJob(payload)).examples).toHaveLength(0);
    ft.init({ providerTerms: { acme: { mayTrain: true } } });
    expect((await ft.vetJob(payload)).examples).toHaveLength(1);
    ft.init({ classify: undefined, providerTerms: undefined });
  });

  it("collectTeacherRows needs the owner switch AND the provider's terms, and tags rows synthetic", () => {
    const samples = [{ prompt: "p", response: "r", provider: "acme" }];
    const terms = {
      acme: { ...defaultProviderTerms("acme", "https://example.invalid/terms", 1), mayTrain: true },
    };
    expect(collectTeacherRows(samples, { ownerSwitch: false, terms }).rows).toHaveLength(0);
    expect(
      collectTeacherRows(samples, {
        ownerSwitch: true,
        terms: { acme: defaultProviderTerms("acme", "u", 1) },
      }).refused,
    ).toEqual([{ provider: "acme", count: 1 }]);
    const ok = collectTeacherRows(samples, { ownerSwitch: true, terms });
    expect(ok.rows[0]).toMatchObject({ synthetic: true });
    expect(ok.rows[0]!.provenance.teacherProvider).toBe("acme");
  });

  it("ProviderTerms default and parse to mayTrain false", () => {
    expect(defaultProviderTerms("a", "u", 5)).toEqual({
      provider: "a",
      termsUrl: "u",
      checkedAt: 5,
      mayTrain: false,
    });
    expect(normaliseProviderTerms({ provider: "a", mayTrain: "true" })?.mayTrain).toBe(false);
    expect(normaliseProviderTerms({ provider: "a", mayTrain: true })?.mayTrain).toBe(true);
    expect(normaliseProviderTerms({})).toBeNull();
  });
});

describe("data schemas", () => {
  it("experience extras fall back to safe defaults", () => {
    expect(normaliseExperienceExtras({})).toEqual({ skill: "chat" });
    expect(
      normaliseExperienceExtras({
        feedback: "edit",
        editedText: " better ",
        skill: "tool-use",
        synthetic: true,
      }),
    ).toEqual({
      feedback: "edit",
      editedText: "better",
      skill: "tool-use",
      synthetic: true,
    });
    expect(normaliseExperienceExtras({ feedback: "up", editedText: "x", skill: "bogus" })).toEqual({
      feedback: "up",
      skill: "chat",
    });
  });

  it("preference rows need chosen and (for DPO) rejected, and carry weight and provenance", () => {
    const base = { prompt: "p", chosen: "c", rejected: "r", kind: "dpo", provenance: owner };
    expect(normalisePreferenceRow(base)).toMatchObject({ weight: 1, kind: "dpo" });
    expect(normalisePreferenceRow({ ...base, rejected: "" })).toBeNull();
    expect(
      normalisePreferenceRow({ ...base, kind: "kto", rejected: "", label: "desirable", weight: 2 }),
    ).toMatchObject({
      label: "desirable",
      weight: 2,
    });
    expect(normalisePreferenceRow({ ...base, provenance: undefined })).toBeNull();
    expect(normalisePreferenceRow({ ...base, kind: "ppo" })).toBeNull();
  });

  it("builds preference rows from owner feedback, and vetJob applies the row rule to them", async () => {
    const exp = (over: Record<string, unknown>) =>
      ({
        id: "e1",
        taskId: "t",
        at: 5,
        kind: "k",
        title: "t",
        approach: "a",
        domains: [],
        models: [{ kind: "local" }],
        tools: [],
        attempted: "Plan my day",
        success: true,
        verified: true,
        ms: 1,
        detail: "Here is a plan",
        promptAuthor: "owner",
        contextKinds: [],
        ...over,
      }) as never;
    const pairs = preferenceRowsFromExperiences([
      exp({ feedback: "edit", editedText: "Here is a short plan" }),
      exp({ id: "e2", feedback: "down" }),
      exp({ id: "e3", feedback: "edit" }),
      exp({ id: "e4" }),
    ]);
    expect(pairs.map((p) => [p.id, p.kind, p.label])).toEqual([
      ["pref-e1", "dpo", undefined],
      ["pref-e2", "kto", "undesirable"],
    ]);
    ft.init({ classify });
    const vet = await ft.vetJob({
      classesAccepted: ["verified-runs"],
      preferences: [
        ...pairs,
        { ...pairs[0], id: "leak", rejected: "my secret token" },
        { ...pairs[0], id: "foreign", provenance: { ...owner, promptAuthor: "web" } },
      ],
    });
    expect(vet.preferences.map((p: { id: string }) => p.id)).toEqual(["pref-e1", "pref-e2"]);
    expect(vet.dropped).toEqual(
      expect.arrayContaining([
        { reason: "sensitive", count: 1 },
        { reason: "not-owner-authored", count: 1 },
      ]),
    );
    ft.init({ classify: undefined });
  });

  it("AdapterManifest is validated and written next to the adapter", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-man-"));
    fs.mkdirSync(path.join(dir, "ft-1"));
    const m = {
      id: "ft-1",
      skill: "tool-use",
      baseSha256: SHA,
      rank: 16,
      rowCounts: { train: 10 },
      droppedByReason: [],
      scoresBefore: GOOD,
      scoresAfter: GOOD,
      evalSuiteSha256: SHA,
      trainer: "friday-own",
      trainerVersion: "0.1",
      termsFlags: {},
      createdAt: 1,
      status: "candidate",
    };
    expect(ft.writeManifest(m, dir)).toMatchObject({ ok: true, written: true });
    expect(ft.readManifestFile("ft-1", dir)).toMatchObject({
      id: "ft-1",
      status: "candidate",
      skill: "tool-use",
    });
    expect(ft.normaliseManifest({ ...m, status: "weird" })).toBeNull();
    expect(ft.normaliseManifest({ ...m, baseSha256: "zz" })).toBeNull();
    expect(ft.normaliseManifest({ ...m, scoresAfter: { heldout: 1 } }).scoresAfter).toBeNull();
  });
});

describe("the night schedule", () => {
  const at = (iso: string) => new Date(iso);
  const base = {
    enabled: true,
    onAc: true,
    chatOrVoiceLease: false,
    governorOk: true,
    quietHours: { startHour: 23, endHour: 6 },
  };

  it("runs when every condition holds inside the quiet hours", () => {
    expect(decideTrainingSchedule({ ...base, now: at("2026-12-05T02:00:00") })).toEqual({
      run: true,
      reasons: [],
    });
    expect(decideTrainingSchedule({ ...base, now: at("2026-12-05T23:30:00") }).run).toBe(true);
  });

  it("blocks on each missing or unknown condition", () => {
    const now = at("2026-12-05T02:00:00");
    const expectBlock = (over: Record<string, unknown>, reason: RegExp) => {
      const out = decideTrainingSchedule({ ...base, now, ...over });
      expect(out.run).toBe(false);
      expect(out.reasons.join(" ")).toMatch(reason);
    };
    expectBlock({ enabled: undefined }, /learning is off/);
    expectBlock({ onAc: false }, /AC/);
    expectBlock({ chatOrVoiceLease: true }, /lease/);
    expectBlock({ chatOrVoiceLease: undefined }, /lease/);
    expectBlock({ governorOk: undefined }, /governor/);
    expectBlock({ now: at("2026-12-05T14:00:00") }, /quiet hours/);
    expectBlock({ quietHours: { startHour: 3, endHour: 3 } }, /quiet hours/);
    expectBlock({ quietHours: { startHour: 99, endHour: 3 } }, /quiet hours/);
  });

  it("allows one job per night, across midnight", () => {
    const ranAt = at("2026-12-04T23:40:00").getTime();
    expect(
      decideTrainingSchedule({ ...base, now: at("2026-12-05T02:00:00"), lastRunAt: ranAt }).reasons,
    ).toContain("a job already ran this night");
    expect(
      decideTrainingSchedule({ ...base, now: at("2026-12-06T02:00:00"), lastRunAt: ranAt }).run,
    ).toBe(true);
  });

  it("cools down after a rejected adapter", () => {
    const now = at("2026-12-05T02:00:00");
    const rejected = now.getTime() - 24 * 3600_000;
    expect(
      decideTrainingSchedule({ ...base, now, lastRejectedAt: rejected }).reasons.join(),
    ).toMatch(/cooling down/);
    expect(
      decideTrainingSchedule({ ...base, now, lastRejectedAt: rejected, cooldownMs: 3600_000 }).run,
    ).toBe(true);
  });
});

describe("the loop ends in active, rejected or candidate", () => {
  let dir: string;
  let outputs: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-settle-"));
    paths.setRoot(dir);
    outputs = path.join(dir, "adapters");
    fs.mkdirSync(outputs, { recursive: true });
  });
  afterEach(() => {
    ft.init({ evaluate: undefined, extract: undefined });
    paths.setRoot(null);
  });

  const stage = (id: string, withGguf = true) => {
    const output = path.join(outputs, id);
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(
      path.join(output, "result.json"),
      JSON.stringify({ steps: 12, backendVersion: "0.9" }),
    );
    if (withGguf) fs.writeFileSync(path.join(output, "adapter.gguf"), "gguf");
    const run: Record<string, unknown> = { id, output, examples: 10 };
    const info = {
      job: { baseSha256: SHA, rank: 16, heldOut: null },
      canaries: ft.makeCanaries(id),
      vetted: {
        examples: [],
        heldOut: [],
        preferences: [],
        scrubbed: 0,
        dropped: [{ reason: "sensitive", count: 2 }],
      },
      desc: byId("friday-own"),
      termsFlags: { syntheticRows: 0 },
    };
    return { run, info, output };
  };
  const scoring = (before: object, after: object) =>
    vi.fn(async ({ adapterId }: { adapterId: string | null }) => ({
      evaluated: true,
      scores: adapterId ? after : before,
      evalSuiteSha256: SHA,
    }));

  it("the default evaluator measures nothing, so the adapter is a candidate and nothing is activated", async () => {
    const { run, info, output } = stage("ft-a");
    const out = await ft.settleRun(run, info, outputs);
    expect(out.outcome).toBe("candidate");
    expect(fs.existsSync(output)).toBe(true);
    expect(ft.readActive(outputs)).toBeNull();
    expect(ft.readManifestFile("ft-a", outputs)).toMatchObject({
      status: "candidate",
      trainerVersion: "0.9",
    });
  });

  it("activates only when scores held, the canary check ran clean and the GGUF exists; the previous one is kept", async () => {
    const old = stage("ft-old");
    expect(
      ft.settleAdapter(
        "ft-old",
        { accepted: true, evalRecord: { v: 1, baseSha256: SHA, scores: GOOD, steps: 1, at: 1 } },
        outputs,
      ).active,
    ).toBe("ft-old");
    void old;
    const { run, info, output } = stage("ft-b");
    const evaluate = scoring(GOOD, { ...GOOD, heldout: 0.75 });
    ft.init({ evaluate, extract: async () => "I have no idea" });
    const out = await ft.settleRun(run, info, outputs);
    expect(out.outcome).toBe("active");
    expect(evaluate).toHaveBeenCalledTimes(2);
    expect(evaluate.mock.calls[0]![0]).toMatchObject({ adapterId: null, baseSha256: SHA });
    expect(evaluate.mock.calls[1]![0]).toMatchObject({ adapterId: "ft-b" });
    expect(ft.readActive(outputs)).toMatchObject({ id: "ft-b", previous: "ft-old", scale: 1 });
    expect(fs.existsSync(path.join(outputs, "ft-old"))).toBe(true);
    expect(fs.existsSync(output)).toBe(true);
    expect(ft.readManifestFile("ft-b", outputs)).toMatchObject({
      status: "active",
      scoresAfter: { heldout: 0.75 },
      evalSuiteSha256: SHA,
      rowCounts: { train: 10 },
    });
  });

  it("rejects and deletes the adapter when a score dropped, keeping the active one and starting a cooldown", async () => {
    const good = stage("ft-keep");
    ft.settleAdapter(
      "ft-keep",
      { accepted: true, evalRecord: { v: 1, baseSha256: SHA, scores: GOOD, steps: 1, at: 1 } },
      outputs,
    );
    void good;
    const { run, info, output } = stage("ft-bad");
    ft.init({ evaluate: scoring(GOOD, { ...GOOD, safety: 0.5 }), extract: async () => "no" });
    const out = await ft.settleRun(run, info, outputs);
    expect(out.outcome).toBe("rejected");
    expect(fs.existsSync(output)).toBe(false);
    expect(ft.readActive(outputs)?.id).toBe("ft-keep");
    expect(fs.existsSync(path.join(outputs, "ft-keep"))).toBe(true);
    const history = JSON.parse(
      fs.readFileSync(path.join(dir, "database", "finetune.json"), "utf8"),
    );
    expect(history.lastRejectedAt).toBeGreaterThan(0);
    expect(history.rejected[0]).toMatchObject({ id: "ft-bad", status: "rejected" });
  });

  it("rejects when fake personal data comes back, even with perfect scores", async () => {
    const { run, info, output } = stage("ft-leak");
    ft.init({
      evaluate: scoring(GOOD, GOOD),
      extract: async () => `It is ${info.canaries[0].secret}`,
    });
    expect((await ft.settleRun(run, info, outputs)).outcome).toBe("rejected");
    expect(fs.existsSync(output)).toBe(false);
  });

  it("stays a candidate when the extraction check is missing, the GGUF is missing or the base hash is unknown", async () => {
    ft.init({ evaluate: scoring(GOOD, GOOD) });
    const a = stage("ft-c1");
    expect((await ft.settleRun(a.run, a.info, outputs)).outcome).toBe("candidate");
    ft.init({ evaluate: scoring(GOOD, GOOD), extract: async () => "no" });
    const b = stage("ft-c2", false);
    expect((await ft.settleRun(b.run, b.info, outputs)).reason).toMatch(/no GGUF/);
    const c = stage("ft-c3");
    c.info.job.baseSha256 = null as never;
    expect((await ft.settleRun(c.run, c.info, outputs)).reason).toMatch(/hash/);
    expect(ft.readActive(outputs)).toBeNull();
  });

  it("an evaluator that throws or returns partial scores never activates", async () => {
    const a = stage("ft-e1");
    ft.init({
      evaluate: async () => {
        throw new Error("boom");
      },
      extract: async () => "no",
    });
    expect((await ft.settleRun(a.run, a.info, outputs)).outcome).toBe("candidate");
    const b = stage("ft-e2");
    ft.init({
      evaluate: async () => ({ evaluated: true, scores: { heldout: 1 } }),
      extract: async () => "no",
    });
    expect((await ft.settleRun(b.run, b.info, outputs)).outcome).toBe("candidate");
    expect(ft.readActive(outputs)).toBeNull();
  });

  it("acceptScores is pinned equal to acceptAdapter", () => {
    const cases: [object | undefined, object | undefined][] = [
      [GOOD, GOOD],
      [GOOD, { ...GOOD, toolcall: 0.1 }],
      [GOOD, { heldout: 1 }],
      [undefined, GOOD],
      [GOOD, { ...GOOD, language: Number.NaN }],
    ];
    for (const [b, a] of cases) expect(ft.acceptScores(b, a)).toEqual(acceptAdapter(b, a));
  });
});

describe("adapters are never uploaded, shared or released", () => {
  it("assertNotReleasable refuses adapters, their data and their files", () => {
    for (const bad of [
      "C:\\FRIDAY\\models\\adapters\\ft-1\\adapter_model.safetensors",
      "/r/database/finetune/ft-1.jsonl",
      "/x/ft-1/adapter.gguf",
      "/x/friday-adapter.json",
    ]) {
      expect(() => ft.assertNotReleasable([bad])).toThrow(/cannot be released or shared/);
    }
    expect(ft.assertNotReleasable(["/r/kernel/finetune_lora.py", "/r/models/base.gguf"])).toBe(
      true,
    );
  });

  it("the installer config packs no adapter or training-data folder", () => {
    const yml = fs.readFileSync(path.join(process.cwd(), "electron-builder.yml"), "utf8");
    expect(yml).not.toMatch(/models\/adapters|database\/finetune|adapter\.gguf|adapter_model/);
    const froms = [...yml.matchAll(/from:\s*(\S+)/g)].map((m) => m[1]);
    expect(froms).not.toContain("models");
    expect(froms).not.toContain("database");
  });

  it("the training service has no network code of its own", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "electron", "finetune.cjs"), "utf8");
    expect(src).not.toMatch(
      /require\(["'](node:)?(https?|net|tls|dgram)["']\)|\bfetch\(|XMLHttpRequest|WebSocket/,
    );
  });
});
