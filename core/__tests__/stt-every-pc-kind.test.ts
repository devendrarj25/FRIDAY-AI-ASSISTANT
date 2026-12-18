/**
 * Auto has to work, or say plainly why not, on every kind of PC: no GPU, a small card, the CUDA runtime libraries
 * missing, no speech package (Python 3.14 has none yet), no Python at all, a worker that crashes on load. Table driven
 * with the fake speech child and fake hardware plans: no Python, no GPU, no microphone, no Windows (all unverified on
 * a real PC). Every case ends ready or with a measured, non-empty reason, never "not verified yet" with nothing after.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeWorker, settle, type Msg } from "./helpers/fake-stt-worker";
import { sttNotReadyReason } from "../../src/lib/friday/voice-stt";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const paths = req("../../electron/friday-paths.cjs");

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "friday-stt-kinds-"));
  paths.setRoot(root);
});
afterEach(() => {
  stt.useForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  paths.setRoot(null);
  fs.rmSync(root, { recursive: true, force: true });
});

const envOf = (r: ReturnType<typeof installFakeWorker>) =>
  ((r.spawn.mock.calls[0]?.[2] as { env?: Record<string, string> })?.env ?? {}) as Record<
    string,
    string
  >;

describe("the plan of each PC reaches the worker as its device and memory", () => {
  const kinds: Array<{
    name: string;
    profile: Record<string, unknown>;
    card: Record<string, unknown>;
    expectEnv: Record<string, string | undefined>;
  }> = [
    {
      name: "no GPU: speech stays on the CPU",
      profile: { sttDevice: "cpu", sttSize: "base", idleUnloadMs: 180_000 },
      card: {},
      expectEnv: { FRIDAY_STT_CUDA: "0", FRIDAY_GPU: undefined },
    },
    {
      name: "a 4 GB card: CUDA with its real video memory",
      profile: { sttDevice: "cuda", sttSize: "small", idleUnloadMs: 600_000 },
      card: { cardVramGb: 4, computeCap: 7.5 },
      expectEnv: { FRIDAY_GPU: "1", FRIDAY_STT_VRAM_GB: "4", FRIDAY_STT_GPU_CC: "7.5" },
    },
    {
      name: "an older card (6.1): the compute capability is handed over",
      profile: { sttDevice: "cuda", idleUnloadMs: 600_000 },
      card: { cardVramGb: 8, computeCap: 6.1 },
      expectEnv: { FRIDAY_GPU: "1", FRIDAY_STT_VRAM_GB: "8", FRIDAY_STT_GPU_CC: "6.1" },
    },
    {
      name: "no plan at all: the worker picks its own device",
      profile: {},
      card: {},
      expectEnv: { FRIDAY_GPU: undefined, FRIDAY_STT_CUDA: undefined },
    },
  ];

  for (const kind of kinds) {
    it(`${kind.name}, and the ear loads`, async () => {
      const r = installFakeWorker(stt);
      await stt.setSpeechProfile(kind.profile, kind.card);
      const state = await stt.status(true, { localOnly: true, warm: true });
      expect(state.ready).toBe(true);
      for (const [key, value] of Object.entries(kind.expectEnv)) {
        expect(envOf(r)[key]).toBe(value);
      }
      expect(r.sent("load")).toHaveLength(1);
    });
  }
});

describe("a PC that cannot load the ear says why in plain words", () => {
  const failing: Array<{
    name: string;
    respond: (msg: Msg) => Record<string, unknown> | undefined;
    reason: RegExp;
  }> = [
    {
      name: "the CUDA runtime libraries are missing (cublas64_12 / cudnn64_9)",
      respond: (msg) =>
        msg.op === "load"
          ? {
              id: msg.id,
              ok: false,
              error: "Library cublas64_12.dll is not found or cannot be loaded",
            }
          : undefined,
      reason: /./,
    },
    {
      name: "the speech package is not installed (Python 3.14 has no wheel yet)",
      respond: (msg) =>
        msg.op === "status"
          ? {
              id: msg.id,
              ok: true,
              dependency: "missing",
              available: false,
              error: "faster-whisper is not installed for this Python.",
              inference: "unverified",
              loadedModels: [],
            }
          : undefined,
      reason: /faster-whisper|not installed/i,
    },
    {
      name: "the model does not load (no memory)",
      respond: (msg) =>
        msg.op === "load" ? { id: msg.id, ok: false, error: "out of memory" } : undefined,
      reason: /./,
    },
  ];

  for (const kind of failing) {
    it(`${kind.name}: not ready, with a measured reason and no loop`, async () => {
      const r = installFakeWorker(stt);
      const base = r.control.respond;
      r.control.respond = (msg, child) => kind.respond(msg) ?? base(msg, child);
      const state = await stt.status(true, { localOnly: true, warm: true });
      expect(state.ready).toBe(false);
      expect(String(state.reason).trim().length).toBeGreaterThan(5);
      expect(String(state.reason)).toMatch(kind.reason);
      // The renderer's own wording for the same status is never the generic line.
      expect(sttNotReadyReason(state)).toBe(String(state.reason).trim());
      // One start, one load try: the status never loops on its own.
      await settle();
      expect(r.spawn.mock.calls.length).toBeLessThanOrEqual(1);
      expect(r.sent("load").length).toBeLessThanOrEqual(1);
    });
  }

  it("no Python at all: the reason names Python and nothing else spawns", async () => {
    const r = installFakeWorker(stt);
    stt.useForTests({ python: async () => null, spawn: r.spawn, killTree: r.killTree });
    const state = await stt.status(true, { localOnly: true, warm: true });
    expect(state.ready).toBe(false);
    expect(String(state.reason)).toMatch(/python/i);
    expect(r.spawn).not.toHaveBeenCalled();
  });

  it("a worker that dies on load: the status says the worker stopped, and the next try starts again", async () => {
    const r = installFakeWorker(stt);
    const base = r.control.respond;
    let died = false;
    r.control.respond = (msg, child) => {
      if (msg.op === "load" && !died) {
        died = true;
        child.die(1);
        return undefined;
      }
      return base(msg, child);
    };
    const first = await stt.status(true, { localOnly: true, warm: true });
    expect(first.ready).toBe(false);
    expect(String(first.reason).trim().length).toBeGreaterThan(5);
    const second = await stt.status(true, { localOnly: true, warm: true });
    expect(second.ready).toBe(true);
    expect(r.spawn).toHaveBeenCalledTimes(2);
  });
});
