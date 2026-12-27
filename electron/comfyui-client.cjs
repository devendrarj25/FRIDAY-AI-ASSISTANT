/**
 * ComfyUI as an optional local runner.
 *
 * ComfyUI is GPL-3.0 and stays a separate program the owner installs and
 * starts. FRIDAY never bundles it and only talks to it over its local HTTP API:
 *   GET  /system_stats           is it running, which device
 *   POST /prompt                 queue an API-format workflow (prompt, client_id, prompt_id)
 *   GET  /history/{prompt_id}    outputs once the run is done
 *   GET  /view?filename&subfolder&type   one output file
 * Source: the official script_examples/websockets_api_example.py in
 * github.com/comfyanonymous/ComfyUI (read 2026-10-22). History is polled
 * instead of the websocket so no extra dependency is needed.
 *
 * Only a loopback address is accepted: the workflow and its outputs stay on
 * this PC. A workflow is owner data; it is validated for shape, never run as code.
 */
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DEFAULT_ENDPOINT = "http://127.0.0.1:8188";

function endpoint(env = process.env) {
  const raw = String(env.FRIDAY_COMFYUI_ENDPOINT || DEFAULT_ENDPOINT).replace(/\/+$/, "");
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, base: "", reason: "the ComfyUI address is not a URL" };
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!["127.0.0.1", "localhost", "::1"].includes(host) || url.protocol !== "http:") {
    return { ok: false, base: "", reason: "ComfyUI must run on this PC (http://127.0.0.1)" };
  }
  return { ok: true, base: `${url.protocol}//${url.host}`, reason: "" };
}

async function getJson(fetcher, url, timeoutMs = 5000) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** Is ComfyUI answering? Never throws. */
async function status(options = {}) {
  const where = endpoint(options.env);
  if (!where.ok) return { online: false, endpoint: "", reason: where.reason };
  const fetcher = options.fetch || fetch;
  try {
    const stats = await getJson(fetcher, `${where.base}/system_stats`, options.timeoutMs || 3000);
    const devices = Array.isArray(stats?.devices) ? stats.devices : [];
    return {
      online: true,
      endpoint: where.base,
      version: String(stats?.system?.comfyui_version || ""),
      device: String(devices[0]?.name || devices[0]?.type || ""),
      reason: "",
    };
  } catch (error) {
    return {
      online: false,
      endpoint: where.base,
      reason: `ComfyUI is not running at ${where.base} (${String(error?.message || error).slice(0, 80)})`,
    };
  }
}

/** The file names one ComfyUI loader lists (GET /object_info/<node>), or []. Never throws. */
async function listedBy(node, field, options, base) {
  try {
    const info = await getJson(options.fetch || fetch, `${base}/object_info/${node}`);
    const input = info?.[node]?.input?.required?.[field];
    // Older versions list the names first; newer ones answer ["COMBO", { options: [...] }].
    const names = Array.isArray(input?.[0]) ? input[0] : input?.[1]?.options;
    return Array.isArray(names) ? names.map(String) : [];
  } catch {
    return [];
  }
}

/** ComfyUI lists a file with the folder below its model root in front (`sub\\name` on Windows). */
const bareName = (name) => String(name).split(/[\\/]/).pop();

/**
 * Image models that are a diffusion model, a text encoder and a VAE in separate files, by their catalogue id: the files
 * of config/model-runners.json (`fileSets`) and the settings of ComfyUI's own templates `image_z_image_turbo` and
 * `image_flux2_klein_text_to_image` (github.com/Comfy-Org/workflow_templates, read 2026-12-26).
 */
const SPLIT_MODELS = Object.freeze({
  "z-image-turbo": { clip: "lumina2", steps: 8, sampler: "res_multistep" },
  "flux2-klein-4b": { clip: "flux2", steps: 4, sampler: "euler" },
});

/** `{ unet, clip, vae }` file names of a split model, from the one table. */
function splitFiles(id) {
  const table = require("./resource-paths.cjs").readConfigJson("model-runners.json", null).value;
  const [unet, clip, vae] = (table?.catalogue?.fileSets?.[id]?.files || []).map((url) =>
    url.split("/").pop(),
  );
  return unet && clip && vae ? { unet, clip, vae } : null;
}

