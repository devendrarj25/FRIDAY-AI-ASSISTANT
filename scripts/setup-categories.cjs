/**
 * The ten categories of `npm run setup` (plus the final check), and the ONE map that says which category an item belongs
 * to. The final check (step 11) prints its tables by category in this order, so the owner reads "Node + Electron", then
 * "Toolchain", and so on, the same order the steps ran in. Both the environment check (scripts/check-environment.cjs) and
 * the closing table (scripts/setup-notices.cjs) ask categoryOf, so an item is never in two categories.
 *
 *   CATEGORIES                       [{ n, title }] in step order; n is the step number (`Step N of 11`)
 *   categoryOf(item)                 the step number of an item ({ stage?, id?, phase?, kind? }); 11 when nothing says
 *   titleOf(n)                       the title of a category
 *   requirementOf(item)              "required" (the build or the running app needs it) or "later" (FRIDAY installs it from
 *                                    FRIDAY > Install Manager / Models); the data is config/setup-requirements.json
 *   blocksBuild(item)                true for a required item; the one question every readiness verdict asks
 *   categoryBlock(options)           the printed lines of one category: its title, its table, its offered items
 *
 * No download happens here; this file only reads and prints.
 */
"use strict";

const consoleTable = require("./console-table.cjs");

/** The titles are the ones setup prints in `Step N of 11` (setup-notices STAGES holds the same words; a test pins both). */
const CATEGORIES = Object.freeze([
  { n: 1, title: "Node + Electron" },
  { n: 2, title: "Toolchain" },
  { n: 3, title: "Agent tools" },
  { n: 4, title: "Python packages and runtimes" },
  { n: 5, title: "GPU libraries" },
  { n: 6, title: "Model runners" },
  { n: 7, title: "Chat models (fast + best)" },
  { n: 8, title: "Voice packs and models" },
  { n: 9, title: "Packs for the EXE" },
  { n: 10, title: "Tuning kits" },
  { n: 11, title: "Final check (no downloads)" },
]);

/** The tools the toolchain step installs (every other `tool:` item is an agent tool of step 3). */
const TOOLCHAIN_TOOLS = new Set([
  "tool:python",
  "tool:git",
  "tool:powershell",
  "tool:ffmpeg",
  "tool:tesseract-ocr",
  "tool:tesseract-language-pack-hindi-hin",
  "tool:visual-c-2015-2022-redistributable",
]);

const slugOf = (id) =>
  String(id)
    .toLowerCase()
    .replace(/[^a-z0-9:]+/g, "-")
    .replace(/-+$/g, "");

/**
 * Rules for ids that name one known item, first match wins (ids in lower case: a row id such as `electron-binary`, or a
 * notice id such as `tool:maven`). They come before the repair phase because a phase can hold two categories (the CUDA
 * libraries are a Python repair phase but a GPU category, Python itself is a toolchain item). After them the phase of the
 * row decides (STEP_OF_PHASE of doctor-probes), then PREFIX_RULES, which place the rest by the kind in the id.
 */
const ID_RULES = [
  [/^(?:tool:training-|other:training-kit|training)/, 10],
  [
    /^(?:node|npm|node-deps|tool:node-js|tool:npm|electron-.*|build-tools|nsis|signtool|tool:signtool|(?:other:)?installer-tools-nsis)$/,
    1,
  ],
  [
    /^(?:cuda-libs|gpu-.*|vulkan|onnx-runtime|(?:runtime|package|python):(?:gpu-.*|cuda-libs|onnxruntime-gpu|nvidia-.*))$/,
    5,
  ],
  [
    /^(?:wheelhouse|exe-.*|pack:(?:exe-.*|doctor-packs-that-ship-inside-the-exe|packs-for-the-exe))$/,
    9,
  ],
  [/^runtime:ollama-answers$/, 7],
  [
    /^(?:ollama|ollama-running|llama-backend|llama-answers|llamacpp-runtime|llamacpp-gpu|runtime:(?:ollama|ollama-setup|ollama-update|llama-answers|llamacpp-runtime|llamacpp-gpu|engines))$/,
    6,
  ],
  [/^(?:runtime:voice-runtimes|package:voice-.*|python:.*|python-.*|pip|sqlite)$/, 4],
  [
    /^(?:python|git|powershell|ffmpeg|tesseract.*|vc-.*|winget|shell-path|long-paths|disk|folder-location|port-.*)$/,
    2,
  ],
  [/^(?:setup-plan|setup-changed|models-summary|gpu-speech-proof)$/, 11],
];

/** The kind in the id (`model:`, `voice:`, `pack:`, `package:`, `tool:`), used when neither a rule nor a phase places an item. */
const PREFIX_RULES = [
  [/^model:/, 7],
  [/^(?:voice|pack):/, 8],
  [/^(?:package|runtime):/, 4],
  [/^tool:/, 3, (id) => !TOOLCHAIN_TOOLS.has(slugOf(id))],
  [/^tool:/, 2],
];

