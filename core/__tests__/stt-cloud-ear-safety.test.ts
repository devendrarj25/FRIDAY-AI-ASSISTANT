/**
 * The cloud ear can never leave FRIDAY deaf or waiting: a refused, cooling, offline, slow or failed cloud lane is
 * skipped or cut off and this PC's ear answers (no loop, one upload per utterance at most), the lane stays closed
 * for 60 s doubling to 10 min, a model id the provider retired is replaced once from its own list, and Local mode
 * never touches the network. Fake speech child, fake clock, fake provider: no Python, no network, no Windows
 * (a real cloud account and the packaged app are unverified).
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeWorker } from "./helpers/fake-stt-worker";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const paths = req("../../electron/friday-paths.cjs");
const ear = req("../../electron/stt-cloud-ear.cjs");

describe("failure classes, the cooldown and the clip length (pure)", () => {
  it("a refused key, a rate limit, a missing model, a timeout and a server fault close a lane; a bad clip does not", () => {
    expect(ear.classifyFailure({ status: 401 })).toMatchObject({
      hard: true,
      why: /key was refused/,
    });
    expect(ear.classifyFailure({ error: "HTTP 403 — nope" }).hard).toBe(true);
    expect(ear.classifyFailure({ status: 429 })).toMatchObject({
      hard: true,
      why: /rate or quota/,
    });
    expect(ear.classifyFailure({ status: 404 })).toMatchObject({ hard: true, modelMissing: true });
    expect(
      ear.classifyFailure({ status: 400, error: "HTTP 400 — the model does not exist" }),
    ).toMatchObject({ hard: true, modelMissing: true });
    expect(ear.classifyFailure({ error: "the provider did not answer in time" }).hard).toBe(true);
    expect(ear.classifyFailure({ status: 503 }).hard).toBe(true);
    expect(ear.classifyFailure({ error: "fetch failed" }).hard).toBe(true);
    for (const status of [400, 413, 415, 422])
      expect(ear.classifyFailure({ status, error: `HTTP ${status} — bad audio` }).hard).toBe(false);
  });

  it("a failure closes the lane for 60 s, each repeat doubles it up to 10 min, a success opens it", () => {
    let now = 1_000_000;
    const health = ear.createLaneHealth({ now: () => now });
    expect(health.cooling("openai")).toBe(0);
    health.failure("openai", "the key was refused");
    expect(health.cooling("openai")).toBe(60);
    now += 61_000;
    expect(health.cooling("openai")).toBe(0);
    expect(health.view().openai).toMatchObject({ state: "retrying", fails: 1 });
    health.failure("openai", "x");
    expect(health.cooling("openai")).toBe(120);
    for (let i = 0; i < 6; i += 1) health.failure("openai", "x");
    expect(health.cooling("openai")).toBe(600);
    expect(health.view().openai).toMatchObject({ state: "cooling", retryInS: 600 });
    health.success("openai");
    expect(health.cooling("openai")).toBe(0);
    expect(health.view()).toEqual({});
  });

  it("the quota minutes come from a WAV header, and a compressed clip is estimated high, never low", () => {
    const wav = Buffer.alloc(44 + 32000 * 6);
    wav.writeUInt32LE(32000, 28);
    expect(ear.clipMinutes(wav, "wav")).toBeCloseTo(0.1, 5);
    expect(ear.clipMinutes(Buffer.alloc(40000), "webm")).toBeCloseTo(10 / 60, 5);
    expect(ear.clipMinutes(Buffer.alloc(0), "wav")).toBe(0);
  });

  it("a deadline gives the fallback when the call never settles", async () => {
    const out = await ear.withDeadline(new Promise(() => {}), 5, () => "late");
    expect(out).toBe("late");
    expect(await ear.withDeadline(Promise.resolve("fast"), 50, () => "late")).toBe("fast");
  });
});

describe("the transcription model is read from the provider's list, not hard-coded", () => {
  const rows = [
    { id: "gpt-4o-transcribe", created: 100 },
    { id: "gpt-4o-mini-transcribe", created: 300 },
    { id: "gpt-live-transcribe", created: 500 },
    { id: "gpt-4o-mini-tts", created: 600 },
    { id: "gpt-transcribe", created: 400 },
    { id: "whisper-1", created: 50 },
  ];

  it("picks the newest plain transcription id, skips live, speech output and ids that already failed", () => {
    expect(ear.pickTranscribeModel("openai", rows)).toBe("gpt-transcribe");
    expect(ear.pickTranscribeModel("openai", rows, ["gpt-transcribe"])).toBe("gpt-4o-transcribe");
    expect(ear.pickTranscribeModel("openai", [{ id: "gpt-4o-mini-transcribe", created: 1 }])).toBe(
      "gpt-4o-mini-transcribe",
    );
    expect(ear.pickTranscribeModel("openai", [{ id: "gpt-5", created: 9 }])).toBeNull();
    expect(ear.pickTranscribeModel("openai", null)).toBeNull();
    expect(
      ear.pickTranscribeModel("groq", [
        { id: "whisper-large-v3", created: 1 },
        { id: "distil-whisper-large-v3-en", created: 9 },
        { id: "whisper-large-v3-turbo", created: 2 },
        { id: "llama-3.3-70b", created: 20 },
      ]),
    ).toBe("whisper-large-v3-turbo");
  });

  it("a resolver keeps the default until the list is read, shares one read, and forgets a bad id", async () => {
    const list = vi.fn(async () => rows);
    const resolver = ear.createModelResolver({ list });
    const lane = { id: "openai" };
    expect(resolver.modelFor("openai", "gpt-4o-transcribe")).toBe("gpt-4o-transcribe");
    expect(resolver.stale("openai")).toBe(true);
    const [a, b] = await Promise.all([resolver.refresh(lane), resolver.refresh(lane)]);
    expect([a, b]).toEqual(["gpt-transcribe", "gpt-transcribe"]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(resolver.modelFor("openai", "gpt-4o-transcribe")).toBe("gpt-transcribe");
    expect(resolver.stale("openai")).toBe(false);
    resolver.forget("openai");
    expect(resolver.modelFor("openai", "gpt-4o-transcribe")).toBe("gpt-4o-transcribe");
    const none = ear.createModelResolver({
      list: async () => {
        throw new Error("offline");
      },
    });
    expect(await none.refresh(lane)).toBeNull();
  });
});

describe("the live engine with a fake speech child and a fake cloud lane", () => {
  let root = "";
  let clock = 5_000_000;
  const CLOUD = {
    id: "openai",
    model: "gpt-4o-transcribe",
    defaultModel: "gpt-4o-transcribe",
    base: "https://example.test",
    list: "https://example.test/models",
    key: "k",
  };

  type Hooks = Record<string, unknown>;
  function pc(
    cloud: (engine: { model: string }) => Promise<unknown>,
    extra: Hooks = {},
    mode = "cloud",
  ) {
    const upload = vi.fn(cloud);
    const record = vi.fn();
    const gate = vi.fn(() => ({ ok: true }));
    const mine: Hooks = {
      cloudEngine: () => CLOUD,
      cloudTranscribe: upload,
      now: () => clock,
      earDeadlineMs: 40,
      // A working lane reads the provider's list behind the answer: without this it would ask the real network, and its
      // late tries would be counted in the next test.
      cloudModels: async () => null,
      ...extra,
    };
    // The fake worker installs its own hooks; the cloud hooks ride along with them.
    const bridge = { useForTests: (hooks: Hooks = {}) => stt.useForTests({ ...hooks, ...mine }) };
    const worker = installFakeWorker(bridge);
    stt.setRoute(() => mode);
    stt.setCloudGate(gate);
    stt.setCloudSupport({ offline: () => offline, record });
    return { upload, record, gate, worker };
  }
  let offline = false;
  const hear = () => stt.transcribe({ audioBytes: new Uint8Array(64), localOnly: false });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "friday-cloud-ear-"));
    paths.setRoot(root);
    clock = 5_000_000;
    offline = false;
  });
  afterEach(() => {
    stt.useForTests();
    vi.restoreAllMocks();
    paths.setRoot(null);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("a working cloud ear answers once, is counted with the clip's minutes and the lane stays open", async () => {
    const { upload, record } = pc(async () => ({
      ok: true,
      text: "from the cloud",
      engine: "cloud:openai",
    }));
    const out = await hear();
    expect(out).toMatchObject({ ok: true, text: "from the cloud", engine: "cloud:openai" });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith("openai", expect.any(Number));
    expect(stt.cloudEarLanes()).toEqual({});
  });

  it("a refused key is heard locally at once, the lane closes, and the next utterance skips the upload", async () => {
    const { upload } = pc(async () => ({
      ok: false,
      reason: "engine-failed",
      status: 401,
      error: "HTTP 401 — no",
    }));
    const first = await hear();
    expect(first).toMatchObject({ ok: true, text: "hello", cloudTried: { lane: "openai" } });
    expect(first.cloudTried.why).toMatch(/key was refused/);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(stt.cloudEarLanes().openai).toMatchObject({ state: "cooling", retryInS: 60 });
    const second = await hear();
    expect(second).toMatchObject({ ok: true, text: "hello" });
    // The status itself no longer offers the closed lane, so there is no upload to note.
    expect((await stt.status(true, { localOnly: false })).engine).toBe("faster-whisper");
    expect(upload).toHaveBeenCalledTimes(1);
    // After the cooldown the lane is tried once more; a success opens it for good.
    clock += 61_000;
    upload.mockImplementation(async () => ({
      ok: true,
      text: "back again",
      engine: "cloud:openai",
    }));
    expect(await hear()).toMatchObject({ ok: true, text: "back again" });
    expect(stt.cloudEarLanes()).toEqual({});
  });

  it("a rate limit and a server fault behave the same: local answers, one upload, no retry loop", async () => {
    for (const status of [429, 503]) {
      const { upload } = pc(async () => ({ ok: false, status, error: `HTTP ${status} — x` }));
      expect(await hear()).toMatchObject({ ok: true, text: "hello" });
      expect(upload).toHaveBeenCalledTimes(1);
      stt.useForTests();
    }
  });

  it("a cloud ear that never answers is cut off at the deadline and this PC's ear answers", async () => {
    const { upload } = pc(() => new Promise(() => {}));
    const out = await hear();
    expect(out).toMatchObject({ ok: true, text: "hello" });
    expect(out.cloudTried.why).toMatch(/did not answer in time/);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(stt.cloudEarLanes().openai.state).toBe("cooling");
  });

  it("with no route to the internet the cloud ear is skipped without an upload or a count", async () => {
    const { upload, record } = pc(async () => ({ ok: true, text: "never" }));
    offline = true;
    const out = await hear();
    expect(out).toMatchObject({ ok: true, text: "hello" });
    expect(upload).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(stt.cloudEarLanes()).toEqual({});
  });

  it("a gate that closes between the status check and the upload sends nothing, and the local ear answers", async () => {
    const { upload, gate } = pc(async () => ({ ok: true, text: "never" }));
    expect((await stt.status(true, { localOnly: false })).engine).toBe("cloud:openai");
    gate.mockImplementation(() => ({ ok: false, reason: "daily quota used up or not set" }));
    const out = await hear();
    expect(out).toMatchObject({ ok: true, text: "hello" });
    expect(out.cloudTried.why).toMatch(/daily quota/);
    expect(upload).not.toHaveBeenCalled();
  });

  it("an empty cloud answer is read again by this PC's ear", async () => {
    pc(async () => ({ ok: true, text: "  " }));
    expect(await hear()).toMatchObject({ ok: true, text: "hello" });
  });

  it("a retired model is replaced once from the provider's own list, and remembered", async () => {
    const models = vi.fn(async () => [
      { id: "gpt-4o-transcribe", created: 1 },
      { id: "gpt-transcribe", created: 2 },
    ]);
    const { upload } = pc(
      async (engine) =>
        engine.model === "gpt-4o-transcribe"
          ? { ok: false, status: 404, error: "HTTP 404 — model not found" }
          : { ok: true, text: "new model", engine: "cloud:openai" },
      { cloudModels: models },
    );
    const out = await hear();
    expect(out).toMatchObject({ ok: true, text: "new model" });
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls.map((call) => (call[0] as { model: string }).model)).toEqual([
      "gpt-4o-transcribe",
      "gpt-transcribe",
    ]);
    // The lane was never closed: the second call is one more upload, on the new id first.
    expect(stt.cloudEarLanes()).toEqual({});
  });

  it("when the list cannot be read, a failed model is not retried and the lane closes", async () => {
    const { upload } = pc(async () => ({ ok: false, status: 404, error: "HTTP 404 — gone" }), {
      cloudModels: async () => null,
    });
    expect(await hear()).toMatchObject({ ok: true, text: "hello" });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(stt.cloudEarLanes().openai.state).toBe("cooling");
  });

  it("Local mode never touches the network, whatever the caller or the gate says", async () => {
    const { upload, record, gate } = pc(
      async () => ({ ok: true, text: "never" }),
      // The real reader of the list: whatever Local mode would ask is seen below.
      { cloudModels: undefined },
      "local",
    );
    const net = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network"));
    const out = await hear();
    expect(out).toMatchObject({ ok: true, text: "hello" });
    expect((await stt.status(true, { localOnly: false })).engine).toBe("faster-whisper");
    expect(upload).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(gate).not.toHaveBeenCalled();
    expect(net).not.toHaveBeenCalled();
  });
});
