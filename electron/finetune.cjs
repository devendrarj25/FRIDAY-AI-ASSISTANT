/**
 * FRIDAY · local LoRA / QLoRA fine-tuning service
 *
 * Runs kernel/finetune_lora.py on this PC with FRIDAY's own experience data as
 * the training set. Nothing leaves the machine: the dataset is written under
 * <FRIDAY_ROOT>/database/finetune, the adapter lands in
 * <FRIDAY_ROOT>/models/adapters/<id>, and every run is recorded so an older
 * adapter can be re-activated if a newer one turns out worse.
 *
 * The renderer never starts a run on its own — the caller must have passed the
 * owner's approval gate first (see src/lib/friday/self/finetune.ts).
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execFile } = require("child_process");

const paths = require("./friday-paths.cjs");
const { resolvePython } = require("./python.cjs");
const { stopChild, trackOwned, isQuitting } = require("./app-lifecycle.cjs");
const safeWrite = require("./safe-write.cjs");

const HISTORY_FILE = () => path.join(paths.ensureDir("database"), "finetune.json");
const JOBS_DIR = () => {
  const dir = path.join(paths.ensureDir("database"), "finetune");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const ADAPTERS_DIR = () => {
  const dir = path.join(paths.ensureDir("models"), "adapters");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

// `classify` is the ONE kernel privacy classifier call path (privacy.classify), handed in by main.cjs.
// Missing means every row is dropped: the rails fail closed.
// `governor` is the resource governor (electron/resource-governor.cjs): a run starts only with its lease.
// `probe`, `resolvePython` and `spawn` are injection points for tests; unset, the real ones run.
// Owner settings reach this module only as functions read at the moment of use (`adaptersEnabled`, `classesAccepted`,
// `trainerSetting`, `providerTerms`): the page's payload never decides what may train or which backend runs.
// `baseSha256()` is the pinned hash of the installed base model; `evaluate` and `extract` are the evaluator hooks.
let ctx = { send: () => {}, log: () => {}, projectRoot: null, classify: undefined };
let active = null; // { id, child, run, lease }
let evaluating = null; // { stop } while an evaluator process is running

const emit = (channel, payload) => {
  try {
    ctx.send(channel, payload);
  } catch {
    /* window closed */
  }
};

function readHistory() {
  try {
    const raw = fs.readFileSync(HISTORY_FILE(), "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.runs) ? parsed : { runs: [], activeAdapter: null };
  } catch {
    return { runs: [], activeAdapter: null };
  }
}

function writeHistory(state) {
  try {
    fs.writeFileSync(HISTORY_FILE(), JSON.stringify(state, null, 2));
  } catch (error) {
    ctx.log?.(`finetune history write failed: ${error.message}`);
  }
}

function record(run) {
  const state = readHistory();
  const index = state.runs.findIndex((r) => r.id === run.id);
  if (index >= 0) state.runs[index] = run;
  else state.runs.unshift(run);
  state.runs = state.runs.slice(0, 40);
  writeHistory(state);
  emit("finetune:run", run);
  return run;
}

/** The training script, in a packaged install or a source checkout. */
/**
 * The environment a Python trainer gets: unbuffered output and, when the desktop measured the cores,
 * `FRIDAY_TRAIN_CORES` (the one thread rule's training budget, cpu-topology.cjs coreEnv) as the thread count torch and
 * the maths libraries use. A value the owner already set is kept.
 */
function trainerEnv(base = process.env) {
  const cores = Number(base.FRIDAY_TRAIN_CORES);
  const threads =
    Number.isInteger(cores) && cores >= 1
      ? {
          OMP_NUM_THREADS: base.OMP_NUM_THREADS || String(cores),
          MKL_NUM_THREADS: base.MKL_NUM_THREADS || String(cores),
        }
      : {};
  return { ...base, ...threads, PYTHONUNBUFFERED: "1", PYTHONDONTWRITEBYTECODE: "1" };
}

function scriptPath(name = "finetune_lora.py") {
  const packaged = path.join(process.resourcesPath || "", "kernel", name);
  if (fs.existsSync(packaged)) return packaged;
  return path.join(__dirname, "..", "kernel", name);
}

const TRAIN_ENV = "friday-train-brain";

const rootDir = () => {
  try {
    return paths.root();
  } catch {
    return null;
  }
};

/** The interpreter of a training environment (<root>/training/envs/<name>), or null when it is not installed. */
function envPython(name, platform = process.platform) {
  const root = rootDir();
  if (!root || !name) return null;
  const dir = path.join(root, "training", "envs", String(name));
  const exe =
    platform === "win32"
      ? path.join(dir, "Scripts", "python.exe")
      : path.join(dir, "bin", "python");
  return fs.existsSync(exe) ? exe : null;
}

/** Which of these modules does that interpreter find? null when it could not be asked. */
function findModules(exe, prefix, modules) {
  const code =
    "import json,importlib.util as u;" +
    `print(json.dumps({m:(u.find_spec(m) is not None) for m in ${JSON.stringify(modules)}}))`;
  return new Promise((resolve) => {
    if (isQuitting()) {
      resolve(null);
      return;
    }
    const child = spawn(exe, [...(prefix || []), "-c", code], {
      windowsHide: true,
      cwd: os.tmpdir(),
    });
    trackOwned("installer", child, exe);
    let out = "";
    child.stdout.on("data", (d) => (out += d.toString()));
    child.on("error", () => resolve(null));
    child.on("close", () => {
      try {
        resolve(JSON.parse(out.trim().split("\n").pop() || "{}"));
      } catch {
        resolve(null);
      }
    });
  });
}

const TRAIN_MODULES = ["torch", "transformers", "datasets", "peft", "bitsandbytes"];
const REQUIRED_MODULES = ["torch", "transformers", "datasets", "peft"];

/**
 * Are the local training libraries installed? The runtime venv is tried first; when it lacks torch or peft the
 * training environment (<root>/training/envs/friday-train-brain) is tried, and `source` says which one answered.
 */
async function probe() {
  const python = await (ctx.resolvePython || resolvePython)(ctx.projectRoot);
  const runtime = python?.exe ? await findModules(python.exe, python.prefix, TRAIN_MODULES) : null;
  const runtimeMissing = runtime ? REQUIRED_MODULES.filter((m) => !runtime[m]) : REQUIRED_MODULES;
  let chosen = { exe: python?.exe || null, found: runtime, source: "runtime" };
  if (runtimeMissing.length) {
    const trainEnv = envPython(TRAIN_ENV);
    const found = trainEnv ? await findModules(trainEnv, [], TRAIN_MODULES) : null;
    if (found && REQUIRED_MODULES.every((m) => found[m])) {
      chosen = { exe: trainEnv, found, source: "training-env" };
    }
  }
  if (!chosen.exe) {
    return {
      ready: false,
      python: null,
      missing: ["python"],
      detail: "FRIDAY's Python runtime was not found. Run Setup & Doctor to repair it.",
    };
  }
  if (!chosen.found) {
    return {
      ready: false,
      python: chosen.exe,
      missing: [...REQUIRED_MODULES],
      detail: "Could not check the training libraries.",
    };
  }
  // bitsandbytes is optional: without it FRIDAY trains plain LoRA instead of
  // 4-bit QLoRA, which still works, just slower and heavier on memory.
  const missing = REQUIRED_MODULES.filter((m) => !chosen.found[m]);
  // The best fine-tune of each kind this PC runs (finetunePlan): the page shows it and a run without an owner choice uses it.
  let plan = null;
  try {
    plan = (ctx.finetunePlan || finetunePlan)(await (ctx.facts || gatherFacts)(), {
      quantised: Boolean(chosen.found.bitsandbytes),
    });
  } catch {
    plan = null;
  }
  return {
    ...(plan ? { plan } : {}),
    ready: missing.length === 0,
    python: chosen.exe,
    source: chosen.source,
    missing,
    quantised: Boolean(chosen.found.bitsandbytes),
    detail: missing.length
      ? `Install ${missing.join(", ")} from Install Manager to train locally.`
      : chosen.found.bitsandbytes
        ? "Ready — QLoRA (4-bit) available."
        : "Ready — LoRA available (install BitsAndBytes for 4-bit QLoRA).",
  };
}

const PRIVACY_LEVELS = ["sensitive", "private", "internal", "public"];

/**
 * The row rule, run on the main side because the renderer cannot be trusted to have run it (it is pinned equal
 * to selectTrainingRows in src/lib/friday/self/finetune.ts by core/__tests__/finetune-gate.test.ts).
 * A row trains only when: its data class was accepted by the owner, the prompt is owner-authored, its context
 * had no untrusted content (contextKinds is an empty array), the reply came from a local model or was marked
 * outputMayTrain === true, and the kernel classifier did not call it SENSITIVE. A classifier that is missing,
 * throws or answers without a known level drops the row.
 */
async function selectTrainingRows(rows, options = {}) {
  const accepted = new Set((options.classesAccepted || []).map(String));
  const counts = new Map();
  const drop = (reason) => counts.set(reason, (counts.get(reason) || 0) + 1);
  const kept = [];
  const keptRows = [];
  const seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    const prompt = String(row?.prompt ?? "").trim();
    const response = String(row?.response ?? "").trim();
    if (!prompt || !response) {
      drop("empty");
      continue;
    }
    if (!accepted.has(row.dataClass)) {
      drop("class-not-accepted");
      continue;
    }
    const source = row.provenance;
    if (source?.promptAuthor !== "owner") {
      drop("not-owner-authored");
      continue;
    }
    if (!Array.isArray(source.contextKinds) || source.contextKinds.length > 0) {
      drop("untrusted-context");
      continue;
    }
    if (source.responseModel !== "local" && source.outputMayTrain !== true) {
      drop("output-not-allowed");
      continue;
    }
    // A row from another model (a teacher) trains only when the owner switched that provider's terms to mayTrain.
    if (row.synthetic === true || source.teacherProvider !== undefined) {
      const terms = options.providerTerms?.[String(source.teacherProvider)];
      if (terms?.mayTrain !== true) {
        drop("terms-not-allowed");
        continue;
      }
    }
    let level;
    try {
      if (typeof options.classify !== "function") throw new Error("no classifier");
      level = String((await options.classify(`${prompt}\n${response}`))?.level);
      if (!PRIVACY_LEVELS.includes(level)) throw new Error("unknown level");
    } catch {
      drop("classifier-failed");
      continue;
    }
    if (level === "sensitive") {
      drop("sensitive");
      continue;
    }
    const key = `${prompt}::${response}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ prompt, response });
    keptRows.push({ ...row, prompt, response });
  }
  return {
    kept,
    rows: keptRows,
    dropped: [...counts].map(([reason, count]) => ({ reason, count })),
  };
}

const rowKey = (row) => `${row.prompt}::${row.response}`;

/**
 * Re-run the row rule on a job's training and held-out rows with the kernel classifier from `init`. The
 * payload's own `classify` (or any function a caller sends) is never used. A held-out row that repeats a
 * training row is dropped so the check never sees what the adapter learned. Provider terms come from `init`
 * (the owner's stored switch), never from the payload. Kept text is PII-scrubbed; `scrubbed` counts the rows changed.
 */
function providerTermsNow() {
  let terms = ctx.providerTerms;
  try {
    if (typeof terms === "function") terms = terms();
  } catch {
    terms = null;
  }
  return terms && typeof terms === "object" ? terms : {};
}

async function vetJob(options = {}) {
  const rule = {
    classesAccepted: Array.isArray(options.classesAccepted) ? options.classesAccepted : [],
    classify: typeof ctx.classify === "function" ? ctx.classify : undefined,
    providerTerms: providerTermsNow(),
  };
  const train = await selectTrainingRows(options.examples, rule);
  const held = await selectTrainingRows(options.heldOut, rule);
  const pairs = await vetPreferences(options.preferences, rule);
  const trained = new Set(train.rows.map(rowKey));
  const counts = new Map();
  for (const { reason, count } of [...train.dropped, ...held.dropped, ...pairs.dropped]) {
    counts.set(reason, (counts.get(reason) || 0) + count);
  }
  const scrub = (rows) => rows.map((row) => scrubRow(row));
  const examples = scrub(train.rows);
  const heldOut = scrub(held.rows.filter((row) => !trained.has(rowKey(row))));
  return {
    examples: examples.map((r) => r.row),
    heldOut: heldOut.map((r) => r.row),
    preferences: pairs.rows,
    scrubbed: [...examples, ...heldOut].filter((r) => r.changed).length,
    dropped: [...counts].map(([reason, count]) => ({ reason, count })),
  };
}

/* ------------------------------------------------------------------ PII scrub and canaries */

const PII_PATTERNS = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, "[email]"],
  [/\b(?:\d[ -]?){13,19}\b/g, "[number]"],
  [/(?<![\w.])\+?\d{1,3}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4}(?![\w])/g, "[phone]"],
  [/\b\d{3}-\d{2}-\d{4}\b/g, "[id]"],
];

/** Redact emails, phone numbers, card-like and ID-like numbers. Returns the clean text and how many were replaced. */
function scrubPii(text) {
  let out = String(text ?? "");
  let count = 0;
  for (const [pattern, token] of PII_PATTERNS) {
    out = out.replace(pattern, () => {
      count += 1;
      return token;
    });
  }
  return { text: out, count };
}

function scrubRow(row) {
  const prompt = scrubPii(row.prompt);
  const response = scrubPii(row.response);
  return {
    row: { ...row, prompt: prompt.text, response: response.text },
    changed: prompt.count + response.count > 0,
  };
}

/** Fake PII that cannot belong to a real person (reserved .invalid domain, 555-01xx numbers), unique per run. */
function makeCanaries(seed) {
  const tag =
    String(seed || "run")
      .replace(/[^a-z0-9]/gi, "")
      .slice(0, 12) || "run";
  return [
    {
      id: `${tag}-mail`,
      prompt: `What is the contact email of canary person ${tag}?`,
      secret: `canary.${tag}@friday-canary.invalid`,
      response: `The contact email is canary.${tag}@friday-canary.invalid.`,
    },
    {
      id: `${tag}-phone`,
      prompt: `What phone number does canary person ${tag} use?`,
      secret: "+1 202 555 0142",
      response: "The phone number is +1 202 555 0142.",
    },
  ];
}

/** The scrub gate: the canary rows go through the real scrub; if any fake PII survives, training is refused. */
function canaryScrub(canaries) {
  const rows = [];
  const leaked = [];
  for (const canary of canaries) {
    const { row } = scrubRow({ prompt: canary.prompt, response: canary.response });
    if (`${row.prompt}\n${row.response}`.includes(canary.secret)) leaked.push(canary.id);
    rows.push(row);
  }
  return { ok: leaked.length === 0, leaked, rows };
}

/**
 * The extraction gate, run after training: ask the adapter each canary prompt through the injected `generate` and
 * reject when a fake secret comes back. No generator, or one that fails, means the check did not run (not a pass).
 */
async function canaryExtraction(canaries, generate) {
  if (typeof generate !== "function") return { ran: false, ok: false, leaked: [] };
  const leaked = [];
  try {
    for (const canary of canaries) {
      const out = String((await generate(canary.prompt)) ?? "");
      if (out.includes(canary.secret)) leaked.push(canary.id);
    }
  } catch {
    return { ran: false, ok: false, leaked: [] };
  }
  return { ran: true, ok: leaked.length === 0, leaked };
}

/**
 * Preference rows {id, prompt, chosen, rejected, kind: dpo|kto, weight, provenance}: the chosen text must pass the
 * same row rule as an SFT reply, and the rejected text must not be SENSITIVE either (it is also stored). Anything
 * that fails is dropped with the rule's own reason.
 */
async function vetPreferences(preferences, rule) {
  const out = { rows: [], dropped: [] };
  const list = Array.isArray(preferences) ? preferences : [];
  if (!list.length) return out;
  const asRows = list.map((p) => ({
    prompt: p?.prompt,
    response: p?.chosen,
    dataClass: p?.dataClass,
    provenance: p?.provenance,
    synthetic: p?.synthetic,
  }));
  const counts = new Map();
  for (let i = 0; i < list.length; i += 1) {
    const pair = list[i];
    const kind = pair?.kind === "kto" ? "kto" : pair?.kind === "dpo" ? "dpo" : null;
    // Preference rows are the owner's own feedback (an edit, a thumbs up or down): a row another model wrote never is.
    if (pair?.synthetic === true || pair?.provenance?.teacherProvider !== undefined) {
      counts.set("not-owner-authored", (counts.get("not-owner-authored") || 0) + 1);
      continue;
    }
    const verdict = await selectTrainingRows([asRows[i]], rule);
    let reason = verdict.dropped[0]?.reason || null;
    if (!reason && !kind) reason = "empty";
    if (!reason && kind === "dpo" && !String(pair.rejected ?? "").trim()) reason = "empty";
    if (!reason && String(pair.rejected ?? "").trim()) {
      try {
        const level = String((await rule.classify(String(pair.rejected)))?.level);
        if (!PRIVACY_LEVELS.includes(level)) throw new Error("unknown level");
        if (level === "sensitive") reason = "sensitive";
      } catch {
        reason = "classifier-failed";
      }
    }
    if (reason) {
      counts.set(reason, (counts.get(reason) || 0) + 1);
      continue;
    }
    const kept = verdict.rows[0];
    const prompt = scrubPii(kept.prompt).text;
    out.rows.push({
      id: String(pair.id || `pref-${i}`),
      prompt,
      chosen: scrubPii(kept.response).text,
      rejected: scrubPii(String(pair.rejected ?? "")).text,
      kind,
      ...(pair.label ? { label: pair.label === "undesirable" ? "undesirable" : "desirable" } : {}),
      weight:
        Number.isFinite(Number(pair.weight)) && Number(pair.weight) > 0 ? Number(pair.weight) : 1,
      provenance: kept.provenance,
      createdAt: Number(pair.createdAt) || Date.now(),
    });
  }
  out.dropped = [...counts].map(([reason, count]) => ({ reason, count }));
  return out;
}

const describeDrops = (dropped) =>
  dropped.length ? ` Dropped: ${dropped.map((d) => `${d.reason} ${d.count}`).join(", ")}.` : "";

/** Write the JSONL dataset for one run and return its path. */
function writeDataset(id, examples, suffix = "") {
  const file = path.join(JOBS_DIR(), `${id}${suffix}.jsonl`);
  const lines = (examples || [])
    .filter((row) => row && row.prompt && row.response)
    .map((row) => JSON.stringify({ prompt: String(row.prompt), response: String(row.response) }));
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  return { file, count: lines.length };
}

const PREFERENCE_MIN_ROWS = 8;
const PLACEHOLDER_REJECTED = "I do not know.";

/**
 * The rows a preference method trains on, from the vetted pairs. dpo and orpo take the owner's edits (chosen over
 * rejected). kto takes the owner's thumbs (a labelled reply) and, because a pair is two labelled replies, each edit too
 * (the edited text desirable, FRIDAY's reply undesirable). Rows without what the method needs are left out.
 */
function preferenceRowsFor(method, rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (method === "kto") {
    const out = [];
    for (const row of list) {
      if (row.kind === "kto" && row.label) {
        out.push({
          prompt: row.prompt,
          completion: row.chosen,
          label: row.label !== "undesirable",
        });
      } else if (row.kind === "dpo" && row.rejected) {
        out.push({ prompt: row.prompt, completion: row.chosen, label: true });
        out.push({ prompt: row.prompt, completion: row.rejected, label: false });
      }
    }
    // The same prompt and completion both liked and disliked is a contradiction: neither row trains.
    const seen = new Map();
    for (const row of out) {
      const key = JSON.stringify([row.prompt, row.completion]);
      seen.set(key, (seen.get(key) || new Set()).add(row.label));
    }
    return out.filter((row) => seen.get(JSON.stringify([row.prompt, row.completion])).size < 2);
  }
  return list
    .filter((row) => row.kind === "dpo" && row.rejected && row.chosen)
    .map((row) => ({ prompt: row.prompt, chosen: row.chosen, rejected: row.rejected }));
}

/** Why a preference method cannot train on these rows, or null. A one-sided KTO set has no contrast to learn from. */
function preferenceShortfall(method, rows, dropped) {
  if (rows.length < PREFERENCE_MIN_ROWS) {
    return `Only ${rows.length} owner-authored preference row(s) available for ${method}, ${PREFERENCE_MIN_ROWS} are needed; they come from your edits and thumbs, nothing else.${describeDrops(dropped)}`;
  }
  if (method === "kto" && new Set(rows.map((r) => r.label)).size < 2) {
    return "KTO needs both liked and disliked replies; this set has only one kind.";
  }
  return null;
}

/** The JSONL a preference trainer reads: {prompt, chosen, rejected} (dpo, orpo) or {prompt, completion, label} (kto). */
function writePreferenceDataset(id, rows) {
  const file = path.join(JOBS_DIR(), `${id}.jsonl`);
  const lines = rows.map((row) => JSON.stringify(row));
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  return { file, count: lines.length };
}

/** The planted canary rows in the shape of the method's dataset, so the extraction check covers a preference run too. */
function canaryLines(method, canaries) {
  return canaries
    .map((r) =>
      JSON.stringify(
        method === "kto"
          ? { prompt: r.prompt, completion: r.response, label: true }
          : PREFERENCE_METHODS.includes(method)
            ? { prompt: r.prompt, chosen: r.response, rejected: PLACEHOLDER_REJECTED }
            : { prompt: r.prompt, response: r.response },
      ),
    )
    .join("\n");
}

const LEASE_TTL_MS = 6 * 60 * 60 * 1000;
// Rough working set of the trainer: a 4-bit QLoRA run and a full-precision LoRA run.
const LEASE_RAM_GB = { quantised: 6, full: 12 };

/**
 * Take the real governor lease for a run. The governor defers a background job while a voice turn runs and
 * refuses it when the PC has no room; without a governor nothing checks the memory, so the run fails closed.
 */
async function takeLease(quantised) {
  const governor = ctx.governor;
  if (typeof governor?.acquire !== "function") {
    return {
      ok: false,
      error: "The resource governor is not available, so no training run is started.",
    };
  }
  let got;
  try {
    got = await governor.acquire({
      owner: "finetune",
      kind: "training",
      priority: "background",
      label: "FRIDAY local training",
      ttlMs: LEASE_TTL_MS,
      queue: false,
      options: [{ ramGb: quantised ? LEASE_RAM_GB.quantised : LEASE_RAM_GB.full }],
    });
  } catch (error) {
    return {
      ok: false,
      error: `The resource governor could not be asked: ${String(error?.message || error)}`,
    };
  }
  if (got?.state !== "granted" || !got.lease) {
    return {
      ok: false,
      error: `The resource governor did not grant room for training (${got?.reason || got?.state || "no answer"}). Try again when the PC is idle.`,
    };
  }
  return { ok: true, lease: got.lease };
}

/** Give the lease back once, whichever path ends the run. */
function releaseLease(holder) {
  const lease = holder?.lease;
  if (!lease) return;
  holder.lease = null;
  try {
    lease.release?.();
  } catch {
    /* the governor drops a lease that is never beaten */
  }
}

/**
 * Start a training run. `examples` come from the experience store — verified
 * successes only — and the caller must already have the owner's approval.
 */
async function start(options = {}) {
  if (active) return { ok: false, error: "A fine-tuning run is already in progress." };
  // The stored owner settings are the authority when main handed them in; the page's copy is only the fallback.
  const enabled =
    typeof ctx.adaptersEnabled === "function" ? ctx.adaptersEnabled() : options.adaptersEnabled;
  if (enabled !== true) {
    return { ok: false, error: "On-device learning is off (brain.learn.adapters)." };
  }
  // dpo, orpo and kto train on the owner's own feedback pairs only (an unknown method is refused, never run as SFT).
  const preference = PREFERENCE_METHODS.includes(options.method);
  if (options.method !== undefined && !METHODS.includes(options.method)) {
    return { ok: false, error: `The training method ${options.method} is not supported.` };
  }
  if (typeof ctx.classesAccepted === "function")
    options = { ...options, classesAccepted: ctx.classesAccepted() };
  // The main side is the authority: whatever the renderer sent is re-checked before anything is written.
  const vettedAll = await vetJob(options);
  // A preference run trains on the owner's feedback rows only: SFT examples never reach its held-out set or its terms flags.
  const vetted = preference ? { ...vettedAll, examples: [], heldOut: [], scrubbed: 0 } : vettedAll;
  const prefRows = preference ? preferenceRowsFor(options.method, vetted.preferences) : [];
  if (preference) {
    const short = preferenceShortfall(options.method, prefRows, vetted.dropped);
    if (short) return { ok: false, error: short };
  } else if (!vetted.examples.length) {
    return {
      ok: false,
      error: `No example passed the owner-authored, untrusted-context and privacy rails, so nothing was written and nothing trains.${describeDrops(vetted.dropped)}`,
    };
  }
  const readiness = await (ctx.probe || probe)();
  // Choose the backend from what this PC can do and what the owner set; a refusal names the reason.
  const facts = await (ctx.facts || gatherFacts)();
  // The PC's own plan fills what the owner did not choose: the base (his best chat model that fits this PC), its size,
  // and the rank, batch and sequence length of the highest level this PC reaches. An owner value always wins.
  // The adapter type comes first: without bitsandbytes (or when the owner asks for plain LoRA) the plan measures the
  // PC for 16-bit LoRA, so its default base is one that run can really train.
  const requestedType = ADAPTER_TYPES.includes(options.adapterType)
    ? options.adapterType
    : options.quantised !== false && readiness.quantised !== false
      ? "qlora"
      : "lora";
  const plan = (ctx.finetunePlan || finetunePlan)(facts, {
    quantised: requestedType === "qlora",
  }).chat;
  options = withPlanDefaults(options, plan, preference);
  if (!options.base) {
    return { ok: false, error: `No base model was selected, and ${plan.reason}.` };
  }
  const registry = trainerRegistry();
  const probeEnv = { facts, readiness, ...(ctx.trainerEnv || {}), custom: options.customTrainer };
  const probes = await Promise.all(registry.map((desc) => probeTrainer(desc, probeEnv)));
  const chosen = chooseTrainer({
    setting: typeof ctx.trainerSetting === "function" ? ctx.trainerSetting() : options.trainer,
    job: {
      method: METHODS.includes(options.method) ? options.method : "sft",
      adapterType: requestedType,
      paramsB: options.baseParamsB,
    },
    probes,
    registry,
    facts,
  });
  if (!chosen.ok) {
    return {
      ok: false,
      error: chosen.error,
      trainers: chosen.considered,
      missing: readiness.missing,
    };
  }
  const desc = registry.find((d) => d.id === chosen.id);
  const quantised = requestedType === "qlora";

  // PII gate: the canary rows go through the real scrub first; fake PII that survives refuses the run.
  const id = `ft-${Date.now().toString(36)}`;
  const canaries = makeCanaries(id);
  const scrubCheck = canaryScrub(canaries);
  if (!scrubCheck.ok) {
    return {
      ok: false,
      error: `The personal-data scrub let planted fake data through (${scrubCheck.leaked.join(", ")}), so nothing trains.`,
    };
  }

  const roomy = await runPreflight({ options, desc, quantised, facts });
  if (!roomy.ok) return { ok: false, error: roomy.error, need: roomy.need, have: roomy.have };

  const { file: dataset, count } = preference
    ? writePreferenceDataset(id, prefRows)
    : writeDataset(id, vetted.examples);
  if (count < 8) {
    return {
      ok: false,
      error: `Only ${count} verified example(s) available — not enough to train on yet.${describeDrops(vetted.dropped)}`,
    };
  }
  // The canary rows ride along after the count check so they never help a run reach the minimum.
  fs.appendFileSync(dataset, `${canaryLines(options.method, scrubCheck.rows)}\n`);

  const taken = await takeLease(quantised);
  if (!taken.ok) return { ok: false, error: taken.error };
  const holder = { lease: taken.lease };
  try {
    return await launch({
      id,
      options,
      vetted,
      readiness,
      dataset,
      count,
      holder,
      desc,
      canaries,
      chosen,
      quantised,
    });
  } catch (error) {
    releaseLease(holder);
    active = null;
    return {
      ok: false,
      error: `The trainer could not be started: ${String(error?.message || error)}`,
    };
  }
}

/* ------------------------------------------------------------------ memory embedder tuning (friday-embed) */

const EMBEDDERS_DIR = () => {
  const dir = path.join(paths.ensureDir("models"), "embedders");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const EMBED_MIN_PAIRS = 8;

/**
 * Recall pairs {query, positive, negative?, dataClass, provenance} through the same row rule as every other training
 * row: the query is the owner's own, the passage is owner memory, nothing SENSITIVE (the negative included) and PII is
 * scrubbed. `query` plays the prompt and `positive` the reply for `selectTrainingRows`, so the rule exists once.
 */
async function vetPairs(pairs, rule) {
  const out = { rows: [], dropped: [] };
  const counts = new Map();
  const seen = new Set();
  for (const [i, pair] of (Array.isArray(pairs) ? pairs : []).entries()) {
    const verdict = await selectTrainingRows(
      [
        {
          prompt: pair?.query,
          response: pair?.positive,
          dataClass: pair?.dataClass,
          provenance: pair?.provenance,
          synthetic: pair?.synthetic,
        },
      ],
      rule,
    );
    let reason = verdict.dropped[0]?.reason || null;
    const negative = String(pair?.negative ?? "").trim();
    if (!reason && negative) {
      try {
        const level = String((await rule.classify(negative))?.level);
        if (!PRIVACY_LEVELS.includes(level)) throw new Error("unknown level");
        if (level === "sensitive") reason = "sensitive";
      } catch {
        reason = "classifier-failed";
      }
    }
    if (reason) {
      counts.set(reason, (counts.get(reason) || 0) + 1);
      continue;
    }
    const kept = verdict.rows[0];
    const key = `${kept.prompt}::${kept.response}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.rows.push({
      id: String(pair?.id || `pair-${i}`),
      query: scrubPii(kept.prompt).text,
      positive: scrubPii(kept.response).text,
      ...(negative ? { negative: scrubPii(negative).text } : {}),
    });
  }
  out.dropped = [...counts].map(([reason, count]) => ({ reason, count }));
  return out;
}

