/**
 * The GPU block of the speech ear (electron/stt.cjs): only a real failure of the card moves speech to the CPU. A kill of
 * FRIDAY's own (a missed deadline, a stall, a stop) never blocks the card; a CUDA library that did not load during the
 * load blocks it for the week; a native fault blocks it for this run only while the CUDA libraries still check ready;
 * an unexplained crash blocks it for a day only the second time in a row; an old block written with the default cause,
 * with no kind, or by another app version is dropped at start; a passed GPU proof newer than the block clears it.
 * Fake child, fake disk records: no Python, no model, no GPU, no Windows, no date of its own.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { healthyReplies, installFakeWorker, settle } from "./helpers/fake-stt-worker";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const paths = req("../../electron/friday-paths.cjs");

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "friday-stt-cuda-block-"));
  paths.setRoot(root);
});
afterEach(() => {
  stt.useForTests();
  vi.useRealTimers();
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
const record = () => JSON.parse(fs.readFileSync(planFile(), "utf8"));
const cardPlan = () =>
  stt.setSpeechProfile(
    { sttDevice: "cuda", sttSize: "large-v3-turbo", idleUnloadMs: 900_000 },
    { cardVramGb: 6, computeCap: 7.5 },
  );
/** Hooks on top of the fake worker (useForTests replaces every hook, so the fake's own are given again). */
const withHooks = (r: ReturnType<typeof installFakeWorker>, extra: Record<string, unknown>) =>
  stt.useForTests({
    spawn: r.spawn,
    killTree: r.killTree,
    python: async () => ["python-test", ["-3"]],
    run: async () => ({
      ok: true,
      stdout: JSON.stringify({ ok: true, dependency: "ready", available: true, model: "small" }),
      stderr: "",
    }),
    weights: async (wanted: string) => ({ ok: true, dir: `/weights/${wanted}`, size: wanted }),
    ...extra,
  });

describe("FRIDAY's own kill never blocks the card", () => {
  it("a first load on the card that misses its deadline is killed, and the card stays planned", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    placeWeights("large-v3-turbo");
    const r = installFakeWorker(stt);
    await cardPlan();
    r.control.respond = (msg) => (msg.op === "load" ? undefined : healthyReplies(msg));
    const warm = stt.status(true, { localOnly: true, warm: true });
    warm.catch(() => undefined);
    await settle();
    await vi.advanceTimersByTimeAsync(301_000);
    await settle();
    expect(r.killTree).toHaveBeenCalled();
    expect(stt.cudaBlocked()).toBe("");
    expect(stt.cudaBlockInfo()).toBeNull();
    expect(stt.lastExitCause()).toBe("deadline");
    // No block in the record, and the next start is still planned on the card.
    expect(fs.existsSync(planFile()) ? record().cudaBlock : undefined).toBeUndefined();
    expect(stt.planSizeNow()).toBe("large-v3-turbo");
  });

  it("an unexplained exit with code 1 or 0 on the card never blocks it, however often", async () => {
    placeWeights("large-v3-turbo");
    const r = installFakeWorker(stt);
    await cardPlan();
    let deaths = 0;
    r.control.respond = (msg, child) => {
      if (msg.op === "load" && deaths < 3) {
        deaths += 1;
        setTimeout(() => child.die(deaths % 2), 2);
        return undefined;
      }
      return healthyReplies(msg);
    };
    for (let i = 0; i < 3; i += 1) {
      await stt.status(true, { localOnly: true, warm: true }).catch(() => undefined);
      await settle();
    }
    expect(stt.cudaBlocked()).toBe("");
  });
});

