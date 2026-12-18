/**
 * The owner's "speech recognition is not verified yet": the kernel unloads its model after idle, a status poll then
 * flips the layers to "unverified", and a warm status used to find the worker alive with the right size and send no
 * load, so the ear stayed ready:false with an empty reason for ever. Now a warm status loads again, and a status that
 * is not ready always says why. The first load of a run gets a longer budget whose soft miss is "still loading".
 * Fake child and fake timers: no Python, no model, no microphone, no Windows.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeWorker, settle, type Msg } from "./helpers/fake-stt-worker";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const paths = req("../../electron/friday-paths.cjs");
const read = (file: string) =>
  fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "friday-stt-idle-"));
  paths.setRoot(root);
});
afterEach(() => {
  stt.useForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  paths.setRoot(null);
  fs.rmSync(root, { recursive: true, force: true });
});

const loadedReply = (msg: Msg) => ({
  id: msg.id,
  ok: true,
  dependency: "ready",
  available: true,
  inference: "verified",
  modelLoaded: true,
  loadedModels: [{ name: "small" }],
  idleSec: 1,
});
const unloadedReply = (msg: Msg) => ({
  id: msg.id,
  ok: true,
  dependency: "ready",
  available: true,
  inference: "unverified",
  modelLoaded: false,
  loadedModels: [],
  idleSec: null,
});

describe("a warm status after the kernel unloaded its idle model", () => {
  it("sends load again and answers ready:true, not ready:false with no reason", async () => {
    const r = installFakeWorker(stt);
    let unloaded = false;
    const base = r.control.respond;
    r.control.respond = (msg, child) => {
      if (msg.op === "status") return unloaded ? unloadedReply(msg) : loadedReply(msg);
      return base(msg, child);
    };
    const first = await stt.status(true, { localOnly: true, warm: true });
    expect(first).toMatchObject({ ready: true, inference: "verified" });
    expect(r.sent("load")).toHaveLength(1);

    unloaded = true;
    const poll = await stt.status(true, { localOnly: true });
    expect(poll.ready).toBe(false);
    expect(poll.inference).toBe("unverified");
    // The poll says why, in words, even though nothing failed.
    expect(String(poll.reason)).toMatch(/not loaded|unloads when idle/i);

    const again = await stt.status(true, { localOnly: true, warm: true });
    expect(r.sent("load")).toHaveLength(2);
    expect(again).toMatchObject({ ready: true, inference: "verified", reason: null });
    expect(r.spawn).toHaveBeenCalledTimes(1);
  });

  it("a resident, verified worker is not asked to load again by a warm status", async () => {
    const r = installFakeWorker(stt);
    r.control.respond = (msg) =>
      msg.op === "status" ? loadedReply(msg) : { id: msg.id, ok: true, loadCount: 1 };
    await stt.status(true, { localOnly: true, warm: true });
    await stt.status(true, { localOnly: true, warm: true });
    expect(r.sent("load")).toHaveLength(1);
  });

  it("a status that is not ready never carries an empty reason", async () => {
    const r = installFakeWorker(stt);
    r.control.respond = (msg) => {
      if (msg.op === "load") return { id: msg.id, ok: false, error: "" };
      if (msg.op === "status") return unloadedReply(msg);
      return { id: msg.id, ok: true };
    };
    const value = await stt.status(true, { localOnly: true, warm: true });
    expect(value.ready).toBe(false);
    expect(typeof value.reason).toBe("string");
    expect(String(value.reason).length).toBeGreaterThan(10);
  });
});

describe("the first load of a run is slow, not dead", () => {
  it("a load past the soft deadline reports 'still loading' and the worker lives past the old 180 s cap", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const r = installFakeWorker(stt);
    let held: Msg | null = null;
    const base = r.control.respond;
    r.control.respond = (msg, child) => {
      if (msg.op === "load") {
        held = msg;
        return undefined;
      }
      return base(msg, child);
    };
    const warm = stt.status(true, { localOnly: true, warm: true });
    await settle();
    await vi.advanceTimersByTimeAsync(25_000);
    const soft = await warm;
    expect(soft.ready).toBe(false);
    expect(soft.loading).toMatchObject({ stage: "model" });

    await vi.advanceTimersByTimeAsync(40_000);
    const slow = await stt.status(false, { localOnly: true });
    expect(slow.loading).toMatchObject({ stage: "model", slow: true });
    expect(String(slow.reason)).toMatch(/still loading/i);

    // Past the old 180 s hard cap the worker is still alive.
    await vi.advanceTimersByTimeAsync(150_000);
    expect(r.killTree).not.toHaveBeenCalled();
    r.children[0]!.emitLine({ id: held!.id, ok: true, loadCount: 1 });
    await vi.advanceTimersByTimeAsync(10);
    const done = await stt.status(true, { localOnly: true, warm: true });
    expect(done).toMatchObject({ ready: true });
  });

  it("a load that never answers is still killed at the final hard cap (300 s)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const r = installFakeWorker(stt);
    const base = r.control.respond;
    r.control.respond = (msg, child) => (msg.op === "load" ? undefined : base(msg, child));
    const warm = stt.status(true, { localOnly: true, warm: true });
    warm.catch(() => {});
    await settle();
    await vi.advanceTimersByTimeAsync(295_000);
    expect(r.killTree).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(r.killTree).toHaveBeenCalledTimes(1);
  });

  it("the limits are named constants in the source", () => {
    const src = read("electron/stt.cjs");
    expect(src).toMatch(/LOAD_FIRST_MS = 300_000/);
    expect(src).toMatch(/LOAD_MS = 180_000/);
    expect(src).toMatch(/LOAD_SOFT_MS = 30_000/);
  });
});
