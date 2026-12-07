/**
 * The speech worker and the wake worker in the residency plan: the speech lease carries a ModelSpec that is pinned
 * only while a voice session is live, the lease goes back when the worker's own idle timer unloaded its models and is
 * booked again before the next turn, and the wake worker closes once nothing asks it anything. Fake worker, fake
 * governor clock: no Python, no model, no microphone, no Windows.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeWorker, settle, STATUS_OK } from "./helpers/fake-stt-worker";

const require_ = createRequire(import.meta.url);
const stt = require_("../../electron/stt.cjs");
const wake = require_("../../electron/wake-engine.cjs");
const paths = require_("../../electron/friday-paths.cjs");
const leaseApi = require_("../../electron/load-lease.cjs");
const gov = require_("../../electron/resource-governor.cjs");
const residencyApi = require_("../../electron/model-residency.cjs");
const GB = 1024;

let root = "";
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "friday-stt-residency-"));
  paths.setRoot(root);
  for (const size of ["tiny", "base", "small"]) {
    const dir = path.join(root, "cache", "stt", size);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "config.json"), "{}");
    writeFileSync(path.join(dir, "model.bin"), "x");
  }
});
afterAll(() => {
  stt.setLoadLeases(null);
  stt.setResidency(null);
  paths.setRoot(null);
  rmSync(root, { recursive: true, force: true });
});

function governorRig() {
  const residency = residencyApi.createResidency({
    readTiers: () => ({}),
    readTtl: () => ({
      ttlSeconds: { default: 60, "voice-stt": 600 },
      roleClasses: { "voice-engine": { speech: "voice-stt" } },
      kinds: {},
    }),
    getFacts: () => ({ ramGb: 16, vramGb: 0 }),
  });
  const governor = gov.createResourceGovernor({
    readMemory: () => ({ freeMb: 12 * GB, totalMb: 16 * GB }),
    readVram: () => null,
    log: () => undefined,
    ...residency.governorOptions(),
  });
  stt.setLoadLeases(leaseApi.createLoadLeases({ governor }));
  stt.setResidency(residency);
  return { governor, residency };
}

describe("the speech lease carries a spec", () => {
  it("books the granted size as a speech resident, pinned only while a voice session is live", async () => {
    const { governor, residency } = governorRig();
    const held = await stt.leaseSpeechLoad("small");
    held.done();
    const row = () =>
      governor.status().resident.find((r: { id: string }) => r.id === "speech-worker");
    expect(row()).toMatchObject({ role: "speech", inUse: true, pinned: false });
    expect(row().bytes).toBe(Math.round(0.8 * GB) * 1024 * 1024);
    residency.setVoiceSession(true);
    expect(row().pinned).toBe(true);
    held.release();
    expect(row()).toBeUndefined();
    stt.setResidency(null);
    stt.setLoadLeases(null);
  });

  it("a smaller size granted by the free-memory placement is what the spec books", async () => {
    const residency = residencyApi.createResidency({
      readTiers: () => ({}),
      readTtl: () => ({}),
      getFacts: () => null,
    });
    const governor = gov.createResourceGovernor({
      readMemory: () => ({ freeMb: 2 * GB, totalMb: 4 * GB }),
      readVram: () => null,
      log: () => undefined,
    });
    stt.setLoadLeases(leaseApi.createLoadLeases({ governor }));
    stt.setResidency(residency);
    const held = await stt.leaseSpeechLoad("small");
    expect(held.size).toBe("base");
    const row = governor.status().resident.find((r: { id: string }) => r.id === "speech-worker");
    expect(row.bytes).toBeLessThan(Math.round(0.8 * GB) * 1024 * 1024);
    held.fail();
    stt.setResidency(null);
    stt.setLoadLeases(null);
  });
});

describe("the worker's own idle unload gives the lease back", () => {
  it("releases it when the worker reports no loaded model, and books it again on the next turn", async () => {
    const { governor } = governorRig();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const rig = installFakeWorker(stt);
      let loaded: Array<{ name: string }> = [{ name: "small" }];
      rig.control.respond = (msg) => {
        if (msg.op === "status") return { id: msg.id, ...STATUS_OK, loadedModels: loaded };
        if (msg.op === "load") return { id: msg.id, ok: true, loadCount: 1 };
        if (msg.op === "transcribe") return { id: msg.id, ok: true, text: "hi", language: "en" };
        return { id: msg.id, ok: true };
      };
      const leases = () =>
        governor.status().leases.filter((l: { kind: string }) => l.kind === "speech");
      await stt.transcribe({ audioBytes: new Uint8Array(64), localOnly: true });
      await settle();
      expect(leases()).toHaveLength(1);
      // the worker still holds its model: the status check keeps the lease
      await stt.status(true, { localOnly: true });
      await settle();
      expect(leases()).toHaveLength(1);
      // the worker's idle timer unloaded the model: the memory goes back to the governor
      loaded = [];
      await stt.status(true, { localOnly: true });
      await settle();
      expect(leases()).toHaveLength(0);
      // the next turn books it again before the worker reloads
      loaded = [{ name: "small" }];
      await stt.transcribe({ audioBytes: new Uint8Array(64), localOnly: true });
      await settle();
      expect(leases()).toHaveLength(1);
    } finally {
      stt.useForTests();
      vi.useRealTimers();
      stt.setResidency(null);
      stt.setLoadLeases(null);
    }
  });
});

describe("the wake worker", () => {
  it("is closed by the idle sweep only when nothing is in flight and nothing asked it for the idle time", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const stdin = { destroyed: false, write: vi.fn() };
      const session = {
        alive: true,
        pending: new Map(),
        lastUsedAt: Date.now(),
        child: { stdin, kill: vi.fn(), pid: 0 },
      };
      expect(wake.releaseIdle(60_000, session)).toBe(false);
      vi.setSystemTime(Date.now() + 120_000);
      session.pending.set(1, {});
      expect(wake.releaseIdle(60_000, session)).toBe(false);
      session.pending.clear();
      expect(wake.releaseIdle(60_000, { ...session, alive: false })).toBe(false);
      // with no live module worker to stop, shutdown is a no-op but the verdict is "closed"
      expect(wake.releaseIdle(60_000, session)).toBe(true);
    } finally {
      vi.useRealTimers();
      wake.shutdown();
    }
  });
});
