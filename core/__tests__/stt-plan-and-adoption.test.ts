/**
 * The first speech worker start waits a moment for this PC's plan (so it starts on the planned device), a plan that
 * arrives late and says another device restarts the idle worker once on purpose (never counted as a crash), and a load
 * that waits for downloaded models to be moved into place says so as a warm stage and keeps waiting (never fetching the model twice) until the move ends or the wanted weights are in place.
 * Fake child and fake timers: no Python, no model, no GPU, no Windows.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { healthyReplies, installFakeWorker, settle, settleUntil } from "./helpers/fake-stt-worker";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const paths = req("../../electron/friday-paths.cjs");
const staged = req("../../electron/staged-assets.cjs");
const weightSizes = ["tiny", "base", "small", "medium", "large-v3-turbo", "large-v3"];
const read = (file: string) =>
  fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "friday-stt-plan-"));
  paths.setRoot(root);
});
afterEach(() => {
  stt.useForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  paths.setRoot(null);
  fs.rmSync(root, { recursive: true, force: true });
});

const spawnEnv = (r: ReturnType<typeof installFakeWorker>, index: number) =>
  ((r.spawn.mock.calls[index]?.[2] as { env?: Record<string, string> })?.env ?? {}) as Record<
    string,
    string
  >;

describe("the first start waits for the plan of this PC", () => {
  it("starts on the planned device when the plan arrives inside the wait", async () => {
    const r = installFakeWorker(stt);
    stt.setPlanSource(async () => {
      await stt.setSpeechProfile({ sttDevice: "cpu", sttSize: "small", idleUnloadMs: 600_000 }, {});
    });
    await stt.status(true, { localOnly: true, warm: true });
    expect(r.spawn).toHaveBeenCalledTimes(1);
    expect(spawnEnv(r, 0)["FRIDAY_STT_CUDA"]).toBe("0");
  });

  it("gives up after 3 s and starts on the worker's own pick when no plan arrives", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const r = installFakeWorker(stt);
    stt.setPlanSource(() => new Promise(() => undefined));
    const warm = stt.status(true, { localOnly: true, warm: true });
    await settle();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(r.spawn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    await settle();
    expect(r.spawn).toHaveBeenCalledTimes(1);
    expect(spawnEnv(r, 0)["FRIDAY_STT_CUDA"]).toBeUndefined();
    await vi.advanceTimersByTimeAsync(30_000);
    await warm;
  });

  it("starts at once when a plan is already known", async () => {
    const r = installFakeWorker(stt);
    await stt.setSpeechProfile({ sttDevice: "cuda", idleUnloadMs: 600_000 }, { cardVramGb: 8 });
    const source = vi.fn(() => new Promise(() => undefined));
    stt.setPlanSource(source);
    await stt.status(true, { localOnly: true, warm: true });
    expect(source).not.toHaveBeenCalled();
    expect(spawnEnv(r, 0)["FRIDAY_GPU"]).toBe("1");
  });
});

describe("a plan that arrives after the worker started", () => {
  it("restarts the idle worker once when the plan keeps speech on the CPU, and the breaker never counts it", async () => {
    const r = installFakeWorker(stt);
    await stt.status(true, { localOnly: true, warm: true });
    expect(r.spawn).toHaveBeenCalledTimes(1);
    expect(spawnEnv(r, 0)["FRIDAY_STT_CUDA"]).toBeUndefined();

    await stt.setSpeechProfile({ sttDevice: "cpu", idleUnloadMs: 600_000 }, {});
    await settle();
    expect(r.killTree).toHaveBeenCalledTimes(1);

    const again = await stt.status(true, { localOnly: true, warm: true });
    expect(again.ready).toBe(true);
    expect(r.spawn).toHaveBeenCalledTimes(2);
    expect(spawnEnv(r, 1)["FRIDAY_STT_CUDA"]).toBe("0");
    // The same plan again does not restart a worker that already runs on it.
    await stt.setSpeechProfile({ sttDevice: "cpu", idleUnloadMs: 600_000 }, {});
    await settle();
    await stt.status(true, { localOnly: true, warm: true });
    expect(r.spawn).toHaveBeenCalledTimes(2);
    expect(stt.crashLoopWaitMs?.() ?? 0).toBe(0);
  });

  it("restarts a worker that started before any plan once when the plan puts speech on the card", async () => {
    const r = installFakeWorker(stt);
    await stt.status(true, { localOnly: true, warm: true });
    expect(spawnEnv(r, 0)["FRIDAY_GPU"]).toBeUndefined();
    // A worker started with no plan had no card asked for (kernel/stt.py cuda_runtime_ready): it ran on the CPU, so a
    // CUDA plan restarts it once, and the new start carries the card and the planned size.
    await stt.setSpeechProfile(
      { sttDevice: "cuda", sttSize: "large-v3-turbo", idleUnloadMs: 600_000 },
      { cardVramGb: 6, computeCap: 7.5 },
    );
    await settle();
    expect(r.killTree).toHaveBeenCalledTimes(1);
    await stt.status(true, { localOnly: true, warm: true });
    expect(r.spawn).toHaveBeenCalledTimes(2);
    expect(spawnEnv(r, 1)).toMatchObject({
      FRIDAY_GPU: "1",
      FRIDAY_STT_VRAM_GB: "6",
      FRIDAY_STT_GPU_CC: "7.5",
      FRIDAY_STT_PLAN_SIZE: "large-v3-turbo",
    });
    // The same plan again restarts nothing.
    await stt.setSpeechProfile(
      { sttDevice: "cuda", sttSize: "large-v3-turbo", idleUnloadMs: 600_000 },
      { cardVramGb: 6, computeCap: 7.5 },
    );
    await settle();
    await stt.status(true, { localOnly: true, warm: true });
    expect(r.spawn).toHaveBeenCalledTimes(2);
    expect(stt.crashLoopWaitMs?.() ?? 0).toBe(0);
  });

  it("keeps a worker that already runs on the planned device, and one that is busy", async () => {
    const r = installFakeWorker(stt);
    await stt.setSpeechProfile({ sttDevice: "cuda", idleUnloadMs: 600_000 }, { cardVramGb: 8 });
    await stt.status(true, { localOnly: true, warm: true });
    await stt.setSpeechProfile({ sttDevice: "cuda", idleUnloadMs: 600_000 }, { cardVramGb: 8 });
    await settle();
    await stt.status(true, { localOnly: true, warm: true });
    expect(r.spawn).toHaveBeenCalledTimes(1);
    // A busy worker is never restarted by a plan: a request in flight keeps it.
    r.control.respond = (msg) => (msg.op === "transcribe" ? undefined : healthyReplies(msg));
    const turn = stt.transcribe({
      audioBase64: Buffer.from("RIFFxxxx").toString("base64"),
      mime: "audio/wav",
    });
    // The clip is written to disk before the request reaches the worker: the worker is busy only once it has it.
    await settleUntil(() => r.sent("transcribe").length >= 1);
    expect(r.sent("transcribe")).toHaveLength(1);
    await stt.setSpeechProfile({ sttDevice: "cpu", idleUnloadMs: 600_000 }, {});
    await settle();
    expect(r.killTree).not.toHaveBeenCalled();
    void turn.catch(() => undefined);
  });
});

describe("downloaded models being moved into place", () => {
  it("is a warm stage, then the load goes on in its own stage", async () => {
    const r = installFakeWorker(stt);
    let release: () => void = () => undefined;
    vi.spyOn(staged, "whenIdle").mockImplementation(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const warm = stt.status(true, { localOnly: true, warm: true });
    await settle();
    const view = await stt.status(false, { localOnly: true });
    expect(view.loading?.stage).toBe("moving downloaded models into place");
    expect(String(view.reason)).toBeTruthy();
    release();
    const done = await warm;
    expect(done.ready).toBe(true);
    expect(r.sent("load")).toHaveLength(1);
  });

  it("keeps waiting past a minute while a move runs and nothing is in place, so the model is never fetched twice", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    const r = installFakeWorker(stt);
    let release: () => void = () => undefined;
    vi.spyOn(staged, "whenIdle").mockImplementation(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const warm = stt.status(true, { localOnly: true, warm: true });
    await settle();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await settle();
    expect(r.sent("load")).toHaveLength(0);
    release();
    await settle();
    vi.restoreAllMocks();
    expect(r.sent("load")).toHaveLength(1);
    await warm;
  });

  it("goes on at once when the wanted weights are already in their final folder, whatever else is still moving", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    const r = installFakeWorker(stt);
    vi.spyOn(staged, "whenIdle").mockImplementation(() => new Promise<void>(() => undefined));
    const warm = stt.status(true, { localOnly: true, warm: true });
    await settle();
    expect(r.sent("load")).toHaveLength(0);
    for (const size of weightSizes) {
      const dir = join(root, "cache", "stt", size);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(join(dir, "config.json"), "{}");
      fs.writeFileSync(join(dir, "model.bin"), "x");
    }
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();
    expect(r.sent("load")).toHaveLength(1);
    vi.restoreAllMocks();
    expect((await warm).ready).toBe(true);
  });
});

describe("the chat model warms after the speech ear", () => {
  it("is sequenced behind the ear's warm in the main process, not started beside it", () => {
    const main = read("electron/main.cjs");
    const body = main.slice(main.indexOf("function warmFastChatModel()"));
    expect(body.slice(0, body.indexOf("async function localChatTag()"))).toContain(
      "stt\n    .afterEarWarm(() => localChatTag())",
    );
    const handler = main.slice(main.indexOf('ipcMain.handle("voice:stt-status"'));
    const call = handler.slice(0, handler.indexOf("return answer;"));
    expect(call.indexOf("stt.status(")).toBeGreaterThan(-1);
    expect(call.indexOf("stt.status(")).toBeLessThan(call.indexOf("warmFastChatModel()"));
  });

  it("afterEarWarm runs at once when no warm is going and after it when one is", async () => {
    installFakeWorker(stt);
    const order: string[] = [];
    await stt.afterEarWarm(() => order.push("idle"));
    expect(order).toEqual(["idle"]);
    let release: () => void = () => undefined;
    vi.spyOn(staged, "whenIdle").mockImplementation(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const warm = stt.status(true, { localOnly: true, warm: true });
    await settle();
    const later = stt.afterEarWarm(() => order.push("after"));
    await settle();
    expect(order).toEqual(["idle"]);
    release();
    await warm;
    await later;
    expect(order).toEqual(["idle", "after"]);
  });
});