describe("a real failure of the card blocks it, by kind", () => {
  it("a CUDA library that did not load blocks the card for the week, with its kind and the app version", async () => {
    placeWeights("large-v3-turbo");
    const r = installFakeWorker(stt);
    withHooks(r, { appVersion: "1.3.5.8" });
    await cardPlan();
    let first = true;
    r.control.respond = (msg, child) => {
      if (msg.op === "load" && first) {
        first = false;
        child.stderr.write("Could not load library cudnn_ops_infer64_8.dll. Error code 126\n");
        setTimeout(() => child.die(1), 5);
        return undefined;
      }
      return healthyReplies(msg);
    };
    await stt.status(true, { localOnly: true, warm: true });
    expect(stt.cudaBlockInfo()).toMatchObject({ kind: "cuda-libs" });
    expect(record().cudaBlock).toMatchObject({ kind: "cuda-libs", appVersion: "1.3.5.8" });
  });

  it("two unexplained crashes on the card in a row block it for a day, one does not", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
    placeWeights("large-v3-turbo");
    const r = installFakeWorker(stt);
    withHooks(r, { appVersion: "1.3.5.8" });
    await cardPlan();
    let deaths = 0;
    r.control.respond = (msg, child) => {
      if (msg.op === "load" && deaths < 2) {
        deaths += 1;
        setTimeout(() => child.die(7), 2);
        return undefined;
      }
      return healthyReplies(msg);
    };
    await stt.status(true, { localOnly: true, warm: true }).catch(() => undefined);
    await settle();
    if (deaths < 2) {
      expect(stt.cudaBlocked()).toBe("");
      await stt.status(true, { localOnly: true, warm: true }).catch(() => undefined);
      await settle();
    }
    expect(deaths).toBe(2);
    expect(stt.cudaBlockInfo()).toMatchObject({ kind: "repeat-unknown" });
    // A day later the card is asked again.
    vi.setSystemTime(new Date("2030-01-02T01:00:00Z"));
    expect(stt.cudaBlocked()).toBe("");
  });

  it("a native fault while the CUDA libraries still check ready blocks for this run only, never on disk", async () => {
    placeWeights("large-v3-turbo");
    const r = installFakeWorker(stt);
    withHooks(r, {
      appVersion: "1.3.5.8",
      cudaStatusFn: async () => ({ cudaRuntimeReady: true }),
    });
    await cardPlan();
    let first = true;
    r.control.respond = (msg, child) => {
      if (msg.op === "load" && first) {
        first = false;
        setTimeout(() => child.die(0xc0000005), 2);
        return undefined;
      }
      return healthyReplies(msg);
    };
    await stt.status(true, { localOnly: true, warm: true });
    await settle();
    expect(stt.cudaBlockInfo()).toMatchObject({ kind: "native-fault", thisRunOnly: true });
    expect(record().cudaBlock).toBeUndefined();
  });

  it("a native fault whose CUDA libraries do not check ready is kept for a day", async () => {
    placeWeights("large-v3-turbo");
    const r = installFakeWorker(stt);
    withHooks(r, {
      appVersion: "1.3.5.8",
      cudaStatusFn: async () => ({ cudaRuntimeReady: false }),
    });
    await cardPlan();
    let first = true;
    r.control.respond = (msg, child) => {
      if (msg.op === "load" && first) {
        first = false;
        setTimeout(() => child.die(0xc0000135), 2);
        return undefined;
      }
      return healthyReplies(msg);
    };
    await stt.status(true, { localOnly: true, warm: true });
    await settle();
    expect(record().cudaBlock).toMatchObject({ kind: "native-fault" });
  });
});

describe("an old block is dropped at start, and a proof clears a block", () => {
  const writeRecord = (cudaBlock: Record<string, unknown>) => {
    fs.mkdirSync(join(root, "runtime"), { recursive: true });
    fs.writeFileSync(
      planFile(),
      JSON.stringify({
        key: machineKey(),
        sttDevice: "cuda",
        sttSize: "large-v3-turbo",
        cudaBlock,
      }),
    );
  };

  it("drops the old default cause, a block with no kind, and a block from another app version", () => {
    const at = new Date().toISOString();
    for (const block of [
      { at, cause: "the speech model did not run on the card", kind: "cuda-libs", appVersion: "9" },
      { at, cause: "Could not locate cudnn_ops64_9.dll" },
      { at, cause: "Could not locate cudnn_ops64_9.dll", kind: "cuda-libs", appVersion: "1.0" },
    ]) {
      stt.useForTests({ appVersion: "9" });
      writeRecord(block);
      expect(stt.cudaBlocked()).toBe("");
      // The record no longer carries it.
      expect(record().cudaBlock).toBeUndefined();
    }
  });

  it("keeps a block of a known kind written by this version", () => {
    stt.useForTests({ appVersion: "9" });
    writeRecord({
      at: new Date().toISOString(),
      cause: "Could not locate cudnn_ops64_9.dll",
      kind: "cuda-libs",
      appVersion: "9",
    });
    expect(stt.cudaBlocked()).toMatch(/cudnn/);
  });

  it("a passed GPU proof newer than the block clears it; an older or failed one does not", () => {
    stt.useForTests({ appVersion: "9" });
    const at = "2030-01-01T00:00:00.000Z";
    const block = {
      at,
      cause: "Could not locate cudnn_ops64_9.dll",
      kind: "cuda-libs",
      appVersion: "9",
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-02T00:00:00Z"));
    writeRecord(block);
    expect(stt.noteGpuProof({ ok: true, at: "2029-12-31T00:00:00Z" })).toBe(false);
    expect(stt.noteGpuProof({ ok: false, at: "2030-01-01T12:00:00Z" })).toBe(false);
    expect(stt.cudaBlocked()).toMatch(/cudnn/);
    expect(stt.noteGpuProof({ ok: true, at: "2030-01-01T12:00:00Z" })).toBe(true);
    expect(stt.cudaBlocked()).toBe("");
    expect(record().cudaBlock).toBeUndefined();
  });
});
