/**
 * llama.cpp as the main runner (electron/llama-service.cjs): which files it takes, how they are launched, how models swap,
 * what is remembered about one it cannot run, and that a failure is always an answer and never an ended turn.
 */
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeRouter } from "./helpers/fake-llama-router";

const require_ = createRequire(import.meta.url);
const files = require_("../../electron/chat-files.cjs");
const llama = require_("../../electron/llama-runtime.cjs");
const { createLlamaService, cacheRamMb, readFailure } = require_(
  "../../electron/llama-service.cjs",
);

const HELP = "--models-preset PATH  x\n--models-max N  y\n";
let root = "";
let clock = 1_000_000;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "friday-llama-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (tag: string, more: Record<string, unknown> = {}, bytes = 64) => {
  const dir = files.folderOf(root, tag);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "model.gguf"), Buffer.alloc(bytes, 1));
  return files.writeRecord(root, tag, { file: "model.gguf", size: bytes, ...more });
};

function make(over: Record<string, unknown> = {}) {
  const router = fakeRouter();
  const engine = { bin: "/x/b13636/llama-server", entry: { tag: "b13636", backend: "cpu" } };
  const log: string[] = [];
  const service = createLlamaService({
    root: () => root,
    listFiles: () => files.list({ root, env: {}, homeDir: root }),
    runtime: { ...llama, chooseEngine: () => engine },
    helpDeps: { helpText: HELP },
    spawn: router.spawn,
    fetch: router.fetch,
    stopChild: () => router.die(null),
    track: () => undefined,
    priority: {},
    now: () => (clock += 5),
    sleep: async () => undefined,
    restartMs: 0,
    ctxOf: () => 8192,
    maxModels: () => 1,
    log: (line: string) => log.push(line),
    ...over,
  });
  return { service, router, engine, log };
}

/** For a load that lasts: the test clock would run through its two minutes at once. */
const inRealTime = { now: Date.now, sleep: () => new Promise((resolve) => setTimeout(resolve, 1)) };

describe("the names", () => {
  it("never hold a colon, because llama.cpp would read a quantisation out of it, and never meet", () => {
    const tags = [
      "qwen3.5:0.8b",
      "qwen3.5--0.8b",
      "hf.co/a/b:Q4_K_M",
      "a:b",
      "a/b",
      "default",
      "gemma4:e4b-it-qat",
    ];
    const names = tags.map((tag) => files.nameOf(tag, tags));
    expect(names[0]).toBe("qwen3.5--0.8b");
    for (const name of names) expect(name).toMatch(/^[a-z0-9._-]+$/);
    expect(new Set(names).size).toBe(tags.length);
    expect(files.nameOf("Qwen3.5:0.8B")).toBe("qwen3.5--0.8b");
    expect(files.nameOf("bge-m3:latest")).toBe("bge-m3");
  });
});