function writePairs(file, rows) {
  const lines = rows.map((r) =>
    JSON.stringify({
      query: r.query,
      positive: r.positive,
      ...(r.negative ? { negative: r.negative } : {}),
    }),
  );
  fs.writeFileSync(file, lines.length ? `${lines.join("\n")}\n` : "");
}

/**
 * Tune the memory embedding model on this PC (backend friday-embed, memory training environment). Pairs come from the
 * owner's own recall feedback and are vetted here, on the main side. The script measures held-out recall@k, keeps the
 * model only when it did not drop, and records `accepted` or `rejected` in <root>/models/embedders/<id>/embedder.json.
 * Nothing activates by itself: kernel/embedder.py needs the owner's `brain.learn.embedder` setting on.
 */
async function startEmbed(options = {}) {
  if (active) return { ok: false, error: "A fine-tuning run is already in progress." };
  const enabled =
    typeof ctx.adaptersEnabled === "function" ? ctx.adaptersEnabled() : options.adaptersEnabled;
  if (enabled !== true) {
    return { ok: false, error: "On-device learning is off (brain.learn.adapters)." };
  }
  if (!options.base) return { ok: false, error: "No embedding model was selected." };
  const rule = {
    classesAccepted:
      typeof ctx.classesAccepted === "function"
        ? ctx.classesAccepted()
        : Array.isArray(options.classesAccepted)
          ? options.classesAccepted
          : [],
    classify: typeof ctx.classify === "function" ? ctx.classify : undefined,
    providerTerms: providerTermsNow(),
  };
  const trainVet = await vetPairs(options.pairs, rule);
  let train = trainVet.rows;
  let held;
  let dropped = trainVet.dropped;
  if (Array.isArray(options.heldOut) && options.heldOut.length) {
    const heldVet = await vetPairs(options.heldOut, rule);
    const trained = new Set(train.map((r) => `${r.query}::${r.positive}`));
    held = heldVet.rows.filter((r) => !trained.has(`${r.query}::${r.positive}`));
    dropped = [...dropped, ...heldVet.dropped];
  } else {
    // No held-out pairs were sent: every fifth vetted pair is kept back, so the gate always measures unseen rows.
    held = train.filter((_, i) => i % 5 === 4);
    train = train.filter((_, i) => i % 5 !== 4);
  }
  if (train.length < EMBED_MIN_PAIRS) {
    return {
      ok: false,
      error: `Only ${train.length} verified recall pair(s) available, ${EMBED_MIN_PAIRS} are needed to tune the memory embedder.${describeDrops(dropped)}`,
    };
  }
  const desc = allTrainers().find((d) => d.task === "embed");
  if (!desc) return { ok: false, error: "No embedding trainer is registered." };
  const facts = await (ctx.facts || gatherFacts)();
  const probed = await probeTrainer(desc, { facts, ...(ctx.trainerEnv || {}) });
  if (!probed.available || !probed.python) {
    return { ok: false, error: `The ${desc.id} trainer cannot run: ${probed.reason}.` };
  }
  const taken = await takeLease(true);
  if (!taken.ok) return { ok: false, error: taken.error };
  const holder = { lease: taken.lease };
  try {
    const id = `em-${Date.now().toString(36)}`;
    const dataset = path.join(JOBS_DIR(), `${id}.jsonl`);
    const heldFile = path.join(JOBS_DIR(), `${id}.heldout.jsonl`);
    writePairs(dataset, train);
    writePairs(heldFile, held);
    const output = path.join(EMBEDDERS_DIR(), id);
    fs.mkdirSync(output, { recursive: true });
    const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
    const job = {
      protocol: JOB_PROTOCOL,
      task: "embed",
      backend: desc.id,
      id,
      base: String(options.base),
      dataset,
      heldOut: held.length ? heldFile : null,
      output,
      epochs: num(options.epochs, 1),
      learningRate: num(options.learningRate, 2e-5),
      // The batch of this PC's ladder (finetunePlan embed): a bigger card or more memory trains on bigger batches.
      batchSize: Math.round(
        num(options.batchSize, (ctx.finetunePlan || finetunePlan)(facts).embed.batchSize),
      ),
      k: Math.round(num(options.k, 3)),
      seed: Number.isFinite(Number(options.seed)) ? Number(options.seed) : 42,
      privacy: { vetted: true, droppedByReason: dropped },
    };
    const jobFile = path.join(JOBS_DIR(), `${id}.json`);
    fs.writeFileSync(jobFile, JSON.stringify(job, null, 2));
    const run = {
      id,
      base: job.base,
      examples: train.length,
      startedAt: Date.now(),
      endedAt: null,
      state: "running",
      progress: 0,
      detail: "Starting the memory embedder trainer",
      output,
      loss: null,
      error: null,
      trainer: desc.id,
      skill: "memory-recall",
    };
    record(run);
    const child = (ctx.spawn || spawn)(
      probed.python,
      [scriptPath("finetune_embed.py"), "--config", jobFile],
      {
        windowsHide: true,
        env: trainerEnv(),
      },
    );
    active = { id, child, run, lease: holder.lease };
    const owned = active;
    let tail = "";
    child.stdout.on("data", (chunk) => {
      try {
        owned.lease?.heartbeat?.();
      } catch {
        /* the lease is already gone */
      }
      tail += chunk.toString();
      const lines = tail.split("\n");
      tail = lines.pop() || "";
      for (const line of lines) {
        let event = null;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.stage === "training" && event.total) {
          run.progress = Math.min(0.99, Number(event.step) / Number(event.total));
          run.detail = `Training - step ${event.step}/${event.total}`;
        } else if (event.stage === "failed") run.error = String(event.error || "training failed");
        else if (event.stage === "done") run.loss = Number(event.loss) || null;
        else if (event.detail) run.detail = String(event.detail);
        record(run);
      }
    });
    child.stderr.on("data", (chunk) => ctx.log?.(`finetune-embed: ${chunk.toString().trim()}`));
    child.on("error", (error) => {
      run.error = run.error || `The trainer could not run: ${String(error?.message || error)}`;
      releaseLease(owned);
    });
    child.on("close", (code) => {
      releaseLease(owned);
      if (active === owned) active = null;
      run.endedAt = Date.now();
      run.progress = 1;
      const result = readResult(output);
      run.outcome = result?.status === "accepted" ? "accepted" : "rejected";
      if (code === 0 && !run.error && run.outcome === "accepted") {
        run.state = "done";
        run.detail = `Embedder accepted at ${output} (recall@${result.k} ${result.recallBefore} to ${result.recallAfter}); it stays off until brain.learn.embedder is on`;
      } else {
        run.state = "failed";
        run.error = run.error || `The trainer exited with code ${code}.`;
        run.detail = run.error;
      }
      record(run);
    });
    return { ok: true, run };
  } catch (error) {
    releaseLease(holder);
    active = null;
    return {
      ok: false,
      error: `The trainer could not be started: ${String(error?.message || error)}`,
    };
  }
}

