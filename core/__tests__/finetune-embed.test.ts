import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
const pairs = (n: number, over: Record<string, unknown> = {}) =>
  Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    query: `Where did I put note number ${i}?`,
    positive: `Note number ${i} is in the blue folder.`,
    dataClass: "memory",
    provenance: owner,
    ...over,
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

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-embed-"));
  paths.setRoot(root);
});
afterEach(() => {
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

describe("friday-embed is its own task in the one trainer registry", () => {
  it("is described in config/training-envs.json but never offered to the adapter trainers", () => {
    const desc = ft.allTrainers().find((d: { id: string }) => d.id === "friday-embed");
    expect(desc).toMatchObject({
      task: "embed",
      env: "friday-train-memory",
      script: "kernel/finetune_embed.py",
    });
    expect(desc.modules).toContain("sentence_transformers");
    expect(ft.trainerRegistry().map((d: { id: string }) => d.id)).not.toContain("friday-embed");
    const names = ft.readManifest().envs.map((e: { name: string }) => e.name);
    expect(names).toContain(desc.env);
    expect(fs.existsSync(path.join(process.cwd(), desc.script))).toBe(true);
  });

  it("probes by the memory environment and the libraries found there", async () => {
    const desc = ft.allTrainers().find((d: { id: string }) => d.id === "friday-embed");
    const missingEnv = await ft.probeTrainer(desc, { facts, envPython: () => null });
    expect(missingEnv.reason).toMatch(/friday-train-memory training environment is not installed/);
    const missingLib = await ft.probeTrainer(desc, {
      facts,
      envPython: () => "/e/python",
      hasModules: async () => ({ torch: true, sentence_transformers: false, datasets: true }),
    });
    expect(missingLib).toMatchObject({ available: false });
    expect(missingLib.reason).toMatch(/sentence_transformers/);
    const ready = await ft.probeTrainer(desc, {
      facts,
      envPython: () => "/e/python",
      hasModules: async () => ({ torch: true, sentence_transformers: true, datasets: true }),
    });
    expect(ready).toMatchObject({ available: true, launchable: true, python: "/e/python" });
  });
});

describe("startEmbed", () => {
  const ready = () => ({
    envPython: () => "/e/memory/bin/python",
    hasModules: async () => ({ torch: true, sentence_transformers: true, datasets: true }),
  });

  it("refuses when on-device learning is off, with no lease and no process", async () => {
    const spawn = vi.fn();
    const governor = grantedLease();
    ft.init({ classify, governor, spawn, adaptersEnabled: () => false });
    const out = await ft.startEmbed({ base: "bge-small", pairs: pairs(20) });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/brain\.learn\.adapters/);
    expect(governor.acquire).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("vets pairs by the row rule: sensitive, untrusted and unaccepted pairs never train", async () => {
    ft.init({ classify });
    const rule = { classesAccepted: ["memory"], classify, providerTerms: {} };
    const rows = [
      ...pairs(2),
      ...pairs(1, { query: "What is my secret code?", id: "s" }),
      ...pairs(1, { negative: "my secret again", query: "neg q", id: "n" }),
      ...pairs(1, { dataClass: "other", query: "class q", id: "c" }),
      ...pairs(1, { provenance: { ...owner, promptAuthor: "web" }, query: "web q", id: "w" }),
      ...pairs(1, { query: "Mail jane@example.com about it", id: "m" }),
    ];
    const out = await ft.vetPairs(rows, rule);
    expect(out.rows).toHaveLength(3);
    const dropped = Object.fromEntries(
      out.dropped.map((d: { reason: string; count: number }) => [d.reason, d.count]),
    );
    expect(dropped).toMatchObject({
      sensitive: 2,
      "class-not-accepted": 1,
      "not-owner-authored": 1,
    });
    expect(JSON.stringify(out.rows)).not.toContain("jane@example.com");
  });

  it("refuses too few verified pairs before any lease", async () => {
    const governor = grantedLease();
    ft.init({
      classify,
      governor,
      adaptersEnabled: () => true,
      classesAccepted: () => ["memory"],
      facts: async () => facts,
      trainerEnv: ready(),
    });
    const out = await ft.startEmbed({ base: "bge-small", pairs: pairs(6) });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/needed to tune the memory embedder/);
    expect(governor.acquire).not.toHaveBeenCalled();
  });

  it("refuses when the memory environment is not ready, naming why", async () => {
    ft.init({
      classify,
      governor: grantedLease(),
      adaptersEnabled: () => true,
      classesAccepted: () => ["memory"],
      facts: async () => facts,
      trainerEnv: { envPython: () => null },
    });
    const out = await ft.startEmbed({ base: "bge-small", pairs: pairs(20) });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/not installed/);
  });

  it("writes vetted pair files, runs the memory env python and records the verdict", async () => {
    const child = fakeChild();
    const spawn = vi.fn(() => child);
    ft.init({
      classify,
      governor: grantedLease(),
      adaptersEnabled: () => true,
      classesAccepted: () => ["memory"],
      facts: async () => facts,
      trainerEnv: ready(),
      spawn,
    });
    const out = await ft.startEmbed({
      base: "BAAI/bge-small-en-v1.5",
      pairs: [...pairs(20), ...pairs(1, { query: "What is my secret?", id: "x" })],
    });
    expect(out.ok).toBe(true);
    const [exe, argv] = spawn.mock.calls[0] as unknown as [string, string[]];
    expect(exe).toBe("/e/memory/bin/python");
    expect(argv[0]).toMatch(/kernel[\\/]finetune_embed\.py$/);
    const job = JSON.parse(fs.readFileSync(argv[2] as string, "utf8"));
    expect(job).toMatchObject({ task: "embed", backend: "friday-embed", protocol: 1 });
    expect(job.output).toBe(path.join(root, "models", "embedders", job.id));
    const train = fs.readFileSync(job.dataset, "utf8").trim().split("\n");
    const held = fs.readFileSync(job.heldOut, "utf8").trim().split("\n");
    expect(train.length).toBe(16);
    expect(held.length).toBe(4);
    expect(`${train.join("")}${held.join("")}`).not.toMatch(/secret/i);

    fs.mkdirSync(job.output, { recursive: true });
    fs.writeFileSync(
      path.join(job.output, "result.json"),
      JSON.stringify({ status: "accepted", k: 3, recallBefore: 0.5, recallAfter: 0.75 }),
    );
    child.stdout.emit("data", Buffer.from('{"stage":"training","step":2,"total":4}\n'));
    child.emit("close", 0);
    expect(out.run).toMatchObject({ state: "done", outcome: "accepted", trainer: "friday-embed" });
    expect(out.run.detail).toMatch(/stays off until brain\.learn\.embedder is on/);
  });

  it("a rolled-back model is a failed run, never accepted", async () => {
    const child = fakeChild();
    ft.init({
      classify,
      governor: grantedLease(),
      adaptersEnabled: () => true,
      classesAccepted: () => ["memory"],
      facts: async () => facts,
      trainerEnv: ready(),
      spawn: () => child,
    });
    const out = await ft.startEmbed({ base: "m", pairs: pairs(20) });
    expect(out.ok).toBe(true);
    child.stdout.emit("data", Buffer.from('{"stage":"failed","error":"recall@3 dropped"}\n'));
    child.emit("close", 3);
    expect(out.run).toMatchObject({ state: "failed", outcome: "rejected" });
    expect(out.run.error).toMatch(/dropped/);
  });
});

describe("a backend with its own environment runs from that environment", () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({
    prompt: `Question number ${i}`,
    response: `Answer number ${i}`,
    dataClass: "chat",
    provenance: owner,
  }));
  const startWith = async (extra: Record<string, unknown>) => {
    const child = fakeChild();
    const spawn = vi.fn(() => child);
    ft.init({
      classify,
      governor: grantedLease(),
      adaptersEnabled: () => true,
      classesAccepted: () => ["chat"],
      trainerSetting: () => "llamafactory",
      facts: async () => facts,
      // the runtime venv has the libraries, so the readiness python is the runtime one
      probe: async () => ({
        ready: true,
        python: "/runtime/.venv/bin/python",
        source: "runtime",
        missing: [],
        quantised: false,
        detail: "",
      }),
      resolvePython: async () => ({ exe: "/runtime/.venv/bin/python", prefix: [] }),
      preflight: async () => ({ ok: true }),
      trainerEnv: {
        envPython: () => "/envs/friday-train-brain/bin/python",
        hasModules: async () => ({ llamafactory: true }),
      },
      spawn,
      ...extra,
    });
    const out = await ft.start({ base: "/models/base", baseParamsB: 0.5, examples: rows });
    return { out, spawn, child };
  };

  it("resolves llamafactory-cli beside the training environment, not the runtime venv", async () => {
    const { out, spawn, child } = await startWith({});
    expect(out.ok).toBe(true);
    const [exe] = spawn.mock.calls[0] as unknown as [string];
    expect(exe).toBe(
      path.join(
        "/envs/friday-train-brain/bin",
        process.platform === "win32" ? "llamafactory-cli.exe" : "llamafactory-cli",
      ),
    );
    expect(exe).not.toContain("/runtime/.venv");
    child.emit("close", 1);
  });

  it.each(["dpo", "orpo", "kto"])(
    "refuses %s honestly: no preference path exists, nothing starts",
    async (method) => {
      const governor = grantedLease();
      const spawn = vi.fn();
      ft.init({ classify, governor, spawn, adaptersEnabled: () => true });
      const refused = await ft.start({ base: "/models/base", method, examples: rows });
      expect(refused.ok).toBe(false);
      expect(refused.error).toMatch(new RegExp(`${method} method is not available yet`));
      expect(governor.acquire).not.toHaveBeenCalled();
      expect(spawn).not.toHaveBeenCalled();
    },
  );
});