describe("the files", () => {
  const blob = (store: string, hex: string, bytes: number) => {
    mkdirSync(path.join(store, "blobs"), { recursive: true });
    writeFileSync(path.join(store, "blobs", `sha256-${hex.repeat(64)}`), Buffer.alloc(bytes, 2));
    return { digest: `sha256:${hex.repeat(64)}`, size: bytes };
  };
  const manifest = (
    store: string,
    name: string,
    tag: string,
    layers: Record<string, unknown>[],
  ) => {
    const dir = path.join(store, "manifests/registry.ollama.ai/library", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, tag), JSON.stringify({ config: blob(store, "c", 3), layers }));
  };
  const type = (kind: string) => ({ mediaType: `application/vnd.ollama.image.${kind}` });

  it("come from the FRIDAY folder first, else from a whole model in Ollama's store, in place", () => {
    const store = path.join(root, "store");
    const env = { OLLAMA_MODELS: store };
    const at = { root, env, homeDir: root };
    manifest(store, "eyes", "2b", [
      { ...type("model"), ...blob(store, "a", 30) },
      { ...type("projector"), ...blob(store, "b", 10) },
    ]);
    const held = files.find("eyes:2b", at);
    expect(held).toMatchObject({ source: "ollama", name: "eyes--2b", bytes: 40, draft: null });
    expect(held.model).toBe(path.join(store, "blobs", `sha256-${"a".repeat(64)}`));
    expect(held.mmproj).toContain(`sha256-${"b".repeat(64)}`);
    put("eyes:2b");
    expect(files.find("eyes:2b", at).source).toBe("friday");
    expect(files.list(at)).toHaveLength(1);
  });

  it("are refused when a layer is missing, when it is an add-on, or when the record lies about the size", () => {
    const store = path.join(root, "store");
    const at = { root, env: { OLLAMA_MODELS: store }, homeDir: root };
    manifest(store, "half", "1b", [
      { ...type("model"), digest: `sha256:${"d".repeat(64)}`, size: 9 },
    ]);
    manifest(store, "lora", "1b", [
      { ...type("model"), ...blob(store, "a", 30) },
      { ...type("adapter"), ...blob(store, "e", 5) },
    ]);
    expect(files.find("half:1b", at)).toBeNull();
    expect(files.find("lora:1b", at)).toBeNull();
    put("cut:1b");
    const cut = files.folderOf(root, "cut:1b");
    writeFileSync(path.join(cut, "model.gguf"), "short");
    expect(files.find("cut:1b", at)).toBeNull();
    expect(files.find("../../etc/passwd", at)).toBeNull();
  });

  it("reach Ollama as a second name of the same bytes, and are never copied to another drive", async () => {
    const store = path.join(root, "store");
    mkdirSync(store);
    const sha256 = "f".repeat(64);
    put("own:1b", { sha256 });
    const register = vi.fn(async () => ({ ok: true }));
    const deps = { env: { OLLAMA_MODELS: store }, homeDir: root, register };
    expect(await files.linkIntoOllama(root, "own:1b", deps)).toMatchObject({
      ok: true,
      linked: true,
    });
    const { statSync } = require_("node:fs");
    const inode = (file: string) => statSync(file).ino;
    expect(inode(path.join(store, "blobs", `sha256-${sha256}`))).toBe(
      inode(files.find("own:1b", { root, env: {}, homeDir: root }).model),
    );
    expect(register).toHaveBeenCalledTimes(1);

    rmSync(path.join(store, "blobs"), { recursive: true });
    const link = vi.spyOn(require_("node:fs"), "linkSync").mockImplementation(() => {
      throw Object.assign(new Error("x"), { code: "EXDEV" });
    });
    const far = await files.linkIntoOllama(root, "own:1b", deps);
    link.mockRestore();
    expect(far).toEqual({
      ok: false,
      linked: false,
      reason: "Ollama keeps its models on another drive",
    });
    expect(readdirSync(path.join(store, "blobs"))).toEqual([]);
    expect(register).toHaveBeenCalledTimes(1);
    expect(typeof linkSync).toBe("function");
  });

  it("of a model the owner added stay when it is taken off; what she fetched goes", () => {
    put("hers:1b");
    const his = path.join(root, "models/imported/tune");
    mkdirSync(his, { recursive: true });
    writeFileSync(path.join(his, "tune.gguf"), "abc");
    files.writeRecord(root, "imported-tune", { file: "tune.gguf", size: 3 }, { dir: his });
    const at = { root, env: {}, homeDir: root };
    expect(files.find("imported-tune", at)).toBeTruthy();
    files.remove("imported-tune", { root });
    files.remove("hers:1b", { root });
    expect(files.list(at)).toEqual([]);
    expect(existsSync(path.join(his, "tune.gguf"))).toBe(true);
    expect(existsSync(files.folderOf(root, "hers:1b"))).toBe(false);
  });
});

