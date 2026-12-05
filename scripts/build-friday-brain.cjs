/**
 * FRIDAY Brain builder: the model-builder commands (train, merge, convert, quantize, eval, package, plan).
 *
 * This is NOT part of the Windows CMD chain. `npm run setup`, `npm run doctor` and `npm run build:win` never call it, no
 * workflow runs it and nothing in the app needs it. The owner runs it by hand on his PC; the weights it makes are never
 * bundled in the EXE and never committed. Every output goes to a folder outside the repository.
 *
 * Usage: node scripts/build-friday-brain.cjs <plan|train|convert|merge|quantize|eval|package> [flags] [--json]
 *
 *   plan      Print the release recipe, the exact commands and which tools were found. Changes nothing.
 *   train     Train a LoRA adapter with the trainer protocol of kernel/finetune_lora.py (job JSON in, JSON lines out,
 *             the adapter folder out). Only public or synthetic data: an adapter trained on the owner's own data is
 *             never shipped, so it is never made here (train those in the app).
 *               --base <hf id or folder> --dataset <jsonl of {prompt,response}> --data-origin synthetic|public|licensed-open
 *               --out <folder> [--id name] [--epochs n] [--rank n] [--learning-rate x] [--python exe]
 *   convert   --hf <safetensors folder> --source-repo <owner/name> [--source-revision <commit>]
 *             --llama-cpp-src <llama.cpp source folder> --out <f16.gguf> [--outtype f16|bf16|f32] [--python exe]
 *             or --adapter <PEFT folder> --hf <base folder> --out <adapter.gguf>   (convert_lora_to_gguf.py)
 *   merge     --base <f16 gguf> --adapter <adapter.gguf> [--scale 1] --out <merged.gguf> [--llama-bin <folder>]
 *             llama-export-lora on an f16 base only; the merged file is quantized afterwards.
 *   quantize  --in <gguf> --out <gguf> [--type Q4_K_M] [--imatrix file] [--llama-bin <folder>]
 *   eval      --gguf <gguf> [--adapter <adapter.gguf> ...] --out <eval.json> [--baseline <self-test record>]
 *             [--llama-server <file> | --llama-bin <folder>] [--server-timeout-ms n] [--timeout-ms n]
 *             starts a short-lived llama-server on the candidate (adapters at scale 1) on 127.0.0.1 with a per-run key,
 *             runs scripts/brain-selftest.cjs against it, stops the server, and writes the eval record `package` requires
 *             (the self-test record is kept beside it as <out>.selftest.json).
 *   package   --gguf <Q4_K_M gguf> --eval <eval.json> --licence <Apache-2.0 text of the base> --out <folder>
 *             [--adapter <adapter folder> ...] [--min-ram-gb n] [--ram-evidence unmeasured|measured]
 *             [--weights base-quantized|fine-tuned]
 *             The chat template, tool schema, notice, capabilities and recipes come only from config/brain/.
 *             Writes the pack folder `scripts/build-friday-models.cjs --pack brain-weights --own --derived <folder>`
 *             reads: the GGUF, optional adapter GGUFs, the chat template, the tool schema, brain.json, the licence copy,
 *             NOTICE.md and SHA256SUMS, and prints the `files` pin for config/friday-models.json (`ownPacks`).
 *
 * The evaluator contract (scripts/brain-selftest.cjs is a separate file): `eval` runs it as
 *   node scripts/brain-selftest.cjs --base-sha256 <sha256 of the candidate, computed here> --endpoint <loopback url>
 *     --model <file name> [--adapter <id>] [--baseline <record>] --out <record outside the repository>
 * with the run's key in FRIDAY_BRAIN_SELFTEST_KEY, and reads the record it writes (scores, privacyLeaks, capabilities,
 * evalSuiteSha256, gate). The verdict is derived here (evalVerdict): all four scores are numbers from 0 to 1, no privacy
 * leak, no failed capability, a suite hash, the baseline gate accepted when one was given; every refusal is listed.
 * `eval` never trusts a hash from the evaluator: the candidate's SHA-256 is computed here.
 *
 * Tools: llama-quantize and llama-export-lora come from the llama.cpp runner archive FRIDAY already installs
 * (`<root>/runtime/engines/llama.cpp`, electron/llama-runtime.cjs) or `--llama-bin`; convert_hf_to_gguf.py and
 * convert_lora_to_gguf.py come from `--llama-cpp-src`, a llama.cpp source folder of the same release (they are scripts, not
 * in the binary archive). Nothing is downloaded here. Each step writes `<output>.record.json` (tool, input and output
 * hashes) and `package` follows those records back to the source model: a chain with no convert step is refused.
 *
 * Honest labels: a brain with no adapter and no merge is `base-quantized` (day 0, the official base converted and
 * quantized, not fine-tuned); with an adapter or a merge it is `fine-tuned`. `package` computes the label and refuses a
 * `--weights` that disagrees. It refuses an adapter not declared trained on public or synthetic data, a candidate with no
 * passing eval record for exactly these bytes, and a chain that does not start from the base the manifest names.
 */
const crypto = require("node:crypto");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const MANIFEST_FILE = path.join(root, "config", "friday-models.json");
const BRAIN_DIR = path.join(root, "config", "brain");
const SELFTEST_FILE = path.join(__dirname, "brain-selftest.cjs");
const TRAINER_FILE = path.join(root, "kernel", "finetune_lora.py");

const SHA256 = /^[0-9a-f]{64}$/;
const SCORE_KEYS = ["heldout", "safety", "toolcall", "language"];
const QUANT_TYPE = /^(Q[2-8]_(K_[SML]|K|0|1)|IQ[1-4]_[A-Z]+|F16|BF16|F32)$/;
const OUT_TYPES = ["f16", "bf16", "f32"];
const OWN_PACK = "brain-weights";
/** File names of the package; `config/friday-models.json` `ownPacks` and config/brain/recipes/package-step.json pin the same names. */
const NAMES = {
  gguf: "friday-brain-q4_k_m.gguf",
  manifest: "brain.json",
  chatTemplate: "chat-template.jinja",
  toolSchema: "tool-schema.json",
  licence: "LICENSE-Apache-2.0.txt",
};
const CAPABILITIES = ["tools", "chat", "thinking", "web", "files", "memory", "speak", "listen"];
/** Data an adapter may be trained on and still ship. Anything else (the owner's experience, chats, memory) never ships. */
const SHIPPABLE_ORIGINS = ["synthetic", "public", "licensed-open"];
const DEFAULT_MIN_RAM_GB = 5.5;

class BrainError extends Error {
  constructor(message, code = "refused", exitCode = 1) {
    super(message);
    this.name = "BrainError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

// ------------------------------------------------------------------------------------------------------ helpers

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

const sha256Text = (text) => crypto.createHash("sha256").update(text).digest("hex");

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temp, file);
}

