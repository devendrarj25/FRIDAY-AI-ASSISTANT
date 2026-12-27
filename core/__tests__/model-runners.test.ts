/**
 * What runs a model on this PC, by the one table the page and the main process read, and the models an engine reports
 * that the catalogue does not list. No engine and no network.
 */
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  isOwnModelId,
  modelById,
  modelCatalog,
  ownModelSpec,
  registryRowMatches,
  registryTag,
  specById,
} from "../../src/lib/friday/model-catalog";
import { IMAGE_FILES, isProgramRow, runnerFor } from "../../src/lib/friday/model-runners";
import { downloadSources } from "../../src/lib/friday/model-sources";
import {
  catalogPool,
  inModelKind,
  installedCounts,
  installedModels,
  planCatalogPrimary,
  planInstalledMenu,
  runnerActionsFor,
} from "../../src/lib/friday/models-local";
import { taskPreference } from "../../src/lib/friday/brain/task-routing";

const require_ = createRequire(import.meta.url);
const table = require_("../../config/model-runners.json");
const comfy = require_("../../electron/comfyui-client.cjs");
const models = require_("../../electron/models.cjs");
const status = require_("../../electron/local-model-status.cjs");
const fileSets = new Set(
  require_("../../electron/voice-weights.cjs")
    .fileSets()
    .map((set: { id: string }) => set.id),
);
const local = modelCatalog.filter((spec) => spec.kind === "local");

describe("every model of the catalogue says what runs it", () => {
  it("offers a download only for a model something here runs, and gives the reason for the others", () => {
    for (const spec of local) {
      const match = runnerFor(spec);
      if (match.runner) {
        expect(Object.keys(table.runners), spec.id).toContain(match.runner);
        continue;
      }
      expect(match.reason.length, spec.id).toBeGreaterThan(10);
      expect(downloadSources(spec), spec.id).toEqual([]);
      const plan = planCatalogPrimary({
        spec,
        status: "Not installed",
        downloading: false,
        providerConnected: false,
        fit: "fits",
        noRunner: match.reason,
      });
      expect(plan, spec.id).toBeNull();
    }
  });

  it("agrees with the runtime's own runner table on what a program reads", () => {
    const matrix = require_("../../config/runner-matrix.json").runners;
    for (const rule of table.rules)
      for (const id of [rule.runner, ...(rule.alternatives ?? [])].filter((x) => matrix[x]))
        for (const format of rule.format ?? []) {
          // PyTorch files are read by the same loader the matrix lists for Safetensors.
          const read = format === "PyTorch" ? "safetensors" : format.toLowerCase();
          expect(matrix[id].formats, `${id} reads ${format}`).toContain(read);
        }
  });

  it("names only real catalogue rows in the table", () => {
    const { none, programs, imageFiles } = table.catalogue;
    for (const id of [...Object.keys(none), ...Object.keys(programs), ...Object.keys(imageFiles)])
      expect(modelById.has(id), id).toBe(true);
  });

  it("never downloads a web page as a model", () => {
    for (const spec of local)
      for (const source of downloadSources(spec))
        // A file set of the speech stack is fetched by its own pinned list (voice-weights.cjs), not by this address.
        if (source.kind === "url" && !fileSets.has(spec.id))
          expect(source.url, spec.id).toMatch(/\.(onnx|safetensors|bin|gguf|zip|tar\.\w+|pt)$/i);
  });

  it("fetches one checkpoint file for an image model, not the whole repository", () => {
    for (const [id, url] of Object.entries(IMAGE_FILES))
      expect(downloadSources(modelById.get(id)!)).toEqual([
        expect.objectContaining({ kind: "url", url }),
      ]);
  });

  it("keeps programs out of the model list", () => {
    const pool = catalogPool(modelCatalog, "local", new Set());
    expect(pool.some((spec) => isProgramRow(spec.id))).toBe(false);
    expect(isProgramRow("comfyui")).toBe(true);
  });

  it("puts every model to get under a kind", () => {
    const kinds = ["chat", "coding", "vision", "memory", "images"] as const;
    for (const spec of catalogPool(modelCatalog, "local", new Set())) {
      if (spec.category === "Speech to Text" || spec.category === "Text to Speech") continue;
      expect(
        kinds.some((kind) => inModelKind(spec, kind)),
        spec.id,
      ).toBe(true);
    }
  });
});