describe("the launch", () => {
  it("keeps the key off the command line and out of the preset file, and bounds the prompt cache", async () => {
    put("qwen3.5:2b", { mmproj: undefined });
    const { service, router } = make({ facts: () => ({ ramGb: 16 }) });
    expect(await service.start()).toMatchObject({ ok: true });
    const key = router.env()["LLAMA_API_KEY"]!;
    expect(key.length).toBeGreaterThan(20);
    expect(router.args().join(" ")).not.toContain(key);
    for (const name of readdirSync(path.join(root, "runtime/llama")))
      if (name.endsWith(".ini") || name.endsWith(".json"))
        expect(readFileSync(path.join(root, "runtime/llama", name), "utf8")).not.toContain(key);
    expect(router.args()).toEqual(
      expect.arrayContaining(["--host", "127.0.0.1", "--models-max", "1"]),
    );
    // Left alone the server would take 8 GB of RAM for each model.
    expect(router.preset()).toMatch(/\[\*\][^[]*cache-ram = 512/);
    expect(router.preset()).toMatch(/\[qwen3\.5--2b\][^[]*ctx-size = 8192[^[]*parallel = 1/);
    expect(router.preset()).toMatch(/reasoning = off/);
    // The values the model was published with.
    expect(router.preset()).toMatch(/top-k = 20/);
    expect(JSON.stringify(service.state())).not.toContain(key);
  });

  it("gives the prompt cache more room on a bigger PC", () => {
    expect([8, 16, 32, 64].map(cacheRamMb)).toEqual([256, 512, 1024, 2048]);
  });

  it("is not made with a build that cannot serve several models, and is tried again with the next one", async () => {
    put("a:1b");
    const old = make({ helpDeps: { helpText: "--sleep-idle-seconds" } });
    expect(await old.service.ensure("a:1b")).toMatchObject({ ok: false });
    expect(old.router.spawned).toBe(0);
    expect(old.service.state()).toMatchObject({ needsUpdate: true, running: false });
    expect(old.service.serves("a:1b")).toBe(false);
  });

  it("does not trust a server that answers without the key", async () => {
    put("a:1b");
    const { router } = make();
    const { service } = make({
      fetch: async (url: string) =>
        url.endsWith("/health") || url.endsWith("/models")
          ? new Response(JSON.stringify({ data: [] }))
          : router.fetch(url),
    });
    expect(await service.start()).toMatchObject({ ok: false });
    expect(service.kernelTable()).toMatchObject({ base: "", key: "", models: {} });
  });

  it("names files from the FRIDAY folder when its name holds a sign the preset file reads as a comment", async () => {
    root = path.join(root, "C# models; mine");
    put("a:1b");
    let cwd = "";
    const { service, router } = make();
    const spawn = router.spawn;
    const again = make({
      spawn: (
        bin: string,
        args: string[],
        options: { env: Record<string, string>; cwd: string },
      ) => {
        cwd = options.cwd;
        return again.router.spawn(bin, args, options);
      },
    });
    expect(spawn).toBeTypeOf("function");
    expect(service).toBeTruthy();
    expect((await again.service.ensure("a:1b")).ok).toBe(true);
    const model = /^model = (.*)$/m.exec(again.router.preset())![1]!;
    expect(model).not.toMatch(/[;#]/);
    expect(existsSync(path.resolve(cwd, model))).toBe(true);
  });
});

describe("loading and swapping", () => {
  it("loads once however many ask, and unloads the old model before the new one on a PC that holds one", async () => {
    put("a:1b");
    put("b:1b");
    const { service, router } = make();
    const both = await Promise.all([service.ensure("a:1b"), service.ensure("A:1B")]);
    expect(both.every((r) => r.ok && r.cold)).toBe(true);
    expect(router.asked("/models/load")).toHaveLength(1);
    expect(await service.ensure("a:1b")).toMatchObject({ ok: true, cold: false });
    router.calls.length = 0;
    await service.ensure("b:1b");
    const order = router.calls
      .map((call) => call.path)
      .filter((p) => /^\/models\/(un)?load/.test(p));
    expect(order).toEqual(["/models/unload?wait=1", "/models/load"]);
    expect(router.loaded()).toEqual(["b--1b"]);
    expect(await service.running()).toMatchObject([{ id: "b:1b", runner: "llamacpp", vramGb: 0 }]);
  });

  it("never unloads the voice brain of a live talk, nor a model a turn is using", async () => {
    for (const tag of ["voice:1b", "busy:1b", "old:1b", "new:1b"]) put(tag);
    const { service, router } = make({
      maxModels: () => 3,
      isPinned: (tag: string) => tag === "voice:1b",
      isBusy: (tag: string) => tag === "busy:1b",
    });
    for (const tag of ["voice:1b", "busy:1b", "old:1b", "new:1b"]) await service.ensure(tag);
    expect(router.loaded()).toEqual(["voice--1b", "busy--1b", "new--1b"]);
  });

  it("never cuts an answer: the model in the middle of one stays, and the other waits without being blamed", async () => {
    put("a:1b");
    put("b:1b");
    const { service, router } = make();
    await service.ensure("a:1b");
    router.answering = "a--1b";
    expect(await service.unload("a:1b")).toMatchObject({ ok: false, held: true });
    const got = await service.ensure("b:1b");
    expect(got).toMatchObject({ ok: false, busy: true });
    expect(got).not.toHaveProperty("tried");
    expect(router.asked("/models/unload")).toHaveLength(0);
    expect(service.serves("b:1b")).toBe(true);
    router.answering = "";
    expect(await service.ensure("b:1b")).toMatchObject({ ok: true });
  });

  it("reads the preset file again only when it changed, and not while a held model would be stopped by it", async () => {
    put("a:1b");
    let ctx = 8192;
    let pinned = true;
    const { service, router } = make({ ctxOf: () => ctx, isPinned: () => pinned });
    await service.ensure("a:1b");
    await service.settle();
    await service.settle();
    expect(router.asked("/models?reload")).toHaveLength(0);
    ctx = 4096;
    await service.settle();
    expect(router.preset()).toContain("ctx-size = 8192");
    expect(service.route("a:1b").ctx).toBe(8192);
    // A new model is listed at once: it stops nothing.
    put("b:1b");
    await service.filesChanged();
    expect(router.asked("/models?reload")).toHaveLength(1);
    expect(router.sections()).toEqual(["a--1b", "b--1b"]);
    expect(router.loaded()).toEqual(["a--1b"]);
    pinned = false;
    await service.unload("a:1b");
    expect(router.preset()).toContain("ctx-size = 4096");
  });

  it("says where a loaded model sits from its own process", async () => {
    put("a:1b", {}, 4096);
    const { service, router } = make({
      runtime: {
        ...llama,
        chooseEngine: () => ({ bin: "/x/ls", entry: { tag: "b1", backend: "cuda" } }),
      },
      facts: () => ({ gpus: [{ vramGb: 8 }], ramGb: 16 }),
    });
    router.offload = "0.01 I load_tensors: offloaded 20/40 layers to GPU";
    await service.ensure("a:1b");
    expect(service.state().models[0]).toMatchObject({ state: "loaded", placement: "hybrid" });
    expect(router.preset()).toContain("n-gpu-layers = auto");
  });

  it("does not blame a model for a load that was called off, however often, and loads it for the next one who asks", async () => {
    put("a:1b");
    const { service, router } = make(inRealTime);
    router.slow = true;
    for (let round = 0; round < 4; round += 1) {
      const load = service.ensure("a:1b");
      await vi.waitFor(() => expect(router.status.get("a--1b")?.value).toBe("loading"));
      const off = service.unload("a:1b");
      const next = round === 3 ? service.ensure("a:1b") : null;
      await off;
      expect(await load).toMatchObject({ ok: false, stopped: true });
      if (next) {
        await vi.waitFor(() => expect(router.status.get("a--1b")?.value).toBe("loading"));
        router.finish();
        expect(await next).toMatchObject({ ok: true });
      }
    }
    expect(service.refusal("a:1b")).toBe("");
    expect(service.state().models[0]).toMatchObject({ state: "loaded", reason: "" });
  });

  it("answers 'stopped' and nothing else when Stop comes in the middle of a load", async () => {
    put("a:1b");
    const { service, router } = make(inRealTime);
    router.slow = true;
    const load = service.ensure("a:1b");
    await vi.waitFor(() => expect(router.status.get("a--1b")?.value).toBe("loading"));
    await service.stop("everything is stopped");
    expect(await load).toMatchObject({ ok: false, stopped: true, reason: "everything is stopped" });
    expect(service.state().last).toBeNull();
  });

  it("is only stopped, and not at fault, once Stop everything has ended", async () => {
    put("a:1b");
    let halted = false;
    const { service } = make({ halted: () => halted });
    await service.ensure("a:1b");
    halted = true;
    await service.stop("everything is stopped");
    expect(await service.start()).toMatchObject({ ok: false });
    expect(service.state()).toMatchObject({ running: false, reason: "everything is stopped" });
    halted = false;
    await service.settle();
    expect(service.state()).toMatchObject({ running: false, reason: "" });
  });

  it("does not change the settings of a model while it loads", async () => {
    put("a:1b");
    let ctx = 8192;
    const { service, router } = make({ ...inRealTime, ctxOf: () => ctx });
    router.slow = true;
    const load = service.ensure("a:1b");
    await vi.waitFor(() => expect(router.status.get("a--1b")?.value).toBe("loading"));
    ctx = 4096;
    await service.settle();
    expect(router.preset()).toContain("ctx-size = 8192");
    router.finish();
    expect(await load).toMatchObject({ ok: true });
  });

  it("leaves a program that never comes up alone for a while, so not every turn waits for it", async () => {
    put("a:1b");
    const { service, router } = make({
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
      startLimitMs: 10,
    });
    for (let round = 0; round < 3; round += 1)
      expect(await service.ensure("a:1b")).toMatchObject({ ok: false });
    expect(router.spawned).toBe(3);
    expect((await service.ensure("a:1b")).reason).toMatch(
      /tries again in a few minutes|did not answer/,
    );
    expect(router.spawned).toBe(3);
    expect(service.serves("a:1b")).toBe(false);
  });

  it("measures a model's own draft head with and without it, and keeps no trace of the try", async () => {
    put("a:1b");
    const { service, router } = make();
    const presets: string[] = [];
    for (const depth of [0, 2]) {
      expect(await service.speedWithDraft("a:1b", depth, "x")).toBe(20);
      presets.push(router.preset());
    }
    expect(presets[0]).not.toContain("spec-type");
    expect(presets[1]).toMatch(/spec-type = draft-mtp\nspec-draft-n-max = 2/);
    await service.unload("a:1b");
    await service.ensure("a:1b");
    expect(router.preset()).not.toContain("spec-type");
  });
});

describe("a model it cannot run", () => {
  const ARCH = [
    "0.00.033 E llama_model_load: error loading model: unknown model architecture: 'llamz'",
    "0.00.034 E llama_model_load_from_file_impl: failed to load model",
  ];

  it("is remembered with its reason, over a restart, and lifted by another build, another file or the owner", async () => {
    put("a:1b");
    const first = make();
    first.router.broken.set("a--1b", ARCH);
    const got = await first.service.ensure("a:1b");
    expect(got).toMatchObject({
      ok: false,
      tried: true,
      reason: "unknown model architecture: 'llamz'",
    });
    expect(await first.service.ensure("a:1b")).not.toHaveProperty("tried");
    expect(first.router.asked("/models/load")).toHaveLength(1);
    expect(first.service.route("a:1b")).toBeNull();
    expect(first.service.state().models[0]).toMatchObject({ state: "failed", runner: "ollama" });

    const later = make();
    await later.service.refreshFiles();
    expect(later.service.serves("a:1b")).toBe(false);
    later.engine.entry.tag = "b14000";
    clock += 60_000;
    expect(later.service.serves("a:1b")).toBe(true);
    later.engine.entry.tag = "b13636";
    clock += 60_000;
    expect(later.service.serves("a:1b")).toBe(false);
    expect(await later.service.retry("a:1b")).toMatchObject({ ok: true });
    expect(later.service.serves("a:1b")).toBe(true);
  });

  it("is no verdict when the memory was short or the load failed for another reason: three in a row pause it", async () => {
    put("a:1b");
    const { service, router } = make();
    router.broken.set("a--1b", [
      "0.1 E ggml_backend_cuda: failed to allocate CUDA0 buffer of size 99",
      "0.1 E llama_model_load: error loading model: unable to allocate CUDA0 buffer",
    ]);
    for (let n = 0; n < 3; n += 1) {
      expect(service.serves("a:1b") || n === 0).toBe(true);
      expect(await service.ensure("a:1b")).toMatchObject({ ok: false, kind: "memory" });
    }
    expect(service.serves("a:1b")).toBe(false);
    expect(existsSync(path.join(root, "runtime/llama/verdicts.json"))).toBe(false);
    clock += 6 * 60_000;
    router.broken.clear();
    expect(await service.ensure("a:1b")).toMatchObject({ ok: true });
  });

  it("whose file is gone leaves the list without a verdict", async () => {
    const row = put("a:1b");
    const { service, router } = make();
    await service.start();
    rmSync(row.model);
    router.broken.set("a--1b", [
      "0.1 E gguf_init_from_file: failed to open GGUF file (No such file)",
    ]);
    expect(await service.ensure("a:1b")).toMatchObject({
      ok: false,
      reason: "its file is gone from this PC",
    });
    expect(service.state().models).toEqual([]);
  });

  it("is told in plain words without the folders of the owner's PC", () => {
    expect(
      readFailure([
        "0.0 E gguf_init_from_file: failed to open GGUF file '/home/him/models/secret/x.gguf' (No such file)",
      ]).reason,
    ).not.toMatch(/home|secret/);
    expect(readFailure([], 3)).toEqual({
      kind: "other",
      reason: "its process ended while loading (3)",
    });
  });
});

describe("a server that ends by itself", () => {
  it("sends turns to the next runner at once, comes back on the same address, and loads the held model again", async () => {
    put("a:1b");
    const rewarm = vi.fn(async () => undefined);
    const { service, router } = make({ isPinned: () => true, rewarm });
    await service.ensure("a:1b");
    const before = service.route("a:1b");
    const tables: string[] = [];
    service.onChange(() => tables.push(service.kernelTable().base));
    router.die(9);
    expect(service.route("a:1b")).toBeNull();
    await vi.waitFor(() => expect(rewarm).toHaveBeenCalledWith("a:1b"));
    expect(service.route("a:1b")).toMatchObject({ base: before.base, key: before.key });
    expect(tables[0]).toBe("");
    expect(tables.at(-1)).toBe(before.base);
  });

  it("is left alone after three in a row, and Stop everything never brings it back", async () => {
    put("a:1b");
    const { service, router } = make();
    for (let n = 1; n <= 3; n += 1) {
      await service.start();
      router.die(1);
      if (n < 3) await vi.waitFor(() => expect(service.isRunning()).toBe(true));
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(service.isRunning()).toBe(false);
    expect(service.serves("a:1b")).toBe(false);
    clock += 6 * 60_000;
    expect(await service.ensure("a:1b")).toMatchObject({ ok: true });
    await service.stop();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(service.isRunning()).toBe(false);
  });

  it("makes room for a newer build only when no model is in memory", async () => {
    put("a:1b");
    const { service, router, engine } = make();
    await service.ensure("a:1b");
    engine.bin = "/x/b14000/llama-server";
    engine.entry.tag = "b14000";
    await service.filesChanged();
    expect(router.spawned).toBe(1);
    await service.unload("a:1b");
    expect(router.spawned).toBe(2);
    expect(service.state()).toMatchObject({ tag: "b14000", running: true });
  });
});

describe("the owner's say", () => {
  it("switches it off, stops it with everything, and may give one model to Ollama", async () => {
    put("a:1b");
    put("b:1b");
    let on = true;
    let halted = false;
    const { service, router } = make({
      enabled: () => on,
      halted: () => halted,
      pickOf: (tag: string) => (tag === "b:1b" ? "ollama" : ""),
    });
    await service.ensure("a:1b");
    expect(service.refusal("b:1b")).toBe("you chose Ollama for it");
    expect(Object.keys(service.kernelTable().models)).toEqual(["a:1b"]);
    halted = true;
    await service.settle();
    expect(router.loaded()).toEqual([]);
    expect(await service.ensure("a:1b")).toMatchObject({
      ok: false,
      reason: "everything is stopped",
    });
    halted = false;
    on = false;
    expect(service.serves("a:1b")).toBe(false);
    expect(router.spawned).toBe(1);
  });
});