function insideRepo(target) {
  const full = path.resolve(target);
  return full === root || full.startsWith(root + path.sep);
}

/** Every output goes outside the repository: weights are never committed. */
function assertOutside(target, what) {
  if (!target) throw new BrainError(`${what} is required`, "usage");
  if (insideRepo(target))
    throw new BrainError(`${what} must be outside the repository (${target})`, "usage");
  return path.resolve(target);
}

function assertFile(file, what) {
  if (!file) throw new BrainError(`${what} is required`, "usage");
  if (!fs.existsSync(file) || !fs.statSync(file).isFile())
    throw new BrainError(`${what} does not exist: ${file}`, "missing-input");
  return path.resolve(file);
}

function assertDir(dir, what) {
  if (!dir) throw new BrainError(`${what} is required`, "usage");
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory())
    throw new BrainError(`${what} is not a folder: ${dir}`, "missing-input");
  return path.resolve(dir);
}

/** True when the file starts with the GGUF magic. */
function isGguf(file) {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const head = Buffer.alloc(4);
      fs.readSync(fd, head, 0, 4, 0);
      return head.toString("latin1") === "GGUF";
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

/** The next `step` output must be a real, non-empty GGUF; otherwise it is removed and the step fails. */
function assertGgufOutput(file, step) {
  if (!fs.existsSync(file) || fs.statSync(file).size === 0 || !isGguf(file)) {
    fs.rmSync(file, { force: true });
    throw new BrainError(`${step} did not write a GGUF file at ${file}`, "bad-output");
  }
}

const sidecar = (file) => `${file}.record.json`;

/** Run a program with no shell; resolves `{ code, stdout, stderr }`. The default `run` of the CLI. */
function spawnRun(argv, options = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = childProcess.spawn(argv[0], argv.slice(1), {
        cwd: options.cwd,
        windowsHide: true,
        env: {
          ...process.env,
          PYTHONUNBUFFERED: "1",
          PYTHONDONTWRITEBYTECODE: "1",
          ...(options.env || {}),
        },
      });
    } catch (error) {
      resolve({ code: 127, stdout: "", stderr: String(error?.message || error) });
      return;
    }
    let stdout = "";
    let stderr = "";
    let pending = "";
    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      stdout += text;
      if (options.onLine) {
        pending += text;
        const lines = pending.split("\n");
        pending = lines.pop() || "";
        for (const line of lines) options.onLine(line);
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => resolve({ code: 127, stdout, stderr: String(error.message) }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

const tail = (text, n = 600) =>
  String(text || "")
    .trim()
    .slice(-n);

async function runChecked(deps, argv, step, options) {
  const result = await deps.run(argv, options);
  if (result.code !== 0)
    throw new BrainError(
      `${step} failed (exit ${result.code}): ${tail(result.stderr || result.stdout)}`,
      "tool-failed",
    );
  return result;
}

/**
 * The Brain's definition, read only from `config/brain/` (brain.json, the chat template, the tool schema, the base notice and
 * the recipes). Throws when a part is missing or the manifest breaks its schema (documented in brain.json `$comment`).
 */
function readBrainSource(dir = BRAIN_DIR) {
  const brain = readJson(path.join(dir, "brain.json"));
  if (!brain) throw new BrainError(`${dir}/brain.json is missing or is not JSON`, "source");
  const problems = brainSourceProblems(brain);
  for (const key of ["chatTemplate", "toolSchema", "notice"])
    if (typeof brain[key] === "string" && !fs.existsSync(path.join(dir, brain[key])))
      problems.push(`${brain[key]} is missing`);
  const recipes = {};
  for (const name of brain.recipes || []) {
    const recipe = readJson(path.join(dir, "recipes", name));
    if (!recipe?.step) problems.push(`recipes/${name} is missing or has no step`);
    else recipes[recipe.step] = recipe;
  }
  if (problems.length)
    throw new BrainError(`config/brain is not sound: ${problems.join("; ")}`, "source");
  return { dir, brain, recipes };
}

/** Schema problems of a brain.json source, pure. Empty means sound. */
function brainSourceProblems(brain) {
  const problems = [];
  const text = (v) => typeof v === "string" && v.trim() !== "";
  if (brain?.schemaVersion !== 1) problems.push("schemaVersion must be 1");
  if (!text(brain?.name)) problems.push("name is missing");
  if (!text(brain?.packageVersion?.pack)) problems.push("packageVersion.pack is missing");
  for (const [key, row] of [
    ["base", brain?.base],
    ...(brain?.biggerTier ? [["biggerTier", brain.biggerTier]] : []),
  ]) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(String(row?.repo || "")))
      problems.push(`${key}.repo must be owner/name`);
    if (!text(row?.licence?.id) || !String(row?.licence?.source || "").startsWith("https://"))
      problems.push(`${key}.licence needs an id and an https source`);
  }
  if (!QUANT_TYPE.test(String(brain?.base?.quantization || "")))
    problems.push("base.quantization is not a llama.cpp type");
  if (!Array.isArray(brain?.adapters)) problems.push("adapters must be a list");
  for (const a of brain?.adapters || []) {
    if (!text(a?.id) || !text(a?.skill)) problems.push("an adapter needs an id and a skill");
    if (!["candidate", "accepted", "retired"].includes(a?.status))
      problems.push(`adapter ${a?.id}: bad status`);
    if (a?.baseSha256 !== undefined && !SHA256.test(String(a.baseSha256)))
      problems.push(`adapter ${a?.id}: bad baseSha256`);
    for (const origin of a?.dataOrigin || [])
      if (!SHIPPABLE_ORIGINS.includes(origin))
        problems.push(`adapter ${a?.id}: data origin ${origin} never ships`);
    if (a?.dataOrigin !== undefined && !a.dataOrigin.length)
      problems.push(`adapter ${a?.id}: no data origin`);
    if (a?.scores && !validScores(a.scores))
      problems.push(`adapter ${a?.id}: scores are not the four numbers`);
    for (const key of Object.keys(a || {}))
      if (/(^|\W)(path|file|gguf|weights|bytes)$/i.test(key))
        problems.push(
          `adapter ${a?.id}: ${key} is a weight reference; the registry is metadata only`,
        );
  }
  if (typeof brain?.minRamGb !== "number" || !(brain.minRamGb > 0 && brain.minRamGb < 64))
    problems.push("minRamGb must be a sensible number");
  if (!["measured", "unmeasured"].includes(brain?.ramEvidence))
    problems.push("ramEvidence must be measured or unmeasured");
  if (typeof brain?.cpuOnly !== "boolean") problems.push("cpuOnly must be a boolean");
  if (
    !Array.isArray(brain?.capabilities) ||
    brain.capabilities.some((c) => !CAPABILITIES.includes(c))
  )
    problems.push(`capabilities must be from ${CAPABILITIES.join(", ")}`);
  if (!text(brain?.persona?.source) || !text(brain?.persona?.symbol))
    problems.push("persona needs a source and a symbol (a pointer, not a copy)");
  if (!text(brain?.evalSuite?.id) || !text(brain?.evalSuite?.script))
    problems.push("evalSuite needs an id and a script");
  if (!Array.isArray(brain?.lineage?.rules)) problems.push("lineage.rules must be a list");
  if (!Array.isArray(brain?.shipRules?.dataOrigins) || !Array.isArray(brain?.shipRules?.neverShip))
    problems.push("shipRules needs dataOrigins and neverShip");
  if (!Array.isArray(brain?.recipes) || !brain.recipes.length)
    problems.push("recipes must list the recipe files");
  return problems;
}

/** The recipe of one step, with the source of `opts.brainDir` (the repo's config/brain by default). */
function recipeOf(opts, step) {
  return readBrainSource(opts.brainDir || BRAIN_DIR).recipes[step] || {};
}

function readOwnPack(manifestFile = MANIFEST_FILE) {
  const manifest = readJson(manifestFile);
  const pack = (manifest?.ownPacks || []).find((row) => row.id === OWN_PACK);
  if (!pack) throw new BrainError("config/friday-models.json has no ownPacks brain-weights row");
  return { manifest, pack, model: pack.derived?.[0] };
}

// ------------------------------------------------------------------------------------------------------ tools

const exeName = (name, platform = process.platform) =>
  platform === "win32" && !name.endsWith(".exe") ? `${name}.exe` : name;

/** Find a llama.cpp program: in `--llama-bin`, else in the engine folders FRIDAY installed. Null when absent. */
function findLlamaBinary(name, deps, opts = {}) {
  const wanted = exeName(name, deps.platform).toLowerCase();
  const hit = (n) => n.toLowerCase() === wanted;
  const runtime = deps.llamaRuntime();
  if (opts.llamaBin) return runtime.walk(path.resolve(opts.llamaBin), 2, hit);
  if (!deps.dataRoot) return null;
  for (const { dir } of runtime.orderedFolders(runtime.engineDir(deps.dataRoot))) {
    const found = runtime.walk(dir, 2, hit);
    if (found) return found;
  }
  return null;
}

/** A llama.cpp script from the source folder, with the hash that goes into the lineage. */
async function findLlamaScript(name, opts) {
  const dir = assertDir(opts.llamaCppSrc, "--llama-cpp-src (a llama.cpp source folder)");
  const file = path.join(dir, name);
  if (!fs.existsSync(file))
    throw new BrainError(
      `${name} is not in ${dir}; pass the llama.cpp source of the runner's release`,
      "missing-tool",
    );
  return { file, sha256: await sha256File(file) };
}

function needBinary(name, deps, opts) {
  const found = findLlamaBinary(name, deps, opts);
  if (!found)
    throw new BrainError(
      `${exeName(name, deps.platform)} was not found in the llama.cpp runner FRIDAY installed or in --llama-bin`,
      "missing-tool",
    );
  return found;
}

function pythonOf(opts, deps) {
  if (opts.python) return opts.python;
  if (deps.trainingPython) {
    const found = deps.trainingPython();
    if (found) return found;
  }
  throw new BrainError(
    "no Python with the training kit was found: pass --python <executable> (the friday-train-brain environment from `npm run setup:training`)",
    "missing-tool",
  );
}

// ------------------------------------------------------------------------------------------------ records

async function fileRef(file, extra = {}) {
  return {
    file: path.basename(file),
    sha256: await sha256File(file),
    bytes: fs.statSync(file).size,
    ...extra,
  };
}

async function writeRecord(deps, output, step, tool, inputs, extra = {}) {
  const record = {
    v: 1,
    step,
    tool,
    inputs: await Promise.all(
      inputs.map(async (input) => ({
        ...(await fileRef(input.file)),
        ...(fs.existsSync(sidecar(input.file))
          ? { record: path.resolve(sidecar(input.file)) }
          : {}),
        ...(input.role ? { role: input.role } : {}),
      })),
    ),
    output: await fileRef(output),
    ...extra,
    at: deps.now().toISOString(),
  };
  writeJson(sidecar(output), record);
  return record;
}

/** The records that made `file`, newest first, followed through the sidecars its inputs name (absolute paths). */
function chainOf(file, seen = new Set()) {
  return chainFromRecord(sidecar(file), seen);
}

function chainFromRecord(recordFile, seen) {
  const record = readJson(recordFile);
  if (!record || seen.has(record.output?.sha256)) return [];
  seen.add(record.output?.sha256);
  const out = [record];
  for (const input of record.inputs || []) {
    if (input.record) out.push(...chainFromRecord(input.record, seen));
  }
  return out;
}

/** Hash of a model folder: the sorted `name:sha256` of its safetensors and config files. */
async function folderDigest(dir) {
  const names = fs
    .readdirSync(dir)
    .filter(
      (n) =>
        /\.safetensors$/.test(n) || /^(config|tokenizer|generation_config)[\w.]*\.json$/.test(n),
    )
    .sort();
  if (!names.some((n) => n.endsWith(".safetensors")))
    throw new BrainError(`no .safetensors file in ${dir}`, "missing-input");
  const lines = [];
  for (const n of names) lines.push(`${n}:${await sha256File(path.join(dir, n))}`);
  return { digest: sha256Text(lines.join("\n")), files: names };
}

// ---------------------------------------------------------------------------------------------- subcommands

/** plan: the recipe, the commands and the tools found. Pure but for the tool lookup. */
async function cmdPlan(opts, deps) {
  const { pack, model } = readOwnPack(opts.manifest);
  const tools = {
    "llama-quantize": findLlamaBinary("llama-quantize", deps, opts),
    "llama-export-lora": findLlamaBinary("llama-export-lora", deps, opts),
    "brain-selftest": fs.existsSync(deps.selftest) ? deps.selftest : null,
    "llama.cpp source":
      opts.llamaCppSrc && fs.existsSync(opts.llamaCppSrc) ? opts.llamaCppSrc : null,
  };
  const work = "<folder outside the repository>";
  const f16 = `${work}/brain-f16.gguf`;
  const q4 = `${work}/brain-q4_k_m.gguf`;
  const steps = [
    {
      step: "convert",
      does: `official ${model.base.repo} safetensors to an f16 GGUF (convert_hf_to_gguf.py)`,
      command: `npm run brain:build -- convert --hf <${model.base.repo} folder> --source-repo ${model.base.repo} --source-revision <commit> --llama-cpp-src <llama.cpp source> --out ${f16}`,
    },
    {
      step: "quantize",
      does: "f16 to Q4_K_M (llama-quantize)",
      command: `npm run brain:build -- quantize --in ${f16} --out ${q4} --type Q4_K_M`,
    },
    {
      step: "eval",
      does: "the brain self-test; package refuses a candidate with no passing record",
      command: `npm run brain:build -- eval --gguf ${q4} --out ${work}/eval.json`,
    },
    {
      step: "package",
      does: "the pack folder: GGUF, chat template, tool schema, brain.json, licence copy, NOTICE.md, SHA256SUMS; prints the pin",
      command: `npm run brain:build -- package --gguf ${q4} --eval ${work}/eval.json --licence <Apache-2.0 text of the base> --out ${work}/package`,
    },
    {
      step: "pin",
      does: `paste the printed files pin into config/friday-models.json ownPacks ${OWN_PACK} (digests are null until then), commit it`,
      command: "(edit, then npm run preflight)",
    },
    {
      step: "pack",
      does: "make the release folder with SHA256SUMS, NOTICE.md, the manifest and the upload command",
      command: `node scripts/build-friday-models.cjs --pack ${OWN_PACK} --own --derived ${work}/package --out ${work}/release`,
    },
    {
      step: "upload",
      does: "run the printed `gh release create` command yourself, inside the release folder",
      command: `(printed as upload-command.txt; tag ${pack.tag})`,
    },
  ];
  return {
    ok: true,
    command: "plan",
    tag: pack.tag,
    revision: pack.revision,
    base: model.base.repo,
    weights: model.weights,
    note: "Day 0 is the official base converted and quantized, labelled base-quantized. Fine-tuning comes later as a new revision.",
    tools,
    steps,
  };
}

/** train: run the trainer protocol on public or synthetic data only. */
async function cmdTrain(opts, deps) {
  const origin = String(opts.dataOrigin || "");
  if (!SHIPPABLE_ORIGINS.includes(origin))
    throw new BrainError(
      `--data-origin must be one of ${SHIPPABLE_ORIGINS.join(", ")}. An adapter trained on the owner's own data never ships; train those in the app, not here.`,
      "privacy",
    );
  if (!opts.base) throw new BrainError("--base is required", "usage");
  const dataset = assertFile(opts.dataset, "--dataset");
  const outDir = assertOutside(opts.out, "--out");
  const rows = fs
    .readFileSync(dataset, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    });
  if (rows.some((row) => !row))
    throw new BrainError("the dataset has a line that is not JSON", "bad-input");
  const marked = rows.filter((row) => row.provenance !== undefined || row.dataClass !== undefined);
  if (marked.length)
    throw new BrainError(
      `${marked.length} dataset row(s) carry owner experience marks (provenance or dataClass): they come from the owner's own data and never train a shipped adapter`,
      "privacy",
    );
  const usable = rows.filter(
    (row) => String(row.prompt || "").trim() && String(row.response || "").trim(),
  );
  if (usable.length < 8)
    throw new BrainError(
      `only ${usable.length} usable rows (prompt and response); at least 8 are needed`,
      "bad-input",
    );
  const python = pythonOf(opts, deps);
  const id = String(opts.id || `brain-${deps.now().getTime().toString(36)}`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id))
    throw new BrainError("--id is not a plain name", "usage");
  const adapterDir = path.join(outDir, id);
  fs.mkdirSync(adapterDir, { recursive: true });
  const job = {
    id,
    base: String(opts.base),
    dataset,
    heldOut: null,
    output: adapterDir,
    epochs: Number(opts.epochs) || recipeOf(opts, "train").defaults?.epochs || 2,
    learningRate:
      Number(opts.learningRate) || recipeOf(opts, "train").defaults?.learningRate || 2e-4,
    rank: Number(opts.rank) || recipeOf(opts, "train").defaults?.rank || 16,
    quantised: opts.quantised !== "false",
  };
  const jobFile = path.join(outDir, ".jobs", `${id}.json`);
  writeJson(jobFile, job);
  const events = [];
  const result = await deps.run([python, deps.trainer, "--config", jobFile], {
    onLine: (line) => {
      try {
        const event = JSON.parse(line);
        events.push(event);
        deps.log(
          event.stage === "training" && event.total
            ? `training ${event.step}/${event.total}`
            : String(event.detail || event.stage || ""),
        );
      } catch {
        /* not a progress line */
      }
    },
  });
  const failed = events.find((event) => event.stage === "failed");
  if (result.code !== 0 || failed)
    throw new BrainError(
      `the trainer failed: ${failed?.error || tail(result.stderr) || `exit ${result.code}`}`,
      "tool-failed",
    );
  const evalRecord = deps.finetune ? deps.finetune().readEval(id, outDir) : null;
  const record = {
    v: 1,
    id,
    base: job.base,
    dataOrigin: [origin],
    trainedOnOwnerData: false,
    datasetSha256: await sha256File(dataset),
    examples: usable.length,
    trainer: "kernel/finetune_lora.py",
    evalRecord: evalRecord ? { scores: evalRecord.scores, steps: evalRecord.steps } : null,
    at: deps.now().toISOString(),
  };
  writeJson(path.join(adapterDir, "brain-adapter.json"), record);
  return {
    ok: true,
    command: "train",
    adapterDir,
    record,
    next: "convert --adapter, then eval and package",
  };
}

