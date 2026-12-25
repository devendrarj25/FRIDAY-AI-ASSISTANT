/**
 * The voice lane of the model-load slot (electron/load-lease.cjs runLoad, electron/stt.cjs guardedLoad): a speech load
 * never sits behind a warm-up. A prefetch or background holder is pre-empted (its cancel hook runs and its signal
 * aborts) and the voice load waits at most the eviction bound; an owner's chat turn is never pre-empted; the slot's
 * holders are named for the status ("waiting for ..."); and the time the speech load waits for the slot never counts
 * against its hard deadline. Real resource governor with injected memory; fake speech child; no model, no GPU.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { healthyReplies, installFakeWorker, settle } from "./helpers/fake-stt-worker";

const require_ = createRequire(import.meta.url);
const leaseApi = require_("../../electron/load-lease.cjs");
const gov = require_("../../electron/resource-governor.cjs");
const stt = require_("../../electron/stt.cjs");
const paths = require_("../../electron/friday-paths.cjs");

type Slot = { ran: boolean; value?: unknown; reason?: string };
type RunLoad = (
  priority: string,
  fn: (ctx?: { signal?: AbortSignal }) => unknown,
  options?: Record<string, unknown>,
) => Promise<Slot>;

const GB = 1024;
function leases(evictWaitMs = 5000) {
  const governor = gov.createResourceGovernor({
    readMemory: () => ({ freeMb: 12 * GB, totalMb: 16 * GB }),
    readVram: () => null,
    log: () => undefined,
    caps: { modelLoad: 1 },
  });
  return leaseApi.createLoadLeases({ governor, log: () => undefined, evictWaitMs }) as {
    runLoad: RunLoad;
    slotHolders: () => Array<{ priority: string; label: string }>;
  };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("a voice load pre-empts a warm-up in the slot", () => {
  it("runs the prefetch's cancel hook, aborts its signal, and takes the slot when it gives it back", async () => {
    const api = leases();
    let seen: AbortSignal | undefined;
    let release: () => void = () => undefined;
    const cancel = vi.fn(() => release());
    const prefetch = api.runLoad(
      "prefetch",
      (ctx) => {
        seen = ctx?.signal;
        return new Promise<string>((resolve) => {
          release = () => resolve("unloaded");
        });
      },
      { cancel, label: "qwen3:8b warm" },
    );
    await tick();
    expect(api.slotHolders()).toEqual([{ priority: "prefetch", label: "qwen3:8b warm" }]);
    const voice = await api.runLoad("voice", () => "ear");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(seen?.aborted).toBe(true);
    expect(voice).toEqual({ ran: true, value: "ear" });
    await expect(prefetch).resolves.toMatchObject({ ran: true });
  });

  it("a warm-up that ignores the cancel holds the voice load no longer than the eviction bound", async () => {
    const api = leases(40);
    let release: () => void = () => undefined;
    void api.runLoad(
      "prefetch",
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      { cancel: () => undefined },
    );
    await tick();
    const started = Date.now();
    const voice = await api.runLoad("voice", () => "ear");
    // The bound (40 ms) plus the voice slot wait (300 ms): it never waits for the warm-up to finish.
    expect(Date.now() - started).toBeLessThan(2000);
    expect(voice.ran).toBe(false);
    release();
  });

  it("an owner's chat turn in the slot is never pre-empted", async () => {
    const api = leases();
    const cancel = vi.fn();
    let release: () => void = () => undefined;
    const chat = api.runLoad(
      "chat",
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve("answered");
        }),
      { cancel },
    );
    await tick();
    const voice = api.runLoad("voice", () => "ear");
    await tick();
    expect(cancel).not.toHaveBeenCalled();
    release();
    await expect(chat).resolves.toEqual({ ran: true, value: "answered" });
    await voice;
  });
});

describe("the speech load's deadline starts when the slot is granted", () => {
  let root = "";
  afterEach(() => {
    stt.setLoadLeases(null);
    stt.useForTests();
    vi.useRealTimers();
    paths.setRoot(null);
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it("a load that waited 400 s for the slot is not killed by the 300 s first-load deadline", async () => {
    root = mkdtempSync(join(tmpdir(), "friday-voice-lane-"));
    paths.setRoot(root);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const r = installFakeWorker(stt);
    let answerLoad = false;
    r.control.respond = (msg) =>
      msg.op === "load" && !answerLoad ? undefined : healthyReplies(msg);
    // A slot that is held for 400 s before the speech load may run.
    const holders = [{ priority: "prefetch", label: "qwen3:8b warm" }];
    stt.setLoadLeases({
      acquire: async () => ({ state: "granted", lease: { release() {}, loaded() {} } }),
      slotHolders: () => holders,
      runLoad: async (_priority: string, fn: () => unknown) => {
        await new Promise((resolve) => setTimeout(resolve, 400_000));
        holders.length = 0;
        return { ran: true, value: await fn() };
      },
    });
    const warm = stt.status(true, { localOnly: true, warm: true });
    warm.catch(() => undefined);
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    const waiting = await stt.status(false, { localOnly: true });
    expect(waiting.stage).toBe("waiting-slot");
    expect(waiting.waitingFor).toBe("qwen3:8b warm");
    await vi.advanceTimersByTimeAsync(400_000);
    await settle();
    // The load was sent only now; its deadline has not passed.
    expect(r.killTree).not.toHaveBeenCalled();
    answerLoad = true;
    const load = r.sent("load").at(-1)!;
    r.children.at(-1)!.emitLine({ id: load.id, ok: true, loadCount: 1 });
    await vi.advanceTimersByTimeAsync(10);
    await settle();
    expect(r.killTree).not.toHaveBeenCalled();
  });
});
