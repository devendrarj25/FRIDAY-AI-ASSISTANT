/**
 * The words for the runners (src/lib/friday/runners-view.ts), the runner items of a model row, and what FRIDAY says and
 * does about her runners from chat. Pure, with an injected desktop bridge: no engine and no network.
 */
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunnerModel, RunnersState } from "../../src/lib/friday/desktop";
import { modelCatalog } from "../../src/lib/friday/model-catalog";
import { runnerFor, ruleOf } from "../../src/lib/friday/model-runners";
import { downloadSources } from "../../src/lib/friday/model-sources";
import {
  answerModelsQuestion,
  parseRuntimeRequest,
  runRuntimeRequest,
  setRuntimeBridgeForTests,
  type ModelsView,
} from "../../src/lib/friday/models-command";
import {
  loadedRows,
  nextRunnerPick,
  planInstalledMenu,
  planRunnerItems,
  type InstalledPlanInput,
} from "../../src/lib/friday/models-local";
import { attentionItems, type AttentionInput } from "../../src/lib/friday/models-strip";
import { preferences } from "../../src/lib/friday/preferences";
import {
  buildWords,
  canRetryMain,
  inChainOrder,
  mainRunnerFault,
  mainRunnerLive,
  mainRunnerView,
  placeOf,
  runnerRowOf,
  runnersLine,
  runsOnLine,
  stepInLine,
  stoppedWorthSaying,
} from "../../src/lib/friday/runners-view";
import { resetRunnersForTest } from "../../src/lib/friday/use-runners";

const require_ = createRequire(import.meta.url);
const imports = require_("../../electron/model-import.cjs");
const table = require_("../../config/model-runners.json");

const gemma: RunnerModel = {
  tag: "gemma4:e4b-it-qat",
  state: "loaded",
  runner: "llamacpp",
  placement: "hybrid",
  sizeGb: 4.2,
  choices: ["llamacpp", "ollama"],
};
const odd: RunnerModel = {
  tag: "odd:7b",
  state: "failed",
  runner: "ollama",
  reason: "llama.cpp does not know its architecture.",
  choices: ["ollama", "llamacpp"],
};
const base: RunnersState = {
  main: "llamacpp",
  enabled: true,
  llamacpp: {
    installed: true,
    tag: "b13636",
    backend: "cuda-13.5",
    running: true,
    reason: null,
    models: [gemma, odd],
  },
  chain: [
    { id: "llamacpp", installed: true, running: true },
    { id: "ollama", installed: true, running: false },
    { id: "transformers", installed: false, running: false },
  ],
  last: null,
};
const main = (patch: Partial<RunnersState["llamacpp"]>, rest: Partial<RunnersState> = {}) => ({
  ...base,
  ...rest,
  llamacpp: { ...base.llamacpp, ...patch },
});