/** The split models ComfyUI has every file of: `{ id: { unet, clip, vae } }` in the names it lists them by. */
async function splitModels(options = {}) {
  const where = endpoint(options.env);
  if (!where.ok) return {};
  const [unets, clips, vaes] = await Promise.all([
    listedBy("UNETLoader", "unet_name", options, where.base),
    listedBy("CLIPLoader", "clip_name", options, where.base),
    listedBy("VAELoader", "vae_name", options, where.base),
  ]);
  const out = {};
  for (const id of Object.keys(SPLIT_MODELS)) {
    const files = splitFiles(id);
    if (!files) continue;
    const pick = (list, name) => list.find((entry) => bareName(entry) === name);
    const found = {
      unet: pick(unets, files.unet),
      clip: pick(clips, files.clip),
      vae: pick(vaes, files.vae),
    };
    if (found.unet && found.clip && found.vae) out[id] = found;
  }
  return out;
}

/** What ComfyUI can draw with here: the split models by id, then its checkpoint files. */
async function checkpoints(options = {}) {
  const where = endpoint(options.env);
  if (!where.ok) return [];
  const [split, files] = await Promise.all([
    splitModels(options),
    listedBy("CheckpointLoaderSimple", "ckpt_name", options, where.base),
  ]);
  return [...Object.keys(split), ...files];
}

/** The graph for whatever `checkpoints` listed: a split model by its id, or a checkpoint file. */
async function workflowFor(input = {}, options = {}) {
  if (!(input.checkpoint in SPLIT_MODELS)) return textToImageWorkflow(input);
  const files = (await splitModels(options))[input.checkpoint];
  return files ? splitWorkflow(input, files) : null;
}

/**
 * The lines for ComfyUI's own `extra_model_paths.yaml` that let it load the image models FRIDAY keeps: every folder of
 * the models folder that holds one checkpoint file. "" when there is none yet.
 */
function folderConfig(modelsDir) {
  if (!modelsDir) return "";
  const table = require("./resource-paths.cjs").readConfigJson("model-runners.json", null).value;
  const known = Object.keys(table?.catalogue?.imageFiles || {});
  const holds = (dir) => {
    try {
      return fs.readdirSync(dir).some((name) => /\.(safetensors|ckpt|gguf)$/i.test(name));
    } catch {
      return false;
    }
  };
  const folders = known.filter((id) => holds(path.join(modelsDir, id)));
  try {
    for (const name of fs.readdirSync(path.join(modelsDir, "imported"))) {
      const marker = path.join(modelsDir, "imported", name, ".friday-import.json");
      if (JSON.parse(fs.readFileSync(marker, "utf8")).kind === "image")
        folders.push(`imported/${name}`);
    }
  } catch {
    /* nothing was added yet, or its note cannot be read */
  }
  // A split model keeps its three files in its own folder; ComfyUI looks for each kind in a list of its own.
  const split = Object.keys(SPLIT_MODELS).filter((id) => holds(path.join(modelsDir, id)));
  if (!folders.length && !split.length) return "";
  const block = (kind, list) =>
    list.length ? [`  ${kind}: |`, ...list.map((folder) => `    ${folder}`)] : [];
  return [
    "friday:",
    `  base_path: ${JSON.stringify(modelsDir)}`,
    ...block("checkpoints", folders),
    ...["diffusion_models", "text_encoders", "vae"].flatMap((kind) => block(kind, split)),
    "",
  ].join("\n");
}

const clamp = (value, low, high, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(high, Math.max(low, Math.round(n))) : fallback;
};
const newSeed = (seed) => clamp(seed, 0, 2 ** 31 - 1, Math.floor(Math.random() * 2 ** 31));