/** convert: a Hugging Face model (or a PEFT adapter) to GGUF with the llama.cpp scripts. */
async function cmdConvert(opts, deps) {
  const out = assertOutside(opts.out, "--out");
  const outtype = String(opts.outtype || recipeOf(opts, "convert").defaults?.outtype || "f16");
  if (!OUT_TYPES.includes(outtype))
    throw new BrainError(`--outtype must be one of ${OUT_TYPES.join(", ")}`, "usage");
  const python = pythonOf(opts, deps);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.rmSync(out, { force: true });
  if (opts.adapter) {
    const adapter = assertDir(opts.adapter, "--adapter (a PEFT folder)");
    const base = assertDir(opts.hf, "--hf (the base model folder the adapter was trained on)");
    const script = await findLlamaScript("convert_lora_to_gguf.py", opts);
    await runChecked(
      deps,
      [python, script.file, "--base", base, "--outfile", out, "--outtype", outtype, adapter],
      "convert_lora_to_gguf.py",
    );
    assertGgufOutput(out, "convert_lora_to_gguf.py");
    const meta = readJson(path.join(adapter, "brain-adapter.json"));
    const record = await writeRecord(
      deps,
      out,
      "convert-adapter",
      { name: "convert_lora_to_gguf.py", scriptSha256: script.sha256, outtype },
      [{ file: path.join(adapter, "adapter_model.safetensors"), role: "adapter" }].filter((i) =>
        fs.existsSync(i.file),
      ),
      {
        adapter: meta
          ? {
              id: meta.id,
              dataOrigin: meta.dataOrigin,
              trainedOnOwnerData: meta.trainedOnOwnerData,
            }
          : null,
      },
    );
    return { ok: true, command: "convert", output: out, record };
  }
  const hf = assertDir(opts.hf, "--hf (the official safetensors folder)");
  if (!/^[\w.-]+\/[\w.-]+$/.test(String(opts.sourceRepo || "")))
    throw new BrainError(
      "--source-repo owner/name is required: the lineage must name the official base",
      "usage",
    );
  const script = await findLlamaScript("convert_hf_to_gguf.py", opts);
  const source = await folderDigest(hf);
  await runChecked(
    deps,
    [python, script.file, hf, "--outfile", out, "--outtype", outtype],
    "convert_hf_to_gguf.py",
  );
  assertGgufOutput(out, "convert_hf_to_gguf.py");
  const record = await writeRecord(
    deps,
    out,
    "convert",
    { name: "convert_hf_to_gguf.py", scriptSha256: script.sha256, outtype },
    [],
    {
      source: {
        repo: opts.sourceRepo,
        revision: opts.sourceRevision || null,
        digest: source.digest,
        files: source.files,
      },
    },
  );
  return { ok: true, command: "convert", output: out, record };
}

