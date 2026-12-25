/**
 * A plan that moves the speech worker to another device during a live Auto session brings it back at once
 * (electron/stt.cjs restartForPlan): the worker is stopped and warmed again on the planned device, so the renderer is
 * never left waiting on a worker that "is not running yet". The same plan read again restarts nothing; no re-warm runs
 * outside the live hold or while the app gate (Stop everything, tray pause) says no; a breaker allows two a minute.
 * Fake child: no Python, no model, no GPU, no microphone.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeWorker, settle } from "./helpers/fake-stt-worker";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const paths = req("../../electron/friday-paths.cjs");

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "friday-stt-replan-"));
  paths.setRoot(root);
});
afterEach(() => {
  stt.useForTests();
  vi.restoreAllMocks();
  paths.setRoot(null);
  fs.rmSync(root, { recursive: true, force: true });
});

const cpuPlan = { sttDevice: "cpu", sttSize: "small", idleUnloadMs: 900_000 };
const cardPlan = { sttDevice: "cuda", sttSize: "large-v3-turbo", idleUnloadMs: 900_000 };
const card = { cardVramGb: 6, computeCap: 7.5 };

/** A worker warmed on the CPU plan, then a card plan arrives. */
async function startOnCpu(hold: boolean) {
  const r = installFakeWorker(stt);
  await stt.setSpeechProfile(cpuPlan, {});
  await stt.status(true, { localOnly: true, warm: true });
  expect(r.spawn).toHaveBeenCalledTimes(1);
  await stt.setVoiceHold(hold);
  return r;
}

describe("a plan change during live Auto restarts and warms the worker", () => {
  it("stops the worker and warms it again on the card", async () => {
    const r = await startOnCpu(true);
    const loadsBefore = r.sent("load").length;
    await stt.setSpeechProfile(cardPlan, card);
    for (let i = 0; i < 4; i += 1) await settle();
    expect(r.spawn).toHaveBeenCalledTimes(2);
    const env = (r.spawn.mock.calls[1]?.[2] as { env?: Record<string, string> })?.env ?? {};
    expect(env["FRIDAY_GPU"]).toBe("1");
    expect(r.sent("load").length).toBeGreaterThan(loadsBefore);
  });

  it("the same plan read again restarts nothing and writes nothing", async () => {
    const r = await startOnCpu(true);
    await stt.setSpeechProfile(cardPlan, card);
    for (let i = 0; i < 4; i += 1) await settle();
    const spawns = r.spawn.mock.calls.length;
    const file = join(root, "runtime", "voice-budget.json");
    const written = fs.statSync(file).mtimeMs;
    for (let i = 0; i < 3; i += 1) await stt.setSpeechProfile(cardPlan, card);
    for (let i = 0; i < 4; i += 1) await settle();
    expect(r.spawn.mock.calls.length).toBe(spawns);
    expect(fs.statSync(file).mtimeMs).toBe(written);
  });
});

describe("no re-warm outside the live hold or against the app gate", () => {
  it("outside Auto the worker stops and waits for the next turn", async () => {
    const r = await startOnCpu(false);
    await stt.setSpeechProfile(cardPlan, card);
    for (let i = 0; i < 4; i += 1) await settle();
    expect(r.spawn).toHaveBeenCalledTimes(1);
  });

  it("while the gate says no (Stop everything, tray pause) the worker stays stopped", async () => {
    const r = await startOnCpu(true);
    stt.setRewarmGate(() => false);
    await stt.setSpeechProfile(cardPlan, card);
    for (let i = 0; i < 4; i += 1) await settle();
    expect(r.spawn).toHaveBeenCalledTimes(1);
  });

  it("a plan that flips back and forth re-warms at most twice a minute", async () => {
    const r = await startOnCpu(true);
    for (let i = 0; i < 3; i += 1) {
      await stt.setSpeechProfile(cardPlan, card);
      for (let j = 0; j < 4; j += 1) await settle();
      await stt.setSpeechProfile(cpuPlan, {});
      for (let j = 0; j < 4; j += 1) await settle();
    }
    // The first spawn, then at most two re-warms in the minute.
    expect(r.spawn.mock.calls.length).toBeLessThanOrEqual(3);
    expect(r.spawn.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