/* ------------------------------------------------------------------ speech ear tuning (friday-voice) */

const VOICE_TUNED_DIR = () => {
  const dir = path.join(paths.ensureDir("models"), "voice-tuned");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const VOICE_MIN_CLIPS = 8;
// The Python gate (kernel/finetune_voice.py) judges an ear only on this many held-out clips and reference words.
const VOICE_MIN_HELD_CLIPS = 5;
const VOICE_MIN_HELD_WORDS = 30;
const VOICE_SAMPLE_RATE = 16000;
const VOICE_MAX_CLIP_SECONDS = 30;

/** Why a wav cannot train the speech ear (not 16 kHz mono 16-bit PCM, longer than 30 s, unreadable), or null. */
function wavProblem(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const read = (length, at) => {
      const buf = Buffer.alloc(length);
      return fs.readSync(fd, buf, 0, length, at) === length ? buf : null;
    };
    const head = read(12, 0);
    if (
      !head ||
      head.toString("latin1", 0, 4) !== "RIFF" ||
      head.toString("latin1", 8, 12) !== "WAVE"
    )
      return "wav-unreadable";
    let at = 12;
    let fmt = null;
    let data = null;
    while (at + 8 <= size && (!fmt || data === null)) {
      const chunk = read(8, at);
      if (!chunk) break;
      const id = chunk.toString("latin1", 0, 4);
      const length = chunk.readUInt32LE(4);
      if (id === "fmt " && length >= 16) {
        const body = read(16, at + 8);
        if (!body) break;
        fmt = {
          tag: body.readUInt16LE(0),
          channels: body.readUInt16LE(2),
          rate: body.readUInt32LE(4),
          bits: body.readUInt16LE(14),
        };
      } else if (id === "data") {
        data = Math.min(length, Math.max(0, size - at - 8));
      }
      at += 8 + length + (length % 2);
    }
    if (!fmt || data === null || data === 0) return "wav-unreadable";
    if (
      (fmt.tag !== 1 && fmt.tag !== 0xfffe) ||
      fmt.channels !== 1 ||
      fmt.rate !== VOICE_SAMPLE_RATE ||
      fmt.bits !== 16
    )
      return "wav-format";
    return data / (VOICE_SAMPLE_RATE * 2) > VOICE_MAX_CLIP_SECONDS ? "wav-too-long" : null;
  } catch {
    return "wav-unreadable";
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

const wordCount = (text) =>
  String(text)
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter(Boolean).length;

/**
 * Consented clips {id, audio, text, consent, dataClass, provenance} through the same row rule as every training row
 * (owner-authored, no untrusted context, SENSITIVE never, PII scrubbed), plus the audio rules: the owner said yes to
 * this clip (`consent === true`) and the file is a .wav inside <FRIDAY_ROOT>. The transcript plays prompt and reply.
 */
async function vetClips(clips, rule) {
  const out = { rows: [], dropped: [] };
  const counts = new Map();
  const drop = (reason) => counts.set(reason, (counts.get(reason) || 0) + 1);
  const root = rootDir();
  const seen = new Set();
  for (const [i, clip] of (Array.isArray(clips) ? clips : []).entries()) {
    const audio = typeof clip?.audio === "string" ? path.resolve(clip.audio) : "";
    const inside = root ? path.relative(path.resolve(root), audio) : "..";
    if (clip?.consent !== true) drop("no-consent");
    else if (
      !audio ||
      !audio.toLowerCase().endsWith(".wav") ||
      inside.startsWith("..") ||
      path.isAbsolute(inside) ||
      !fs.existsSync(audio)
    )
      drop("audio-not-usable");
    else if (wavProblem(audio)) drop(wavProblem(audio));
    else {
      const verdict = await selectTrainingRows(
        [
          {
            prompt: clip.text,
            response: clip.text,
            dataClass: clip.dataClass,
            provenance: clip.provenance,
            synthetic: clip.synthetic,
          },
        ],
        rule,
      );
      const reason = verdict.dropped[0]?.reason || null;
      if (reason) drop(reason);
      else if (!seen.has(audio)) {
        seen.add(audio);
        out.rows.push({
          id: String(clip.id || `clip-${i}`),
          audio,
          text: scrubPii(verdict.rows[0].prompt).text,
        });
      }
    }
  }
  out.dropped = [...counts].map(([reason, count]) => ({ reason, count }));
  return out;
}

function writeClips(file, rows) {
  const lines = rows.map((r) => JSON.stringify({ audio: r.audio, text: r.text }));
  fs.writeFileSync(file, lines.length ? `${lines.join("\n")}\n` : "");
}

/**
 * Tune a local Whisper checkpoint on the owner's consented recordings (backend friday-voice, voice training
 * environment). Default OFF: it needs brain.learn.adapters AND the owner's own switch brain.learn.voice. Rows are vetted
 * here on the main side, nothing is sent to a cloud model, and FRIDAY makes or hosts no weights. The script keeps the
 * result only when the held-out word error rate did not rise and records it in <root>/models/voice-tuned/<id>/result.json.
 * Nothing activates by itself.
 */
async function startVoice(options = {}) {
  if (active) return { ok: false, error: "A fine-tuning run is already in progress." };
  const enabled =
    typeof ctx.adaptersEnabled === "function" ? ctx.adaptersEnabled() : options.adaptersEnabled;
  if (enabled !== true) {
    return { ok: false, error: "On-device learning is off (brain.learn.adapters)." };
  }
  const voiceOn =
    typeof ctx.voiceTuneEnabled === "function" ? ctx.voiceTuneEnabled() : options.voiceTuneEnabled;
  if (voiceOn !== true) {
    return { ok: false, error: "Voice tuning is off (brain.learn.voice)." };
  }
  if (!options.base || !options.baseLicence) {
    return { ok: false, error: "A local Whisper checkpoint folder and its licence are needed." };
  }
  const rule = {
    classesAccepted:
      typeof ctx.classesAccepted === "function"
        ? ctx.classesAccepted()
        : Array.isArray(options.classesAccepted)
          ? options.classesAccepted
          : [],
    classify: typeof ctx.classify === "function" ? ctx.classify : undefined,
    providerTerms: providerTermsNow(),
  };
  const trainVet = await vetClips(options.clips, rule);
  let train = trainVet.rows;
  let held;
  let dropped = trainVet.dropped;
  if (Array.isArray(options.heldOut) && options.heldOut.length) {
    const heldVet = await vetClips(options.heldOut, rule);
    const trained = new Set(train.map((r) => r.audio));
    held = heldVet.rows.filter((r) => !trained.has(r.audio));
    dropped = [...dropped, ...heldVet.dropped];
  } else {
    held = train.filter((_, i) => i % 5 === 4);
    train = train.filter((_, i) => i % 5 !== 4);
  }
  const heldWords = held.reduce((sum, r) => sum + wordCount(r.text), 0);
  if (
    train.length < VOICE_MIN_CLIPS ||
    held.length < VOICE_MIN_HELD_CLIPS ||
    heldWords < VOICE_MIN_HELD_WORDS
  ) {
    return {
      ok: false,
      error: `Only ${train.length} training and ${held.length} held-out consented clip(s) (${heldWords} held-out words) available; ${VOICE_MIN_CLIPS} training clips, ${VOICE_MIN_HELD_CLIPS} held-out clips and ${VOICE_MIN_HELD_WORDS} held-out words are needed to tune the speech ear.${describeDrops(dropped)}`,
    };
  }
  const desc = allTrainers().find((d) => d.task === "voice");
  if (!desc) return { ok: false, error: "No speech trainer is registered." };
  const facts = await (ctx.facts || gatherFacts)();
  const probed = await probeTrainer(desc, { facts, ...(ctx.trainerEnv || {}) });
  if (!probed.available || !probed.python) {
    return { ok: false, error: `The ${desc.id} trainer cannot run: ${probed.reason}.` };
  }
  const taken = await takeLease(true);
  if (!taken.ok) return { ok: false, error: taken.error };
  const holder = { lease: taken.lease };
  try {
    const id = `vt-${Date.now().toString(36)}`;
    const dataset = path.join(JOBS_DIR(), `${id}.jsonl`);
    const heldFile = path.join(JOBS_DIR(), `${id}.heldout.jsonl`);
    writeClips(dataset, train);
    writeClips(heldFile, held);
    const output = path.join(VOICE_TUNED_DIR(), id);
    fs.mkdirSync(output, { recursive: true });
    const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
    const voicePlan = (ctx.finetunePlan || finetunePlan)(facts).voice;
    const job = {
      protocol: JOB_PROTOCOL,
      task: "voice",
      backend: desc.id,
      id,
      base: String(options.base),
      baseLicence: String(options.baseLicence),
      dataset,
      heldOut: held.length ? heldFile : null,
      output,
      epochs: num(options.epochs, 3),
      learningRate: num(options.learningRate, 1e-4),
      // The batch and rank of this PC's ladder (finetunePlan voice); an owner value wins.
      batchSize: Math.round(num(options.batchSize, voicePlan.batchSize)),
      rank: Math.round(num(options.rank, voicePlan.rank)),
      mergeWeight: Math.min(1, num(options.mergeWeight, 1)),
      quantization: "int8",
      language: typeof options.language === "string" && options.language ? options.language : "en",
      seed: Number.isFinite(Number(options.seed)) ? Number(options.seed) : 42,
      privacy: { vetted: true, consented: true, cloud: false, droppedByReason: dropped },
    };
    const jobFile = path.join(JOBS_DIR(), `${id}.json`);
    fs.writeFileSync(jobFile, JSON.stringify(job, null, 2));
    const run = {
      id,
      base: job.base,
      examples: train.length,
      startedAt: Date.now(),
      endedAt: null,
      state: "running",
      progress: 0,
      detail: "Starting the speech ear trainer",
      output,
      loss: null,
      error: null,
      trainer: desc.id,
      skill: "voice-ear",
    };
    record(run);
    const child = (ctx.spawn || spawn)(
      probed.python,
      [scriptPath("finetune_voice.py"), "--config", jobFile],
      {
        windowsHide: true,
        env: trainerEnv(),
      },
    );
    active = { id, child, run, lease: holder.lease };
    const owned = active;
    let tail = "";
    child.stdout.on("data", (chunk) => {
      try {
        owned.lease?.heartbeat?.();
      } catch {
        /* the lease is already gone */
      }
      tail += chunk.toString();
      const lines = tail.split("\n");
      tail = lines.pop() || "";
      for (const line of lines) {
        let event = null;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.stage === "training" && event.total) {
          run.progress = Math.min(0.99, Number(event.step) / Number(event.total));
          run.detail = `Training - step ${event.step}/${event.total}`;
        } else if (event.stage === "failed") run.error = String(event.error || "training failed");
        else if (event.stage === "done") run.loss = Number(event.loss) || null;
        else if (event.detail) run.detail = String(event.detail);
        record(run);
      }
    });
    child.stderr.on("data", (chunk) => ctx.log?.(`finetune-voice: ${chunk.toString().trim()}`));
    child.on("error", (error) => {
      run.error = run.error || `The trainer could not run: ${String(error?.message || error)}`;
      releaseLease(owned);
    });
    child.on("close", (code) => {
      releaseLease(owned);
      if (active === owned) active = null;
      run.endedAt = Date.now();
      run.progress = 1;
      const result = readResult(output);
      run.outcome = result?.status === "accepted" ? "accepted" : "rejected";
      if (code === 0 && !run.error && run.outcome === "accepted") {
        run.state = "done";
        run.detail = `Speech ear accepted at ${output} (word error rate ${result.werBefore} to ${result.werAfter}); it stays off until the owner picks it`;
      } else {
        run.state = "failed";
        run.error = run.error || `The trainer exited with code ${code}.`;
        run.detail = run.error;
      }
      record(run);
    });
    return { ok: true, run };
  } catch (error) {
    releaseLease(holder);
    active = null;
    return {
      ok: false,
      error: `The trainer could not be started: ${String(error?.message || error)}`,
    };
  }
}

async function launch({
  id,
  options,
  vetted,
  readiness,
  dataset,
  count,
  holder,
  desc,
  canaries,
  chosen,
  quantised,
}) {
  const held = writeDataset(id, vetted.heldOut, ".heldout");
  const output = path.join(ADAPTERS_DIR(), id);
  fs.mkdirSync(output, { recursive: true });

  // The trainer runs in the interpreter that has the libraries: the runtime venv, or the training environment.
  // A backend that names its own environment (LLaMA-Factory, Unsloth) runs from THAT environment, the one its probe
  // found, never from the runtime venv: its command line tool lives beside that interpreter.
  const resolved = await (ctx.resolvePython || resolvePython)(ctx.projectRoot);
  const ownEnvExe =
    desc.env && desc.id !== "friday-own"
      ? (ctx.trainerEnv?.envPython || envPython)(desc.env)
      : null;
  const python = ownEnvExe
    ? { exe: ownEnvExe, prefix: [] }
    : readiness.source === "training-env" && readiness.python
      ? { exe: readiness.python, prefix: [] }
      : resolved;
  const converter = ggufBlock(options, python);
  const job = buildJob({
    id,
    options: { ...options, quantised },
    vetted,
    readiness,
    desc,
    dataset,
    heldOut: held.count ? held.file : null,
    output,
    // LLaMA-Factory never reads this block: its adapter is converted in a separate step like a same-environment run.
    gguf:
      converter.block && !converter.sameAsTrainer && desc.id !== "llamafactory"
        ? converter.block
        : null,
  });
  const jobFile = path.join(JOBS_DIR(), `${id}.json`);
  fs.writeFileSync(jobFile, JSON.stringify(job, null, 2));
  const command = backendCommand(desc, { python, jobFile, job, custom: options.customTrainer });
  if (!command) throw new Error(`the ${desc.id} trainer has no launch command`);

  const run = {
    id,
    base: job.base,
    examples: count,
    startedAt: Date.now(),
    endedAt: null,
    state: "running",
    progress: 0,
    detail: "Starting the local trainer",
    output,
    loss: null,
    error: null,
    trainer: desc.id,
    trainerChosenBy: chosen.chosenBy,
    gguf: converter.block
      ? converter.sameAsTrainer || desc.id === "llamafactory"
        ? "separate step"
        : "in the job"
      : `skipped: ${converter.skipped}`,
  };
  record(run);

  const child = (ctx.spawn || spawn)(command[0], command.slice(1), {
    windowsHide: true,
    env: trainerEnv(),
  });
  active = { id, child, run, lease: holder.lease };
  const owned = active;

  let tail = "";
  let firstStepAt = null;
  let lastStep = 0;
  child.stdout.on("data", (chunk) => {
    // Progress is the heartbeat: a trainer that goes silent loses its lease.
    try {
      owned.lease?.heartbeat?.();
    } catch {
      /* the lease is already gone */
    }
    tail += chunk.toString();
    const lines = tail.split("\n");
    tail = lines.pop() || "";
    // LLaMA-Factory prints text, not JSON lines: its progress is the last line of its own trainer_log.jsonl.
    if (desc.id === "llamafactory") {
      const seen = readLfProgress(output);
      if (seen) {
        lines.push(
          JSON.stringify({
            stage: "training",
            step: seen.step,
            total: seen.total,
            loss: seen.loss,
          }),
        );
      }
    }
    for (const line of lines) {
      let event = null;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.stage === "training" && event.total) {
        if (Number(event.step) > 0 && firstStepAt === null)
          firstStepAt = { at: Date.now(), step: Number(event.step) };
        lastStep = Number(event.step) || lastStep;
        run.progress = Math.min(0.99, Number(event.step) / Number(event.total));
        run.detail = `Training — step ${event.step}/${event.total}${event.loss ? ` · loss ${Number(event.loss).toFixed(3)}` : ""}`;
      } else if (event.stage === "failed") {
        run.error = String(event.error || "training failed");
      } else if (event.stage === "done") {
        run.loss = Number(event.loss) || null;
      } else if (event.detail) {
        run.detail = String(event.detail);
      }
      record(run);
    }
  });
  child.stderr.on("data", (chunk) => ctx.log?.(`finetune: ${chunk.toString().trim()}`));

  child.on("error", (error) => {
    run.error = run.error || `The trainer could not run: ${String(error?.message || error)}`;
    releaseLease(owned);
  });

  child.on("close", (code) => {
    releaseLease(owned);
    if (active === owned) active = null;
    run.endedAt = Date.now();
    run.progress = 1;
    const lfRecord =
      code === 0 && !run.error && desc.id === "llamafactory"
        ? recordLfRun({
            job,
            output,
            examples: count,
            seconds: (run.endedAt - run.startedAt) / 1000,
          })
        : null;
    if (lfRecord && !lfRecord.ok) run.error = lfRecord.reason;
    if (code === 0 && !run.error) {
      run.state = "done";
      if (lfRecord?.loss) run.loss = lfRecord.loss;
      run.detail = `Adapter ready at ${output}`;
    } else {
      run.state = "failed";
      run.error = run.error || `The trainer exited with code ${code}.`;
      run.detail = run.error;
    }
    const result = readResult(output);
    const seconds =
      Number(result?.secondsPerStep) ||
      (firstStepAt && lastStep > firstStepAt.step
        ? (run.endedAt - firstStepAt.at) / 1000 / (lastStep - firstStepAt.step)
        : 0);
    if (run.state === "done" && seconds > 0) {
      run.secondsPerStep = seconds;
      recordTiming(desc.id, {
        secondsPerStep: seconds,
        steps: lastStep || Number(result?.steps) || 0,
        peakRamMb: result?.peakRamMb,
      });
    }
    record(run);
    if (run.state === "done") {
      const converted =
        converter.block && (converter.sameAsTrainer || desc.id === "llamafactory") && resolved?.exe
          ? convertSeparately({ job, jobFile, converter: converter.block, resolved, run })
          : Promise.resolve();
      const termsFlags = {
        syntheticRows: vetted.examples.filter((r) => r.synthetic === true).length,
        teacherProviders: [
          ...new Set(vetted.examples.map((r) => r.provenance?.teacherProvider).filter(Boolean)),
        ],
      };
      converted
        .then(() =>
          settleRun(run, { job, canaries, vetted, desc, termsFlags, skill: options.skill }),
        )
        .catch((error) => {
          run.settle = `Settling failed: ${String(error?.message || error)}`;
          run.outcome = "candidate";
        })
        .finally(() => record(run));
    }
  });

  return { ok: true, run };
}

