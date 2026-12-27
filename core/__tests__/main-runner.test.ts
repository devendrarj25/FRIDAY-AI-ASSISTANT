/**
 * The main runner joined to the app (electron/main-runner.cjs) and to electron/models.cjs: one name a model whichever
 * program serves it, the kernel told of every change and never of the key in a page, Ollama as the way on, and the two
 * runner tables saying the same.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const read = (file: string) => readFileSync(path.join(__dirname, "../..", file), "utf8");
const files = require_("../../electron/chat-files.cjs");
const models = require_("../../electron/models.cjs");
const { createMainRunner, modelsAtOnce } = require_("../../electron/main-runner.cjs");
const { createEmbedServer, serverArgs } = require_("../../electron/embed-server.cjs");
const { bootEngines, measuredResidents } = require_("../../electron/model-residency.cjs");
const { createRunnerAdapters } = require_("../../electron/runner-adapters.cjs");

let root = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "friday-main-runner-"));
});
afterEach(() => {
  models.setMainRunner(null);
  models.setOnnxRunner(null);
  rmSync(root, { recursive: true, force: true });
});

type Row = Record<string, unknown> & { tag: string };

/** A service that says what it is told to, with the shape of electron/llama-service.cjs. */
function fakeService(rows: Row[] = []) {
  const listeners: (() => unknown)[] = [];
  const held = new Set<string>();
  const key = (tag: string) => files.tagKey(tag);
  const service = {
    held,
    refused: "" as string,
    answers: true,
    falls: [] as string[],
    unloaded: [] as string[],
    change: () => Promise.all(listeners.map((fn) => fn())),
    onChange: (fn: () => unknown) => listeners.push(fn),
    fileOf: (tag: string) => rows.find((row) => key(row.tag) === key(tag)) ?? null,
    isEmbedding: (row: Row) => row["kind"] === "embedding",
    serves: (tag: string) => !service.refused && Boolean(service.fileOf(tag)),
    refreshFiles: async () => new Map(rows.map((row) => [key(row.tag), row])),
    filesChanged: async () => undefined,
    residents: () => [...held].map((id) => ({ id, sizeGb: 2, vramGb: 1, runner: "llamacpp" })),
    running: async () => service.residents(),
    isRunning: () => true,
    ensure: async (tag: string) => {
      if (!service.serves(tag)) return { ok: false, reason: service.refused || "no file" };
      if (!service.answers) return { ok: false, tried: true, reason: "it did not load" };
      held.add(tag);
      return { ok: true, cold: true };
    },
    unload: async (tag: string) => {
      service.unloaded.push(tag);
      return { ok: true, held: held.delete(tag) };
    },
    test: async () => ({ ok: true, response: "ready", runner: "llamacpp" }),
    noteFallback: (tag: string) => service.falls.push(tag),
    failedInTurn: (tag: string, _why?: string, to: string | null = "ollama") =>
      to && service.falls.push(tag),
    state: () => ({
      enabled: true,
      installed: true,
      running: true,
      needsUpdate: false,
      models: [],
      last: null,
    }),
    kernelTable: () => ({
      base: "http://127.0.0.1:5000/v1",
      key: "fk-secret",
      models: Object.fromEntries(
        rows.map((row) => [key(row.tag), { name: "x", ctx: 8192, vision: false }]),
      ),
    }),
    stop: vi.fn(async () => true),
    settle: async () => true,
    start: async () => ({ ok: true }),
  };
  return service;
}

const row = (tag: string, more: Record<string, unknown> = {}): Row => ({
  tag,
  model: `/m/${tag}.gguf`,
  bytes: 2 * 1024 ** 3,
  kind: "chat",
  ...more,
});

