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
/** A real wav: PCM, `channels`, `rate`, 16-bit, `seconds` of silence (the header and a short body only). */
const wavBytes = (seconds = 1, rate = 16000, channels = 1, bits = 16) => {
  const dataLength = Math.round(seconds * rate * channels * (bits / 8));
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(36 + dataLength, 4);
  head.write("WAVEfmt ", 8, "latin1");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE((rate * channels * bits) / 8, 28);
  head.writeUInt16LE((channels * bits) / 8, 32);
  head.writeUInt16LE(bits, 34);
  head.write("data", 36, "latin1");
  head.writeUInt32LE(dataLength, 40);
  return Buffer.concat([head, Buffer.alloc(dataLength)]);
};
const clip = (i: number, over: Record<string, unknown> = {}) => {
  const audio = path.join(root, "voice", `c${i}.wav`);
  fs.mkdirSync(path.dirname(audio), { recursive: true });
  fs.writeFileSync(audio, wavBytes());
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
    const out = await ft.startVoice({ ...baseOptions, clips: clips(30) });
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

  it("drops a wav that is not 16 kHz mono 16-bit PCM or is longer than 30 s, or is not a wav at all", async () => {
    ft.init({ classify });
    const rule = { classesAccepted: ["voice"], classify, providerTerms: {} };
    const write = (i: number, bytes: Buffer) => {
      const c = clip(i);
      fs.writeFileSync(c.audio, bytes);
      return c;
    };
    const out = await ft.vetClips(
      [
        clip(0),
        write(1, wavBytes(1, 44100)),
        write(2, wavBytes(1, 16000, 2)),
        write(3, wavBytes(1, 16000, 1, 8)),
        write(4, wavBytes(31)),
        write(5, Buffer.from("RIFF")),
      ],
      rule,
    );
    expect(out.rows).toHaveLength(1);
    expect(
      Object.fromEntries(
        out.dropped.map((d: { reason: string; count: number }) => [d.reason, d.count]),
      ),
    ).toEqual({
      "wav-format": 3,
      "wav-too-long": 1,
      "wav-unreadable": 1,
    });
  });

  it("refuses early when the held-out clips or words cannot satisfy the Python gate", async () => {
    const governor = grantedLease();
    on({ governor });
    const few = await ft.startVoice({
      ...baseOptions,
      clips: clips(30),
      heldOut: clips(30).slice(0, 3),
    });
    expect(few.ok).toBe(false);
    expect(few.error).toMatch(/held-out/);
    const short = await ft.startVoice({
      ...baseOptions,
      clips: clips(30, { text: "Open it" }),
    });
    expect(short.ok).toBe(false);
    expect(short.error).toMatch(/held-out words/);
    expect(governor.acquire).not.toHaveBeenCalled();
  });

  it("refuses without a base checkpoint and licence", async () => {
    on();
    const out = await ft.startVoice({ clips: clips(30) });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/licence/);
  });

  it("writes vetted clip files, runs the voice env python and records the verdict", async () => {
    const child = fakeChild();
    const spawn = vi.fn(() => child);
    on({ spawn });
    const out = await ft.startVoice({ ...baseOptions, clips: clips(30) });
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
    expect(fs.readFileSync(job.dataset, "utf8").trim().split("\n")).toHaveLength(24);
    expect(fs.readFileSync(job.heldOut, "utf8").trim().split("\n")).toHaveLength(6);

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
    const out = await ft.startVoice({ ...baseOptions, clips: clips(30) });
    fs.writeFileSync(
      path.join(out.run.output, "result.json"),
      JSON.stringify({ status: "rejected" }),
    );
    child.emit("close", 3);
    expect(out.run.state).toBe("failed");
    expect(out.run.outcome).toBe("rejected");
  });
});

describe("tuned ear promotion and import gates (source contract)", () => {
  const read = (name: string) =>
    fs.readFileSync(path.join(__dirname, "..", "..", "kernel", name), "utf8");

  it("records a strict, reversible promotion verdict next to the accepted/rejected status", () => {
    const code = read("finetune_voice.py");
    expect(code).toContain("def promotion(");
    expect(code).toContain('"promotion": promotion(before, after');
    expect(code).toContain("does not beat the base");
  });

  it("keeps the import and clone gates offline: no network module is imported", () => {
    const net = ["req" + "uests", "url" + "lib", "http" + ".client", "soc" + "ket", "ai" + "ohttp"];
    for (const name of ["voice_merge.py", "voice_enroll.py", "finetune_voice.py"]) {
      const imports = read(name)
        .split("\n")
        .filter((line) => /^\s*(import|from)\s/.test(line))
        .join("\n");
      for (const word of net) expect(imports, `${name} imports ${word}`).not.toContain(word);
    }
  });

  it("writes a tuned ear or a clone only under models/voice-tuned", () => {
    expect(read("finetune_voice.py")).toContain('"voice-tuned"');
    expect(read("voice_enroll.py")).toContain('CLONE_FOLDER = "voice-tuned"');
  });
});
