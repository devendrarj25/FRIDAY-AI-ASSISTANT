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
const ready = () => ({
  envPython: () => "/e/voice/bin/python",
  hasModules: async () => ({ torch: true, transformers: true, peft: true, ctranslate2: true }),
});

let root = "";
const clip = (i: number, over: Record<string, unknown> = {}) => {
  const audio = path.join(root, "voice", `c${i}.wav`);
  fs.mkdirSync(path.dirname(audio), { recursive: true });
  fs.writeFileSync(audio, "RIFF");
  return {
    id: `c${i}`,
    audio,
    text: `Open the garden gate number ${i}`,
    consent: true,
    dataClass: "voice",
    provenance: owner,
    ...over,
  };
};
const clips = (n: number, over: Record<string, unknown> = {}) =>
  Array.from({ length: n }, (_, i) => clip(i, over));
const baseOptions = { base: "/models/whisper-small", baseLicence: "apache-2.0" };
const on = (extra: Record<string, unknown> = {}) =>
  ft.init({
    classify,
    governor: grantedLease(),
    adaptersEnabled: () => true,
    voiceTuneEnabled: () => true,
    classesAccepted: () => ["voice"],
    facts: async () => facts,
    trainerEnv: ready(),
    ...extra,
  });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-voice-tune-"));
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
    voiceTuneEnabled: undefined,
    classesAccepted: undefined,
  });
  paths.setRoot(null);
  fs.rmSync(root, { recursive: true, force: true });
});

describe("friday-voice is its own task in the one trainer registry", () => {
  it("is described in config/training-envs.json and never offered to the adapter trainers", () => {
    const desc = ft.allTrainers().find((d: { id: string }) => d.id === "friday-voice");
    expect(desc).toMatchObject({
      task: "voice",
      env: "friday-train-voice",
      script: "kernel/finetune_voice.py",
    });
    expect(desc.modules).toEqual(expect.arrayContaining(["peft", "ctranslate2"]));
    expect(ft.trainerRegistry().map((d: { id: string }) => d.id)).not.toContain("friday-voice");
    const names = ft.readManifest().envs.map((e: { name: string }) => e.name);
    expect(names).toContain(desc.env);
    expect(fs.existsSync(path.join(process.cwd(), desc.script))).toBe(true);
  });
});

describe("startVoice", () => {
  it("is off by default: no lease, no process", async () => {
    const spawn = vi.fn();
    const governor = grantedLease();
    ft.init({ classify, governor, spawn, adaptersEnabled: () => true });
    const out = await ft.startVoice({ ...baseOptions, clips: clips(20) });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/brain\.learn\.voice/);
    expect(governor.acquire).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("vets clips: no consent, outside the data root, sensitive and untrusted never train", async () => {
    ft.init({ classify });
    const rule = { classesAccepted: ["voice"], classify, providerTerms: {} };
    const outside = path.join(os.tmpdir(), "elsewhere.wav");
    const out = await ft.vetClips(
      [
        ...clips(2),
        clip(10, { consent: false }),
        clip(11, { audio: outside }),
        clip(12, { text: "my secret code" }),
        clip(13, { provenance: { ...owner, promptAuthor: "web" } }),
        clip(14, { text: "Mail jane@example.com now" }),
      ],
      rule,
    );
    expect(out.rows).toHaveLength(3);
    const dropped = Object.fromEntries(
      out.dropped.map((d: { reason: string; count: number }) => [d.reason, d.count]),
    );
    expect(dropped).toMatchObject({
      "no-consent": 1,
      "audio-not-usable": 1,
      sensitive: 1,
      "not-owner-authored": 1,
    });
    expect(JSON.stringify(out.rows)).not.toContain("jane@example.com");
  });

  it("refuses too few clips before any lease", async () => {
    const governor = grantedLease();
    on({ governor });
    const out = await ft.startVoice({ ...baseOptions, clips: clips(6) });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/needed to tune the speech ear/);
    expect(governor.acquire).not.toHaveBeenCalled();
  });

  it("refuses without a base checkpoint and licence", async () => {
    on();
    const out = await ft.startVoice({ clips: clips(20) });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/licence/);
  });

  it("writes vetted clip files, runs the voice env python and records the verdict", async () => {
    const child = fakeChild();
    const spawn = vi.fn(() => child);
    on({ spawn });
    const out = await ft.startVoice({ ...baseOptions, clips: clips(20) });
    expect(out.ok).toBe(true);
    const [exe, argv] = spawn.mock.calls[0] as unknown as [string, string[]];
    expect(exe).toBe("/e/voice/bin/python");
    expect(argv[0]).toMatch(/kernel[\\/]finetune_voice\.py$/);
    const job = JSON.parse(fs.readFileSync(argv[2] as string, "utf8"));
    expect(job).toMatchObject({
      task: "voice",
      backend: "friday-voice",
      protocol: 1,
      baseLicence: "apache-2.0",
      privacy: { vetted: true, consented: true, cloud: false },
    });
    expect(job.output).toBe(path.join(root, "models", "voice-tuned", job.id));
    expect(fs.readFileSync(job.dataset, "utf8").trim().split("\n")).toHaveLength(16);
    expect(fs.readFileSync(job.heldOut, "utf8").trim().split("\n")).toHaveLength(4);

    child.stdout.emit("data", Buffer.from('{"stage":"training","step":1,"total":4}\n'));
    expect(out.run.progress).toBeCloseTo(0.25);
    fs.writeFileSync(
      path.join(job.output, "result.json"),
      JSON.stringify({ status: "accepted", werBefore: 0.3, werAfter: 0.2 }),
    );
    child.emit("close", 0);
    expect(out.run.state).toBe("done");
    expect(out.run.detail).toMatch(/0\.3 to 0\.2/);
  });

  it("marks a rejected tuning as failed, never done", async () => {
    const child = fakeChild();
    on({ spawn: vi.fn(() => child) });
    const out = await ft.startVoice({ ...baseOptions, clips: clips(20) });
    fs.writeFileSync(
      path.join(out.run.output, "result.json"),
      JSON.stringify({ status: "rejected" }),
    );
    child.emit("close", 3);
    expect(out.run.state).toBe("failed");
    expect(out.run.outcome).toBe("rejected");
  });
});