function join(service: ReturnType<typeof fakeService>, over: Record<string, unknown> = {}) {
  const sent: { method: string; params: unknown }[] = [];
  const shown: { channel: string; payload: unknown }[] = [];
  const answers: Record<string, unknown>[] = [];
  const ollama = { online: true, models: [] as { id: string }[] };
  const startEngine = vi.fn(async () => ({ ok: true }));
  const runner = createMainRunner({
    models: {
      setMainRunner: () => undefined,
      chatPlanNow: () => null,
      ollamaNumCtx: () => 8192,
      ollamaDraftOptions: () => ({}),
      ollamaModels: async () => ollama,
      startEngine,
    },
    residency: { maxChatModels: () => 2, isPinned: () => false },
    leases: {
      runLoad: async (_lane: string, run: () => unknown) => ({ ran: true, value: await run() }),
    },
    root: () => root,
    enabled: () => true,
    governorStatus: () => ({ halted: false, leases: [] }),
    facts: () => ({ vramGb: 12, ramGb: 32 }),
    specOf: (id: string) => ({ id }),
    kernelRequest: async (method: string, params: unknown) => sent.push({ method, params }),
    answerKernel: (answer: Record<string, unknown>) => answers.push(answer),
    send: (channel: string, payload: unknown) => shown.push({ channel, payload }),
    createService: () => service,
    installed: (id: string) => id === "ollama",
    ...over,
  });
  return { runner, sent, shown, answers, ollama, startEngine };
}

describe("one order of runners", () => {
  const table = JSON.parse(read("config/model-runners.json"));
  const matrix = JSON.parse(read("config/runner-matrix.json"));

  it("is the same in both tables, on every kind of PC: llama.cpp, then Ollama, for every GGUF model", () => {
    const rule = table.rules.find(
      (r: { format?: string[]; kind?: string[] }) =>
        r.format?.includes("GGUF") && r.kind?.includes("chat"),
    );
    const chain = [rule.runner, ...rule.alternatives];
    expect(chain).toEqual(["llamacpp", "ollama"]);
    expect(rule.kind).toEqual(expect.arrayContaining(["chat", "vision", "embedding"]));
    const rows = matrix.matrix.filter((r: { format: string }) => r.format === "gguf");
    expect(rows.length).toBeGreaterThan(5);
    for (const r of rows) expect(r.prefer.slice(0, 2), `${r.task} on ${r.pc}`).toEqual(chain);
  });

  it("names a runner of the list for every rule", () => {
    for (const rule of table.rules)
      for (const id of [rule.runner, ...(rule.alternatives ?? [])].filter(Boolean))
        expect(Object.keys(table.runners)).toContain(id);
  });

  it("starts the main runner with the PC, and Ollama only where the main one cannot start", () => {
    const can = (...ids: string[]) => ids.map((id) => ({ id, canStart: true }));
    expect(bootEngines(can("ollama", "llamacpp", "lmstudio"))).toEqual({
      boot: ["llamacpp"],
      lazy: ["ollama", "lmstudio"],
    });
    expect(bootEngines(can("ollama")).boot).toEqual(["ollama"]);
  });
});

describe("how many models at once", () => {
  it("is one where memory is one narrow place, else the number of the PC's tier", () => {
    expect(modelsAtOnce({ vramGb: 0, tierMax: 3 })).toBe(1);
    expect(modelsAtOnce({ vramGb: 8, tierMax: 3 })).toBe(1);
    expect(modelsAtOnce({ vramGb: 12, placement: "hybrid", tierMax: 3 })).toBe(1);
    expect(modelsAtOnce({ vramGb: 24, placement: "gpu", tierMax: 3 })).toBe(3);
  });
});