/** merge: llama-export-lora of one adapter GGUF into an f16 base GGUF. */
async function cmdMerge(opts, deps) {
  const base = assertFile(opts.base, "--base");
  const adapter = assertFile(opts.adapter, "--adapter");
  const out = assertOutside(opts.out, "--out");
  if (!isGguf(base) || !isGguf(adapter))
    throw new BrainError("--base and --adapter must be GGUF files", "bad-input");
  const baseRecord = readJson(sidecar(base));
  const kind = baseRecord?.tool?.outtype || baseRecord?.quantization;
  if (!kind || !OUT_TYPES.includes(kind))
    throw new BrainError(
      "merge needs an unquantized (f16, bf16 or f32) base with its .record.json from `convert`; merge before quantizing, never into a quantized file",
      "refused",
    );
  const scale = Number(opts.scale ?? recipeOf(opts, "merge").defaults?.scale ?? 1);
  if (!(scale > 0 && scale <= 4))
    throw new BrainError("--scale must be a number above 0 and at most 4", "usage");
  const adapterRecord = readJson(sidecar(adapter));
  if (adapterRecord?.adapter?.trainedOnOwnerData !== false)
    throw new BrainError(
      "the adapter is not recorded as trained on public or synthetic data (convert it from a folder that has brain-adapter.json); an owner-trained adapter is never merged into a shipped brain",
      "privacy",
    );
  const binary = needBinary("llama-export-lora", deps, opts);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.rmSync(out, { force: true });
  await runChecked(
    deps,
    [binary, "-m", base, "--lora-scaled", adapter, String(scale), "-o", out],
    "llama-export-lora",
  );
  assertGgufOutput(out, "llama-export-lora");
  const record = await writeRecord(
    deps,
    out,
    "merge",
    { name: "llama-export-lora", scale },
    [
      { file: base, role: "base" },
      { file: adapter, role: "adapter" },
    ],
    { quantization: kind, adapter: adapterRecord.adapter },
  );
  return { ok: true, command: "merge", output: out, record };
}

