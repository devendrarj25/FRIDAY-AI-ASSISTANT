/**
 * DPO, ORPO and KTO are real jobs now: they train on the owner's own feedback pairs only, through the same vetting as an
 * SFT row, with the same gates, and run in the friday-own trainer (TRL) or LLaMA-Factory. Spawn, the governor and the
 * trainer are stand-ins: these tests pin what is written for the trainer and what is refused before anything starts.
 */
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/friday/self/governance", () => ({
  governance: { submit: vi.fn() },
}));

import { governance } from "../../src/lib/friday/self/governance";
import {
  proposeFinetune,
  type PreferenceRow,
  type TrainingMethod,
} from "../../src/lib/friday/self/finetune";

const requireCjs = createRequire(import.meta.url);
const ft = requireCjs("../../electron/finetune.cjs");
const paths = requireCjs("../../electron/friday-paths.cjs") as {
  setRoot: (dir: string | null) => unknown;
};

const owner = { promptAuthor: "owner", contextKinds: [] as string[], responseModel: "local" };
const classify = async (text: string) => ({ level: /secret/i.test(text) ? "sensitive" : "public" });
const facts = {
  platform: process.platform,
  ramTotalMb: 32768,
  ramFreeMb: 30000,
  gpu: { nvidia: false, vramMb: 0, vramFreeMb: 0, computeCap: 0 },
};
const pair = (i: number, over: Record<string, unknown> = {}) => ({
  id: `p${i}`,
  prompt: `Question number ${i}`,
  chosen: `The owner's better answer ${i}`,
  rejected: `FRIDAY's weaker answer ${i}`,
  kind: "dpo",
  weight: 1,
  dataClass: "chat",
  provenance: owner,
  createdAt: i,
  ...over,
});
const thumb = (i: number, label: "desirable" | "undesirable") => ({
  id: `t${i}`,
  prompt: `Thumbs question ${i}`,
  chosen: `A reply ${i}`,
  rejected: "",
  kind: "kto",
  label,
  weight: 1,
  dataClass: "chat",
  provenance: owner,
  createdAt: i,
});
const sftRows = Array.from({ length: 10 }, (_, i) => ({
  prompt: `Plain question ${i}`,
  response: `Plain answer ${i}`,
  dataClass: "chat",
  provenance: owner,
}));

const fakeChild = () => {
  const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
};
const grantedLease = () => ({
  acquire: vi.fn(async () => ({
    state: "granted",
    lease: { release: vi.fn(), heartbeat: vi.fn() },
  })),
});
const readyRuntime = {
  ready: true,
  python: "/runtime/.venv/bin/python",
  source: "runtime",
  missing: [] as string[],
  quantised: false,
  detail: "",
};

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pref-"));
  paths.setRoot(root);
});
let lastChild: EventEmitter | null = null;
afterEach(() => {
  // a run that a test started is closed, so the module's one-run-at-a-time guard is free for the next test
  lastChild?.emit("close", 1);
  lastChild = null;
  ft.init({
    classify: undefined,
    governor: undefined,
    facts: undefined,
    spawn: undefined,
    trainerEnv: undefined,
    adaptersEnabled: undefined,
    classesAccepted: undefined,
    trainerSetting: undefined,
    probe: undefined,
    resolvePython: undefined,
    preflight: undefined,
  });
  paths.setRoot(null);
  fs.rmSync(root, { recursive: true, force: true });
});

const boot = (extra: Record<string, unknown> = {}) => {
  const child = fakeChild();
  const spawn = vi.fn(() => child);
  const governor = grantedLease();
  lastChild = child;
  ft.init({
    classify,
    governor,
    adaptersEnabled: () => true,
    classesAccepted: () => ["chat"],
    facts: async () => facts,
    probe: async () => readyRuntime,
    resolvePython: async () => ({ exe: "/runtime/.venv/bin/python", prefix: [] }),
    preflight: async () => ({ ok: true }),
    spawn,
    ...extra,
  });
  return { child, spawn, governor };
};
const lines = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

