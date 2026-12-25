/**
 * The CPU fallback of a card plan uses a CPU size (electron/stt.cjs planSizeNow): while the card is blocked the worker
 * is sent small (stepped down to the nearest installed CPU size), never the card's large-v3-turbo, which costs seconds
 * per clip on the processor. A stand-in size is named on the status, an explicit card size asked for a turn is capped,
 * and Fix voice queues the processor's own ear when it is missing. Fake child, fake disk records: no Python, no model.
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

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "friday-stt-cpu-plan-"));
  paths.setRoot(root);
});
afterEach(() => {
  stt.useForTests();
  vi.restoreAllMocks();
  paths.setRoot(null);
  fs.rmSync(root, { recursive: true, force: true });
});

const planFile = () => join(root, "runtime", "voice-budget.json");
const machineKey = () => {
  const os = req("node:os");
  const identity = req("../../electron/pc-identity.cjs");
  return identity.identityOf(
    identity.fromOs({ cpus: os.cpus(), totalmem: os.totalmem(), arch: process.arch }),
  ).hash as string;
};
const placeWeights = (size: string) => {
  const dir = join(root, "cache", "stt", size);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, "config.json"), "{}");
  fs.writeFileSync(join(dir, "model.bin"), "x");
};
/** A card plan of this PC, with or without a standing CUDA block written by this app version. */
const writePlan = (blocked: boolean) => {
  fs.mkdirSync(join(root, "runtime"), { recursive: true });
  fs.writeFileSync(
    planFile(),
    JSON.stringify({
      key: machineKey(),
      sttDevice: "cuda",
      sttSize: "large-v3-turbo",
      ...(blocked
        ? {
            cudaBlock: {
              at: new Date().toISOString(),
              cause: "Could not locate cudnn_ops64_9.dll",
              kind: "cuda-libs",
              appVersion: "9",
            },
          }
        : {}),
    }),
  );
};

describe("a card plan on the processor listens with a CPU size", () => {
  it("uses small when it is installed, and names no stand-in", () => {
    stt.useForTests({ appVersion: "9" });
    placeWeights("large-v3-turbo");
    placeWeights("small");
    writePlan(true);
    expect(stt.planSizeNow()).toBe("small");
    expect(stt.sizeSubstitute()).toBeNull();
  });

  it("steps down to base when small is missing", () => {
    stt.useForTests({ appVersion: "9" });
    placeWeights("large-v3-turbo");
    placeWeights("base");
    writePlan(true);
    expect(stt.planSizeNow()).toBe("base");
  });

  it("with only the card size on disk, the stand-in is named and called slow", () => {
    stt.useForTests({ appVersion: "9" });
    placeWeights("large-v3-turbo");
    writePlan(true);
    expect(stt.planSizeNow()).toBe("small");
    expect(stt.sizeSubstitute()).toEqual({
      wanted: "small",
      used: "large-v3-turbo",
      why: "small not installed, so large-v3-turbo runs on the CPU (slow)",
    });
  });

  it("a card that is not blocked keeps the card size", () => {
    stt.useForTests({ appVersion: "9" });
    placeWeights("large-v3-turbo");
    placeWeights("small");
    writePlan(false);
    expect(stt.planSizeNow()).toBe("large-v3-turbo");
  });

  it("the worker is started on the CPU with the CPU size, and an explicit card size is capped", async () => {
    placeWeights("large-v3-turbo");
    placeWeights("small");
    writePlan(true);
    const r = installFakeWorker(stt);
    stt.useForTests({
      spawn: r.spawn,
      killTree: r.killTree,
      appVersion: "9",
      python: async () => ["python-test", ["-3"]],
      run: async () => ({
        ok: true,
        stdout: JSON.stringify({ ok: true, dependency: "ready", available: true }),
        stderr: "",
      }),
      weights: async (wanted: string) => ({ ok: true, dir: `/weights/${wanted}`, size: wanted }),
    });
    const heard = await stt.transcribe({
      audioBytes: new Uint8Array(64),
      localOnly: true,
      model: "large-v3-turbo",
    });
    expect(heard).toMatchObject({ ok: true });
    const env = (r.spawn.mock.calls[0]?.[2] as { env?: Record<string, string> })?.env ?? {};
    expect(env["FRIDAY_STT_CUDA"]).toBe("0");
    expect(env["FRIDAY_STT_PLAN_SIZE"]).toBe("small");
    expect(r.sent("load").map((m) => m["model"])).not.toContain("large-v3-turbo");
    expect(r.sent("load").at(-1)?.["model"]).toBe("small");
  });
});

describe("Fix voice fetches the processor's own ear", () => {
  it("queues small and base while the card is blocked and they are missing, nothing on the card", () => {
    stt.useForTests({ appVersion: "9", weights: async () => ({ ok: true }) });
    placeWeights("large-v3-turbo");
    writePlan(true);
    const blocked = stt.ensureCpuEar();
    expect(blocked.queued).toEqual(expect.arrayContaining(["small", "base"]));
    stt.useForTests({ appVersion: "9", weights: async () => ({ ok: true }) });
    writePlan(false);
    expect(stt.ensureCpuEar().queued).toEqual([]);
  });
});
