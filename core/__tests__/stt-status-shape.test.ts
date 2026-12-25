/**
 * The status of the speech ear says what is true while it is unknown or loading (electron/stt.cjs snapshotStatus): the
 * dependency starts "unknown" (never "missing"), a probe that timed out stays unknown and is asked again, the FRIDAY
 * Ear stays the engine while its weights are on disk (Windows speech is named as the `fallback`, never as the engine),
 * and the named facts the status line shows ride every status: model, device, compute type, stage, its seconds, the
 * CUDA block, a stand-in size and the plan. Fake child, fake probe: no Python, no model, no GPU, no Windows.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { healthyReplies, installFakeWorker } from "./helpers/fake-stt-worker";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const paths = req("../../electron/friday-paths.cjs");

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "friday-stt-status-shape-"));
  paths.setRoot(root);
});
afterEach(() => {
  stt.useForTests();
  vi.restoreAllMocks();
  paths.setRoot(null);
  fs.rmSync(root, { recursive: true, force: true });
});

const placeWeights = (size: string) => {
  const dir = join(root, "cache", "stt", size);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, "config.json"), "{}");
  fs.writeFileSync(join(dir, "model.bin"), "x");
};
const TIMED_OUT = { ok: false, stdout: "", stderr: "", timedOut: true };
const readyProbe = (extra: Record<string, unknown> = {}) => ({
  ok: true,
  stdout: JSON.stringify({ ok: true, dependency: "ready", available: true, ...extra }),
  stderr: "",
});

describe("unknown is never missing", () => {
  it("a probe that timed out reads unknown, says so, and is asked again in the background", async () => {
    const run = vi.fn(async () => TIMED_OUT);
    stt.useForTests({ python: async () => ["python-test", []], run, privacyMode: false });
    const view = await stt.status(true, { localOnly: true });
    expect(view.dependency).toBe("unknown");
    expect(view.engine).toBe("faster-whisper");
    expect(view.reason).toBe("The speech check timed out; trying again.");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("while the ear is installed but unknown, Windows speech is the fallback and not the engine", async () => {
    placeWeights("small");
    const answers = [readyProbe({ windowsSpeech: true }), TIMED_OUT, TIMED_OUT];
    stt.useForTests({
      python: async () => ["python-test", []],
      run: async () => answers.shift() ?? TIMED_OUT,
      privacyMode: false,
    });
    await stt.status(true, { localOnly: true });
    const view = await stt.status(true, { localOnly: true });
    expect(view.dependency).toBe("unknown");
    expect(view.engine).toBe("faster-whisper");
    expect(view.fallback).toBe("windows-speech");
  });

  it("a speech engine that is really missing hands the engine name to the Windows rung", async () => {
    stt.useForTests({
      python: async () => ["python-test", []],
      run: async () => ({
        ok: true,
        stdout: JSON.stringify({
          ok: true,
          dependency: "missing",
          available: false,
          error: "No module named 'faster_whisper'",
          windowsSpeech: true,
        }),
        stderr: "",
      }),
      privacyMode: false,
    });
    const view = await stt.status(true, { localOnly: true });
    expect(view.engine).toBe("windows-speech");
    expect(view.fallback).toBeUndefined();
  });
});

describe("the named facts of the ear", () => {
  it("a ready ear names its model, the device and precision the load reported, and the stage", async () => {
    const r = installFakeWorker(stt);
    await stt.setSpeechProfile(
      { sttDevice: "cuda", sttSize: "large-v3-turbo", idleUnloadMs: 900_000 },
      { cardVramGb: 6, computeCap: 7.5 },
    );
    r.control.respond = (msg) =>
      msg.op === "load"
        ? {
            id: msg.id,
            ok: true,
            loadCount: 1,
            loadStages: { device: "cuda", computeType: "int8_float16", openMs: 4100, warmMs: 900 },
          }
        : healthyReplies(msg);
    const view = await stt.status(true, { localOnly: true, warm: true });
    expect(view).toMatchObject({
      engine: "faster-whisper",
      device: "cuda",
      computeType: "int8_float16",
      stage: "ready",
      stageSeconds: 0,
      cudaBlock: null,
      substitute: null,
      planned: { device: "cuda", size: "large-v3-turbo" },
    });
    expect(typeof view.model).toBe("string");
    expect(view.loadStages).toMatchObject({ openMs: 4100, warmMs: 900 });
  });

  it("before any load the device is the planned one, and with no plan it is unknown", async () => {
    stt.useForTests({
      python: async () => ["python-test", []],
      run: async () => readyProbe(),
      privacyMode: false,
    });
    const none = await stt.status(true, { localOnly: true });
    expect(none.device).toBe("unknown");
    expect(none.stage).toBe("resting");
    expect(none.planned).toBeNull();
    await stt.setSpeechProfile({ sttDevice: "cpu", sttSize: "small", idleUnloadMs: 900_000 }, {});
    const planned = await stt.status(true, { localOnly: true });
    expect(planned.device).toBe("cpu");
    expect(planned.planned).toEqual({ device: "cpu", size: "small" });
  });

  it("loadingNow is false at rest", () => {
    stt.useForTests({});
    expect(stt.loadingNow()).toBe(false);
  });
});
