// @vitest-environment jsdom
/**
 * The runners and engines that left the Install Manager are installed, updated and started from the Models page:
 * every engine id maps to a real installer package (no dead mapping), "More engines" lists the runtimes without a
 * launcher tile, and Install, Update and Start each need a second click; the second click is the owner's OK and goes
 * with the job as `consent`.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { byLabel, click, mount, settle, type Mounted } from "./helpers/dom-mount";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn() },
}));

import runnersFile from "../../config/local-runners.json";
import { catalog } from "../../src/lib/friday/catalog";
import { entryOf, installer, type Job } from "../../src/lib/friday/installer-engine";
import {
  ENGINE_IDS,
  engineInstallAction,
  engineOfPackage,
  moreEngineRows,
  runnerPackage,
} from "../../src/lib/friday/model-sections";
import { TILE_OF_ITS_OWN } from "../../src/lib/friday/runners-view";
import { MoreEngines } from "../../src/components/friday/models/local/MoreEngines";
import { LocalRunners } from "../../src/components/friday/models/LocalRunners";
import { resetRunnerStatusForTest } from "../../src/components/friday/models/local/runner-flow-status";
import { resetEngineListForTest } from "../../src/components/friday/models/local/engine-list-status";
import { settledLine } from "../../src/components/friday/models/local/use-runner-flow";

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf8");
const TILE_IDS = runnersFile.runners.map((runner) => runner.id);

/** The engine ids electron/models.cjs starts and stops (its ENGINE_CONTROL keys). */
function engineControlIds(): string[] {
  const source = read("electron/models.cjs");
  const body = source.slice(
    source.indexOf("const ENGINE_CONTROL = {"),
    source.indexOf("\n};", source.indexOf("const ENGINE_CONTROL = {")),
  );
  return [...body.matchAll(/^ {2}([a-z0-9]+): \{/gm)].map((m) => m[1]!);
}

const fakeJob = (pkg: string, action: Job["action"]): Job => ({
  id: `job-${pkg}`,
  pkg,
  action,
  phase: "Queued",
  progress: 0,
  detail: "",
  bytesTotal: 0,
  bytesDone: 0,
  speedMbps: 0,
  etaSeconds: 0,
  targetVersion: "latest",
  startedAt: 0,
});

describe("engine id -> installer package", () => {
  it("maps only to packages the installer catalog has, from ids that are a tile or a startable engine", () => {
    const control = new Set(engineControlIds());
    expect(control.has("localai")).toBe(true);
    for (const id of ENGINE_IDS) {
      const pkg = runnerPackage(id);
      expect(entryOf(pkg), `${id} -> ${pkg}`).toBeDefined();
      // The ONNX runner is started by FRIDAY with the model that needs it; its tile stands among the runners.
      expect(
        TILE_IDS.includes(id) || control.has(id) || id === TILE_OF_ITS_OWN,
        `${id} is a tile or an engine`,
      ).toBe(true);
      expect(engineOfPackage(pkg)).toBe(id);
    }
  });

  it("gives every launcher tile with an installer catalog row its Install route", () => {
    const names = new Set(catalog.map((entry) => entry.pkg));
    for (const runner of runnersFile.runners) {
      const byName = names.has(runner.name) ? runner.name : "";
      if (byName) expect(runnerPackage(runner.id), runner.id).toBe(byName);
    }
    expect(runnerPackage("koboldcpp")).toBe("KoboldCpp");
    expect(runnerPackage("transformers")).toBe("Hugging Face runner");
    expect(runnerPackage("gpt4all")).toBe("");
  });
});

describe("moreEngineRows", () => {
  const entries = [
    { pkg: "Ollama", method: "winget" },
    { pkg: "vLLM", method: "pip" },
    { pkg: "LocalAI", method: "vendor" },
    { pkg: "Hugging Face CLI", method: "pip" },
    { pkg: "OpenAI", method: "api-key" },
    { pkg: "vLLM", method: "pip" },
  ];

  it("leaves out the tiles' packages and the cloud providers, and names the engine that starts each row", () => {
    const rows = moreEngineRows(entries, TILE_IDS);
    expect(rows).toEqual([
      { key: "vLLM", name: "vLLM", pkg: "vLLM", engineId: "vllm" },
      { key: "LocalAI", name: "LocalAI", pkg: "LocalAI", engineId: "localai" },
      {
        key: "Hugging Face CLI",
        name: "Hugging Face CLI",
        pkg: "Hugging Face CLI",
        engineId: null,
      },
    ]);
  });

  it("adds an engine the desktop reports that no tile and no catalog row covers, once", () => {
    const rows = moreEngineRows(entries, TILE_IDS, [
      { id: "ollama", name: "Ollama" },
      { id: "localai", name: "LocalAI" },
      { id: "mlx", name: "MLX-LM" },
      { id: "mlx", name: "MLX-LM" },
    ]);
    expect(rows.map((row) => row.key)).toEqual([
      "vLLM",
      "LocalAI",
      "Hugging Face CLI",
      "engine:mlx",
    ]);
    expect(rows.at(-1)).toEqual({ key: "engine:mlx", name: "MLX-LM", pkg: null, engineId: "mlx" });
  });

  it("covers every model-owned runtime of the real catalog that has no tile", () => {
    const keys = moreEngineRows(installer.modelEntries(), TILE_IDS).map((row) => row.key);
    expect(keys).toEqual(expect.arrayContaining(["vLLM", "LocalAI"]));
    for (const id of TILE_IDS) {
      const pkg = runnerPackage(id);
      if (pkg) expect(keys).not.toContain(pkg);
    }
  });
});

describe("engineInstallAction and settledLine", () => {
  it("offers Update over Install, and nothing for a row the scan has not read", () => {
    expect(engineInstallAction(["update", "repair", "uninstall"])).toBe("update");
    expect(engineInstallAction(["install"])).toBe("install");
    expect(engineInstallAction(["scan"])).toBeNull();
    expect(engineInstallAction(["repair", "uninstall"])).toBeNull();
  });

  it("says how the job ended, and a refusal is never read as installed", () => {
    expect(settledLine("vLLM", "install", { phase: "Done" })).toBe("vLLM installed.");
    expect(settledLine("vLLM", "update", { phase: "Done" })).toBe("vLLM updated.");
    expect(settledLine("vLLM", "install", { phase: "Failed", error: "no wheel" })).toBe(
      "failed: no wheel",
    );
    expect(settledLine("LocalAI", "install", { phase: "Manual", reason: "use Docker" })).toBe(
      "LocalAI needs a step of yours: use Docker",
    );
    expect(settledLine("vLLM", "update", { phase: "Needs OK" })).toContain("waits for your OK");
  });
});

describe("More engines (mounted)", () => {
  let view: Mounted | null = null;
  const holder = window as unknown as { friday?: unknown };

  beforeEach(() => {
    resetEngineListForTest();
  });
  afterEach(async () => {
    await view?.unmount();
    view = null;
    delete holder.friday;
    vi.restoreAllMocks();
    resetEngineListForTest();
  });

  it("queues nothing on the first Install click and sends the OK with the second", async () => {
    vi.spyOn(installer, "actionsOf").mockReturnValue({ actions: ["install"], note: null });
    const enqueue = vi.spyOn(installer, "enqueue").mockReturnValue(fakeJob("vLLM", "install"));
    vi.spyOn(installer, "whenSettled").mockResolvedValue({
      ...fakeJob("vLLM", "install"),
      phase: "Done",
    });
    view = await mount(createElement(MoreEngines));
    await settle(4);
    const root = view.container;
    expect(root.textContent).toContain("More engines");
    expect(root.textContent).toContain("whether an engine runs is read in the desktop app");

    await click(byLabel(root, "Install vLLM"));
    expect(enqueue).not.toHaveBeenCalled();
    expect(root.textContent).toContain("Click Install again to allow it");
    expect(byLabel(root, "Install vLLM")?.textContent).toBe("Confirm install");

    await click(byLabel(root, "Install vLLM"));
    await settle(4);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith("vLLM", "install", { consent: true });
    expect(root.textContent).toContain("vLLM installed.");
  });

  it("offers Update for an installed engine with a newer release, with the same two clicks", async () => {
    vi.spyOn(installer, "actionsOf").mockReturnValue({
      actions: ["update", "repair", "uninstall"],
      note: null,
    });
    const enqueue = vi.spyOn(installer, "enqueue").mockReturnValue(null);
    view = await mount(createElement(MoreEngines));
    await settle(4);
    const root = view.container;
    expect(byLabel(root, "Install LocalAI")).toBeNull();
    await click(byLabel(root, "Update LocalAI"));
    expect(enqueue).not.toHaveBeenCalled();
    expect(root.textContent).toContain("Click Update again to allow it");
    await click(byLabel(root, "Update LocalAI"));
    expect(enqueue).toHaveBeenCalledWith("LocalAI", "update", { consent: true });
    expect(root.textContent).toContain("LocalAI could not be queued.");
  });

  it("starts a stopped engine from the desktop only after the second click, and reads the list again", async () => {
    let running = false;
    const modelEngines = vi.fn(async () => [
      { id: "localai", name: "LocalAI", running, canStart: true, canStop: false, hint: null },
      { id: "ollama", name: "Ollama", running: false, canStart: true, canStop: false, hint: null },
    ]);
    const startModelEngine = vi.fn(async (id: string) => {
      running = true;
      return { ok: true, id };
    });
    holder.friday = { modelEngines, startModelEngine };
    view = await mount(createElement(MoreEngines));
    await settle(6);
    const root = view.container;
    // Ollama has its own tile: it is not listed again here.
    expect(byLabel(root, "Start Ollama")).toBeNull();
    expect(root.textContent).toContain("Stopped, ready to start");

    await click(byLabel(root, "Start LocalAI"));
    expect(startModelEngine).not.toHaveBeenCalled();
    expect(root.textContent).toContain("Click Start again to allow it");
    await click(byLabel(root, "Start LocalAI"));
    await settle(8);
    expect(startModelEngine).toHaveBeenCalledWith("localai");
    expect(modelEngines.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(
      root.querySelector('[data-more-engine="LocalAI"]')?.getAttribute("data-engine-running"),
    ).toBe("true");
  });

  it("tells an engine list that could not be read, with Retry", async () => {
    holder.friday = { modelEngines: vi.fn(async () => Promise.reject(new Error("bridge down"))) };
    view = await mount(createElement(MoreEngines));
    await settle(6);
    expect(view.container.textContent).toContain("The engines could not be read.");
    expect(view.container.textContent).toContain("Retry");
  });
});

describe("Runner tiles source pins", () => {
  it("shows Update on a tile from the installer's own row actions and mounts More engines once", () => {
    const runners = read("src/components/friday/models/LocalRunners.tsx");
    expect(runners).toContain('flow.install(runner, "update")');
    expect(runners).toContain("Confirm update");
    expect(runners).toContain("installer.actionsOf(entry)");
    expect(runners.match(/<MoreEngines \/>/g)).toHaveLength(1);
  });
});

describe("Runner tiles (mounted)", () => {
  let view: Mounted | null = null;
  const holder = window as unknown as { friday?: unknown };
  const runnerRow = (id: string, name: string, state: string) => ({
    id,
    name,
    running: false,
    canStart: state === "runner-stopped",
    servable: 0,
    models: 0,
    state,
    line: "",
  });

  beforeEach(() => {
    resetRunnerStatusForTest();
    resetEngineListForTest();
  });
  afterEach(async () => {
    await view?.unmount();
    view = null;
    delete holder.friday;
    vi.restoreAllMocks();
    resetRunnerStatusForTest();
    resetEngineListForTest();
  });

  it("updates an installed runner with two clicks and the OK, and never offers Update beside Install", async () => {
    vi.spyOn(installer, "actionsOf").mockReturnValue({
      actions: ["update", "repair", "uninstall"],
      note: null,
    });
    const enqueue = vi.spyOn(installer, "enqueue").mockReturnValue(fakeJob("Ollama", "update"));
    vi.spyOn(installer, "whenSettled").mockResolvedValue({
      ...fakeJob("Ollama", "update"),
      phase: "Done",
    });
    holder.friday = {
      localModelStatus: vi.fn(async () => ({
        runners: [
          runnerRow("ollama", "Ollama", "runner-stopped"),
          runnerRow("jan", "Jan", "runner-not-installed"),
        ],
        models: [],
      })),
    };
    view = await mount(createElement(LocalRunners));
    await settle(8);
    const root = view.container;
    // Jan reads as not installed: Install only, never Update beside it.
    expect(byLabel(root, "Install Jan")).not.toBeNull();
    expect(byLabel(root, "Update Jan")).toBeNull();

    await click(byLabel(root, "Update Ollama"));
    expect(enqueue).not.toHaveBeenCalled();
    expect(root.textContent).toContain("Click Update again to allow it");
    expect(byLabel(root, "Update Ollama")?.textContent).toBe("Confirm update");
    await click(byLabel(root, "Update Ollama"));
    await settle(4);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith("Ollama", "update", { consent: true });
    expect(root.textContent).toContain("Ollama updated.");
  });
});
