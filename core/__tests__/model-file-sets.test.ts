/**
 * Models that are several files (config/model-runners.json `fileSets`), from the download to the use: every part lands
 * before the main file, ComfyUI draws only when it lists all of them, and the reranking model has its own small server.
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkSupport,
  modelById,
  registryTag,
  type SystemProfile,
} from "../../src/lib/friday/model-catalog";
import { FILE_SETS, runnerFor } from "../../src/lib/friday/model-runners";
import { downloadSources } from "../../src/lib/friday/model-sources";

const require_ = createRequire(import.meta.url);
const download = require_("../../electron/model-download.cjs");
const comfy = require_("../../electron/comfyui-client.cjs");
const { createReranker, relative, serverArgs } = require_("../../electron/rerank-server.cjs");
const llama = require_("../../electron/llama-runtime.cjs");

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const done of cleanups.splice(0).reverse()) done();
});
const temp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "friday-sets-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const serve = async (handler: http.RequestListener) => {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

describe("the offers", () => {
  it("every set names a catalogue row, its runner and real model files", () => {
    for (const [id, set] of Object.entries(FILE_SETS)) {
      const spec = modelById.get(id)!;
      expect(runnerFor(spec).runner, id).toBe(set.runner);
      for (const url of set.files)
        expect(url).toMatch(
          /^https:\/\/huggingface\.co\/.+\/resolve\/main\/.+\.(safetensors|gguf)$/,
        );
      expect(downloadSources(spec)).toEqual([
        expect.objectContaining({ kind: "url", url: set.files[0], parts: set.files.slice(1) }),
      ]);
    }
  });

  it("the memory and picture-reading offers go through Ollama by a tag or with their projector", () => {
    expect(registryTag(modelById.get("embeddinggemma-2")!)).toBe("embeddinggemma-2:270m-q8_0-text");
    expect(registryTag(modelById.get("qwen3-embedding-4b")!)).toBe("qwen3-embedding:4b");
    expect(downloadSources(modelById.get("dots-ocr")!)[0]).toMatchObject({
      kind: "hf-gguf",
      projector: "mmproj-dots.ocr-Q8_0.gguf",
    });
    expect(modelById.get("glm-ocr")!.name).toContain("not Hindi");
  });

  it("the Hindi picture reader fits fully from an 8 GB card, and says so on a smaller one", () => {
    const pc = (vramGb: number) =>
      checkSupport(modelById.get("dots-ocr")!, {
        probedAt: 1,
        ramGb: 16,
        vramGb,
        diskFreeGb: 100,
      } as SystemProfile).level;
    expect(pc(8)).toBe("Optimal");
    expect(pc(6)).not.toBe("Optimal");
  });

  it("a reranking file beside a chat model never makes llama.cpp guess", () => {
    expect(llama.chatCandidates(["/m/a/chat.gguf", "/m/b/bge-reranker-v2-m3-Q4_K_M.gguf"])).toEqual(
      ["/m/a/chat.gguf"],
    );
  });
});

describe("downloading a set", () => {
  it("brings the parts first, then the main file, into the model's folder", async () => {
    const asked: string[] = [];
    const base = await serve((req, res) => {
      if (req.method === "GET") asked.push(String(req.url));
      res.end(req.method === "HEAD" ? "" : `bytes of ${req.url}`);
    });
    const dir = temp();
    const got = await download.downloadModel({
      modelId: "z-image-turbo",
      dir,
      sources: [
        { kind: "url", url: `${base}/main.safetensors`, parts: [`${base}/vae.safetensors`] },
      ],
    });
    expect(got.ok, got.error).toBe(true);
    expect(asked[0]).toBe("/vae.safetensors");
    expect(readFileSync(path.join(dir, "z-image-turbo", "main.safetensors"), "utf8")).toContain(
      "/main.safetensors",
    );
    expect(existsSync(path.join(dir, "z-image-turbo", "vae.safetensors"))).toBe(true);
  });

  it("a missing part fails the job and leaves no main file that looks installed", async () => {
    const base = await serve((req, res) => {
      if (String(req.url).includes("vae")) res.writeHead(404);
      res.end("x");
    });
    const dir = temp();
    const got = await download.downloadModel({
      modelId: "flux2-klein-4b",
      dir,
      sources: [
        { kind: "url", url: `${base}/main.safetensors`, parts: [`${base}/vae.safetensors`] },
      ],
    });
    expect(got.ok).toBe(false);
    expect(existsSync(path.join(dir, "flux2-klein-4b", "main.safetensors"))).toBe(false);
  });
});

describe("ComfyUI draws with a split model", () => {
  const files = (id: string) => FILE_SETS[id]!.files.map((url) => url.split("/").pop()!);
  const listing = (lists: Record<string, string[]>) => async (url: string) => {
    const node = url.split("/").pop()!;
    const field = { UNETLoader: "unet_name", CLIPLoader: "clip_name", VAELoader: "vae_name" }[node];
    if (!field) return new Response("{}", { status: 404 });
    return new Response(
      JSON.stringify({
        [node]: { input: { required: { [field]: ["COMBO", { options: lists[node] }] } } },
      }),
    );
  };

  it("lists it only when all three files are there, with the folder ComfyUI shows them in", async () => {
    const [unet, clip, vae] = files("z-image-turbo");
    const whole = {
      UNETLoader: [`z-image-turbo\\${unet}`],
      CLIPLoader: [`z-image-turbo\\${clip}`],
      VAELoader: [vae!],
    };
    expect(await comfy.checkpoints({ fetch: listing(whole) })).toEqual(["z-image-turbo"]);
    expect(await comfy.checkpoints({ fetch: listing({ ...whole, VAELoader: [] }) })).toEqual([]);
    const graph = await comfy.workflowFor(
      { checkpoint: "z-image-turbo", prompt: "a red kite", seed: 7 },
      { fetch: listing(whole) },
    );
    expect(comfy.validateWorkflow(graph)).toBe("");
    expect(graph[1].inputs.unet_name).toBe(`z-image-turbo\\${unet}`);
    expect(graph[2].inputs.type).toBe("lumina2");
    expect(graph[8].inputs).toMatchObject({
      steps: 8,
      cfg: 1,
      seed: 7,
      sampler_name: "res_multistep",
    });
  });

  it("every link of both graphs points at a node of the same graph", async () => {
    for (const id of ["z-image-turbo", "flux2-klein-4b"]) {
      const [unet, clip, vae] = files(id);
      const graph = await comfy.workflowFor(
        { checkpoint: id, prompt: "x" },
        { fetch: listing({ UNETLoader: [unet!], CLIPLoader: [clip!], VAELoader: [vae!] }) },
      );
      for (const node of Object.values(graph) as Array<{ inputs: Record<string, unknown> }>)
        for (const value of Object.values(node.inputs))
          if (Array.isArray(value)) expect(graph[String(value[0])], id).toBeTruthy();
      expect(graph[11].class_type).toBe("SaveImage");
    }
  });

  it("points ComfyUI at the folder for each kind of file", () => {
    const dir = temp();
    mkdirSync(path.join(dir, "z-image-turbo"));
    writeFileSync(path.join(dir, "z-image-turbo", "x.safetensors"), "x");
    const text = comfy.folderConfig(dir);
    for (const kind of ["diffusion_models", "text_encoders", "vae"])
      expect(text).toContain(`  ${kind}: |\n    z-image-turbo`);
    expect(text).not.toContain("checkpoints");
  });
});

describe("the reranking model", () => {
  const setup = async (answer: (body: { documents: string[] }) => unknown) => {
    const asked: string[] = [];
    const base = await serve((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      return req.on("end", () => {
        // Without this launch's key it answers nobody, like the real server.
        if (req.url !== "/health" && !req.headers.authorization) {
          res.statusCode = 401;
          return res.end("{}");
        }
        asked.push(String(req.url));
        return res.end(
          JSON.stringify(req.url === "/health" ? { ok: true } : answer(JSON.parse(body))),
        );
      });
    });
    const modelsDir = temp();
    mkdirSync(path.join(modelsDir, "bge-reranker-v2"));
    writeFileSync(path.join(modelsDir, "bge-reranker-v2", "m.gguf"), "x");
    const child = Object.assign(new EventEmitter(), { pid: 1, kill: vi.fn() });
    const spawn = vi.fn(() => child);
    const make = (extra: Record<string, unknown> = {}) =>
      createReranker({
        root: () => modelsDir,
        modelsDir: () => modelsDir,
        runtime: {
          findServer: () => "/x/llama-server",
          freeLoopbackPort: async () => Number(new URL(base).port),
          newLaunchKey: () => "key",
          coreEnv: () => ({}),
        },
        spawn,
        track: () => undefined,
        priority: {},
        ...extra,
      });
    return { make, spawn, child, asked };
  };
  const ask = { model: "bge-reranker-v2", query: "doctor kab", texts: ["bill", "doctor ka time"] };

  it("starts once, scores in the order given, and ends when memory is quiet", async () => {
    const { make, spawn, child } = await setup(() => ({
      results: [
        { index: 1, relevance_score: -3 },
        { index: 0, relevance_score: -11 },
      ],
    }));
    const reranker = make({ idleMs: 30 });
    const first = await reranker.rank(ask);
    expect(first).toEqual({ ok: true, model: "bge-reranker-v2", scores: relative([-11, -3]) });
    expect(first.scores[1]).toBe(1);
    await reranker.rank(ask);
    expect(spawn).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(child.kill).toHaveBeenCalled());
    expect(reranker.running()).toBe(false);
  });

  it("fails soft: not installed, busy, or an answer that makes no sense", async () => {
    const { make, spawn } = await setup(() => ({ results: [{ index: 0, relevance_score: 1 }] }));
    expect((await make().rank({ ...ask, model: "../secret" })).ok).toBe(false);
    expect((await make({ admit: async () => null }).rank(ask)).reason).toMatch(/busy/);
    expect(spawn).not.toHaveBeenCalled();
    const reranker = make();
    expect((await reranker.rank(ask)).ok).toBe(false);
    // It is left alone for a minute instead of costing every search a start.
    expect((await reranker.rank(ask)).reason).toMatch(/a moment ago/);
  });

  it("stays on this PC and off the graphics card", () => {
    const args = serverArgs("/m.gguf", 5, 2).join(" ");
    expect(args).toContain("--host 127.0.0.1");
    expect(args).toContain("-ngl 0 --device none");
  });

  it("memory search uses it for the Rerank job, and a chat model still judges through the kernel", async () => {
    const { vectorIndex } = await import("../../src/lib/friday/brain/vector-index");
    await import("../../src/lib/friday/models-engine");
    expect(vectorIndex.crossEncoder("bge-reranker-v2")).toBeTypeOf("function");
    expect(vectorIndex.crossEncoder("qwen3.5:4b")).toBeNull();
    // The Embedding job is asked by the engine's tag, not by the catalogue's handle.
    const { models } = await import("../../src/lib/friday/models-engine");
    const before = models.getSnapshot().routing.embedding ?? null;
    models.assign("embedding", "embeddinggemma-2");
    expect(vectorIndex.embeddingModelProvider()).toBe("embeddinggemma-2:270m-q8_0-text");
    models.assign("embedding", before);
  }, 30_000);
});