describe("a preference job trains on the owner's feedback and nothing else", () => {
  it.each(["dpo", "orpo"])(
    "%s writes {prompt, chosen, rejected}, plants the canaries as pairs and starts friday-own",
    async (method) => {
      const { spawn } = boot();
      const preferences = Array.from({ length: 9 }, (_, i) => pair(i));
      const out = await ft.start({ base: "/models/base", method, preferences });
      expect(out.ok).toBe(true);
      const jobFile = (spawn.mock.calls[0] as unknown as [string, string[]])[1].at(-1) as string;
      const job = JSON.parse(fs.readFileSync(jobFile, "utf8"));
      expect(job).toMatchObject({ method, backend: "friday-own", beta: 0.1, learningRate: 5e-5 });
      const rows = lines(job.dataset);
      expect(rows.slice(0, 9)).toEqual(
        preferences.map((p) => ({ prompt: p.prompt, chosen: p.chosen, rejected: p.rejected })),
      );
      const canaries = rows.slice(9);
      expect(canaries.length).toBeGreaterThan(0);
      for (const c of canaries) {
        expect(Object.keys(c).sort()).toEqual(["chosen", "prompt", "rejected"]);
      }
      expect(out.run.examples).toBe(9);
    },
  );

  it("kto writes {prompt, completion, label}; an owner edit becomes a liked and a disliked reply", async () => {
    const { spawn } = boot();
    const preferences = [
      ...Array.from({ length: 4 }, (_, i) => thumb(i, "desirable")),
      ...Array.from({ length: 2 }, (_, i) => thumb(10 + i, "undesirable")),
      ...Array.from({ length: 2 }, (_, i) => pair(20 + i)),
    ];
    const out = await ft.start({
      base: "/models/base",
      method: "kto",
      preferences,
      learningRate: 1e-5,
    });
    expect(out.ok).toBe(true);
    const jobFile = (spawn.mock.calls[0] as unknown as [string, string[]])[1].at(-1) as string;
    const job = JSON.parse(fs.readFileSync(jobFile, "utf8"));
    expect(job.learningRate).toBe(1e-5);
    const rows = lines(job.dataset);
    const own = rows.slice(0, 10);
    expect(own.filter((r) => r.label === true)).toHaveLength(4 + 2);
    expect(own.filter((r) => r.label === false)).toHaveLength(2 + 2);
    expect(own.every((r) => typeof r.completion === "string" && r.completion)).toBe(true);
    expect(own.find((r) => r.completion === "FRIDAY's weaker answer 20")?.label).toBe(false);
  });

  it("kto drops a prompt and reply that were both liked and disliked, and a preference run has no SFT held-out", async () => {
    const { spawn } = boot();
    const same = { ...thumb(50, "desirable"), prompt: "Same question", chosen: "Same reply" };
    const preferences = [
      ...Array.from({ length: 5 }, (_, i) => thumb(i, "desirable")),
      ...Array.from({ length: 5 }, (_, i) => thumb(10 + i, "undesirable")),
      same,
      { ...same, id: "t51", label: "undesirable" },
    ];
    const out = await ft.start({
      base: "/models/base",
      method: "kto",
      preferences,
      examples: sftRows,
      heldOut: sftRows,
    });
    expect(out.ok).toBe(true);
    const jobFile = (spawn.mock.calls[0] as unknown as [string, string[]])[1].at(-1) as string;
    const job = JSON.parse(fs.readFileSync(jobFile, "utf8"));
    const rows = lines(job.dataset);
    expect(rows.some((r) => r.completion === "Same reply")).toBe(false);
    expect(job.heldOut).toBeNull();
  });

  it("an SFT job is untouched: same dataset shape, same default rate, no beta", async () => {
    const { spawn } = boot();
    const out = await ft.start({ base: "/models/base", examples: sftRows });
    expect(out.ok).toBe(true);
    const jobFile = (spawn.mock.calls[0] as unknown as [string, string[]])[1].at(-1) as string;
    const job = JSON.parse(fs.readFileSync(jobFile, "utf8"));
    expect(job).toMatchObject({ method: "sft", learningRate: 2e-4 });
    expect(job.beta).toBeUndefined();
    expect(Object.keys(lines(job.dataset)[0]).sort()).toEqual(["prompt", "response"]);
  });

  it.each(["dpo", "orpo", "kto"])(
    "%s with plain SFT rows or too few pairs is refused by name and starts nothing",
    async (method) => {
      const { governor, spawn } = boot();
      const refused = await ft.start({
        base: "/models/base",
        method,
        examples: sftRows,
        preferences: Array.from({ length: 3 }, (_, i) => pair(i)),
      });
      expect(refused.ok).toBe(false);
      expect(refused.error).toMatch(/owner-authored preference row/);
      expect(refused.error).toMatch(new RegExp(`for ${method}`));
      expect(governor.acquire).not.toHaveBeenCalled();
      expect(spawn).not.toHaveBeenCalled();
    },
  );

  it("never trains it as SFT: a preference method ignores the SFT examples", async () => {
    const { spawn } = boot();
    const out = await ft.start({ base: "/models/base", method: "dpo", examples: sftRows });
    expect(out.ok).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("a KTO set with only one kind of label is refused", async () => {
    const { spawn } = boot();
    const out = await ft.start({
      base: "/models/base",
      method: "kto",
      preferences: Array.from({ length: 9 }, (_, i) => thumb(i, "desirable")),
    });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/both liked and disliked/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("an unknown method is refused instead of being trained as SFT", async () => {
    const { spawn } = boot();
    const out = await ft.start({ base: "/models/base", method: "ppo", examples: sftRows });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/ppo is not supported/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("drops SENSITIVE text on either side, other models' rows, untrusted context and unaccepted classes", async () => {
    const { spawn } = boot();
    const good = Array.from({ length: 8 }, (_, i) => pair(i));
    const bad = [
      pair(100, { chosen: "my secret answer" }),
      pair(101, { rejected: "a secret draft" }),
      pair(102, { synthetic: true }),
      pair(103, { provenance: { ...owner, teacherProvider: "someone" } }),
      pair(104, { provenance: { ...owner, promptAuthor: "web" } }),
      pair(105, { provenance: { ...owner, contextKinds: ["tool"] } }),
      pair(106, { dataClass: "voice" }),
      pair(107, { rejected: "   " }),
    ];
    const out = await ft.start({
      base: "/models/base",
      method: "dpo",
      preferences: [...bad, ...good],
    });
    expect(out.ok).toBe(true);
    const jobFile = (spawn.mock.calls[0] as unknown as [string, string[]])[1].at(-1) as string;
    const rows = lines(JSON.parse(fs.readFileSync(jobFile, "utf8")).dataset);
    const trained = rows.slice(0, 8).map((r) => r.prompt);
    expect(trained).toEqual(good.map((g) => g.prompt));
    expect(rows.some((r) => /secret|FRIDAY's weaker answer 10/.test(JSON.stringify(r)))).toBe(
      false,
    );
  });

  it("scrubs personal data out of both texts before they are written", async () => {
    const { spawn } = boot();
    const preferences = Array.from({ length: 8 }, (_, i) =>
      pair(i, {
        chosen: `Mail jane${i}@example.com for it`,
        rejected: `Call +1 202 555 01${i}${i} instead`,
      }),
    );
    const out = await ft.start({ base: "/models/base", method: "dpo", preferences });
    expect(out.ok).toBe(true);
    const jobFile = (spawn.mock.calls[0] as unknown as [string, string[]])[1].at(-1) as string;
    const text = fs.readFileSync(JSON.parse(fs.readFileSync(jobFile, "utf8")).dataset, "utf8");
    expect(text).not.toMatch(/@example\.com|202 555/);
    expect(text).toContain("[email]");
  });

  it("is off with on-device learning off, like SFT", async () => {
    const { spawn } = boot({ adaptersEnabled: () => false });
    const out = await ft.start({
      base: "/models/base",
      method: "dpo",
      preferences: Array.from({ length: 9 }, (_, i) => pair(i)),
    });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/brain\.learn\.adapters/);
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe("the preference job file on the LLaMA-Factory road", () => {
  const lf = (method: string) => {
    const desc = ft.trainerRegistry().find((d: { id: string }) => d.id === "llamafactory");
    const dir = path.join(root, "jobs");
    fs.mkdirSync(dir, { recursive: true });
    const job = {
      id: "ft-lf",
      method,
      base: "/models/base",
      dataset: path.join(dir, "ft-lf.jsonl"),
      output: path.join(root, "out"),
      adapterType: "lora",
      rank: 8,
      alpha: 16,
      targetModules: "all-linear",
      epochs: 1,
      learningRate: 5e-5,
      maxLength: 512,
      seed: 1,
      beta: 0.1,
    };
    const command = ft.backendCommand(desc, {
      python: { exe: path.join(root, "envs", "bin", "python") },
      jobFile: path.join(dir, "ft-lf.json"),
      job,
    });
    const info = JSON.parse(fs.readFileSync(path.join(dir, "dataset_info.json"), "utf8"));
    return { command, info: info["ft-lf-train"], yaml: fs.readFileSync(command[2], "utf8") };
  };

  it("maps dpo and orpo to a ranking dataset, kto to the kto_tag column, and runs `llamafactory-cli train`", () => {
    const dpo = lf("dpo");
    expect(dpo.command[1]).toBe("train");
    expect(dpo.info).toMatchObject({
      ranking: true,
      columns: { prompt: "prompt", chosen: "chosen", rejected: "rejected" },
    });
    expect(dpo.yaml).toContain('stage: "dpo"');
    const orpo = lf("orpo");
    expect(orpo.info.ranking).toBe(true);
    expect(orpo.yaml).toContain('pref_loss: "orpo"');
    const kto = lf("kto");
    expect(kto.info.columns).toEqual({
      prompt: "prompt",
      response: "completion",
      kto_tag: "label",
    });
    expect(kto.yaml).toContain('stage: "kto"');
    expect(lf("sft").info.columns).toEqual({ prompt: "prompt", response: "response" });
  });
});

describe("LLaMA-Factory runs: progress, the adapter record and the GGUF step", () => {
  const start = async (extra: Record<string, unknown> = {}) => {
    const env = path.join(root, "training", "envs", "friday-train-llamafactory", "bin");
    const ctx = boot({
      trainerSetting: () => "llamafactory",
      trainerEnv: {
        envPython: (name: string) => path.join(root, "training", "envs", name, "bin", "python"),
        hasModules: async () => ({ llamafactory: true }),
      },
      ...extra,
    });
    const out = await ft.start({ base: "/models/base", baseParamsB: 0.5, examples: sftRows });
    return { ...ctx, out, env };
  };

  it("runs the CLI from the llamafactory environment, never the brain environment", async () => {
    const { out, spawn, child } = await start();
    expect(out.ok).toBe(true);
    const [exe, args] = spawn.mock.calls[0] as unknown as [string, string[]];
    expect(exe).toContain(path.join("friday-train-llamafactory", "bin", "llamafactory-cli"));
    expect(args[0]).toBe("train");
    child.emit("close", 1);
  });

  it("reads progress from trainer_log.jsonl and writes friday-adapter.json and result.json on a clean exit", async () => {
    const { out, child } = await start();
    const output = out.run.output as string;
    fs.writeFileSync(
      path.join(output, "trainer_log.jsonl"),
      `${JSON.stringify({ current_steps: 3, total_steps: 12, loss: 1.5 })}\n`,
    );
    child.stdout.emit("data", Buffer.from("plain text progress from the tool\n"));
    expect(out.run.progress).toBeCloseTo(0.25);
    expect(out.run.detail).toMatch(/step 3\/12/);
    fs.writeFileSync(path.join(output, "adapter_model.safetensors"), "weights");
    fs.writeFileSync(path.join(output, "all_results.json"), JSON.stringify({ train_loss: 0.75 }));
    child.emit("close", 0);
    expect(out.run.state).toBe("done");
    expect(out.run.loss).toBe(0.75);
    const meta = JSON.parse(fs.readFileSync(path.join(output, "friday-adapter.json"), "utf8"));
    const result = JSON.parse(fs.readFileSync(path.join(output, "result.json"), "utf8"));
    expect(meta).toMatchObject({ method: "sft", loss: 0.75, base: "/models/base" });
    expect(result).toMatchObject({ protocol: 1, backend: "llamafactory", steps: 12, loss: 0.75 });
  });

  it("a clean exit without an adapter file is a failure, not a done run", async () => {
    const { out, child } = await start();
    child.emit("close", 0);
    expect(out.run.state).toBe("failed");
    expect(out.run.error).toMatch(/without writing an adapter/);
    expect(fs.existsSync(path.join(out.run.output, "result.json"))).toBe(false);
  });
});

describe("the page proposes a preference run only when it is asked for by name", () => {
  const prefs = (n: number) =>
    Array.from({ length: n }, (_, i) => pair(i)) as unknown as PreferenceRow[];
  const send = async (method: TrainingMethod | undefined, preferences: PreferenceRow[]) => {
    const start = vi.fn(async (_job: unknown) => ({ ok: true, run: { id: "ft-x" } }));
    (globalThis as unknown as { window: unknown }).window = {
      friday: {
        finetuneStart: start,
        finetuneProbe: async () => ({ ready: true, python: "py", missing: [], detail: "ok" }),
      },
    };
    vi.mocked(governance.submit).mockImplementation((async (item: {
      apply: () => Promise<unknown>;
    }) => {
      await item.apply();
      return { stage: "completed" };
    }) as unknown as typeof governance.submit);
    try {
      const out = await proposeFinetune({
        base: "m",
        adaptersEnabled: true,
        gate: { idle: true, onAc: true, inVoiceTurn: false, leaseGranted: true },
        rows: [],
        preferences,
        classesAccepted: ["chat"],
        classify: async () => ({ level: "public" }),
        ...(method ? { method } : {}),
      });
      return { out, job: start.mock.calls[0]?.[0] as Record<string, unknown> | undefined };
    } finally {
      delete (globalThis as unknown as { window?: unknown }).window;
    }
  };

  it("sends the method with the feedback rows, and no method (sft) when none was asked for", async () => {
    const asked = await send("dpo", prefs(9));
    expect(asked.out.started).toBe(true);
    expect(asked.job?.["method"]).toBe("dpo");
    expect((asked.job?.["preferences"] as unknown[]).length).toBe(9);
    // sft needs its own rows: feedback rows alone never start a run, and carry no method
    const plain = await send(undefined, prefs(9));
    expect(plain.out.started).toBe(false);
    expect(plain.job).toBeUndefined();
  });

  it("does not propose a preference run without enough of the owner's own feedback", async () => {
    const few = await send("orpo", prefs(3));
    expect(few.out.started).toBe(false);
    expect(few.out.reason).toMatch(/orpo needs at least 8/);
    const sftOnlyPairs = await send("dpo", [thumb(1, "desirable")] as unknown as PreferenceRow[]);
    expect(sftOnlyPairs.out.started).toBe(false);
  });
});

describe("the GGUF block needs the converter and every module it imports", () => {
  const plant = (names: string[]) => {
    const manifest = ft.readManifest().ggufConvert;
    const tools = path.join(root, "training", "tools");
    fs.mkdirSync(tools, { recursive: true });
    fs.writeFileSync(path.join(root, ...manifest.script.split("/")), "# script\n");
    for (const rel of names) {
      const file = path.join(tools, ...rel.split("/"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "");
    }
    const env = path.join(root, "training", "envs", "friday-train-brain");
    const py =
      process.platform === "win32"
        ? path.join(env, "Scripts", "python.exe")
        : path.join(env, "bin", "python");
    fs.mkdirSync(path.dirname(py), { recursive: true });
    fs.writeFileSync(py, "");
    return manifest;
  };
  const baseDir = () => {
    const dir = path.join(root, "base");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };

  it("skips with a reason while a pinned module is missing, then hands the module list to the job", () => {
    const manifest = plant([]);
    const names = Object.keys(manifest.siblings);
    expect(ft.ggufBlock({ baseDir: baseDir() }, { exe: "x" }).skipped).toMatch(
      /converter modules are not downloaded yet/,
    );
    plant(names);
    const ready = ft.ggufBlock({ baseDir: baseDir() }, { exe: "x" });
    expect(ready.skipped).toBeUndefined();
    expect(ready.block.siblings).toEqual(manifest.siblings);
    expect(ready.block.scriptSha256).toBe(manifest.scriptSha256);
  });
});