describe("the kernel", () => {
  it("is told of a change once, and again when it is a new one", async () => {
    const service = fakeService([row("a:1b")]);
    const { runner, sent, shown } = join(service);
    await service.change();
    await service.change();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: "runner.sync", params: { key: "fk-secret" } });
    await runner.onKernelReady();
    expect(sent).toHaveLength(2);
    // The pages see the state, never the key or the address.
    expect(shown.every((entry) => entry.channel === "runners:changed")).toBe(true);
    expect(JSON.stringify(shown)).not.toMatch(/fk-secret|127\.0\.0\.1/);
  });

  it("gets a table it missed with the next change, and never holds a start up", async () => {
    const service = fakeService([row("a:1b")]);
    let up = false;
    const tries = vi.fn(async () => {
      if (!up) throw new Error("not ready");
    });
    join(service, { kernelRequest: tries });
    await service.change();
    up = true;
    await service.change();
    await service.change();
    expect(tries).toHaveBeenCalledTimes(2);
    const slow = fakeService([row("b:1b")]);
    join(slow, { kernelRequest: () => new Promise(() => undefined), kernelWaitMs: 5 });
    await slow.change();
  });

  it("is given Ollama when llama.cpp failed inside a turn: started when it is down, refused when it has no such model", async () => {
    const service = fakeService([row("a:1b")]);
    const { runner, answers, ollama, startEngine } = join(service);
    ollama.models = [{ id: "a:1b" }];
    await runner.answerAsk({ id: "1", kind: "fallback", tag: "a:1b", reason: "HTTP 500" });
    expect(answers.at(-1)).toEqual({ askId: "1", ok: true });
    expect(startEngine).not.toHaveBeenCalled();
    expect(service.falls).toEqual(["a:1b"]);
    ollama.online = false;
    startEngine.mockImplementation(async () => {
      ollama.online = true;
      return { ok: true };
    });
    await runner.answerAsk({ id: "2", kind: "fallback", tag: "a:1b" });
    expect(startEngine).toHaveBeenCalledWith("ollama");
    expect(answers.at(-1)).toEqual({ askId: "2", ok: true });
    await runner.answerAsk({ id: "3", kind: "fallback", tag: "b:1b" });
    expect(answers.at(-1)).toMatchObject({ askId: "3", ok: false });
    await runner.answerAsk({ id: "4", kind: "else", tag: "b:1b" });
    expect(answers.at(-1)).toMatchObject({ ok: false });
  });

  it("is told to ask llama.cpp again when nobody else has the model, and gets the table back it took apart", async () => {
    const service = fakeService([row("only:1b")]);
    const lanes: string[] = [];
    const { runner, sent, answers } = join(service, {
      leases: {
        runLoad: async (lane: string, run: () => unknown) => {
          lanes.push(lane);
          return { ran: true, value: await run() };
        },
      },
    });
    await service.change();
    const before = sent.length;
    await runner.answerAsk({ id: "1", kind: "fallback", tag: "only:1b", reason: "HTTP 500" });
    expect(answers.at(-1)).toEqual({ askId: "1", ok: false, again: true });
    expect(service.held.has("only:1b")).toBe(true);
    expect(service.falls).toEqual([]);
    expect(lanes).toEqual(["voice"]);
    // The same table, sent once more: the kernel dropped this model when it failed.
    expect(sent.length).toBe(before + 1);
    service.answers = false;
    await runner.answerAsk({ id: "2", kind: "fallback", tag: "only:1b" });
    expect(answers.at(-1)).toMatchObject({ askId: "2", ok: false });
    expect(answers.at(-1)).not.toHaveProperty("again");
  });

  it("gets no runner at all while everything is stopped", async () => {
    const { runner, answers } = join(fakeService(), { governorStatus: () => ({ halted: true }) });
    await runner.answerAsk({ id: "1", kind: "embed", tag: "bge-m3" });
    expect(answers).toEqual([{ askId: "1", ok: false, reason: "everything is stopped" }]);
  });
});

describe("a memory model", () => {
  it("has a server of its own, off the card without room, and a chat model is never opened as one", async () => {
    const file = path.join(root, "bge.gguf");
    writeFileSync(file, "x");
    const service = fakeService([
      row("bge-m3", { kind: "embedding", model: file }),
      row("chat:1b"),
    ]);
    const asked: { file: string; card: boolean }[] = [];
    let free = 1000;
    const { runner } = join(service, {
      freeVramMb: () => free,
      createEmbedder: (deps: { fileOf: (tag: string) => string; onCard: () => boolean }) => ({
        open: async (tag: string) => {
          asked.push({ file: deps.fileOf(tag), card: deps.onCard() });
          return { ok: true, base: "http://127.0.0.1:6000/v1", key: "k" };
        },
        stop: () => undefined,
      }),
    });
    await runner.answerAsk({ id: "1", kind: "embed", tag: "bge-m3" });
    free = 9000;
    await runner.answerAsk({ id: "2", kind: "embed", tag: "chat:1b" });
    expect(asked).toEqual([
      { file, card: false },
      { file: "", card: true },
    ]);
    expect(serverArgs("/m.gguf", 5, 2).join(" ")).toMatch(
      /--embeddings --host 127\.0\.0\.1.*-ngl 0 --device none/,
    );
    // A small card is the chat model's, however empty it is this moment.
    const small = join(service, {
      facts: () => ({ vramGb: 6, ramGb: 16 }),
      freeVramMb: () => 5500,
      createEmbedder: (deps: { onCard: () => boolean }) => ({
        open: async () => ({ ok: true, card: deps.onCard() }),
        stop: () => undefined,
      }),
    });
    await small.runner.answerAsk({ id: "3", kind: "embed", tag: "bge-m3" });
    expect(small.answers.at(-1)).toMatchObject({ card: false });
    expect(serverArgs("/m.gguf", 5, 2, true).join(" ")).toContain("-ngl 99");
    const none = createEmbedServer({ root: () => root, fileOf: () => "" });
    expect(await none.open("bge-m3")).toMatchObject({ ok: false });
  });
});