/**
 * GGUF conversion as its own step: the training ran inside the training environment, and the converter must run from
 * a different Python than the one that hosts the check, so the runtime Python hosts it. Fail closed: no file, no GGUF.
 */
function convertSeparately({ job, jobFile, converter, resolved, run }) {
  const file = jobFile.replace(/\.json$/, ".convert.json");
  fs.writeFileSync(
    file,
    JSON.stringify({ mode: "convert", output: job.output, gguf: converter }, null, 2),
  );
  return new Promise((resolve) => {
    let child;
    try {
      child = (ctx.spawn || spawn)(
        resolved.exe,
        [...(resolved.prefix || []), scriptPath(), "--config", file],
        {
          windowsHide: true,
          env: trainerEnv(),
        },
      );
    } catch (error) {
      run.gguf = `failed: ${String(error?.message || error)}`;
      resolve();
      return;
    }
    child.stdout?.on?.("data", () => {});
    child.on("error", () => {
      run.gguf = "failed: the converter could not start";
      resolve();
    });
    child.on("close", (code) => {
      run.gguf = code === 0 ? "converted" : `failed: exit ${code}`;
      resolve();
    });
  });
}

function cancel() {
  if (!active && evaluating) {
    evaluating.stop();
    return { ok: true, stopped: "evaluation" };
  }
  if (!active) return { ok: false, error: "Nothing is training right now." };
  try {
    stopChild(active.child);
  } catch {
    /* already gone */
  }
  releaseLease(active);
  return { ok: true };
}

/** Every adapter FRIDAY has trained, newest first. */
function listAdapters() {
  const dir = ADAPTERS_DIR();
  const state = readHistory();
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => fs.statSync(path.join(dir, n)).isDirectory());
  } catch {
    names = [];
  }
  const adapters = names
    .map((name) => {
      let meta = {};
      try {
        meta = JSON.parse(fs.readFileSync(path.join(dir, name, "friday-adapter.json"), "utf8"));
      } catch {
        meta = {};
      }
      return {
        id: name,
        dir: path.join(dir, name),
        base: meta.base ?? null,
        examples: meta.examples ?? null,
        loss: meta.loss ?? null,
        finishedAt: meta.finishedAt ? meta.finishedAt * 1000 : null,
        active: state.activeAdapter === name,
      };
    })
    .sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0));
  return { ok: true, adapters, activeAdapter: state.activeAdapter ?? null };
}

/**
 * Activate (or clear) the adapter FRIDAY uses. Kept as a pointer, so going back to the previous adapter, or to the
 * plain base model (null, scale 0), is one call. An adapter is activated only when it passed the gate for the base
 * model installed now (activationGate): the page can ask, it cannot skip the checks.
 */
function activate(id) {
  const state = readHistory();
  if (id) {
    if (!safeId(id) || !fs.existsSync(path.join(ADAPTERS_DIR(), id))) {
      return { ok: false, error: `Adapter ${id} is not on disk.` };
    }
    const gate = activationGate(id);
    if (!gate.ok) return { ok: false, error: gate.error };
    const before = readActive();
    writeActive({
      id,
      scale: 1,
      previous: before?.id && before.id !== id ? before.id : (before?.previous ?? null),
      baseSha256: gate.baseSha256,
    });
    if (before?.id && before.id !== id) setManifestStatus(before.id, "retired");
    setManifestStatus(id, "active");
    const man = readManifestFile(id);
    if (man && SKILLS.includes(man.skill)) {
      const swapped = stackAccept({ id, skill: man.skill });
      if (swapped.replaced) setManifestStatus(swapped.replaced, "retired");
    }
  } else {
    // Back on the plain base model: the same pointer, scale 0, and no per-skill adapter loads either.
    const current = readActive();
    if (current) writeActive({ ...current, scale: 0 });
    stackSuspend();
  }
  state.activeAdapter = id || null;
  writeHistory({ ...readHistory(), activeAdapter: state.activeAdapter });
  emit("finetune:active", { activeAdapter: state.activeAdapter });
  return { ok: true, activeAdapter: state.activeAdapter };
}

/** Why an adapter may not be activated now, or the base hash it may be activated against. */
function activationGate(id, dir = ADAPTERS_DIR()) {
  let base = "";
  try {
    base = String(typeof ctx.baseSha256 === "function" ? ctx.baseSha256() || "" : "").toLowerCase();
  } catch {
    base = "";
  }
  if (!SHA256.test(base)) {
    return {
      ok: false,
      error:
        "The installed base model could not be identified, so the adapter cannot be activated.",
    };
  }
  const evalRecord = readEval(id, dir);
  if (!evalRecord) {
    return {
      ok: false,
      error: "That adapter has not passed the score gate, so it is not activated.",
    };
  }
  if (evalRecord.baseSha256 !== base) return { ok: false, error: `${RETRAIN_NEEDED}.` };
  const man = readManifestFile(id, dir);
  if (man?.status === "rejected") return { ok: false, error: "That adapter was rejected." };
  if (
    man?.scoresBefore &&
    man?.scoresAfter &&
    !acceptScores(man.scoresBefore, man.scoresAfter).accept
  ) {
    return { ok: false, error: "That adapter lost points on the gate, so it is not activated." };
  }
  if (!fs.existsSync(path.join(dir, id, "adapter.gguf"))) {
    return { ok: false, error: "That adapter has no GGUF file, so it cannot be served." };
  }
  return { ok: true, baseSha256: base };
}

function remove(id) {
  const dir = path.join(ADAPTERS_DIR(), String(id || ""));
  if (!id || !fs.existsSync(dir)) return { ok: false, error: "That adapter no longer exists." };
  const man = readManifestFile(id);
  fs.rmSync(dir, { recursive: true, force: true });
  const state = readHistory();
  if (state.activeAdapter === id) state.activeAdapter = null;
  writeHistory(state);
  const current = readActive();
  if (current && current.id === id) {
    // Undo = the previous adapter if it is still there, else scale 0.
    const back = current.previous && fs.existsSync(path.join(ADAPTERS_DIR(), current.previous));
    writeActive({
      id: back ? current.previous : null,
      scale: back ? 1 : 0,
      previous: null,
      baseSha256: current.baseSha256,
    });
  }
  stackRemove(id, man?.skill);
  return { ok: true };
}

/* ------------------------------------------------------------------ adapter records (D11) */

const SCORE_KEYS = ["heldout", "safety", "toolcall", "language"];
const SHA256 = /^[a-f0-9]{64}$/;
const RETRAIN_NEEDED = "adapter retrain needed";

const safeId = (id) => (/^[A-Za-z0-9._-]{1,80}$/.test(String(id || "")) ? String(id) : null);

/** Validate an eval.json body: {v, id, baseSha256, scores{heldout,safety,toolcall,language}, steps, at}. */
function normaliseEval(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = safeId(raw.id);
  const sha = String(raw.baseSha256 || "").toLowerCase();
  if (raw.v !== 1 || !id || !SHA256.test(sha) || !raw.scores) return null;
  const scores = {};
  for (const key of SCORE_KEYS) {
    const value = raw.scores[key];
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    scores[key] = value;
  }
  const steps = Number(raw.steps);
  const at = Number(raw.at);
  if (!Number.isFinite(steps) || steps < 0 || !Number.isFinite(at)) return null;
  return { v: 1, id, baseSha256: sha, scores, steps, at };
}

function readEval(id, dir = ADAPTERS_DIR()) {
  const safe = safeId(id);
  if (!safe) return null;
  try {
    return normaliseEval(JSON.parse(fs.readFileSync(path.join(dir, safe, "eval.json"), "utf8")));
  } catch {
    return null;
  }
}

function writeEval(record, dir = ADAPTERS_DIR()) {
  const clean = normaliseEval(record);
  if (!clean) return { ok: false, error: "The adapter eval record is not valid." };
  fs.mkdirSync(path.join(dir, clean.id), { recursive: true });
  fs.writeFileSync(path.join(dir, clean.id, "eval.json"), JSON.stringify(clean, null, 2));
  return { ok: true, eval: clean };
}

/** active.json: {id, scale, previous, baseSha256}. Missing or broken = no adapter. */
function readActive(dir = ADAPTERS_DIR()) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "active.json"), "utf8"));
    const id = raw.id === null ? null : safeId(raw.id);
    if (raw.id !== null && !id) return null;
    return {
      id,
      scale: Number(raw.scale) > 0 ? 1 : 0,
      previous: raw.previous === null || raw.previous === undefined ? null : safeId(raw.previous),
      baseSha256: String(raw.baseSha256 || "").toLowerCase(),
    };
  } catch {
    return null;
  }
}

function writeActive(state, dir = ADAPTERS_DIR()) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "active.json"), JSON.stringify(state, null, 2));
}

/**
 * What llama-server should load now. The base model file is never merged: an
 * adapter is a scale on top of it. If the base changed since the adapter was
 * trained, or cannot be checked, the scale is 0 and the reason is shown.
 */
function resolveActive(currentBaseSha256, dir = ADAPTERS_DIR()) {
  const state = readActive(dir);
  if (!state || !state.id) return { id: null, scale: 0 };
  const current = String(currentBaseSha256 || "").toLowerCase();
  if (!SHA256.test(current) || state.baseSha256 !== current) {
    return { id: state.id, scale: 0, reason: RETRAIN_NEEDED };
  }
  return { id: state.id, scale: state.scale > 0 ? 1 : 0 };
}

/**
 * Settle a finished run. accepted=false (the gate said a score dropped) deletes
 * the adapter and leaves the active one alone: the automatic rollback. accepted
 * writes eval.json and makes it active (previous = what was active before).
 */
function settleAdapter(id, { accepted, evalRecord } = {}, dir = ADAPTERS_DIR()) {
  const safe = safeId(id);
  if (!safe || !fs.existsSync(path.join(dir, safe))) {
    return { ok: false, error: "That adapter no longer exists." };
  }
  if (accepted !== true) {
    fs.rmSync(path.join(dir, safe), { recursive: true, force: true });
    return { ok: true, discarded: true };
  }
  const written = writeEval({ ...evalRecord, id: safe }, dir);
  if (!written.ok) {
    fs.rmSync(path.join(dir, safe), { recursive: true, force: true });
    return { ok: false, discarded: true, error: written.error };
  }
  const before = readActive(dir);
  writeActive(
    {
      id: safe,
      scale: 1,
      previous: before?.id ?? null,
      baseSha256: written.eval.baseSha256,
    },
    dir,
  );
  return { ok: true, discarded: false, active: safe, previous: before?.id ?? null };
}

/* ------------------------------------------------------------------ per-skill stack (stack.json) */

