/**
 * Disk walks leave the window's thread: the root index and Ollama's offline store are read in a worker, one job after
 * the other, with the same answer as in place, and still in place when no worker can run.
 */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEMP_RM_OPTIONS } from "./helpers/temp-dir";

const req = createRequire(import.meta.url);
type Runner = { run: (data: Record<string, unknown>, inPlace: () => unknown) => Promise<unknown> };
const { createDiskWorker } = req("../../electron/disk-worker.cjs") as {
  createDiskWorker: (o?: { start: (data: unknown) => EventEmitter }) => Runner;
};
const inventory = req("../../electron/install-inventory.cjs") as Record<
  string,
  (...args: unknown[]) => unknown
>;
const models = req("../../electron/models.cjs") as {
  ollamaHeldCached: (o: { now: () => number; worker: Runner }) => Promise<unknown>;
  scanModelFolderAsync: (dir: string, depth: number, o: unknown) => Promise<unknown[]>;
};

const dirs: string[] = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-disk-worker-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, TEMP_RM_OPTIONS);
});

describe("the disk worker", () => {
  it("writes and reads the root index in the worker as in place, without a file call here", async () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, "models", "voice"), { recursive: true });
    const options = {
      version: "1.0.0.0",
      latest: null,
      localSources: () => [],
      toolkits: () => [
        { id: "tools/a/b", name: "Kit", actions: [{ enabled: true, params: { run: () => 1 } }] },
      ],
    };
    const inPlace = vi.fn();
    const worker = createDiskWorker();
    const seen: Runner = { run: (data) => worker.run(data, inPlace) };
    const calls = [vi.spyOn(fs, "readdirSync"), vi.spyOn(fs, "writeFileSync")];
    const scan = { tools: [], at: 1000, home: () => "not for the worker" };
    const written = (await inventory["writeInventoryAsync"]!(root, scan, options, {
      worker: seen,
    })) as { written: boolean };
    const read = (await inventory["readIndexAsync"]!(root, {}, { worker: seen })) as {
      inventory: { items: { id: string; label?: string }[] };
    };
    const touched = calls.map((spy) => spy.mock.calls.length);
    vi.restoreAllMocks();
    expect(written.written).toBe(true);
    expect(touched).toEqual([0, 0]);
    expect(inPlace).not.toHaveBeenCalled();
    expect(read.inventory).toEqual(
      (inventory["readIndex"]!(root) as { inventory: unknown }).inventory,
    );
    expect(read.inventory.items.find((row) => row.id === "tools/a/b")?.label).toBe(
      "1 actions, 1 on",
    );
  }, 30_000);

  it("does the work in place when no worker starts, dies, or refuses, and goes on to the next job", async () => {
    const dying = () => {
      const worker = new EventEmitter();
      setImmediate(() => worker.emit("exit", 1));
      return worker;
    };
    const failing = () => {
      const worker = new EventEmitter();
      setImmediate(() => worker.emit("message", { ok: false, error: "no" }));
      return worker;
    };
    const none = () => {
      throw new Error("no threads");
    };
    for (const start of [dying, failing, none]) {
      const worker = createDiskWorker({ start });
      const bad = worker.run({}, () => {
        throw new Error("in place too");
      });
      const good = worker.run({}, () => "here");
      await expect(bad).rejects.toThrow("in place too");
      expect(await good).toBe("here");
    }
  });

  it("runs one job at a time, so two never write the same file together", async () => {
    let running = 0;
    let most = 0;
    const worker = createDiskWorker({
      start: () => {
        running += 1;
        most = Math.max(most, running);
        const thread = new EventEmitter();
        setImmediate(() => {
          running -= 1;
          thread.emit("message", { ok: true, result: 1 });
        });
        return thread;
      },
    });
    await Promise.all([1, 2, 3].map(() => worker.run({}, () => 0)));
    expect(most).toBe(1);
  });

  it("reads Ollama's offline store once for everyone who asks within the minute", async () => {
    const run = vi.fn(async () => [{ name: "m:latest", size: 1 }]);
    let now = 9e12;
    const ask = () => models.ollamaHeldCached({ now: () => now, worker: { run } });
    const [a, b] = await Promise.all([ask(), ask()]);
    expect(a).toBe(b);
    expect(run).toHaveBeenCalledTimes(1);
    now += 61_000;
    await ask();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("looks at a big model folder at most sixteen files at a time", async () => {
    let open = 0;
    let most = 0;
    const later = async <T>(value: T): Promise<T> => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setImmediate(resolve));
      open -= 1;
      return value;
    };
    const entry = (name: string, dir: boolean) => ({ name, isDirectory: () => dir });
    const fsApi = {
      readdir: (dir: string) =>
        later(
          dir === "/m"
            ? Array.from({ length: 30 }, (_, n) => entry(`d${n}`, true))
            : Array.from({ length: 10 }, (_, n) => entry(`f${n}.gguf`, false)),
        ),
      stat: () => later({ size: 1 }),
    };
    const rows = await models.scanModelFolderAsync("/m", 2, { fsApi });
    expect(rows).toHaveLength(300);
    expect(most).toBe(16);
  });
});