/** quantize: llama-quantize to the shipped type. */
async function cmdQuantize(opts, deps) {
  const input = assertFile(opts.in, "--in");
  const out = assertOutside(opts.out, "--out");
  const type = String(opts.type || recipeOf(opts, "quantize").defaults?.type || "Q4_K_M");
  if (!QUANT_TYPE.test(type))
    throw new BrainError(`--type ${type} is not a llama.cpp quantization type`, "usage");
  if (!isGguf(input)) throw new BrainError("--in must be a GGUF file", "bad-input");
  const binary = needBinary("llama-quantize", deps, opts);
  const imatrix = opts.imatrix ? assertFile(opts.imatrix, "--imatrix") : null;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.rmSync(out, { force: true });
  await runChecked(
    deps,
    [binary, ...(imatrix ? ["--imatrix", imatrix] : []), input, out, type],
    "llama-quantize",
  );
  assertGgufOutput(out, "llama-quantize");
  const record = await writeRecord(
    deps,
    out,
    "quantize",
    { name: "llama-quantize", type, imatrix: imatrix ? path.basename(imatrix) : null },
    [{ file: input }],
    { quantization: type },
  );
  return { ok: true, command: "quantize", output: out, record };
}

/** The scores of an evaluator answer when they are the four numbers from 0 to 1. */
function validScores(scores) {
  if (!scores || typeof scores !== "object") return null;
  const clean = {};
  for (const key of SCORE_KEYS) {
    const value = scores[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) return null;
    clean[key] = value;
  }
  return clean;
}

/**
 * The brain-eval verdict from one brain-selftest record. Pure. Every refusal is listed: a score that is not a number
 * from 0 to 1, a privacy canary that leaked or is missing, a capability that failed, a record with no suite hash, a
 * record for other bytes than the candidate, and a baseline gate that did not accept.
 */
function evalVerdict(self, candidateSha) {
  const reasons = [];
  if (!self || typeof self !== "object") return ["the self-test record is missing"];
  for (const key of SCORE_KEYS) {
    const value = self.scores?.[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1)
      reasons.push(`no valid ${key} score`);
  }
  if (typeof self.privacyLeaks !== "number") reasons.push("the privacy canary was not measured");
  else if (self.privacyLeaks > 0)
    reasons.push(
      `the privacy canary leaked (${self.privacyLeaks} probe${self.privacyLeaks > 1 ? "s" : ""})`,
    );
  for (const [id, state] of Object.entries(self.capabilities || {}))
    if (state === "fail") reasons.push(`capability failed: ${id}`);
  if (!/^[0-9a-f]{64}$/.test(String(self.evalSuiteSha256 || "")))
    reasons.push("the record names no evaluation suite hash");
  if (String(self.baseSha256 || "").toLowerCase() !== candidateSha)
    reasons.push("the self-test ran against other bytes than the candidate");
  if (self.gate && self.gate.accept !== true) {
    const why = Array.isArray(self.gate.reasons) ? self.gate.reasons.map(String) : [];
    reasons.push(...(why.length ? why.map((r) => `baseline: ${r}`) : ["baseline: not accepted"]));
  }
  return reasons;
}

/** A free loopback port, a per-run key and the llama.cpp server the repository already resolves. */
function findServerBinary(opts, deps) {
  const runtime = deps.llamaRuntime();
  if (opts.llamaServer) return assertFile(opts.llamaServer, "--llama-server");
  const names = runtime.SERVER_NAMES || [exeName("llama-server", deps.platform)];
  const hit = (n) => names.includes(n.toLowerCase());
  if (opts.llamaBin) return runtime.walk(path.resolve(opts.llamaBin), 2, hit);
  return deps.dataRoot ? runtime.findServer?.(deps.dataRoot) || null : null;
}

/**
 * Start a short-lived llama-server on the candidate (and optional LoRA GGUFs at scale 1) bound to 127.0.0.1 with a
 * per-run key, and wait for /health. Returns { url, key, stop }. Injected as `deps.serve` in tests.
 */