describe("one model", () => {
  it("is found by its tag under every prefix a tag travels with", () => {
    for (const id of [
      "gemma4:e4b-it-qat",
      "ollama:gemma4:e4b-it-qat",
      "own:ollama:Gemma4:E4B-it-qat",
    ])
      expect(runnerRowOf(base, id)?.tag, id).toBe("gemma4:e4b-it-qat");
    expect(runnerRowOf(base, "gemma4:e2b")).toBeNull();
    expect(runnerRowOf(null, "gemma4:e4b-it-qat")).toBeNull();
  });

  it("says where it runs, and why when that is not the main runner", () => {
    expect(runsOnLine(gemma)).toBe(
      "Runs on llama.cpp, split between the graphics card and the processor",
    );
    expect(runsOnLine({ ...gemma, state: "ready" })).toBe("Runs on llama.cpp");
    expect(runsOnLine(odd)).toBe("Runs on Ollama: llama.cpp does not know its architecture");
    expect(runsOnLine({ ...odd, pick: "ollama" })).toBe("Runs on Ollama: your choice");
    expect(placeOf(null)).toBe("");
  });

  it("offers the other runner that fits, and another try only after a failure he did not choose", () => {
    expect(planRunnerItems(gemma)).toEqual([{ id: "runner", label: "Run on Ollama" }]);
    expect(nextRunnerPick(gemma)).toBe("ollama");
    expect(planRunnerItems(odd).map((item) => item.label)).toEqual([
      "Run on llama.cpp",
      "Try llama.cpp again",
    ]);
    expect(nextRunnerPick(odd)).toBe("");
    expect(canRetryMain({ ...odd, pick: "ollama" })).toBe(false);
    // One runner reads this file: nothing to choose.
    expect(planRunnerItems({ ...gemma, choices: ["llamacpp"] })).toEqual([]);
    expect(planRunnerItems({ tag: "x", state: "ready", runner: "onnx" })).toEqual([]);
  });

  it("says in the delete question that a file of Ollama's folder leaves Ollama too", () => {
    const plan = (source: string): InstalledPlanInput => ({
      spec: { id: "a", name: "A", category: "Chat", url: "" },
      status: "Installed",
      downloading: false,
      loaded: false,
      keptLoaded: false,
      keepSupported: true,
      bridge: "desktop",
      hasTag: true,
      canProbe: true,
      chat: null,
      runnerStopped: false,
      hidden: false,
      voiceStack: false,
      served: { ...gemma, source },
    });
    const ask = (source: string) =>
      planInstalledMenu(plan(source)).find((item) => item.id === "delete")?.ask;
    expect(ask("ollama")).toContain("removed from Ollama too");
    expect(ask("friday")).toBeUndefined();
  });

  it("shows the runner and the real place in Live Runtime, not a guess from the sizes", () => {
    const rows = loadedRows({
      runtimes: [{ modelId: "g", state: "Running", vramGb: 4.2, ramGb: 0, tokensPerSec: 0 }],
      resident: [],
      keptIds: [],
      nameOf: (id) => id,
      ctxOf: () => 0,
      servedOf: () => gemma,
      matchResident: () => null,
      isKnownResident: () => true,
    });
    expect(rows[0]).toMatchObject({ runner: "llama.cpp", device: "GPU + CPU" });
  });
});

describe("the main runner", () => {
  it("reads every state of the server as a different thing", () => {
    expect(mainRunnerView(base)).toMatchObject({
      label: "Running",
      build: "b13636 · NVIDIA build (CUDA)",
      line: "1 model in memory.",
    });
    expect(mainRunnerView(main({ models: [] })).line).toContain("No model in memory");
    expect(mainRunnerView(main({ running: false }))).toMatchObject({ label: "Ready" });
    expect(mainRunnerView(main({}, { enabled: false }))).toMatchObject({ label: "Off" });
    expect(mainRunnerView(main({ running: false, needsUpdate: true, reason: "x" })).label).toBe(
      "Needs an update",
    );
    expect(mainRunnerView(main({ running: false, reason: "the port was refused" }))).toMatchObject({
      label: "Did not start",
      line: "the port was refused. Until it starts, Ollama serves your models.",
    });
    // Nobody stands in where Ollama is not on this PC, and the page does not pretend it.
    const alone = { chain: base.chain.map((one) => ({ ...one, installed: false })) };
    for (const patch of [{ installed: false }, { running: false, reason: "x" }])
      expect(mainRunnerView(main(patch, alone)).line).toMatch(/no local model can answer/);
    expect(mainRunnerView(main({ running: false, starting: true })).label).toBe("Starting");
    const halted = main({ running: false, reason: "everything is stopped" });
    expect(mainRunnerView(halted)).toMatchObject({
      label: "Off",
      line: expect.stringContaining("until you resume"),
    });
    expect(mainRunnerFault(halted)).toBeNull();
    expect(mainRunnerView(main({ installed: false, running: false }))).toMatchObject({
      label: "Not installed",
      build: "",
    });
    expect(buildWords("vulkan")).toBe("Vulkan build");
    expect(buildWords("cpu")).toBe("processor build");
  });

  it("gives the launcher tile the same state", () => {
    expect(mainRunnerLive(base).state).toBe("serving");
    expect(mainRunnerLive(main({ models: [] })).state).toBe("not-loaded");
    expect(mainRunnerLive(main({ running: false }))).toMatchObject({
      state: "runner-stopped",
      canStart: true,
    });
    expect(mainRunnerLive(main({ installed: false, running: false })).state).toBe(
      "runner-not-installed",
    );
  });

  it("needs the owner only when it cannot serve, and a stopped Ollama only then", () => {
    const stopped = ["llamacpp", "ollama", "jan"].map((id) => ({ id }));
    const ids = (state: RunnersState | null) => stoppedWorthSaying(stopped, state).map((o) => o.id);
    expect(mainRunnerFault(main({ running: false }))).toBeNull();
    expect(ids(main({ running: false }))).toEqual(["jan"]);
    const missing = main({ installed: false, running: false });
    expect(mainRunnerFault(missing)?.text).toBe("llama.cpp is not installed");
    expect(ids(missing)).toEqual(["ollama", "jan"]);
    expect(mainRunnerFault(main({}, { enabled: false }))).toBeNull();
    expect(ids(null)).toEqual(["llamacpp", "ollama", "jan"]);
    const items = attentionItems({
      bridge: true,
      registryLoaded: true,
      noChatModel: false,
      noCloudProvider: false,
      runnersStopped: [],
      mainRunner: mainRunnerFault(missing),
      keyProblems: [],
      quarantined: 0,
      cooling: 0,
      voiceNotReady: [],
      pricingAgeMs: null,
      updates: 0,
    } satisfies AttentionInput);
    expect(items).toMatchObject([
      { id: "main-runner", fix: { target: { section: "local", open: "engines" } } },
    ]);
  });

  it("stands first in every list of runners, and the others keep their order behind the chain", () => {
    const ids = ["lmstudio", "transformers", "jan", "ollama", "llamacpp"].map((id) => ({ id }));
    expect(inChainOrder(ids).map((one) => one.id)).toEqual([
      "llamacpp",
      "ollama",
      "transformers",
      "lmstudio",
      "jan",
    ]);
  });
});