/** The graph of a split model: three loaders, one prompt (these models take no negative one), a few steps, save. */
function splitWorkflow(input, files) {
  const model = SPLIT_MODELS[input.checkpoint];
  const side = (value) => clamp(value, 256, 1536, 1024) - (clamp(value, 256, 1536, 1024) % 16);
  const size = { width: side(input.width), height: side(input.height) };
  const seed = newSeed(input.seed);
  const shared = {
    1: { class_type: "UNETLoader", inputs: { unet_name: files.unet, weight_dtype: "default" } },
    2: {
      class_type: "CLIPLoader",
      inputs: { clip_name: files.clip, type: model.clip, device: "default" },
    },
    3: { class_type: "VAELoader", inputs: { vae_name: files.vae } },
    4: {
      class_type: "CLIPTextEncode",
      inputs: { text: String(input.prompt || ""), clip: ["2", 0] },
    },
    5: { class_type: "ConditioningZeroOut", inputs: { conditioning: ["4", 0] } },
    11: { class_type: "SaveImage", inputs: { filename_prefix: "FRIDAY", images: ["10", 0] } },
  };
  if (input.checkpoint === "z-image-turbo")
    return {
      ...shared,
      6: { class_type: "EmptySD3LatentImage", inputs: { ...size, batch_size: 1 } },
      7: { class_type: "ModelSamplingAuraFlow", inputs: { model: ["1", 0], shift: 3 } },
      8: {
        class_type: "KSampler",
        inputs: {
          seed,
          steps: model.steps,
          cfg: 1,
          sampler_name: model.sampler,
          scheduler: "simple",
          denoise: 1,
          model: ["7", 0],
          positive: ["4", 0],
          negative: ["5", 0],
          latent_image: ["6", 0],
        },
      },
      10: { class_type: "VAEDecode", inputs: { samples: ["8", 0], vae: ["3", 0] } },
    };
  return {
    ...shared,
    6: { class_type: "EmptyFlux2LatentImage", inputs: { ...size, batch_size: 1 } },
    7: { class_type: "Flux2Scheduler", inputs: { steps: model.steps, ...size } },
    8: { class_type: "KSamplerSelect", inputs: { sampler_name: model.sampler } },
    9: { class_type: "RandomNoise", inputs: { noise_seed: seed } },
    12: {
      class_type: "CFGGuider",
      inputs: { model: ["1", 0], positive: ["4", 0], negative: ["5", 0], cfg: 1 },
    },
    13: {
      class_type: "SamplerCustomAdvanced",
      inputs: {
        noise: ["9", 0],
        guider: ["12", 0],
        sampler: ["8", 0],
        sigmas: ["7", 0],
        latent_image: ["6", 0],
      },
    },
    10: { class_type: "VAEDecode", inputs: { samples: ["13", 0], vae: ["3", 0] } },
  };
}

/**
 * The standard text-to-image graph from ComfyUI's own API example: checkpoint,
 * two prompts, an empty latent, KSampler, VAE decode, save.
 */
function textToImageWorkflow(input = {}) {
  const size = (value) => clamp(value, 256, 2048, 1024) - (clamp(value, 256, 2048, 1024) % 8);
  return {
    4: { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: String(input.checkpoint) } },
    5: {
      class_type: "EmptyLatentImage",
      inputs: { width: size(input.width), height: size(input.height), batch_size: 1 },
    },
    6: {
      class_type: "CLIPTextEncode",
      inputs: { text: String(input.prompt || ""), clip: ["4", 1] },
    },
    7: {
      class_type: "CLIPTextEncode",
      inputs: { text: String(input.negative || "blurry, low quality, watermark"), clip: ["4", 1] },
    },
    3: {
      class_type: "KSampler",
      inputs: {
        seed: newSeed(input.seed),
        steps: clamp(input.steps, 1, 80, 25),
        cfg: 7,
        sampler_name: "euler",
        scheduler: "normal",
        denoise: 1,
        model: ["4", 0],
        positive: ["6", 0],
        negative: ["7", 0],
        latent_image: ["5", 0],
      },
    },
    8: { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
    9: { class_type: "SaveImage", inputs: { filename_prefix: "FRIDAY", images: ["8", 0] } },
  };
}