const KIND_CATEGORY = { tool: 3, package: 4, runtime: 4, pack: 9, model: 7, voice: 8, other: 11 };

/** The step number (1..11) of an item: its own `stage`, then the id rules, the repair phase, the id prefix, the kind, else 11. */
function categoryOf(item) {
  const stage = Number(item && item.stage);
  if (Number.isInteger(stage) && stage >= 1 && stage <= 11) return stage;
  const id = String((item && item.id) || "").toLowerCase();
  // A notice is recorded with the row name or its slug ("tool:Node.js", "tool:node-js"): both are the same item.
  const slug = slugOf(id);
  const place = (rules) => {
    for (const key of slug === id ? [id] : [id, slug])
      for (const [pattern, n, when] of rules)
        if (pattern.test(key) && (!when || when(key))) return n;
    return 0;
  };
  const named = place(ID_RULES);
  if (named) return named;
  try {
    const step = require("./doctor-probes.cjs").STEP_OF_PHASE[item && item.phase];
    if (Number.isInteger(step)) return step;
  } catch {
    /* without the probes the id prefix and the kind decide */
  }
  return place(PREFIX_RULES) || KIND_CATEGORY[item && item.kind] || 11;
}

let requirementData = null;
/** config/setup-requirements.json, read once; a missing or damaged file reads as "every category is required" (never a false ready). */
function requirements() {
  if (requirementData) return requirementData;
  try {
    const raw = JSON.parse(
      require("node:fs").readFileSync(
        require("node:path").join(__dirname, "..", "config", "setup-requirements.json"),
        "utf8",
      ),
    );
    requirementData = {
      byCategory: raw.byCategory || {},
      unnamedFailures: raw.unnamedFailures || {},
      rules: (Array.isArray(raw.rules) ? raw.rules : []).flatMap((rule) => {
        try {
          return [
            {
              class: rule.class === "later" ? "later" : "required",
              pattern: new RegExp(rule.match),
              cat: Array.isArray(rule.cat) ? rule.cat : null,
            },
          ];
        } catch {
          return [];
        }
      }),
    };
  } catch {
    requirementData = { byCategory: {}, unnamedFailures: {}, rules: [] };
  }
  return requirementData;
}

/** True when the environment switched the engine downloads off (FRIDAY_PREFETCH=0 or FRIDAY_PREFETCH_OLLAMA=0): nothing planned them. */
function enginesSwitchedOff(env = process.env) {
  const off = (name) => String((env && env[name]) ?? "").trim() === "0";
  return off("FRIDAY_PREFETCH") || off("FRIDAY_PREFETCH_OLLAMA");
}

/**
 * "required" or "later" for an item ({ id, stage, required?, ... }). An explicit `required` flag of the item wins, then the
 * phase switch (an engine item whose download phase the environment switched off was never planned, so it is a later item),
 * then the first rule of config/setup-requirements.json that matches its id (or slug) in its category, then the default of its
 * category. Nothing known reads as "required": an unplaced failure is never silently turned into a later install.
 */
function requirementOf(item, env = process.env) {
  if (item && typeof item.required === "boolean") return item.required ? "required" : "later";
  if (categoryOf(item) === 6 && enginesSwitchedOff(env)) return "later";
  const data = requirements();
  const n = categoryOf(item);
  const id = String((item && item.id) || "").toLowerCase();
  const slug = slugOf(id);
  for (const rule of data.rules) {
    if (rule.cat && !rule.cat.includes(n)) continue;
    if (rule.pattern.test(id) || rule.pattern.test(slug)) return rule.class;
  }
  return data.byCategory[n] === "later" ? "later" : "required";
}

/** True when the item must be fine for the build and the running app (the question every readiness verdict asks). */
function blocksBuild(item, env = process.env) {
  return requirementOf(item, env) === "required";
}

/** "required" or "later" for a failure of category `n` that no notice names (the stage's own tally counted it). */
function unnamedRequirementOf(n) {
  return requirements().unnamedFailures[n] === "later" ? "later" : "required";
}

/** The title of category `n`. */
function titleOf(n) {
  const found = CATEGORIES.find((category) => category.n === n);
  return found ? found.title : "";
}

/**
 * The lines of one category in the final check: `Step N  <title>`, then a table of its open rows (columns as given).
 * Prints nothing (an empty list) when it has no open row: a category that fully passes is only a row of the tally table.
 * Every line is at most `width` columns (the line width of the console). Pure.
 */
function categoryBlock({ n, rows = [], columns = [], width = consoleTable.lineWidth() } = {}) {
  if (!rows.length) return [];
  return [
    `Step ${n}  ${titleOf(n)}`,
    ...consoleTable.renderTable(rows, columns, { width: width + 1 }).split("\n"),
  ];
}

module.exports = {
  CATEGORIES,
  categoryOf,
  titleOf,
  categoryBlock,
  requirementOf,
  blocksBuild,
  enginesSwitchedOff,
  unnamedRequirementOf,
};
