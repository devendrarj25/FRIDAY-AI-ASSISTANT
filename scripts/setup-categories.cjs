/**
 * The ten categories of `npm run setup` (plus the final check), and the ONE map that says which category an item belongs
 * to. The final check (step 11) prints its tables by category in this order, so the owner reads "Node + Electron", then
 * "Toolchain", and so on, the same order the steps ran in. Both the environment check (scripts/check-environment.cjs) and
 * the closing table (scripts/setup-notices.cjs) ask categoryOf, so an item is never in two categories.
 *
 *   CATEGORIES                       [{ n, title }] in step order; n is the step number (`Step N of 11`)
 *   categoryOf(item)                 the step number of an item ({ stage?, id?, phase?, kind? }); 11 when nothing says
 *   titleOf(n)                       the title of a category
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
  [/^(?:node|npm|node-deps|tool:node-js|tool:npm|electron-.*|build-tools|nsis)$/, 1],
  [
    /^(?:cuda-libs|gpu-.*|vulkan|onnx-runtime|(?:runtime|package|python):(?:gpu-.*|cuda-libs|onnxruntime-gpu|nvidia-.*))$/,
    5,
  ],
  [/^(?:wheelhouse|exe-.*|pack:exe-.*)$/, 9],
  [/^runtime:ollama-answers$/, 7],
  [
    /^(?:ollama|ollama-running|llama-backend|llamacpp-runtime|llamacpp-gpu|runtime:(?:ollama|ollama-setup|ollama-update|llamacpp-runtime|llamacpp-gpu|engines))$/,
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

/** The title of category `n`. */
function titleOf(n) {
  const found = CATEGORIES.find((category) => category.n === n);
  return found ? found.title : "";
}

/** The offered names in one text; a lead every name shares (`Python package: `) is said once. */
function offeredText(offered) {
  const names = offered.map(({ name }) => String(name));
  const lead = (/^[^:]+: /.exec(names[0]) || [""])[0];
  if (names.length > 1 && lead && names.every((name) => name.startsWith(lead)))
    return `${lead}${names.map((name) => name.slice(lead.length)).join("; ")}`;
  return names.join("; ");
}

/**
 * The lines of one category in the final check: `Step N  <title>`, then a table of its open rows (columns as given), then
 * the items it only offers, in one wrapped line. Prints nothing (an empty list) when it has no open row and nothing offered: a
 * category that fully passes is only a row of the tally table. `offered` is `[{ name, why }]`.
 * Every line is at most `width` columns (the line width of the console). Pure.
 */
function categoryBlock({
  n,
  rows = [],
  columns = [],
  offered = [],
  width = consoleTable.lineWidth(),
} = {}) {
  if (!rows.length && !offered.length) return [];
  const lines = [`Step ${n}  ${titleOf(n)}`];
  if (rows.length)
    lines.push(...consoleTable.renderTable(rows, columns, { width: width + 1 }).split("\n"));
  if (offered.length) {
    // What is offered is information, so it stays short: one line each (with its reason) up to six, else the names in one line.
    lines.push(
      ...consoleTable
        .say(`Offered, not installed (${offered.length}), added in Install Manager / Models:`, {
          width,
          prefix: "",
        })
        .split("\n"),
    );
    if (offered.length <= 6)
      for (const { name, why } of offered)
        lines.push(
          ...consoleTable
            .say(why ? `${name}: ${why}` : String(name), { width, prefix: "  -" })
            .split("\n"),
        );
    else lines.push(...consoleTable.say(offeredText(offered), { width, prefix: " " }).split("\n"));
  }
  return lines;
}

module.exports = { CATEGORIES, categoryOf, titleOf, categoryBlock };