describe("electron/models.cjs", () => {
  const closed = { online: false, models: [] };

  it("lists one row a tag: what llama.cpp serves stays usable while Ollama is closed", () => {
    const held = [
      { name: "a:1b", size: 5 },
      { name: "ollama-only:1b", size: 5 },
    ];
    const list = models.ollamaProviderModels(closed, {
      held,
      files: [row("a:1b"), row("mine:1b", { contextLength: 4096 }), row("broken:1b")],
      serves: (tag: string) => tag === "a:1b" || tag === "mine:1b",
    });
    const seen = Object.fromEntries(
      list.map((m: { id: string; runner?: string; offline?: boolean }) => [
        m.id,
        [m.runner, m.offline],
      ]),
    );
    expect(seen).toEqual({
      "a:1b": ["llamacpp", undefined],
      "ollama-only:1b": [undefined, true],
      "mine:1b": ["llamacpp", undefined],
    });
  });

  it("warms through llama.cpp, unloads wherever it is held, and reports both runners as one list", async () => {
    const service = fakeService([row("a:1b")]);
    models.setMainRunner(service);
    expect(await models.ollamaWarm("a:1b", "5m")).toMatchObject({ ok: true, runner: "llamacpp" });
    const running = await models.ollamaRunning();
    expect(running).toMatchObject({ ok: true });
    expect(running.models[0]).toMatchObject({ id: "a:1b", runner: "llamacpp" });
    expect(await models.ollamaUnload("a:1b")).toEqual({ ok: true });
    expect(service.held.size).toBe(0);
    expect(models.mainRunnerServes("a:1b")).toBe(true);
    service.refused = "llama.cpp is switched off in Settings";
    expect(models.mainRunnerServes("a:1b")).toBe(false);
  });

  it("never lets Ollama load a model whose load was called off", async () => {
    const service = fakeService([row("a:1b")]);
    service.ensure = async () => ({ ok: false, stopped: true, reason: "everything is stopped" });
    models.setMainRunner(service);
    const start = vi.spyOn(globalThis, "fetch");
    expect(await models.ollamaWarm("a:1b", "5m")).toMatchObject({
      ok: false,
      error: "everything is stopped",
    });
    expect(start.mock.calls.filter(([url]) => String(url).includes("/api/generate"))).toEqual([]);
    start.mockRestore();
    expect(service.falls).toEqual([]);
  });

  it("deletes the files FRIDAY fetched and leaves an own model's file alone", async () => {
    const service = fakeService();
    models.setMainRunner(service);
    const paths = require_("../../electron/friday-paths.cjs");
    const spy = vi.spyOn(paths, "root").mockReturnValue(root);
    const dir = files.folderOf(root, "hers:1b");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "m.gguf"), "abc");
    files.writeRecord(root, "hers:1b", { file: "m.gguf", size: 3 });
    expect(await models.ollamaDelete("hers:1b")).toEqual({ ok: true });
    expect(service.unloaded).toEqual(["hers:1b"]);
    expect(files.find("hers:1b", { root, env: {}, homeDir: root })).toBeNull();
    spy.mockRestore();
  });
});

describe("the name an answer carries", () => {
  it("is the program that served it, under the same id", () => {
    const router = require_("../../electron/model-router.cjs");
    const winner = (runner: string) => ({
      id: "ollama:a:1b",
      type: "local",
      provider: "ollama",
      meta: {
        providerId: "ollama",
        providerName: "Ollama",
        modelName: "a:1b",
        kind: "local",
        runner,
      },
    });
    expect(router.formatAnsweredBy({ winner: winner("llamacpp") })).toMatchObject({
      modelId: "ollama:a:1b",
      display: "llama.cpp · a:1b",
    });
    expect(router.formatAnsweredBy({ winner: winner("ollama") }).display).toBe("Ollama · a:1b");
  });
});