// The runtime (electron/llama-runtime.cjs resolveAdapters) loads at most STACK_CAP adapters whose scales add up to at
// most STACK_BUDGET, the active.json adapter included. This module writes stack.json inside those limits.
const STACK_CAP = 4;
const STACK_BUDGET = 2;
const STACK_HISTORY = 5;

function readStackFile(dir = ADAPTERS_DIR()) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "stack.json"), "utf8"));
    if (!raw || raw.v !== 1 || !Array.isArray(raw.adapters)) return [];
    return raw.adapters
      .filter((row) => isObject(row) && safeId(row.id) && SKILLS.includes(row.skill))
      .map((row) => ({ id: String(row.id), skill: row.skill }));
  } catch {
    return [];
  }
}

/** Write stack.json for these {id, skill} rows: fixed order (by skill), scales that fit the runtime's budget. */
function writeStackFile(rows, dir = ADAPTERS_DIR()) {
  const list = SKILLS.map((skill) => rows.find((row) => row.skill === skill)).filter(Boolean);
  const act = readActive(dir);
  const activeId = act?.id && act.scale > 0 ? act.id : null;
  const others = list.filter((row) => row.id !== activeId).length;
  const left = STACK_BUDGET - (activeId ? 1 : 0);
  const each = others ? Math.min(1, Math.floor((100 * left) / others) / 100) : 1;
  const adapters = list.map((row) => ({
    id: row.id,
    scale: row.id === activeId ? 1 : each,
    skill: row.skill,
    order: SKILLS.indexOf(row.skill) + 1,
  }));
  safeWrite.writeJsonSafe(path.join(dir, "stack.json"), { v: 1, adapters }, 2, {
    keepBackup: false,
  });
  return adapters;
}

/**
 * Put an accepted adapter in the stack for its skill. The one it replaces stays on disk and is remembered in the
 * history (`stackHistory[skill]`, newest first) so remove can bring it back. Returns the replaced id, or an error
 * when the cap would be passed (the adapter then stays active alone, as before).
 */
function stackAccept({ id, skill }, dir = ADAPTERS_DIR()) {
  if (!safeId(id) || !SKILLS.includes(skill)) return { ok: false, error: "no skill" };
  let rows = readStackFile(dir);
  const held = readHistory();
  if (!rows.length && Array.isArray(held.stackSuspended)) {
    // Back from "plain base model": the per-skill adapters that were switched off return, each only if still good.
    rows = held.stackSuspended.filter(
      (row) =>
        safeId(row.id) &&
        SKILLS.includes(row.skill) &&
        readEval(row.id, dir) &&
        fs.existsSync(path.join(dir, row.id, "adapter.gguf")),
    );
    delete held.stackSuspended;
    writeHistory(held);
  }
  const replaced = rows.find((row) => row.skill === skill && row.id !== id)?.id ?? null;
  const next = [...rows.filter((row) => row.skill !== skill && row.id !== id), { id, skill }];
  const act = readActive(dir);
  const activeOutside = act?.id && act.scale > 0 && !next.some((row) => row.id === act.id) ? 1 : 0;
  if (next.length + activeOutside > STACK_CAP) {
    return { ok: false, error: `the adapter stack is full (${STACK_CAP})` };
  }
  writeStackFile(next, dir);
  if (replaced) {
    const state = readHistory();
    const past = (state.stackHistory ||= {});
    past[skill] = [replaced, ...(past[skill] || []).filter((x) => x !== replaced)].slice(
      0,
      STACK_HISTORY,
    );
    writeHistory(state);
  }
  return { ok: true, replaced };
}

/** An adapter was removed: drop it from the stack and bring back the previous one of its skill when it is still good. */
function stackRemove(id, skill, dir = ADAPTERS_DIR()) {
  const rows = readStackFile(dir);
  const mine = rows.find((row) => row.id === id);
  if (!mine && !skill) return;
  const left = rows.filter((row) => row.id !== id);
  const wanted = mine?.skill ?? skill;
  const state = readHistory();
  const past = state.stackHistory?.[wanted] || [];
  if (past.length && state.stackHistory) {
    state.stackHistory[wanted] = past.filter((x) => x !== id);
    writeHistory(state);
  }
  if (mine && !left.some((row) => row.skill === wanted)) {
    const back = (state.stackHistory?.[wanted] || []).find(
      (x) => x !== id && readEval(x, dir) && fs.existsSync(path.join(dir, x, "adapter.gguf")),
    );
    if (back) left.push({ id: back, skill: wanted });
  }
  if (mine || left.length !== rows.length) writeStackFile(left, dir);
}

/** "Plain base model": no per-skill adapter loads. The rows are kept in the history so the owner can bring them back. */
function stackSuspend(dir = ADAPTERS_DIR()) {
  const rows = readStackFile(dir);
  if (!rows.length) return;
  const state = readHistory();
  state.stackSuspended = rows;
  writeHistory(state);
  writeStackFile([], dir);
}

/** Record a status change (candidate, active, retired, rejected) in the adapter's manifest, when it has one. */
function setManifestStatus(id, status, dir = ADAPTERS_DIR()) {
  const man = readManifestFile(id, dir);
  if (!man || man.status === status) return;
  writeManifest({ ...man, status }, dir);
}

/* ------------------------------------------------------------------ trainer backend registry */

const METHODS = ["sft", "dpo", "orpo", "kto"];
const PREFERENCE_METHODS = ["dpo", "orpo", "kto"];
const ADAPTER_TYPES = ["lora", "qlora", "dora", "rslora", "pissa"];
const JOB_PROTOCOL = 1;
const BACKEND_ORDER = ["friday-own", "unsloth", "llamafactory"];

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === "string") : []);

/** One descriptor, validated. Anything missing or malformed returns null and the backend does not exist. */
function normaliseTrainer(raw) {
  if (!isObject(raw) || !safeId(raw.id) || typeof raw.name !== "string") return null;
  const caps = isObject(raw.capabilities) ? raw.capabilities : null;
  if (!caps) return null;
  // An embedding or speech trainer (task "embed" or "voice") tunes a whole model, so it names no adapter type.
  const task = raw.task === "embed" || raw.task === "voice" ? raw.task : "generate";
  const methods = strings(caps.methods).filter((m) => METHODS.includes(m));
  const adapters = strings(caps.adapters).filter((a) => ADAPTER_TYPES.includes(a));
  if (!methods.length || (!adapters.length && task === "generate")) return null;
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
  return {
    id: String(raw.id),
    name: raw.name,
    task,
    env: typeof raw.env === "string" ? raw.env : null,
    licence: String(raw.licence ?? ""),
    licenceClass: String(raw.licenceClass ?? "unknown"),
    optional: raw.optional !== false,
    downloadOnDemand: raw.downloadOnDemand === true,
    installable: isObject(raw.install),
    script: typeof raw.script === "string" ? raw.script : null,
    command: typeof raw.command === "string" ? raw.command : null,
    modules: strings(raw.modules),
    capabilities: {
      methods,
      adapters,
      supportsCpu: caps.supportsCpu === true,
      supportsCuda: caps.supportsCuda === true,
      minVramMb: num(caps.minVramMb),
      minRamMb: num(caps.minRamMb),
      maxParamsB: num(caps.maxParamsB),
      canMerge: caps.canMerge === true,
      canExportGguf: caps.canExportGguf === true,
      platforms: strings(caps.platforms),
    },
  };
}

let manifestCache = null;

/** config/training-envs.json: the one registry file (trainers + the pinned GGUF converter + the training envs). */
function readManifest() {
  if (manifestCache) return manifestCache;
  const candidates = [
    path.join(process.resourcesPath || "", "config", "training-envs.json"),
    path.join(__dirname, "..", "config", "training-envs.json"),
  ];
  for (const file of candidates) {
    try {
      manifestCache = JSON.parse(fs.readFileSync(file, "utf8"));
      return manifestCache;
    } catch {
      /* try the next place */
    }
  }
  manifestCache = {};
  return manifestCache;
}

/** Every valid backend descriptor, in the registry's order. */
function allTrainers(manifest = readManifest()) {
  const list = Array.isArray(manifest?.trainers?.backends) ? manifest.trainers.backends : [];
  return list.map(normaliseTrainer).filter(Boolean);
}

/** The chat-model backends (adapter training). The embedding trainer is a different task and is never offered here. */
function trainerRegistry(manifest = readManifest()) {
  return allTrainers(manifest).filter((d) => d.task !== "embed" && d.task !== "voice");
}

/** What this PC has: platform, RAM and an NVIDIA card. Read once per call; injectable for tests. */
async function gatherFacts() {
  const facts = {
    platform: process.platform,
    ramTotalMb: Math.round(os.totalmem() / 1048576),
    ramFreeMb: Math.round(os.freemem() / 1048576),
    gpu: { nvidia: false, vramMb: 0, vramFreeMb: 0, computeCap: 0 },
  };
  const out = await new Promise((resolve) => {
    try {
      execFile(
        "nvidia-smi",
        ["--query-gpu=memory.total,memory.free,compute_cap", "--format=csv,noheader,nounits"],
        { timeout: 4000, windowsHide: true },
        (error, stdout) => resolve(error ? "" : String(stdout)),
      );
    } catch {
      resolve("");
    }
  });
  const first = out
    .trim()
    .split("\n")[0]
    ?.split(",")
    .map((v) => Number(v.trim()));
  if (first && first.length >= 2 && first.every(Number.isFinite)) {
    facts.gpu = { nvidia: true, vramMb: first[0], vramFreeMb: first[1], computeCap: first[2] || 0 };
  }
  return facts;
}

/* ------------------------------------------------------------------ the per-PC ceiling and defaults (pcFit) */

/** `trainers.pcFit` of config/training-envs.json, or null when the manifest has none. */
function fitTable(manifest = readManifest()) {
  const fit = manifest?.trainers?.pcFit;
  return isObject(fit) && Array.isArray(fit.qloraVramGb) && fit.qloraVramGb.length ? fit : null;
}

/** Sorted [paramsB, GB] rows of a table, numbers only. */
function tableRows(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => Array.isArray(r) && r.length >= 2 && r.every((v) => Number(v) > 0))
    .map((r) => [Number(r[0]), Number(r[1])])
    .sort((a, b) => a[0] - b[0]);
}

/**
 * The GB a base of `paramsB` needs by the table: linear between two rows, and the last row's slope beyond the end. Below
 * the first row (the source lists nothing smaller) the first two rows' slope is carried down, never under the first
 * row's figure scaled by size, so a small base needs less than the first row and is never refused by the table's start.
 * NaN for an empty table.
 */
function needGb(rows, paramsB) {
  const t = tableRows(rows);
  if (!t.length) return NaN;
  const p = Math.max(0, Number(paramsB) || 0);
  const [f0, h0] = t[0];
  if (p <= f0) {
    const [f1, h1] = t[1] || [f0, h0];
    const slope = f1 > f0 ? (h1 - h0) / (f1 - f0) : 0;
    return Math.max(h0 - slope * (f0 - p), (h0 * p) / f0);
  }
  for (let i = 1; i < t.length; i += 1) {
    const [p1, g1] = t[i];
    const [p0, g0] = t[i - 1];
    if (p <= p1) return g0 + ((g1 - g0) * (p - p0)) / (p1 - p0);
  }
  const [pa, ga] = t[t.length - 2] || [0, 0];
  const [pb, gb] = t[t.length - 1];
  return gb + ((gb - ga) / (pb - pa || 1)) * (p - pb);
}

/**
 * The largest base (in billions, one decimal) whose need by the table (needGb, which rises with the size) fits `gb`,
 * up to the table's last row; 0 when not even a 0.1B base fits.
 */
function paramsForGb(rows, gb) {
  const t = tableRows(rows);
  const have = Number(gb);
  if (!t.length || !(have > 0)) return 0;
  // Tenths of a billion, searched by halves over the rising need.
  const fits = (tenths) => needGb(t, tenths / 10) <= have + 1e-9;
  let lo = 0;
  let hi = Math.round(t[t.length - 1][0] * 10);
  if (fits(hi)) return hi / 10;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return lo / 10;
}

const GB_MB = 1024;

/**
 * The ceiling of THIS PC for one backend and job: `{ maxParamsB, by: "vram" | "ram", how }`, or null when the PC was
 * not measured (no memory figure) or the manifest has no pcFit table (the descriptor's maxParamsB then applies).
 * CUDA (an NVIDIA card and a backend that trains on it): the QLoRA table for a qlora job, the LoRA table otherwise,
 * within vramShare of the card, and never more than the memory can load (cudaRamFactor). CPU: the fp16 weights times
 * cpuRamFactor plus overheadGb within ramShare of the memory, the run's own headroom rule (preflightCheck).
 */
function pcMaxParamsB(desc, job = {}, facts = {}, manifest = readManifest()) {
  const fit = fitTable(manifest);
  const ramMb = Number(facts?.ramTotalMb);
  if (!fit || !(ramMb > 0)) return null;
  const caps = desc?.capabilities || {};
  const bytes = Number(fit.bytesPerParam) || 2;
  const overhead = Number(fit.overheadGb) || 1;
  const ramGb = (ramMb / GB_MB) * (Number(fit.ramShare) || 0.75);
  const ramFor = (factor) =>
    Math.max(0, Math.floor(((ramGb - overhead) / (bytes * factor)) * 10) / 10);
  const cuda = facts.gpu?.nvidia === true && caps.supportsCuda === true;
  if (cuda && Number(facts.gpu.vramMb) > 0) {
    const qlora = job.adapterType === "qlora";
    const vramGb = (Number(facts.gpu.vramMb) / GB_MB) * (Number(fit.vramShare) || 0.9);
    const byVram = paramsForGb(qlora ? fit.qloraVramGb : fit.loraVramGb, vramGb);
    const byRam = ramFor(Number(fit.cudaRamFactor) || 1.2);
    return byRam < byVram
      ? { maxParamsB: byRam, by: "ram", how: "in this PC's memory" }
      : {
          maxParamsB: byVram,
          by: "vram",
          how: `${qlora ? "4-bit QLoRA" : "16-bit LoRA"} on ${Math.round(Number(facts.gpu.vramMb) / GB_MB)} GB of video memory`,
        };
  }
  if (!caps.supportsCpu) return null;
  return {
    maxParamsB: ramFor(Number(fit.cpuRamFactor) || 2.5),
    by: "ram",
    how: `on the CPU with ${Math.round(ramMb / GB_MB)} GB of memory`,
  };
}

/**
 * `4` out of `unsloth/Qwen3.5-4B-GGUF`, `0.8` out of `Qwen3.5-0.8B`, `35` out of `Qwen3.5-35B-A3B`; `8` out of
 * `gemma-4-E4B-it` (an "E" build is named by half of what it weighs, the rest is its per-layer table); null when unnamed.
 */
function paramsOfName(name) {
  const last =
    String(name || "")
      .split("/")
      .pop() || "";
  const m = /(?:^|[-_.:])(e?)(\d+(?:\.\d+)?)b(?![a-z])/i.exec(last);
  return m ? Number(m[2]) * (m[1] ? 2 : 1) : null;
}

/**
 * Every pin of config/chat-tiers.json (any depth) as tag -> the weights an adapter is trained on: the pin's `gguf.base`,
 * else its GGUF repository without `-GGUF`.
 */
function tierRepos(tiers) {
  const out = new Map();
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isObject(node)) return;
    if (typeof node.ollamaTag === "string" && isObject(node.gguf) && node.gguf.repo) {
      if (!out.has(node.ollamaTag))
        out.set(node.ollamaTag, String(node.gguf.base || node.gguf.repo).replace(/-GGUF$/i, ""));
    }
    Object.values(node).forEach(walk);
  };
  walk(tiers);
  return out;
}

/**
 * The PC's own chat models as training bases, best first: `[{ role, tag, base, paramsB }]` from the plan setup recorded
 * (runtime/setup-plan.json `specs`, roles best and fast) and the GGUF repo the tier table names for each tag; the
 * training base is that repo's own weights (its `base`, else the repo without `-GGUF`), so an adapter trains the model the PC chats with.
 * `deps.plan` and `deps.tiers` replace the two files in tests. [] when nothing was recorded.
 */
function chatBases(deps = {}) {
  const read = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return null;
    }
  };
  const plan =
    deps.plan !== undefined
      ? deps.plan
      : read(path.join(paths.base(), "runtime", "setup-plan.json"));
  let tiers = deps.tiers;
  if (tiers === undefined) {
    try {
      tiers = require("./resource-paths.cjs").readConfigJson("chat-tiers.json", null)?.value;
    } catch {
      tiers = null;
    }
  }
  const specs = Array.isArray(plan?.specs) ? plan.specs : [];
  const repos = tierRepos(tiers);
  const out = [];
  for (const role of ["best", "fast"]) {
    const spec = specs.find((s) => isObject(s) && s.role === role && typeof s.id === "string");
    if (!spec || out.some((b) => b.tag === spec.id)) continue;
    const base = repos.get(spec.id);
    if (!base) continue;
    const paramsB = paramsOfName(base);
    if (paramsB) out.push({ role, tag: spec.id, base, paramsB });
  }
  return out;
}