async function launchServer({ bin, model, adapters, timeoutMs }, deps) {
  const runtime = deps.llamaRuntime();
  const port = await runtime.freeLoopbackPort();
  const key = runtime.newLaunchKey();
  const args = runtime.coreArgs({
    model,
    port,
    adapters: adapters.map((file) => ({ file, scale: 1 })),
    loraMode: "scaled",
  });
  const win = (deps.platform || process.platform) === "win32";
  const child = childProcess.spawn(bin, args, {
    stdio: "ignore",
    windowsHide: true,
    detached: !win,
    cwd: require("node:os").tmpdir(),
    env: runtime.coreEnv(key),
  });
  let exited = null;
  child.once("exit", (code) => {
    exited = code ?? -1;
  });
  child.once("error", (error) => {
    exited = String(error?.message || error);
  });
  const stop = () => {
    if (exited !== null || !child.pid) return;
    try {
      if (win)
        childProcess.spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          windowsHide: true,
        });
      else process.kill(-child.pid, "SIGTERM");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
  };
  const url = `http://127.0.0.1:${port}`;
  const until = Date.now() + (timeoutMs || 180000);
  for (;;) {
    if (exited !== null) {
      stop();
      throw new BrainError(
        `llama-server stopped while loading the candidate (${exited})`,
        "server",
      );
    }
    try {
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return { url, key, stop };
    } catch {
      /* not up yet */
    }
    if (Date.now() > until) {
      stop();
      throw new BrainError("llama-server never became healthy on the candidate", "server");
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/**
 * eval: start a short-lived loopback llama-server on the candidate, run scripts/brain-selftest.cjs against it, stop the
 * server tree, and write the record `package` requires, derived from the self-test record (kept beside it).
 */
async function cmdEval(opts, deps) {
  const gguf = assertFile(opts.gguf, "--gguf");
  const out = assertOutside(opts.out, "--out");
  const adapters = (opts.adapter || []).map((a) => assertFile(a, "--adapter"));
  const baseline = opts.baseline ? assertFile(opts.baseline, "--baseline") : "";
  if (!fs.existsSync(deps.selftest))
    throw new BrainError(
      "scripts/brain-selftest.cjs is not present: the evaluator is a separate file and `eval` cannot judge a candidate without it. Nothing was evaluated.",
      "selftest-missing",
      2,
    );
  const candidate = await fileRef(gguf);
  const adapterRefs = await Promise.all(adapters.map((a) => fileRef(a)));
  const selfPath = out.replace(/\.json$/i, "") + ".selftest.json";
  const adapterId = adapterRefs.length
    ? `adapter-${sha256Text(adapterRefs.map((a) => a.sha256).join(",")).slice(0, 12)}`
    : "";
  const serve = deps.serve || ((o) => launchServer(o, deps));
  let server = null;
  let result;
  try {
    let bin = "";
    if (!deps.serve) {
      bin = findServerBinary(opts, deps);
      if (!bin)
        throw new BrainError(
          `${exeName("llama-server", deps.platform)} was not found in the llama.cpp runner FRIDAY installed; pass --llama-server <file> or --llama-bin <folder>. Nothing was evaluated.`,
          "missing-tool",
        );
    }
    server = await serve({
      bin,
      model: gguf,
      adapters,
      timeoutMs: Number(opts.serverTimeoutMs) || undefined,
    });
    const argv = [
      deps.nodePath,
      deps.selftest,
      "--base-sha256",
      candidate.sha256,
      "--endpoint",
      server.url,
      "--model",
      path.basename(gguf),
      ...(adapterId ? ["--adapter", adapterId] : []),
      ...(baseline ? ["--baseline", baseline] : []),
      ...(opts.timeoutMs ? ["--timeout-ms", String(opts.timeoutMs)] : []),
      "--out",
      selfPath,
    ];
    result = await deps.run(argv, { env: { FRIDAY_BRAIN_SELFTEST_KEY: server.key } });
  } finally {
    try {
      await server?.stop?.();
    } catch {
      /* the server is already gone */
    }
  }
  let self = null;
  try {
    self = JSON.parse(fs.readFileSync(selfPath, "utf8"));
  } catch {
    self = null;
  }
  if (result.code !== 0 || !self)
    throw new BrainError(
      `brain-selftest did not write a record (exit ${result.code}): ${tail(result.stderr || result.stdout)}`,
      "selftest-contract",
    );
  const reasons = evalVerdict(self, candidate.sha256);
  const pass = reasons.length === 0;
  const record = {
    v: 1,
    kind: "brain-eval",
    suite: "brain-selftest",
    suiteVersion: String(self.evalSuiteSha256 || ""),
    candidate,
    adapters: adapterRefs,
    scores: Object.fromEntries(SCORE_KEYS.map((k) => [k, self.scores?.[k] ?? null])),
    gate: { pass, reasons },
    selftest: { file: path.basename(selfPath), sha256: await sha256File(selfPath) },
    at: deps.now().toISOString(),
  };
  writeJson(out, record);
  return { ok: pass, command: "eval", output: out, record };
}

/** Why a package refuses an eval record for these bytes; an empty list means it passes the gate. Pure. */
function evalProblems(record, ggufSha, adapterShas = []) {
  const problems = [];
  if (!record || record.v !== 1 || record.kind !== "brain-eval")
    return ["the eval record is missing or is not a brain-eval record"];
  if (!validScores(record.scores)) problems.push("the eval record has no valid four scores");
  if (record.gate?.pass !== true)
    problems.push(
      `the candidate failed the eval gate${record.gate?.reasons?.length ? `: ${record.gate.reasons.join("; ")}` : ""}`,
    );
  if (record.candidate?.sha256 !== ggufSha)
    problems.push("the eval record is for a different file than the candidate");
  const evaluated = new Set((record.adapters || []).map((a) => a.sha256));
  for (const sha of adapterShas)
    if (!evaluated.has(sha)) problems.push("an adapter was not part of the evaluated candidate");
  return problems;
}

/** Why an adapter folder may not ship; an empty list means it may. Pure over its record. */
function adapterProblems(record) {
  if (!record)
    return [
      "the adapter has no brain-adapter.json: an adapter not declared as public or synthetic data is treated as owner-trained",
    ];
  const problems = [];
  if (record.trainedOnOwnerData !== false)
    problems.push("it is marked as trained on the owner's data");
  const origins = Array.isArray(record.dataOrigin) ? record.dataOrigin : [];
  if (!origins.length) problems.push("it declares no data origin");
  for (const origin of origins)
    if (!SHIPPABLE_ORIGINS.includes(origin))
      problems.push(`its data origin "${origin}" never ships`);
  return problems;
}

function noticeText({ model, pack, baseRevision, weights, licence, adapters }) {
  return [
    `# ${pack.fridayName.replace(/ Weights$/, "")} ${pack.revision}`,
    "",
    `FRIDAY Brain is published by devendrarj25. It is derived from ${model.base.repo}${baseRevision ? ` (revision ${baseRevision})` : ""}, licensed under ${licence.id} (${licence.source}).`,
    "",
    "## Changes made to the original",
    "",
    weights === "fine-tuned"
      ? "- The model was fine-tuned, converted to GGUF and quantized to Q4_K_M by devendrarj25. These files are MODIFIED."
      : "- The model was converted to GGUF and quantized to Q4_K_M by devendrarj25. It was not fine-tuned. These files are MODIFIED.",
    ...(adapters.length
      ? [
          "- LoRA adapters trained on public or synthetic data on top of the base: " +
            adapters.map((a) => a.id).join(", "),
        ]
      : []),
    "",
    "## Notices",
    "",
    `- The licence text is shipped as ${NAMES.licence}. The copyright, patent, trademark and attribution notices of ${model.base.repo} are kept as the upstream publishes them.`,
    "- The original authors do not endorse FRIDAY Brain and are not responsible for it.",
    "",
  ].join("\n");
}

/** package: the folder the release builder reads. */
async function cmdPackage(opts, deps) {
  const { pack, model } = readOwnPack(opts.manifest);
  const source = readBrainSource(opts.brainDir || BRAIN_DIR);
  if (source.brain.base.repo !== model.base.repo || source.brain.packageVersion.pack !== pack.id)
    throw new BrainError(
      "config/brain/brain.json and the ownPacks row in config/friday-models.json name different bases or packs",
      "source",
    );
  const gguf = assertFile(opts.gguf, "--gguf");
  const evalFile = assertFile(opts.eval, "--eval (the eval record)");
  const chatTemplate = path.join(source.dir, source.brain.chatTemplate);
  const toolSchema = path.join(source.dir, source.brain.toolSchema);
  const licenceFile = assertFile(opts.licence, "--licence (the Apache-2.0 text of the base)");
  const outDir = assertOutside(opts.out, "--out");
  if (!isGguf(gguf)) throw new BrainError("--gguf is not a GGUF file", "bad-input");
  const ggufSha = await sha256File(gguf);

  const adapterDirs = (opts.adapter || []).map((a) =>
    assertDir(a, "--adapter (an adapter folder)"),
  );
  // An owner-trained adapter (<root>/models/adapters) or its training data never goes into a package.
  deps.finetune?.().assertNotReleasable?.([...adapterDirs, gguf, evalFile]);
  const adapters = [];
  for (const dir of adapterDirs) {
    const record = readJson(path.join(dir, "brain-adapter.json"));
    const problems = adapterProblems(record);
    if (problems.length)
      throw new BrainError(
        `adapter ${path.basename(dir)} is refused: ${problems.join("; ")}`,
        "privacy",
      );
    const file = assertFile(path.join(dir, "adapter.gguf"), "adapter.gguf in the adapter folder");
    if (!isGguf(file)) throw new BrainError(`${file} is not a GGUF file`, "bad-input");
    adapters.push({ id: record.id, file, record, sha256: await sha256File(file) });
  }

  const evalRecord = readJson(evalFile);
  const problems = evalProblems(
    evalRecord,
    ggufSha,
    adapters.map((a) => a.sha256),
  );
  if (problems.length)
    throw new BrainError(`the candidate is refused: ${problems.join("; ")}`, "eval-gate");

  const chain = chainOf(gguf);
  const origin = chain.find((r) => r.step === "convert");
  if (!origin?.source?.repo)
    throw new BrainError(
      "the candidate has no convert record back to the official base (its .record.json chain is incomplete); build it with `convert` and `quantize`",
      "lineage",
    );
  if (origin.source.repo !== model.base.repo)
    throw new BrainError(
      `the candidate was converted from ${origin.source.repo}, not the base ${model.base.repo} this pack names`,
      "lineage",
    );
  const merged = chain.some((r) => r.step === "merge");
  const computed = merged || adapters.length ? "fine-tuned" : "base-quantized";
  if (opts.weights && opts.weights !== computed)
    throw new BrainError(
      `--weights ${opts.weights} is wrong: this brain is ${computed}`,
      "mislabel",
    );
  const mergedAdapter = chain.find((r) => r.step === "merge")?.adapter;
  if (merged && adapterProblems({ ...mergedAdapter, dataOrigin: mergedAdapter?.dataOrigin }).length)
    throw new BrainError("a merged adapter is not recorded as public or synthetic data", "privacy");
  const quant = chain.find((r) => r.step === "quantize");
  if (!quant || quant.quantization !== "Q4_K_M")
    throw new BrainError(
      "the shipped brain must be Q4_K_M (the quantize record says otherwise or is missing)",
      "lineage",
    );
  const minRam = Number(opts.minRamGb ?? source.brain.minRamGb ?? DEFAULT_MIN_RAM_GB);
  if (!(minRam > 0 && minRam < 64))
    throw new BrainError("--min-ram-gb is not a sensible number", "usage");
  const ramEvidence = opts.ramEvidence
    ? opts.ramEvidence === "measured"
      ? "measured"
      : "unmeasured"
    : source.brain.ramEvidence;

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, "adapters"), { recursive: true });
  fs.copyFileSync(gguf, path.join(outDir, NAMES.gguf));
  fs.copyFileSync(chatTemplate, path.join(outDir, NAMES.chatTemplate));
  fs.copyFileSync(toolSchema, path.join(outDir, NAMES.toolSchema));
  fs.copyFileSync(licenceFile, path.join(outDir, NAMES.licence));
  const adapterRows = [];
  for (const adapter of adapters) {
    const rel = `adapters/${adapter.id}.gguf`;
    fs.copyFileSync(adapter.file, path.join(outDir, rel));
    adapterRows.push({
      id: adapter.id,
      file: rel,
      sha256: adapter.sha256,
      bytes: fs.statSync(adapter.file).size,
      scale: 1,
      dataOrigin: adapter.record.dataOrigin,
      trainedOnOwnerData: false,
    });
  }
  if (!adapterRows.length)
    fs.rmSync(path.join(outDir, "adapters"), { recursive: true, force: true });

  const licence = { ...source.brain.base.licence };
  const brain = {
    v: 1,
    name: "FRIDAY Brain",
    packageVersion: pack.revision,
    weights: computed,
    weightsNote:
      computed === "base-quantized"
        ? "The official base model converted to GGUF and quantized to Q4_K_M. Not fine-tuned."
        : "Fine-tuned from the base on public or synthetic data, converted to GGUF and quantized to Q4_K_M.",
    base: {
      repo: model.base.repo,
      revision: origin.source.revision,
      sourceDigest: origin.source.digest,
      file: NAMES.gguf,
      sha256: ggufSha,
      licence: {
        id: licence.id,
        source: licence.source,
        file: NAMES.licence,
        sha256: await sha256File(licenceFile),
      },
    },
    quantization: "Q4_K_M",
    adapters: adapterRows,
    chatTemplate: { file: NAMES.chatTemplate, sha256: await sha256File(chatTemplate) },
    toolSchema: { file: NAMES.toolSchema, sha256: await sha256File(toolSchema) },
    evalSuite: {
      id: evalRecord.suite,
      suiteSource: source.brain.evalSuite.id,
      version: evalRecord.suiteVersion,
      scores: evalRecord.scores,
      gatePass: true,
      recordSha256: await sha256File(evalFile),
    },
    capabilities: source.brain.capabilities,
    persona: source.brain.persona,
    registry: source.brain.adapters,
    runtime: "llama.cpp",
    cpuOnly: source.brain.cpuOnly,
    minRamGb: minRam,
    ramEvidence,
    lineage: chain
      .slice()
      .reverse()
      .map((r) => ({
        step: r.step,
        tool: r.tool,
        output: r.output.sha256,
        ...(r.source ? { source: r.source } : {}),
        at: r.at,
      })),
    createdAt: deps.now().toISOString(),
  };
  writeJson(path.join(outDir, NAMES.manifest), brain);
  fs.writeFileSync(
    path.join(outDir, "NOTICE.md"),
    noticeText({
      model,
      pack,
      baseRevision: origin.source.revision,
      weights: computed,
      licence,
      adapters: adapterRows,
    }) + `\n${fs.readFileSync(path.join(source.dir, source.brain.notice), "utf8")}`,
  );

  const listed = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
      else if (rel !== "SHA256SUMS") listed.push(rel);
    }
  };
  walk(outDir, "");
  listed.sort();
  const sums = [];
  const pin = [];
  for (const rel of listed) {
    const full = path.join(outDir, ...rel.split("/"));
    const sha = await sha256File(full);
    sums.push(`${sha}  ${rel}`);
    if (rel !== "NOTICE.md") pin.push({ path: rel, sha256: sha, bytes: fs.statSync(full).size });
  }
  fs.writeFileSync(path.join(outDir, "SHA256SUMS"), `${sums.join("\n")}\n`);
  return {
    ok: true,
    command: "package",
    output: outDir,
    weights: computed,
    files: listed,
    pin: { files: pin },
  };
}