describe("another runner stepped in", () => {
  const last = {
    tag: "odd:7b",
    from: "llamacpp",
    to: "ollama",
    reason: "could not load this model.",
    at: 500,
  };
  it("is said beside the answer it belongs to, and beside no other one", () => {
    expect(stepInLine(last, { modelId: "ollama:odd:7b", startedAt: 400 })).toBe(
      "Answered by Ollama: llama.cpp, could not load this model",
    );
    expect(stepInLine(last, { modelId: "ollama:odd:7b", startedAt: 600 })).toBe("");
    expect(stepInLine(last, { modelId: "groq:other", startedAt: 400 })).toBe("");
    expect(stepInLine(null, { startedAt: 0 })).toBe("");
  });
});

describe("the page and the main process read one table", () => {
  it("chooses the same rule for every format, kind and container", () => {
    for (const format of ["GGUF", "Safetensors", "PyTorch", "ONNX", "CTranslate2", "?"])
      for (const kind of Object.keys(table.kinds))
        for (const container of ["file", "folder"]) {
          const model = { format, kind, container };
          expect(ruleOf(model), JSON.stringify(model)).toEqual(imports.ruleFor(model));
        }
  });

  it("runs every GGUF and engine tag for chat on llama.cpp, with Ollama behind it", () => {
    const rows = modelCatalog.filter(
      (spec) => spec.kind === "local" && spec.provider === "ollama" && spec.category === "Chat",
    );
    expect(rows.length).toBeGreaterThan(3);
    for (const spec of rows)
      expect(runnerFor(spec), spec.id).toMatchObject({
        runner: "llamacpp",
        alternatives: ["ollama"],
        reason: "Runs on llama.cpp, or on Ollama if llama.cpp cannot run it.",
      });
  });

  it("takes the maker's own GGUF first, the registry second, and never a seeing model without its eyes", () => {
    const kinds = (id: string) =>
      downloadSources(modelCatalog.find((spec) => spec.id === id)!).map((source) =>
        source.kind === "hf-gguf" ? source.repo : source.kind,
      );
    expect(kinds("qwen3-8b").slice(0, 2)).toEqual(["Qwen/Qwen3-8B-GGUF", "ollama"]);
    // Only a third party publishes this one: the registry stays in front of it.
    expect(kinds("llama3.1-8b")[0]).toBe("ollama");
    for (const spec of modelCatalog) {
      const [first] = downloadSources(spec);
      if (first?.kind === "hf-gguf" && spec.caps.includes("vision"))
        expect(first.projector, spec.id).toMatch(/^mmproj/);
    }
  });
});