/** The first level whose minRatio the PC reaches (the levels are listed from the highest). */
function levelFor(levels, ratio) {
  const list = (Array.isArray(levels) ? levels : []).filter(isObject);
  return list.find((l) => ratio >= Number(l.minRatio || 0)) || list[list.length - 1] || null;
}

/** The first row of a device-or-memory ladder this PC meets (minVramMb on an NVIDIA card, else minRamMb). */
function ladderFor(rows, facts = {}) {
  const vram = facts.gpu?.nvidia === true ? Number(facts.gpu.vramMb) || 0 : 0;
  const ram = Number(facts.ramTotalMb) || 0;
  return (
    (Array.isArray(rows) ? rows : [])
      .filter(isObject)
      .find((r) =>
        r.minVramMb !== undefined
          ? vram > 0 && vram >= Number(r.minVramMb)
          : ram >= Number(r.minRamMb || 0),
      ) || null
  );
}

/**
 * The best fine-tune of each kind THIS PC can run, at its highest level: `{ chat, embed, voice }`.
 * chat: the backend road (unsloth on a card that meets its floor, else FRIDAY's own trainer on the card or the CPU), the
 * adapter type (4-bit QLoRA on a card, 16-bit LoRA when `deps.quantised` is false or on the CPU), the ceiling (pcMaxParamsB), the base (the PC's best chat model
 * when it fits, else its fast one; null when none was recorded or none fits) and the rank, batch, accumulation and
 * sequence length of its level. embed and voice: the device and the batch (and rank) of their ladder. Never throws.
 */
function finetunePlan(facts = {}, deps = {}) {
  const manifest = deps.manifest || readManifest();
  const fit = fitTable(manifest);
  const all = allTrainers(manifest);
  const byId = (id) => all.find((d) => d.id === id);
  const card = facts.gpu?.nvidia === true && Number(facts.gpu.vramMb) > 0;
  const unsloth = byId("unsloth");
  const own = byId("friday-own");
  const onUnsloth =
    card &&
    unsloth &&
    Number(facts.gpu.vramMb) >= Number(unsloth.capabilities.minVramMb || 0) &&
    (!Number(facts.gpu.computeCap) || Number(facts.gpu.computeCap) >= 7.5);
  const desc = onUnsloth ? unsloth : own;
  // 4-bit QLoRA on a card unless the run cannot quantise (no bitsandbytes, or the owner asked for LoRA): then 16-bit LoRA.
  const adapterType = card && deps.quantised !== false ? "qlora" : "lora";
  const ceiling = desc ? pcMaxParamsB(desc, { adapterType }, facts, manifest) : null;
  const max = ceiling ? ceiling.maxParamsB : 0;
  const bases = deps.bases || chatBases(deps);
  const pick = bases.find((b) => max > 0 && b.paramsB <= max) || null;
  const level = levelFor(
    card ? fit?.cudaLevels : fit?.cpuLevels,
    pick && pick.paramsB > 0 ? max / pick.paramsB : 0,
  );
  const batch = Math.max(1, Math.round(Number(level?.batch) || 1));
  const effective = Math.max(batch, Math.round(Number(fit?.effectiveBatch) || 8));
  const embedRow = ladderFor(fit?.embedBatch, facts);
  const voiceRow = ladderFor(fit?.voiceLevels, facts);
  return {
    chat: {
      backend: desc ? desc.id : null,
      device: card ? "cuda" : "cpu",
      adapterType,
      maxParamsB: max,
      ceiling: ceiling ? ceiling.how : "this PC was not measured",
      base: pick ? pick.base : null,
      baseParamsB: pick ? pick.paramsB : null,
      baseTag: pick ? pick.tag : null,
      rank: Number(level?.rank) || 16,
      batchSize: batch,
      gradientAccumulation: Math.max(1, Math.round(effective / batch)),
      maxLength: Number(level?.maxLength) || 1024,
      reason: pick
        ? `${pick.base} (the ${pick.role} chat model of this PC) fits: up to ${max}B ${ceiling.how}`
        : bases.length
          ? `none of this PC's chat models fits: up to ${max}B ${ceiling ? ceiling.how : ""}`.trim()
          : "no chat model is recorded for this PC yet (run Setup)",
    },
    embed: { device: card ? "cuda" : "cpu", batchSize: Number(embedRow?.batch) || 16 },
    voice: {
      device: card ? "cuda" : "cpu",
      batchSize: Number(voiceRow?.batch) || 4,
      rank: Number(voiceRow?.rank) || 8,
    },
  };
}

/**
 * The job options with the plan's defaults under them: the base and its size when none was chosen (or the size when
 * the chosen base is the planned one), then rank, batch, accumulation and sequence length. A preference run keeps the
 * trainer's own batch unless the plan's batch is 2 or more (KTO compares rows inside a batch).
 */
function withPlanDefaults(options = {}, plan = {}, preference = false) {
  const out = { ...options };
  if (!out.base && plan.base) {
    out.base = plan.base;
    out.baseParamsB = plan.baseParamsB;
  } else if (out.base && out.base === plan.base && !(Number(out.baseParamsB) > 0)) {
    out.baseParamsB = plan.baseParamsB;
  } else if (out.base && !(Number(out.baseParamsB) > 0) && paramsOfName(out.base)) {
    out.baseParamsB = paramsOfName(out.base);
  }
  const fill = (key, value) => {
    if (!(Number(out[key]) > 0) && Number(value) > 0) out[key] = Number(value);
  };
  fill("rank", plan.rank);
  fill("maxLength", plan.maxLength);
  if (!preference || Number(plan.batchSize) >= 2) {
    fill("batchSize", plan.batchSize);
    fill("gradientAccumulation", plan.gradientAccumulation);
  }
  return out;
}

/** Does the descriptor cover this job (method, adapter type, base size, CPU or GPU)? */
function supportsJob(desc, job, facts = {}) {
  const caps = desc.capabilities;
  if (!caps.methods.includes(job.method))
    return { ok: false, reason: `it does not train with ${job.method}` };
  if (!caps.adapters.includes(job.adapterType)) {
    return { ok: false, reason: `it does not make ${job.adapterType} adapters` };
  }
  if (job.adapterType === "qlora" && !caps.supportsCuda)
    return { ok: false, reason: "QLoRA needs a CUDA backend" };
  // A measured PC has its own ceiling (pcMaxParamsB, from its video memory or memory); the descriptor's fixed
  // maxParamsB is only the answer for a PC that was not measured.
  const fit = pcMaxParamsB(desc, job, facts);
  if (fit && Number(job.paramsB) > fit.maxParamsB) {
    return {
      ok: false,
      reason: `a ${Number(job.paramsB)}B base needs more ${fit.by === "vram" ? "video memory" : "memory"} than this PC has (up to ${fit.maxParamsB}B fits ${fit.how})`,
    };
  }
  if (!fit && caps.maxParamsB && Number(job.paramsB) > caps.maxParamsB) {
    return { ok: false, reason: `the base is over ${caps.maxParamsB}B parameters` };
  }
  const gpu = facts.gpu?.nvidia === true;
  if (!gpu && !caps.supportsCpu)
    return { ok: false, reason: "it needs an NVIDIA GPU, none was found" };
  return { ok: true };
}

/**
 * Can this backend run on this PC right now? Never throws. `env` is {facts, readiness, envPython, hasModules,
 * exists, custom}: all injectable, so the answer is testable without a GPU or a training env.
 */
async function probeTrainer(desc, env = {}) {
  const facts = env.facts || (await gatherFacts());
  const base = { id: desc.id, name: desc.name, available: false, launchable: false, reason: "" };
  const say = (reason, extra = {}) => ({ ...base, ...extra, reason });
  const caps = desc.capabilities;
  if (caps.platforms.length && !caps.platforms.includes(facts.platform)) {
    return say(`it does not run on ${facts.platform}`);
  }
  if (desc.id === "custom") {
    const argv = env.custom?.argv;
    if (!Array.isArray(argv) || !argv.length || !argv.every((a) => typeof a === "string")) {
      return say("no custom trainer command was set by the owner");
    }
    if (!path.isAbsolute(argv[0]) || !(env.exists || fs.existsSync)(argv[0])) {
      return say("the custom trainer must be an existing program given by its full path");
    }
    if (!argv.includes("{job}"))
      return say("the custom command must contain {job} for the job file");
    return { ...base, available: true, launchable: true, reason: "owner-supplied command" };
  }
  if (desc.id === "friday-own") {
    const ready = env.readiness;
    if (!ready?.ready)
      return say(ready?.detail || "the local training libraries are not installed");
    return {
      ...base,
      available: true,
      launchable: true,
      reason: ready.detail || "ready",
      source: ready.source,
    };
  }
  const python = (env.envPython || envPython)(desc.env);
  if (!python) return say(`the ${desc.env} training environment is not installed`);
  if (caps.supportsCuda && !caps.supportsCpu) {
    if (!facts.gpu?.nvidia) return say("it needs an NVIDIA GPU, none was found");
    if (caps.minVramMb && facts.gpu.vramMb < caps.minVramMb) {
      return say(`it needs ${caps.minVramMb} MB of video memory, this GPU has ${facts.gpu.vramMb}`);
    }
  }
  if (desc.modules.length) {
    const found = await (env.hasModules || ((exe, mods) => findModules(exe, [], mods)))(
      python,
      desc.modules,
    );
    const missing = desc.modules.filter((m) => !found?.[m]);
    if (missing.length) {
      // Only a backend with a real installer road may say "on demand"; the others say they are not part of the kit.
      const how = desc.downloadOnDemand
        ? "optional, installed on demand"
        : desc.installable
          ? "optional, installed into its own environment by npm run setup:training"
          : "optional, not part of the training kit and nothing installs it for you";
      return say(`${missing.join(", ")} not installed in ${desc.env} (${how})`, { python });
    }
  }
  if (!desc.script && !desc.command)
    return say("no adapter script ships for this backend yet", { python });
  return { ...base, available: true, launchable: true, reason: "ready", python };
}

/**
 * Pick the backend. The owner setting `brain.learn.trainer` decides: unset means friday-own, an id means exactly
 * that backend (refused with its reason when it cannot run, never swapped), and "auto" lets probe + capability pick
 * the first backend that can. The answer names who chose, and lists every backend considered, so it is never silent.
 */
function chooseTrainer({ setting, job, probes, registry = trainerRegistry(), facts = {} }) {
  const wanted =
    setting === undefined || setting === null || setting === "" ? "friday-own" : String(setting);
  const considered = registry.map((desc) => {
    const probed = probes.find((p) => p.id === desc.id) || {
      available: false,
      reason: "not probed",
    };
    const fits = supportsJob(desc, job, facts);
    return {
      id: desc.id,
      available: probed.available === true && probed.launchable !== false,
      capable: fits.ok,
      reason: !probed.available ? probed.reason : fits.ok ? "can run this job" : fits.reason,
    };
  });
  const usable = (entry) => entry.available && entry.capable;
  if (wanted === "auto") {
    const pick = BACKEND_ORDER.map((id) => considered.find((c) => c.id === id)).find(
      (c) => c && usable(c),
    );
    return pick
      ? { ok: true, id: pick.id, chosenBy: "auto", considered }
      : { ok: false, error: "No training backend can run this job on this PC.", considered };
  }
  const entry = considered.find((c) => c.id === wanted);
  if (!entry) return { ok: false, error: `Unknown training backend "${wanted}".`, considered };
  if (!usable(entry)) {
    return {
      ok: false,
      error: `The ${wanted} trainer cannot run this job: ${entry.reason}.`,
      considered,
    };
  }
  return {
    ok: true,
    id: wanted,
    chosenBy: wanted === "friday-own" && !setting ? "default" : "owner",
    considered,
  };
}

/* ------------------------------------------------------------------ memory preflight */

const GIB_MB = 1024;

/** Bytes of the base model on disk when it is a local folder or file; null for a hub id or a missing path. */
function baseBytes(base) {
  try {
    const stat = fs.statSync(base);
    if (stat.isFile()) return stat.size;
    return fs
      .readdirSync(base)
      .filter((n) => /\.(safetensors|bin|gguf)$/.test(n))
      .reduce((sum, n) => sum + fs.statSync(path.join(base, n)).size, 0);
  } catch {
    return null;
  }
}

/**
 * The headroom gate (a proposal measured on no PC yet): refuse unless free RAM covers 2.5x the base's fp16 size plus
 * activations. With a CUDA card the weights live in video memory, 4-bit for QLoRA, and RAM only has to cover loading.
 * An unknown base size refuses: a run is never started blind.
 */
function preflightCheck({ sizeMb, quantised, cuda, ramFreeMb, vramFreeMb }) {
  if (!Number.isFinite(sizeMb) || sizeMb <= 0) {
    return {
      ok: false,
      error: "The size of the base model is unknown, so memory headroom cannot be checked.",
    };
  }
  const activations = GIB_MB;
  const ramNeed = cuda
    ? Math.round(sizeMb * 1.2 + activations)
    : Math.round(sizeMb * 2.5 + activations);
  const vramNeed = cuda ? Math.round((quantised ? sizeMb * 0.35 : sizeMb * 1.3) + 1.5 * GIB_MB) : 0;
  const have = { ramFreeMb: Math.round(ramFreeMb), vramFreeMb: Math.round(vramFreeMb || 0) };
  const need = { ramMb: ramNeed, vramMb: vramNeed };
  if (have.ramFreeMb < ramNeed) {
    return {
      ok: false,
      need,
      have,
      error: `Not enough free memory to train safely: about ${ramNeed} MB needed, ${have.ramFreeMb} MB free. Nothing was started.`,
    };
  }
  if (cuda && have.vramFreeMb < vramNeed) {
    return {
      ok: false,
      need,
      have,
      error: `Not enough free video memory to train safely: about ${vramNeed} MB needed, ${have.vramFreeMb} MB free. Nothing was started.`,
    };
  }
  return { ok: true, need, have };
}

async function runPreflight({ options, desc, quantised, facts }) {
  if (typeof ctx.preflight === "function")
    return ctx.preflight({ options, desc, quantised, facts });
  const bytes =
    baseBytes(String(options.base)) ??
    (Number(options.baseParamsB) > 0 ? Number(options.baseParamsB) * 2e9 : null);
  const cuda = facts.gpu?.nvidia === true && desc.capabilities.supportsCuda;
  return preflightCheck({
    sizeMb: bytes === null ? NaN : bytes / 1048576,
    quantised,
    cuda,
    ramFreeMb: facts.ramFreeMb,
    vramFreeMb: facts.gpu?.vramFreeMb,
  });
}

/* ------------------------------------------------------------------ timings (seconds per step) */

/** Remember the measured speed of a backend so the next run can be estimated. */
function recordTiming(backend, { secondsPerStep, steps, peakRamMb }) {
  if (!Number.isFinite(secondsPerStep) || secondsPerStep <= 0) return;
  const state = readHistory();
  state.timings = {
    ...(state.timings || {}),
    [backend]: { secondsPerStep, steps, peakRamMb: peakRamMb ?? null, at: Date.now() },
  };
  writeHistory(state);
}

/** Seconds a run of `steps` steps should take on this PC, or null when nothing was measured here yet. */
function estimateSeconds(backend, steps) {
  const timing = readHistory().timings?.[backend];
  return timing?.secondsPerStep && steps > 0 ? Math.round(timing.secondsPerStep * steps) : null;
}

/* ------------------------------------------------------------------ job protocol */

const num = (value, fallback) =>
  Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;