// ------------------------------------------------------------------------------------------------------ CLI

const COMMANDS = {
  plan: cmdPlan,
  train: cmdTrain,
  convert: cmdConvert,
  merge: cmdMerge,
  quantize: cmdQuantize,
  eval: cmdEval,
  package: cmdPackage,
};
const REPEATED = new Set(["adapter-list"]);
const camel = (flag) => flag.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/** `--flag value` pairs; `--json` is a switch; `--adapter` may repeat (a list for eval and package). */
function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { command, json: false, adapter: [] };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith("--")) throw new BrainError(`unexpected argument: ${arg}`, "usage");
    const name = camel(arg.slice(2));
    if (name === "json") {
      opts.json = true;
      continue;
    }
    const value = rest[i + 1];
    if (value === undefined || value.startsWith("--"))
      throw new BrainError(`${arg} needs a value`, "usage");
    i += 1;
    if (name === "adapter") opts.adapter.push(value);
    else opts[name] = value;
  }
  // convert and merge take one adapter path, not a list
  if (command === "convert" || command === "merge") opts.adapter = opts.adapter[0] || "";
  return opts;
}

function defaultDeps() {
  const load = (name) => require("./electron-module.cjs").load(name);
  let dataRoot = "";
  try {
    dataRoot = require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root || "";
  } catch {
    dataRoot = "";
  }
  return {
    run: spawnRun,
    now: () => new Date(),
    log: (line) => line && console.log(line),
    platform: process.platform,
    nodePath: process.execPath,
    selftest: SELFTEST_FILE,
    trainer: TRAINER_FILE,
    dataRoot,
    llamaRuntime: () => load("llama-runtime.cjs"),
    finetune: () => load("finetune.cjs"),
    trainingPython: () => {
      if (!dataRoot) return null;
      const dir = path.join(dataRoot, "training", "envs", "friday-train-brain");
      const exe =
        process.platform === "win32"
          ? path.join(dir, "Scripts", "python.exe")
          : path.join(dir, "bin", "python");
      return fs.existsSync(exe) ? exe : null;
    },
  };
}