describe("a model the catalogue does not list", () => {
  const own = ownModelSpec({
    provider: "ollama",
    tag: "imported-my-tune:latest",
    name: "My tune",
    sizeGb: 4,
    origin: "imported",
  });
  const found = ownModelSpec({ provider: "lmstudio", tag: "org/some-embed-0.6b", sizeGb: 1 });
  const catalog = [...modelCatalog, own, found];
  const installed = { [own.id]: "own", [found.id]: "own" };

  it("is listed with the installed ones, under its kind and under Your own", () => {
    const list = (kind: "all" | "own" | "embedding") =>
      installedModels(catalog, { installed, voiceIds: new Set(), kind, query: "" }).map(
        (s) => s.id,
      );
    expect(list("all")).toEqual([own.id, found.id]);
    expect(list("own")).toEqual([own.id]);
    expect(list("embedding")).toEqual([found.id]);
    expect(installedCounts(catalog, installed, new Set())).toMatchObject({ all: 2, own: 1 });
  });

  it("is addressed by its engine tag, also when only its id is known", () => {
    expect(isOwnModelId(own.id)).toBe(true);
    expect(registryTag(own)).toBe("imported-my-tune:latest");
    expect(registryTag(specById(own.id)!)).toBe("imported-my-tune:latest");
    // Another program's model has no Ollama command.
    expect(registryTag(found)).toBeNull();
    expect(specById("own:")).toBeUndefined();
    expect(specById("own:ollama:")).toBeUndefined();
  });

  it("can be given a job", () => {
    const row = {
      id: "ollama:imported-my-tune:latest",
      modelName: "imported-my-tune:latest",
      providerId: "ollama",
      type: "local",
    };
    expect(registryRowMatches(own, row)).toBe(true);
    expect(registryRowMatches(own, { ...row, providerId: "lmstudio" })).toBe(false);
    expect(
      taskPreference({
        prompt: "hello",
        surface: "chat",
        routing: { brain: own.id },
        rows: [row],
      }),
    ).toEqual([row.id]);
  });

  it("says where it is deleted when another program holds it", () => {
    const menu = planInstalledMenu({
      spec: found,
      status: "Installed",
      downloading: false,
      loaded: false,
      keptLoaded: false,
      keepSupported: false,
      bridge: "desktop",
      hasTag: false,
      canProbe: true,
      chat: null,
      runnerStopped: false,
      hidden: false,
      voiceStack: false,
      deleteReason: "Another program serves it: delete it in LM Studio.",
    });
    expect(menu.find((item) => item.id === "delete")).toMatchObject({
      disabled: true,
      reason: expect.stringContaining("LM Studio"),
    });
    expect(menu.some((item) => item.id === "official-source")).toBe(false);
  });
});