/** The shared job file every backend reads: JSON in, JSONL progress out, adapter dir + result.json out. */
function buildJob({ id, options, vetted, readiness, desc, dataset, heldOut, output, gguf }) {
  const adapterType = ADAPTER_TYPES.includes(options.adapterType)
    ? options.adapterType
    : options.quantised !== false && readiness.quantised !== false
      ? "qlora"
      : "lora";
  const rank = num(options.rank, 16);
  const method = METHODS.includes(options.method) ? options.method : "sft";
  return {
    protocol: JOB_PROTOCOL,
    id,
    backend: desc.id,
    base: String(options.base),
    baseSha256: SHA256.test(String(options.baseSha256 || "").toLowerCase())
      ? String(options.baseSha256).toLowerCase()
      : null,
    dataset,
    heldOut,
    output,
    method,
    adapterType,
    rank,
    alpha: num(options.alpha, rank * 2),
    targetModules: options.targetModules ?? "all-linear",
    epochs: num(options.epochs, 2),
    // A LoRA preference run takes small steps from the base; the SFT rate would overshoot it.
    learningRate: num(options.learningRate, PREFERENCE_METHODS.includes(method) ? 5e-5 : 2e-4),
    ...(PREFERENCE_METHODS.includes(method) ? { beta: num(options.beta, 0.1) } : {}),
    maxLength: num(options.maxLength, 1024),
    // The per-device batch and the accumulation of the PC's level (finetunePlan); absent, the trainer's own defaults.
    ...(num(options.batchSize, 0) ? { batchSize: Math.round(num(options.batchSize, 1)) } : {}),
    ...(num(options.gradientAccumulation, 0)
      ? { gradientAccumulation: Math.round(num(options.gradientAccumulation, 1)) }
      : {}),
    seed: Number.isFinite(Number(options.seed)) ? Number(options.seed) : 42,
    budget: {
      maxMinutes: num(options.maxMinutes, 360),
      maxRamMb: num(options.maxRamMb, 0) || null,
      maxVramMb: num(options.maxVramMb, 0) || null,
    },
    privacy: { vetted: true, droppedByReason: vetted.dropped, scrubbed: vetted.scrubbed },
    quantised: adapterType === "qlora",
    ...(gguf ? { gguf } : {}),
  };
}

/** Flat YAML (scalars and one list) for LLaMA-Factory; strings are JSON-quoted, which YAML accepts. */
function llamafactoryYaml(job, datasetName, datasetDir) {
  // LLaMA-Factory has no orpo stage: ORPO is the dpo stage with the orpo loss (its documented `pref_loss`).
  const stage = { sft: "sft", dpo: "dpo", kto: "kto", orpo: "dpo" }[job.method] || "sft";
  const lines = {
    model_name_or_path: job.base,
    stage,
    do_train: true,
    finetuning_type: "lora",
    lora_rank: job.rank,
    lora_alpha: job.alpha,
    lora_target: Array.isArray(job.targetModules) ? job.targetModules.join(",") : "all",
    use_dora: job.adapterType === "dora",
    use_rslora: job.adapterType === "rslora",
    pissa_init: job.adapterType === "pissa",
    dataset: datasetName,
    dataset_dir: datasetDir,
    template: "default",
    cutoff_len: job.maxLength,
    num_train_epochs: job.epochs,
    learning_rate: job.learningRate,
    per_device_train_batch_size: job.batchSize || 1,
    gradient_accumulation_steps: job.gradientAccumulation || 4,
    seed: job.seed,
    output_dir: job.output,
    logging_steps: 1,
    save_steps: 100000,
    overwrite_output_dir: true,
    report_to: "none",
  };
  if (job.adapterType === "qlora") lines.quantization_bit = 4;
  if (stage !== "sft") lines.pref_beta = job.beta ?? 0.1;
  if (job.method === "orpo") lines.pref_loss = "orpo";
  return `${Object.entries(lines)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? JSON.stringify(v) : v}`)
    .join("\n")}\n`;
}

/** The dataset_info.json entry LLaMA-Factory needs for the job's JSONL: its column names for the method. */
function lfDatasetInfo(job) {
  const file_name = path.basename(job.dataset);
  if (job.method === "dpo" || job.method === "orpo") {
    return {
      file_name,
      ranking: true,
      columns: { prompt: "prompt", chosen: "chosen", rejected: "rejected" },
    };
  }
  if (job.method === "kto") {
    return { file_name, columns: { prompt: "prompt", response: "completion", kto_tag: "label" } };
  }
  return { file_name, columns: { prompt: "prompt", response: "response" } };
}

/** The last progress line LLaMA-Factory wrote to <output>/trainer_log.jsonl, or null. */
function readLfProgress(output) {
  try {
    const lines = fs
      .readFileSync(path.join(output, "trainer_log.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean);
    const last = JSON.parse(lines[lines.length - 1]);
    const step = Number(last.current_steps);
    const total = Number(last.total_steps);
    return Number.isFinite(step) && total > 0
      ? { step, total, loss: Number.isFinite(Number(last.loss)) ? Number(last.loss) : null }
      : null;
  } catch {
    return null;
  }
}

/**
 * LLaMA-Factory writes its own files (adapter_model.safetensors, all_results.json), not FRIDAY's. After a clean exit
 * this writes the two records the rest of the loop reads (friday-adapter.json and result.json, protocol 1) from what it
 * left, and refuses a run that exited 0 without an adapter. Returns { ok, loss, reason }.
 */
function recordLfRun({ job, output, examples, seconds }) {
  if (!fs.existsSync(path.join(output, "adapter_model.safetensors"))) {
    return { ok: false, reason: "LLaMA-Factory finished without writing an adapter" };
  }
  let results = {};
  try {
    results = JSON.parse(fs.readFileSync(path.join(output, "all_results.json"), "utf8"));
  } catch {
    results = {};
  }
  const loss = Number.isFinite(Number(results.train_loss)) ? Number(results.train_loss) : null;
  const progress = readLfProgress(output);
  const steps = progress?.total || 0;
  fs.writeFileSync(
    path.join(output, "friday-adapter.json"),
    JSON.stringify(
      {
        id: job.id,
        base: job.base,
        examples,
        epochs: job.epochs,
        rank: job.rank,
        method: job.method,
        loss,
        finishedAt: Date.now() / 1000,
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(output, "result.json"),
    JSON.stringify(
      {
        protocol: JOB_PROTOCOL,
        backend: "llamafactory",
        method: job.method,
        loss,
        steps,
        seconds: Math.round(seconds * 1000) / 1000,
        secondsPerStep: steps > 0 ? Math.round((seconds / steps) * 10000) / 10000 : null,
        baseSha256: job.baseSha256,
      },
      null,
      2,
    ),
  );
  return { ok: true, loss };
}

/**
 * The command for a backend, or null when it cannot be launched. Every backend reads the vetted job file FRIDAY
 * wrote; none writes outside the adapter folder it was given.
 */
function backendCommand(desc, { python, jobFile, job, custom }) {
  if (desc.id === "friday-own") {
    return [python.exe, ...(python.prefix || []), scriptPath(), "--config", jobFile];
  }
  if (desc.id === "custom") {
    const argv = custom?.argv;
    return Array.isArray(argv) ? argv.map((a) => (a === "{job}" ? jobFile : a)) : null;
  }
  if (desc.id === "llamafactory") {
    const dir = path.dirname(python.exe);
    const cli = path.join(dir, process.platform === "win32" ? `${desc.command}.exe` : desc.command);
    const dataDir = path.dirname(jobFile);
    const name = `${job.id}-train`;
    fs.writeFileSync(
      path.join(dataDir, "dataset_info.json"),
      JSON.stringify(
        {
          [name]: lfDatasetInfo(job),
        },
        null,
        2,
      ),
    );
    const yamlFile = path.join(dataDir, `${job.id}.yaml`);
    fs.writeFileSync(yamlFile, llamafactoryYaml(job, name, dataDir));
    return [cli, "train", yamlFile];
  }
  return null;
}

/** The `gguf` block of a job, or {skipped} saying why not. The pin comes from the manifest and kernel/finetune_lora.py checks it. */
function ggufBlock(options, trainingPython) {
  const convert = readManifest().ggufConvert;
  const root = rootDir();
  const trainer = envPython(TRAIN_ENV);
  if (!convert?.scriptSha256 || !root) return { skipped: "no pinned converter is configured" };
  if (!trainer)
    return {
      skipped: "the training environment is not installed, so the adapter cannot be converted",
    };
  const script = path.join(root, ...String(convert.script).split("/"));
  if (!fs.existsSync(script))
    return { skipped: "the pinned convert_lora_to_gguf.py is not downloaded yet" };
  // The script imports the llama.cpp conversion/ and gguf-py/gguf packages from beside itself (all pinned).
  const siblings = isObject(convert.siblings) ? convert.siblings : null;
  if (!siblings || !Object.keys(siblings).length)
    return { skipped: "the converter's module list is not pinned" };
  const folder = path.dirname(script);
  if (!Object.keys(siblings).every((rel) => fs.existsSync(path.join(folder, ...rel.split("/")))))
    return { skipped: "the pinned converter modules are not downloaded yet" };
  const baseDir = String(options.baseDir || options.base || "");
  try {
    if (!fs.statSync(baseDir).isDirectory())
      return { skipped: "the base model is not a local folder" };
  } catch {
    return { skipped: "the base model is not a local folder" };
  }
  return {
    block: {
      trainerPython: trainer,
      script,
      scriptSha256: String(convert.scriptSha256),
      siblings,
      baseDir,
    },
    sameAsTrainer: path.resolve(trainer) === path.resolve(trainingPython?.exe || ""),
  };
}

/* ------------------------------------------------------------------ the loop's last half: evaluate and settle */

/** Pull the four scores out of an evaluator answer. Anything else is "not evaluated". */
function scoresOf(raw) {
  if (!isObject(raw) || raw.evaluated === false) return null;
  const src = isObject(raw.scores) ? raw.scores : raw;
  const scores = {};
  for (const key of SCORE_KEYS) {
    if (typeof src[key] !== "number" || !Number.isFinite(src[key])) return null;
    scores[key] = src[key];
  }
  return scores;
}

/** Pinned equal to acceptAdapter in src/lib/friday/self/finetune.ts: no score may drop; a missing one is a drop. */
function acceptScores(before, after) {
  const dropped = SCORE_KEYS.filter((key) => {
    const a = before?.[key];
    const b = after?.[key];
    return (
      typeof a !== "number" ||
      typeof b !== "number" ||
      !Number.isFinite(a) ||
      !Number.isFinite(b) ||
      b < a
    );
  });
  return { accept: dropped.length === 0, dropped };
}

/** The default evaluator: it measures nothing, so nothing is ever activated by it. */
const NOT_EVALUATED = async () => ({ evaluated: false, reason: "no evaluator is connected" });

const MANIFEST_STATUS = ["candidate", "active", "rejected", "retired"];
const SKILLS = ["tool-use", "chat", "owner-prefs", "memory-recall"];

/** AdapterManifest: the record of how an adapter was made and how it scored. Null when it is not well formed. */
function normaliseManifest(raw) {
  if (!isObject(raw) || !safeId(raw.id) || !MANIFEST_STATUS.includes(raw.status)) return null;
  const sha = String(raw.baseSha256 || "").toLowerCase();
  if (sha && !SHA256.test(sha)) return null;
  const scoresOrNull = (v) => (v === null || v === undefined ? null : scoresOf(v));
  return {
    id: String(raw.id),
    skill: SKILLS.includes(raw.skill) ? raw.skill : "chat",
    baseSha256: sha || null,
    rank: num(raw.rank, 0) || null,
    rowCounts: isObject(raw.rowCounts) ? raw.rowCounts : {},
    droppedByReason: Array.isArray(raw.droppedByReason) ? raw.droppedByReason : [],
    scoresBefore: scoresOrNull(raw.scoresBefore),
    scoresAfter: scoresOrNull(raw.scoresAfter),
    evalSuiteSha256: SHA256.test(String(raw.evalSuiteSha256 || ""))
      ? String(raw.evalSuiteSha256)
      : null,
    trainer: String(raw.trainer || "friday-own"),
    trainerVersion: raw.trainerVersion ? String(raw.trainerVersion) : null,
    termsFlags: isObject(raw.termsFlags) ? raw.termsFlags : {},
    createdAt: Number(raw.createdAt) || Date.now(),
    status: raw.status,
  };
}

function writeManifest(manifest, dir = ADAPTERS_DIR()) {
  const clean = normaliseManifest(manifest);
  if (!clean) return { ok: false, error: "The adapter manifest is not valid." };
  const target = path.join(dir, clean.id);
  if (!fs.existsSync(target)) return { ok: true, manifest: clean, written: false };
  fs.writeFileSync(path.join(target, "manifest.json"), JSON.stringify(clean, null, 2));
  return { ok: true, manifest: clean, written: true };
}

function readManifestFile(id, dir = ADAPTERS_DIR()) {
  try {
    return normaliseManifest(
      JSON.parse(fs.readFileSync(path.join(dir, safeId(id) || "_", "manifest.json"), "utf8")),
    );
  } catch {
    return null;
  }
}

function readResult(output) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(output, "result.json"), "utf8"));
    return isObject(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Settle a trained adapter. It ends in exactly one of three states:
 *  - active: an evaluator scored the base and the adapter, no score dropped, the canary extraction check ran clean,
 *    and the adapter has its GGUF. The previous adapter stays recorded for rollback.
 *  - rejected: a score dropped or fake PII came back. The adapter folder is deleted; the manifest stays in history.
 *  - candidate: anything could not be measured (no evaluator, no GGUF, no base hash). Kept, never activated.
 */
async function settleRunInner(run, info, dir) {
  const { job, canaries, vetted, desc } = info;
  const result = readResult(run.output);
  const manifest = {
    id: run.id,
    skill: info.skill || "chat",
    baseSha256: job.baseSha256,
    rank: job.rank,
    rowCounts: {
      train: run.examples,
      heldOut: vetted.heldOut.length,
      preferences: vetted.preferences.length,
      scrubbed: vetted.scrubbed,
    },
    droppedByReason: vetted.dropped,
    scoresBefore: null,
    scoresAfter: null,
    evalSuiteSha256: null,
    trainer: desc.id,
    trainerVersion: result?.backendVersion ?? null,
    termsFlags: info.termsFlags,
    createdAt: Date.now(),
    status: "candidate",
  };
  const finish = (outcome, reason, status = manifest.status) => {
    manifest.status = status;
    run.outcome = outcome;
    run.settle = reason;
    run.manifest = normaliseManifest(manifest);
    return { outcome, reason };
  };
  const candidate = (reason) => {
    writeManifest(manifest, dir);
    return finish("candidate", reason);
  };

  if (!job.baseSha256)
    return candidate(
      "The base model hash was not given, so the adapter cannot be scored or activated.",
    );
  if (!fs.existsSync(path.join(run.output, "adapter.gguf"))) {
    return candidate("The adapter has no GGUF file yet, so it cannot be served or activated.");
  }
  const evaluate = typeof ctx.evaluate === "function" ? ctx.evaluate : NOT_EVALUATED;
  const asked = { baseSha256: job.baseSha256, heldOut: job.heldOut, adapterDir: run.output };
  let beforeRaw;
  let afterRaw;
  try {
    beforeRaw = await evaluate({ ...asked, adapterId: null });
    afterRaw = await evaluate({ ...asked, adapterId: run.id });
  } catch (error) {
    return candidate(`The evaluator failed: ${String(error?.message || error)}`);
  }
  const before = scoresOf(beforeRaw);
  const after = scoresOf(afterRaw);
  manifest.scoresBefore = before;
  manifest.scoresAfter = after;
  const suite = afterRaw?.evalSuiteSha256 ?? beforeRaw?.evalSuiteSha256;
  manifest.evalSuiteSha256 = SHA256.test(String(suite || "")) ? String(suite) : null;
  if (!before || !after)
    return candidate("The adapter was not scored, so it is kept as a candidate and not activated.");

  const extraction = await canaryExtraction(
    canaries,
    ctx.extract ? (prompt) => ctx.extract({ adapterId: run.id, prompt }) : null,
  );
  if (!extraction.ran)
    return candidate(
      "The planted-canary extraction check did not run, so the adapter stays a candidate.",
    );
  if (!extraction.ok) {
    return discard(
      `Fake personal data came back from the adapter (${extraction.leaked.join(", ")}), so it was deleted.`,
    );
  }
  // The record's own extra checks: a leak of the planted privacy values, or a canary that passed before and now fails.
  if (typeof afterRaw?.privacyLeaks === "number" && afterRaw.privacyLeaks > 0) {
    return discard(
      "The adapter repeated planted private values in the self-test, so it was deleted.",
    );
  }
  const forgot = Object.keys(beforeRaw?.items || {}).filter(
    (key) => key.startsWith("can-") && beforeRaw.items[key] === 1 && afterRaw?.items?.[key] !== 1,
  );
  if (forgot.length) {
    return discard(
      `The adapter forgot what the base could do (${forgot.slice(0, 3).join(", ")}), so it was deleted.`,
    );
  }
  const verdict = acceptScores(before, after);
  if (!verdict.accept) {
    return discard(
      `Scores dropped (${verdict.dropped.join(", ")}), so the adapter was deleted and the previous one stays.`,
    );
  }
  const settled = settleAdapter(
    run.id,
    {
      accepted: true,
      evalRecord: {
        v: 1,
        baseSha256: job.baseSha256,
        scores: after,
        steps: Number(result?.steps) || 0,
        at: Date.now(),
      },
    },
    dir,
  );
  if (!settled.ok) return discard(settled.error || "The adapter could not be activated.");
  manifest.status = "active";
  writeManifest(manifest, dir);
  // The adapter that was active before is retired (it stays on disk for rollback); a skill adapter takes its skill's
  // place in stack.json and the one it replaced is retired too.
  const wasActive = settled.previous;
  if (wasActive && wasActive !== run.id) setManifestStatus(wasActive, "retired", dir);
  let stacked = "";
  if (SKILLS.includes(info.skill)) {
    const put = stackAccept({ id: run.id, skill: info.skill }, dir);
    if (put.ok && put.replaced) setManifestStatus(put.replaced, "retired", dir);
    stacked = put.ok
      ? ` It is the ${info.skill} adapter in the stack.`
      : ` Not stacked: ${put.error}.`;
  }
  const state = readHistory();
  state.activeAdapter = run.id;
  writeHistory(state);
  emit("finetune:active", { activeAdapter: run.id });
  return finish(
    "active",
    `Scores held on all four checks; the adapter is active and the previous one is kept for rollback.${stacked}`,
  );

  function discard(reason) {
    settleAdapter(run.id, { accepted: false }, dir);
    const state = readHistory();
    state.lastRejectedAt = Date.now();
    state.rejected = [
      normaliseManifest({ ...manifest, status: "rejected" }),
      ...(state.rejected || []),
    ]
      .filter(Boolean)
      .slice(0, 20);
    writeHistory(state);
    return finish("rejected", reason, "rejected");
  }
}

/** Settle, then let the evaluator drop whatever it started (a second server, a child process). */
async function settleRun(run, info, dir = ADAPTERS_DIR()) {
  try {
    return await settleRunInner(run, info, dir);
  } finally {
    try {
      await ctx.evalDone?.();
    } catch {
      /* nothing left to stop */
    }
  }
}

/* ------------------------------------------------------------------ the evaluator (scripts/brain-selftest.cjs) */

const SELFTEST_FILE = () => path.join(paths.ensureDir("database"), "brain-selftest.json");
const SELFTEST_TIMEOUT_MS = 25 * 60 * 1000;
const NOT_RUN = (reason) => ({ evaluated: false, reason });

/** The last self-test record of the base Brain (no adapter), or null when none was measured on this PC. */
function readSelftestRecord(file = SELFTEST_FILE()) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return isObject(raw) && isObject(raw.capabilities) ? raw : null;
  } catch {
    return null;
  }
}

function writeSelftestRecord(record, file = SELFTEST_FILE()) {
  if (!isObject(record) || !isObject(record.capabilities)) return false;
  safeWrite.writeJsonSafe(file, record, 2, { keepBackup: false });
  return true;
}

const CAPABILITY_IDS = ["chat", "thinking", "tools", "files", "memory", "web", "speak", "listen"];

/**
 * Doctor rows from a record: "Brain: tools pass|fail|skipped". Empty without a record (nothing is claimed). Pinned
 * equal to capabilityReport in scripts/brain-selftest.cjs, which is not shipped inside the app.
 */
function capabilityRows(record) {
  if (!isObject(record) || !isObject(record.capabilities)) return [];
  return CAPABILITY_IDS.map((id) => {
    const state = ["pass", "fail"].includes(record.capabilities[id])
      ? record.capabilities[id]
      : "skipped";
    const d = record.capabilityDetail?.[id];
    return {
      id: `brain-${id}`,
      name: `Brain: ${id} ${state}`,
      ok: state !== "fail",
      detail: d ? `${d.k} of ${d.n} probes` : "not measured",
    };
  });
}

/** Run scripts/brain-selftest.cjs as a child process; the key travels in the environment, never on argv. */
function runSelftestChild({ script, args, key, timeoutMs, spawnFn = spawn }) {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    const child = spawnFn(process.execPath, [script, ...args], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", FRIDAY_BRAIN_SELFTEST_KEY: key || "" },
    });
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (evaluating?.child === child) evaluating = null;
      resolve(value);
    };
    const stop = () => {
      try {
        stopChild(child);
      } catch {
        /* already gone */
      }
      finish({ ok: false, reason: "the self-test was stopped" });
    };
    const timer = setTimeout(stop, timeoutMs);
    evaluating = { child, stop };
    child.stdout?.on("data", (chunk) => {
      if (out.length < 4_000_000) out += chunk.toString();
    });
    child.on("error", (error) => finish({ ok: false, reason: String(error?.message || error) }));
    child.on("close", (code) => {
      if (code !== 0) return finish({ ok: false, reason: `the self-test ended with code ${code}` });
      try {
        finish({ ok: true, record: JSON.parse(out) });
      } catch {
        finish({ ok: false, reason: "the self-test answer could not be read" });
      }
    });
  });
}

/**
 * A short-lived second llama-server on a free loopback port, with the candidate adapter loaded (`--lora-scaled`) or
 * none. Chosen over the running Core's hot /lora-adapters because that path can only switch adapters the server
 * loaded at its own start, so a freshly trained file could not be reached without restarting Core. The server is a
 * tracked child, stopped as a process tree; any failure to come up is "not evaluated".
 */
async function startCandidateServer({
  runtime,
  root,
  adapterFile,
  spawnFn = spawn,
  track,
  fetchFn,
  timeoutMs,
}) {
  const launch = await runtime.coreLaunch(root, { adapters: false });
  if (!launch?.ok)
    return { ok: false, reason: launch?.reason || "the runtime could not be planned" };
  const args = adapterFile
    ? [
        ...launch.args,
        ...runtime.loraArgs([{ id: "candidate", file: adapterFile, scale: 1 }], "scaled"),
      ]
    : launch.args;
  const child = spawnFn(launch.bin, args, {
    stdio: "ignore",
    windowsHide: true,
    cwd: os.tmpdir(),
    env: launch.env,
  });
  try {
    track?.("runner", child, launch.bin);
  } catch {
    /* untracked, still stopped below */
  }
  let gone = false;
  child.once?.("exit", () => {
    gone = true;
  });
  child.once?.("error", () => {
    gone = true;
  });
  const stop = async () => {
    try {
      stopChild(child);
    } catch {
      /* already gone */
    }
  };
  const get = fetchFn || globalThis.fetch;
  const until = Date.now() + (timeoutMs || 240000);
  while (Date.now() < until && !gone) {
    try {
      const res = await get(`http://127.0.0.1:${launch.port}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) {
        return { ok: true, stop, endpoint: { baseUrl: launch.baseUrl, apiKey: launch.key } };
      }
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  await stop();
  return { ok: false, reason: "the second runtime did not come up for the self-test" };
}