/** API-format workflow: { "<node id>": { class_type, inputs } }. */
function validateWorkflow(workflow) {
  if (!workflow || typeof workflow !== "object" || Array.isArray(workflow)) {
    return "the workflow must be a JSON object in ComfyUI API format (Save (API) in ComfyUI)";
  }
  const nodes = Object.entries(workflow);
  if (!nodes.length) return "the workflow has no nodes";
  for (const [id, node] of nodes) {
    if (!node || typeof node !== "object" || typeof node.class_type !== "string") {
      return `node ${id} has no class_type; export the workflow with Save (API)`;
    }
  }
  return "";
}

function safeName(name) {
  const base = path.basename(String(name || "output"));
  return base.replace(/[^\w.-]+/g, "_").slice(0, 120) || "output";
}

/**
 * Queue one workflow, wait for its outputs, save them into `outDir`.
 * Returns the saved file paths or the plain reason it failed.
 */
async function run(workflow, options = {}) {
  const invalid = validateWorkflow(workflow);
  if (invalid) return { ok: false, files: [], reason: invalid };
  const where = endpoint(options.env);
  if (!where.ok) return { ok: false, files: [], reason: where.reason };
  const fetcher = options.fetch || fetch;
  const wait = options.wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const promptId = options.promptId || crypto.randomUUID();
  let queued;
  try {
    const response = await fetcher(`${where.base}/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: workflow, client_id: "friday", prompt_id: promptId }),
      signal: AbortSignal.timeout(15000),
    });
    queued = await response.json().catch(() => ({}));
    if (!response.ok || queued?.error) {
      const node = queued?.node_errors ? Object.keys(queued.node_errors)[0] : "";
      const message = queued?.error?.message || queued?.error || `HTTP ${response.status}`;
      return {
        ok: false,
        files: [],
        reason: `ComfyUI refused the workflow: ${String(message).slice(0, 160)}${node ? ` (node ${node})` : ""}`,
      };
    }
  } catch (error) {
    return {
      ok: false,
      files: [],
      reason: `ComfyUI is not reachable: ${String(error?.message || error).slice(0, 120)}`,
    };
  }
  const id = String(queued?.prompt_id || promptId);
  const deadline = Date.now() + (options.timeoutMs || 10 * 60 * 1000);
  let entry = null;
  while (Date.now() < deadline) {
    try {
      const history = await getJson(fetcher, `${where.base}/history/${encodeURIComponent(id)}`);
      entry = history?.[id] || null;
    } catch {
      entry = null;
    }
    if (entry?.status?.status_str === "error") {
      return {
        ok: false,
        files: [],
        promptId: id,
        reason: "ComfyUI reported an error while running the workflow",
      };
    }
    if (entry?.outputs && Object.keys(entry.outputs).length) break;
    await wait(options.pollMs ?? 1000);
  }
  if (!entry?.outputs) {
    return { ok: false, files: [], promptId: id, reason: "ComfyUI did not finish in time" };
  }
  const outDir = options.outDir;
  if (!outDir) return { ok: false, files: [], promptId: id, reason: "no output folder" };
  fs.mkdirSync(outDir, { recursive: true });
  const files = [];
  for (const output of Object.values(entry.outputs)) {
    const items = [
      ...(Array.isArray(output?.images) ? output.images : []),
      ...(Array.isArray(output?.gifs) ? output.gifs : []),
    ];
    for (const item of items) {
      const query = new URLSearchParams({
        filename: String(item.filename || ""),
        subfolder: String(item.subfolder || ""),
        type: String(item.type || "output"),
      });
      const response = await fetcher(`${where.base}/view?${query}`, {
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) continue;
      const target = path.join(outDir, `${id.slice(0, 8)}-${safeName(item.filename)}`);
      fs.writeFileSync(target, Buffer.from(await response.arrayBuffer()));
      files.push(target);
    }
  }
  return {
    ok: files.length > 0,
    files,
    promptId: id,
    reason: files.length ? "" : "the workflow finished without an image output",
  };
}

module.exports = {
  DEFAULT_ENDPOINT,
  endpoint,
  status,
  checkpoints,
  splitModels,
  workflowFor,
  folderConfig,
  textToImageWorkflow,
  validateWorkflow,
  run,
};