describe("runners from chat and voice", () => {
  const bridge = (over: Record<string, unknown> = {}) => {
    const api = {
      runnersState: vi.fn(async () => base),
      chooseRunner: vi.fn(async () => ({ ok: true })),
      ...over,
    };
    vi.stubGlobal("window", { friday: api });
    setRuntimeBridgeForTests({});
    return api;
  };
  beforeEach(() => resetRunnersForTest());
  afterEach(() => {
    vi.unstubAllGlobals();
    setRuntimeBridgeForTests(null);
    preferences.setToggle("llamaRunnerEnabled", true);
    resetRunnersForTest();
  });

  it.each([
    ["use llama.cpp first", { kind: "first-runner", engine: "llamacpp", name: "llama.cpp" }],
    [
      "llama.cpp ko main runner banao",
      { kind: "first-runner", engine: "llamacpp", name: "llama.cpp" },
    ],
    ["ollama ko pehle use karo", { kind: "first-runner", engine: "ollama", name: "Ollama" }],
    [
      "qwen ko ollama par chalao",
      { kind: "model-runner", model: "qwen", engine: "ollama", name: "Ollama" },
    ],
    [
      "run gemma4:e4b-it-qat on llama.cpp",
      {
        kind: "model-runner",
        model: "gemma4:e4b-it-qat",
        engine: "llamacpp",
        name: "llama.cpp",
      },
    ],
    // What already worked still means the same.
    ["llama.cpp band karo", { kind: "engine", op: "stop", engine: "llamacpp", name: "llama.cpp" }],
    ["onnx runner band karo", { kind: "engine", op: "stop", engine: "onnx", name: "ONNX runner" }],
    ["GPU use karo", { kind: "compute", compute: "gpu" }],
  ])("%s", (text, want) => expect(parseRuntimeRequest(text)).toEqual(want));

  it.each(["run the tests on my pc", "use chrome first", "gaana spotify par chalao"])(
    "is no runner command: %s",
    (text) => expect(parseRuntimeRequest(text)).toBeNull(),
  );

  it("switches which runner goes first through the one stored setting", async () => {
    bridge();
    await runRuntimeRequest({ kind: "first-runner", engine: "ollama", name: "Ollama" });
    expect(preferences.getSnapshot().toggles["llamaRunnerEnabled"]).toBe(false);
    await runRuntimeRequest({ kind: "first-runner", engine: "llamacpp", name: "llama.cpp" });
    expect(preferences.getSnapshot().toggles["llamaRunnerEnabled"]).toBe(true);
  });

  it("moves one model, and says why when it cannot", async () => {
    const api = bridge();
    const move = (model: string, engine: "llamacpp" | "ollama") =>
      runRuntimeRequest({
        kind: "model-runner",
        model,
        engine,
        name: engine === "ollama" ? "Ollama" : "llama.cpp",
      });
    expect(await move("gemma4", "ollama")).toBe(
      "gemma4:e4b-it-qat runs on Ollama from the next turn.",
    );
    expect(api.chooseRunner).toHaveBeenCalledWith("gemma4:e4b-it-qat", "ollama");
    await move("gemma4", "llamacpp");
    expect(api.chooseRunner).toHaveBeenLastCalledWith("gemma4:e4b-it-qat", "");
    expect(await move("nothing", "ollama")).toContain("no model called nothing");
    api.chooseRunner.mockResolvedValue({ ok: false, error: "it is answering now" } as never);
    expect(await move("gemma4", "ollama")).toBe(
      "gemma4:e4b-it-qat stays on llama.cpp: it is answering now.",
    );
  });

  it("answers which runner is the main one from the live state", () => {
    const view = { chain: base } as ModelsView;
    for (const ask of [
      "main runner kaunsa hai",
      "is llama.cpp running",
      "llama.cpp chal raha hai kya",
    ])
      expect(answerModelsQuestion(ask, view), ask).toBe(runnersLine(base));
    expect(runnersLine(base)).toBe(
      "My main runner is llama.cpp (b13636 · NVIDIA build (CUDA)): running. 1 model in memory. " +
        "In memory: gemma4:e4b-it-qat (GPU + CPU). Behind it: Ollama, for what it cannot run.",
    );
  });
});