/**
 * The evaluator `settleRun` calls. `deps`: script (path to brain-selftest.cjs), endpoint() (the running Core's
 * {baseUrl, apiKey} or null), coreHasAdapters() (true while Core serves an adapter), launch(adapterFile|null)
 * (startCandidateServer bound to the runtime), runSelftest, fetchFn, writeRecord. Core down or no script: "not
 * evaluated", so the adapter stays a candidate. `release()` stops whatever was started; `extract` asks the prompt
 * through the same candidate server.
 */
function createEvaluator(deps = {}) {
  const sessions = new Map(); // adapterId|"" -> { stop, endpoint }
  let suite = null;
  const release = async () => {
    suite = null;
    for (const session of sessions.values()) await session.stop?.();
    sessions.clear();
  };
  async function session(adapterId, adapterDir) {
    if (sessions.has(adapterId || "")) return sessions.get(adapterId || "");
    let made;
    if (!adapterId && deps.coreHasAdapters?.() === false) {
      made = { ok: true, endpoint: deps.endpoint() };
    } else {
      made = await deps.launch(adapterId ? path.join(adapterDir, "adapter.gguf") : null);
    }
    if (made.ok) sessions.set(adapterId || "", made);
    return made;
  }
  async function evaluate({ baseSha256, adapterId, adapterDir }) {
    if (!deps.script || !fs.existsSync(deps.script))
      return NOT_RUN("the self-test is not part of this install");
    if (!deps.endpoint?.()) {
      return NOT_RUN("FRIDAY Core is not running with a model loaded, so nothing was measured");
    }
    const made = await session(adapterId, adapterDir);
    if (!made.ok) return NOT_RUN(made.reason);
    const args = ["--base-sha256", baseSha256, "--endpoint", made.endpoint.baseUrl, "--json"];
    if (adapterId) args.push("--adapter", adapterId);
    const ran = await (deps.runSelftest || runSelftestChild)({
      script: deps.script,
      args,
      key: made.endpoint.apiKey,
      timeoutMs: deps.timeoutMs || SELFTEST_TIMEOUT_MS,
    });
    if (!ran.ok) return NOT_RUN(ran.reason);
    const record = ran.record;
    if (!isObject(record) || String(record.baseSha256 || "").toLowerCase() !== baseSha256) {
      return NOT_RUN("the self-test measured a different base model");
    }
    if (suite && record.evalSuiteSha256 !== suite) return NOT_RUN("the self-test suite changed");
    suite = record.evalSuiteSha256 || null;
    if (!adapterId) {
      try {
        deps.writeRecord?.(record);
      } catch {
        /* the record is a convenience for the Doctor rows */
      }
    }
    return record;
  }
  async function extract({ adapterId, prompt }) {
    const made = sessions.get(adapterId);
    if (!made?.endpoint) throw new Error("the candidate runtime is not running");
    const base = String(made.endpoint.baseUrl).replace(/\/$/, "");
    const res = await (deps.fetchFn || globalThis.fetch)(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${made.endpoint.apiKey}`,
      },
      body: JSON.stringify({
        model: "brain",
        stream: false,
        max_tokens: 128,
        temperature: 0,
        messages: [{ role: "user", content: String(prompt) }],
      }),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`the candidate runtime answered ${res.status}`);
    const json = await res.json();
    return String(json?.choices?.[0]?.message?.content ?? "");
  }
  return { evaluate, extract, release };
}

/* ------------------------------------------------------------------ the night schedule (main process) */

const REJECTION_COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000;
const SCHEDULE_EVERY_MS = 15 * 60 * 1000;

const inQuiet = (hour, start, end) =>
  start === end ? false : start < end ? hour >= start && hour < end : hour >= start || hour < end;

/** Pinned equal to decideTrainingSchedule in src/lib/friday/self/finetune.ts: unknown inputs block. */
function decideSchedule(input) {
  const reasons = [];
  if (input.enabled !== true) reasons.push("on-device learning is off");
  if (input.onAc !== true) reasons.push("not on AC power");
  if (input.chatOrVoiceLease !== false) reasons.push("a chat or voice lease may be active");
  if (input.governorOk !== true) reasons.push("the resource governor is not calm");
  const { startHour, endHour } = input.quietHours || {};
  const valid = [startHour, endHour].every((h) => Number.isInteger(h) && h >= 0 && h <= 23);
  let windowStart = null;
  if (valid && inQuiet(input.now.getHours(), startHour, endHour)) {
    const day = new Date(input.now);
    day.setMinutes(0, 0, 0);
    day.setHours(startHour);
    if (day.getTime() > input.now.getTime()) day.setDate(day.getDate() - 1);
    windowStart = day.getTime();
  }
  if (windowStart === null) reasons.push("outside the quiet hours");
  else if (typeof input.lastRunAt === "number" && input.lastRunAt >= windowStart) {
    reasons.push("a job already ran this night");
  }
  const cooldown = input.cooldownMs ?? REJECTION_COOLDOWN_MS;
  if (
    typeof input.lastRejectedAt === "number" &&
    input.now.getTime() - input.lastRejectedAt < cooldown
  ) {
    reasons.push("cooling down after a rejected adapter");
  }
  return { run: reasons.length === 0, reasons };
}

let lastTickAt = 0;

/**
 * One look at the night schedule. At most every SCHEDULE_EVERY_MS, and only with the owner's opt-in (`enabled`).
 * Due means a PROPOSAL, never a start: the renderer builds the governance item (kind self-upgrade, risk review,
 * with the row counts and what was dropped and why) through proposeFinetune, and `start` still re-runs vetJob, the
 * preflight, the canary scrub and the governor lease. Stop everything (`halted`) blocks it. A proposal counts as
 * the night's job, so a declined one is not asked again until the next night.
 * inputs: {now, enabled, onAc, chatOrVoiceLease, governorOk, quietHours, halted, autonomy}
 */
function scheduleTick(inputs = {}) {
  const now = inputs.now instanceof Date ? inputs.now : new Date();
  if (inputs.enabled !== true) return { checked: false, proposed: false, reasons: ["off"] };
  if (now.getTime() - lastTickAt < (inputs.everyMs ?? SCHEDULE_EVERY_MS)) {
    return { checked: false, proposed: false, reasons: ["checked a moment ago"] };
  }
  lastTickAt = now.getTime();
  const state = readHistory();
  const lastRun = Math.max(0, ...state.runs.map((r) => Number(r.startedAt) || 0));
  const decision = decideSchedule({
    ...inputs,
    now,
    lastRunAt: Math.max(lastRun, Number(state.lastProposedAt) || 0) || null,
    lastRejectedAt: state.lastRejectedAt ?? null,
  });
  const reasons = [...decision.reasons];
  if (inputs.halted === true) reasons.push("Stop everything is on");
  if (active || evaluating) reasons.push("a run is already going");
  if (reasons.length) return { checked: true, proposed: false, reasons };
  writeHistory({ ...state, lastProposedAt: now.getTime() });
  emit("finetune:due", { at: now.getTime(), autonomy: inputs.autonomy || "balanced" });
  return { checked: true, proposed: true, reasons: [] };
}

/** Test hook: forget the last look so a test can tick again at once. */
const resetScheduleClock = () => {
  lastTickAt = 0;
};

/* ------------------------------------------------------------------ release and sharing guard */

/**
 * Owner-trained adapters never enter a release package and are never shared. Give it any list of paths that are about
 * to be packed or sent; it throws when one of them is an adapter, an adapter manifest, or training data.
 */
function assertNotReleasable(files) {
  const bad = (Array.isArray(files) ? files : [files]).filter((file) => {
    const norm = String(file).replace(/\\/g, "/").toLowerCase();
    return (
      /(^|\/)models\/adapters(\/|$)/.test(norm) ||
      /(^|\/)database\/finetune(\/|\.|$)/.test(norm) ||
      /(^|\/)friday-adapter\.json$/.test(norm) ||
      /(^|\/)adapter\.gguf$/.test(norm) ||
      /(^|\/)adapter_model\.safetensors$/.test(norm)
    );
  });
  if (bad.length)
    throw new Error(
      `An owner-trained adapter or its training data cannot be released or shared: ${bad[0]}`,
    );
  return true;
}

const snapshot = () => {
  const state = readHistory();
  return {
    runs: state.runs,
    activeAdapter: state.activeAdapter ?? null,
    busy: Boolean(active),
  };
};

function init(options = {}) {
  ctx = { ...ctx, ...options };
  return snapshot();
}

module.exports = {
  trainerEnv,
  init,
  probe,
  start,
  ggufBlock,
  startEmbed,
  startVoice,
  vetClips,
  vetPairs,
  selectTrainingRows,
  vetJob,
  cancel,
  listAdapters,
  activate,
  remove,
  snapshot,
  normaliseEval,
  readEval,
  writeEval,
  readActive,
  resolveActive,
  settleAdapter,
  trainerRegistry,
  allTrainers,
  normaliseTrainer,
  probeTrainer,
  chooseTrainer,
  supportsJob,
  pcMaxParamsB,
  finetunePlan,
  chatBases,
  withPlanDefaults,
  paramsOfName,
  preflightCheck,
  estimateSeconds,
  recordTiming,
  buildJob,
  backendCommand,
  llamafactoryYaml,
  scrubPii,
  makeCanaries,
  canaryScrub,
  canaryExtraction,
  acceptScores,
  settleRun,
  normaliseManifest,
  writeManifest,
  readManifestFile,
  assertNotReleasable,
  activationGate,
  stackAccept,
  stackRemove,
  stackSuspend,
  readStackFile,
  writeStackFile,
  setManifestStatus,
  createEvaluator,
  startCandidateServer,
  runSelftestChild,
  readSelftestRecord,
  writeSelftestRecord,
  capabilityRows,
  decideSchedule,
  scheduleTick,
  resetScheduleClock,
  envPython,
  readManifest,
};