describe("starting an engine that needs a model named", () => {
  const files = ["a", "b"].map((name) => ({
    path: path.join("/models", name, `${name}.gguf`),
    name: `${name}.gguf`,
    format: "gguf",
  }));

  it("lists the models instead of refusing, and starts with the one he names", () => {
    const open = models.resolveEngineStart("llamacpp", files);
    expect(open.start).toBeNull();
    expect(open.startModels.map((m: { name: string }) => m.name)).toEqual(["a.gguf", "b.gguf"]);
    const named = models.resolveEngineStart("llamacpp", files, files[1]!.path);
    expect(named.start[1]).toContain(files[1]!.path);
  });

  it("gives a vision model its projector", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-eye-"));
    try {
      for (const name of ["a.gguf", "mmproj-a.gguf"]) writeFileSync(path.join(dir, name), "x");
      const file = { path: path.join(dir, "a.gguf"), name: "a.gguf", format: "gguf" };
      const args = models.resolveEngineStart("llamacpp", [file]).start[1];
      expect(args[args.indexOf("--mmproj") + 1]).toBe(path.join(dir, "mmproj-a.gguf"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads as startable once a model can be chosen, and unknown engines offer no action that needs a state", () => {
    const row = status.describeRunner(
      { id: "llamacpp", name: "llama.cpp", needsModel: true, startModels: files },
      null,
    );
    expect(row).toMatchObject({ state: "runner-stopped", canStart: true, needsModel: true });
    expect(runnerActionsFor(null, true)).toEqual(["open", "check", "install"]);
    expect(runnerActionsFor(null, false)).toEqual(["download", "open", "check"]);
  });

  it("keeps the address of a local engine on this PC", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-end-"));
    try {
      expect(models.writeEndpoint(dir, "jan", "http://192.168.1.20:1337").ok).toBe(false);
      expect(models.writeEndpoint(dir, "jan", "http://127.0.0.1:1400").ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("searching the public index", () => {
  const ask = async (kind: string) => {
    let url = "";
    const res = await models.searchOnlineModels("x", {
      kind,
      fetchList: async (u: string) => {
        url = u;
        return { ok: true, body: [{ modelId: "org/Thing-7B", tags: [] }] };
      },
    });
    return { url, item: res.items.find((i: { id: string }) => i.id === "hf:org/Thing-7B") };
  };

  it("asks for GGUF where an engine here runs it, and for the kind's own task", async () => {
    expect((await ask("chat")).url).toContain("filter=gguf");
    const eyes = await ask("vision");
    expect(eyes.url).toContain("filter=gguf");
    expect(eyes.url).toContain("pipeline_tag=image-text-to-text");
  });

  it("lists an ear, a voice or an image model with the reason instead of an install", async () => {
    for (const kind of ["ears", "voices", "images"]) {
      const { url, item } = await ask(kind);
      expect(url).not.toContain("gguf");
      expect(item).toMatchObject({ sources: [], pullRef: null });
      expect(item.noRunner.length).toBeGreaterThan(20);
    }
  });

  it("asks only the cloud models the firewalls allowed, in their order", async () => {
    const none = await models.aiModelSuggestions({ candidates: [] });
    expect(none.ok).toBe(false);
    expect(none.error).toMatch(/no cloud model may be asked/);
    const asked: string[] = [];
    process.env["GROQ_API_KEY"] = "test-key";
    try {
      await models.aiModelSuggestions({
        candidates: [
          { providerId: "groq", modelId: "free-one" },
          { providerId: "groq", modelId: "second" },
        ],
        ask: async (_url: string, init: { body: string }) => {
          asked.push(JSON.parse(init.body).model);
          return { ok: false, status: 429 };
        },
      });
    } finally {
      delete process.env["GROQ_API_KEY"];
    }
    expect(asked).toEqual(["free-one", "second"]);
  });
});

describe("image models for ComfyUI", () => {
  it("writes the lines that point ComfyUI at the image models FRIDAY keeps, and none when there is nothing", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-img-"));
    try {
      expect(comfy.folderConfig(dir)).toBe("");
      mkdirSync(path.join(dir, "sdxl"));
      writeFileSync(path.join(dir, "sdxl", "sd_xl_base_1.0.safetensors"), "x");
      mkdirSync(path.join(dir, "qwen3-8b"));
      writeFileSync(path.join(dir, "qwen3-8b", "m.gguf"), "x");
      for (const [name, kind] of [
        ["mine", "image"],
        ["chat", "chat"],
      ]) {
        mkdirSync(path.join(dir, "imported", name!), { recursive: true });
        writeFileSync(
          path.join(dir, "imported", name!, ".friday-import.json"),
          JSON.stringify({ schema: 1, source: "/x", kind }),
        );
      }
      const lines = comfy.folderConfig(dir);
      expect(lines).toContain(`base_path: ${JSON.stringify(dir)}`);
      expect(lines).toContain("    sdxl\n    imported/mine");
      expect(lines).not.toContain("qwen3-8b");
      expect(lines).not.toContain("imported/chat");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