describe("the other owners of a model", () => {
  it("book it once, under its tag, whichever list names it", () => {
    const { rows } = measuredResidents({
      ollama: { ok: true, models: [{ id: "a:1b", sizeGb: 2, vramGb: 1, runner: "llamacpp" }] },
      runners: {
        runners: [
          {
            id: "llamacpp",
            running: true,
            lastProbeAt: 1000,
            resident: [
              { id: "a:1b", sizeMb: 2048, state: "ready" },
              { id: "his.gguf", sizeMb: 100, state: "ready" },
            ],
          },
        ],
      },
      now: 1000,
    });
    expect(rows.map((r: { spec: { id: string } }) => r.spec.id)).toEqual(["a:1b", "his.gguf"]);
  });

  it("load and unload it through the runner manager, each runner showing only its own", async () => {
    const service = fakeService([row("a:1b")]);
    const running = [
      { id: "a:1b", sizeGb: 2, vramGb: 2, runner: "llamacpp" },
      { id: "b:1b", sizeGb: 1, vramGb: 0 },
    ];
    const adapters = createRunnerAdapters({
      models: {
        ENGINE_CONTROL: { ollama: {}, llamacpp: {} },
        mainRunnerServes: service.serves,
        ollamaWarm: async () => ({ ok: true, runner: "llamacpp" }),
        ollamaUnload: async () => ({ ok: true }),
        ollamaRunning: async () => ({ ok: true, models: running }),
        localEngine: async () => ({ online: false }),
      },
    });
    expect(await adapters.llamacpp.loadModel({ model: { id: "a:1b" } })).toEqual({ ok: true });
    expect((await adapters.llamacpp.loadModel({ model: { id: "zzz" } })).ok).toBe(false);
    expect(await adapters.llamacpp.loaded()).toMatchObject([{ id: "a:1b", placement: "gpu" }]);
    expect(await adapters.ollama.loaded()).toMatchObject([{ id: "b:1b", placement: "cpu" }]);
  });
});

describe("a finished download", () => {
  it("becomes a model with a tag where it lies, and says whether llama.cpp takes it", async () => {
    const service = fakeService();
    const { runner } = join(service);
    const dir = path.join(root, "models", "my-model");
    mkdirSync(dir, { recursive: true });
    for (const name of ["m.gguf", "mmproj.gguf"]) writeFileSync(path.join(dir, name), "abc");
    const parts = { mmproj: path.join(dir, "mmproj.gguf"), sha256: "a".repeat(64) };
    expect(await runner.adopt("my-model", path.join(dir, "m.gguf"), parts)).toEqual({ ok: false });
    expect(files.find("my-model", { root, env: {}, homeDir: root })).toMatchObject({
      source: "friday",
      mmproj: parts.mmproj,
      bytes: 6,
    });
    service.serves = () => true;
    expect(await runner.adopt("my-model", path.join(dir, "m.gguf"))).toEqual({ ok: true });
  });
});

describe("the wiring in the main process", () => {
  const main = read("electron/main.cjs");

  it("is on unless the owner switched it off, and Core keeps its own switch", () => {
    expect(main).toContain('ownerPrefToggle("llamaRunnerEnabled", true) !== false');
    expect(main).toContain('ownerPrefToggle("brainCoreEnabled", false)');
  });

  it("never lets a page point the kernel at a server", () => {
    const { KERNEL_METHODS } = require_("../../electron/kernel-methods.cjs");
    expect(KERNEL_METHODS).not.toContain("runner.sync");
    expect(KERNEL_METHODS).not.toContain("runner.decide");
  });

  it("answers the kernel, gives a new kernel the table, and stops with everything", () => {
    expect(main).toContain('message.type === "runner.ask") void mainRunner.answerAsk');
    expect(main).toContain("void mainRunner.onKernelReady();");
    expect(main).toMatch(/governorHalt\.hook = [\s\S]{0,300}mainRunner\.halt\(\)/);
    for (const channel of ["runners:state", "runners:retry", "runners:choose"]) {
      expect(main).toContain(`ipcMain.handle("${channel}"`);
      expect(read("electron/preload.cjs")).toContain(channel);
      expect(require_("../../electron/ipc-budget-table.cjs").CHANNEL_CLASS[channel]).toBe(
        // A test loads the model for real, which takes longer than a quick call may.
        channel === "runners:retry" ? "long-job" : "quick",
      );
    }
  });
});