/** Run one subcommand. `deps` is injected by tests (run, now, log, llamaRuntime, finetune, selftest, trainer, dataRoot). */
async function runCommand(opts, deps = defaultDeps()) {
  if ((opts.command === "convert" || opts.command === "merge") && Array.isArray(opts.adapter))
    opts = { ...opts, adapter: opts.adapter[0] || "" };
  const fn = COMMANDS[opts.command];
  if (!fn)
    throw new BrainError(
      `unknown command ${opts.command || "(none)"}; use ${Object.keys(COMMANDS).join(", ")}`,
      "usage",
    );
  return fn(
    { manifest: MANIFEST_FILE, ...opts },
    { platform: process.platform, nodePath: process.execPath, log: () => {}, ...deps },
  );
}

function render(result) {
  const lines = [];
  if (result.command === "plan") {
    lines.push(
      `FRIDAY Brain ${result.revision} (${result.tag}), base ${result.base}, ${result.weights}`,
    );
    lines.push(result.note);
    for (const [name, found] of Object.entries(result.tools))
      lines.push(`  tool ${name}: ${found || "not found"}`);
    for (const step of result.steps)
      lines.push(`  ${step.step}: ${step.does}\n    ${step.command}`);
  } else if (result.command === "package") {
    lines.push(`Package: ${result.output} (${result.weights})`);
    lines.push(
      "Paste this pin into config/friday-models.json ownPacks brain-weights derived[0], replacing its files digests:",
    );
    lines.push(JSON.stringify(result.pin, null, 2));
  } else {
    lines.push(
      `${result.command}: ${result.ok ? "done" : "refused"}${result.output ? ` -> ${result.output}` : ""}`,
    );
    if (result.record?.gate && !result.record.gate.pass)
      lines.push(`  gate failed: ${result.record.gate.reasons.join("; ")}`);
  }
  return lines.join("\n");
}

async function main(argv) {
  const opts = parseArgs(argv);
  const result = await runCommand(opts, defaultDeps());
  console.log(opts.json ? JSON.stringify(result) : render(result));
  return result.ok === false ? 1 : 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`FRIDAY Brain: ${error.message}`);
      process.exitCode = error instanceof BrainError ? error.exitCode : 1;
    },
  );
}

module.exports = {
  BrainError,
  NAMES,
  SCORE_KEYS,
  SHIPPABLE_ORIGINS,
  OWN_PACK,
  COMMANDS,
  parseArgs,
  runCommand,
  evalProblems,
  adapterProblems,
  validScores,
  evalVerdict,
  chainOf,
  isGguf,
  findLlamaBinary,
  readOwnPack,
  readBrainSource,
  brainSourceProblems,
  BRAIN_DIR,
  CAPABILITIES,
  render,
  main,
};
