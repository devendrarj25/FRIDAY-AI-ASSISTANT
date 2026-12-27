/**
 * FRIDAY · install inventory
 *
 * Everything FRIDAY uses is installed in one of a few homes, and the Install
 * Manager decides which one from how the thing is installed, not from a guess:
 *
 *   friday-python-env  pip libraries, in the managed environment <root>/runtime/.venv
 *   friday-runtime     tools FRIDAY unpacked herself, <root>/runtime/<id>
 *   friday-training    the fine-tune kit environments and the pinned converter, <root>/training
 *   friday-models      model files, <root>/models
 *   friday-speech      speech weights, <root>/cache/stt
 *   machine            winget and vendor installers (Git, Docker, CUDA, ...): they
 *                      need Windows' own folders, services and PATH, so they stay
 *                      there and are only recorded here
 *   npm-global         npm -g packages, in the user's npm prefix
 *
 * None of these is <root>/App. The program folder is replaced by every update;
 * everything above is read by FRIDAY from where it is and survives an update,
 * a reinstall and a normal uninstall. "Delete all FRIDAY data" removes the
 * friday-* homes (they live in the root; the whole root when FRIDAY made it) and never touches machine installs.
 *
 * `inventory.json` in the root is the ONE root index of that (schema 2): one row per
 * thing with its home, path, version and whether a newer one exists, rebuilt
 * from the real scan (`tools:detect`) and the real folders: models, speech
 * weights, the llama.cpp engine folders, the training kits, runtime/.venv,
 * FRIDAY Core, the models Ollama holds (read offline from its own store) and
 * the Tesseract language data. Setup's own per-item record
 * (runtime/setup-ledger.json and runtime/install-inventory.json, written by
 * scripts/setup-ledger.cjs) is merged in as `row.setup`: what setup did with
 * the item (verified, failed with its reason, skipped, reboot-required) and
 * whether the path it left is still there unchanged. No third file. It adds
 * no second installer or detector; it only writes down what those found.
 */
const fs = require("node:fs");
const path = require("node:path");
const { diskWorker } = require("./disk-worker.cjs");
const crypto = require("node:crypto");

const FILE = "inventory.json";
/** 2: the whole root (engines, training kits, venv, Ollama store, OCR data) and setup's records merged in. */
const SCHEMA = 2;

const HOMES = {
  "friday-python-env": { inRoot: true, label: "FRIDAY Python environment (runtime/.venv)" },
  "friday-runtime": { inRoot: true, label: "FRIDAY runtime tools (runtime/<tool>)" },
  "friday-training": { inRoot: true, label: "Training kits (training/envs)" },
  "friday-models": { inRoot: true, label: "Models (models)" },
  "friday-speech": { inRoot: true, label: "Speech weights (cache/stt)" },
  machine: { inRoot: false, label: "This PC (Windows folders, PATH, services)" },
  "ollama-store": {
    inRoot: false,
    label: "Ollama's own model store (OLLAMA_MODELS, else the user's .ollama/models)",
  },
  "npm-global": { inRoot: false, label: "npm global packages (the user's npm prefix)" },
  "friday-toolkits": {
    inRoot: false,
    label: "Toolkits of the Tools page (the app's tools/ and added ones)",
  },
};

const inside = (child, parent) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/**
 * Home of an installed or planned tool. `where` is the executable or package path, when known.
 * The route facts come first (pip, npm, a path under runtime); then the home the row declares (`tool.home`:
 * friday-root, machine or npm-global, from the data files or the tool table); only a row that declares nothing is
 * guessed from its manager. A real path outside the FRIDAY folder beats a declared friday-root: the index says
 * where the program really is.
 */
function homeOf(tool, root) {
  if (tool.manager === "pip") return "friday-python-env";
  if (tool.manager === "npm") return "npm-global";
  const underRuntime = Boolean(root && tool.path && inside(tool.path, path.join(root, "runtime")));
  if (underRuntime) return "friday-runtime";
  if (tool.home === "machine") return "machine";
  if (tool.home === "npm-global") return "npm-global";
  if (tool.home === "friday-root") return tool.path ? "machine" : "friday-runtime";
  if (tool.manager === "vendor" && !tool.path) return "friday-runtime";
  return "machine";
}

const newer = (latest, installed) =>
  require("./vendor-sources.cjs").isNewerVersion(latest, installed);

const latestOf = (value) =>
  value && typeof value === "object" ? value.version || value.latest || null : value || null;

function toolRow(tool, root, latest) {
  const home = homeOf(tool, root);
  const seen = latestOf(latest?.[tool.id]);
  const installed = Boolean(tool.installed);
  return {
    id: tool.id,
    category: tool.category || "Tool",
    installed,
    status: tool.status || (installed ? "Ready" : "Missing"),
    version: tool.version || null,
    latest: seen || null,
    updateAvailable: installed && Boolean(seen) && newer(seen, tool.version),
    manager: tool.manager || "vendor",
    home,
    path: tool.path || null,
    removedByDeleteAllData: installed && HOMES[home].inRoot,
    source: "scan",
  };
}

function listDir(dir, exists = fs.existsSync) {
  try {
    if (!exists(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((name) => !name.startsWith(".") && !name.endsWith(".adopting"))
      .sort();
  } catch {
    return [];
  }
}

/**
 * The pin of a model folder by its name (the catalog id), or null when no pin knows it: the pinned ears and helpers
 * (`voice-weights` rows) and the voice weights. Read lazily; never throws.
 */
function defaultFolderPin(name) {
  try {
    const weights = require("./voice-weights.cjs");
    const pins = require("./voice-pins.cjs");
    const row = [...weights.EAR_MODELS, ...weights.EXTRA_MODELS].find(
      (item) => item.catalogId === name,
    );
    if (row) return pins.pinForRepo(row.repo) || null;
    if (name === "supertonic-3") return pins.pinForRepo(weights.TTS_REPO) || null;
    return null;
  } catch {
    return null;
  }
}

/** Leftovers of a download or copy that is still running (or was cut off): the folder is not whole yet. */
const IN_FLIGHT = /\.(part|partial|incomplete|download|tmp|lock|adopting)$/i;
/** Files that make a folder an actual model when no pin knows it. */
const WEIGHT_FILE = /\.(gguf|safetensors|bin|onnx|pt|pth|ckpt|npz|tflite|ggml|model)$/i;

/**
 * What a folder holds, two levels deep at most: `{ weights, inFlight, files }`. A weight is a non-empty file with a model
 * extension; `inFlight` is a download leftover (IN_FLIGHT) or an hf `.incomplete` blob. Never throws.
 */
function folderFacts(dir, depth = 2) {
  const out = { weights: 0, inFlight: 0, files: 0 };
  const walk = (folder, left) => {
    let entries = [];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (left > 0) walk(full, left - 1);
        continue;
      }
      out.files += 1;
      if (IN_FLIGHT.test(entry.name)) {
        out.inFlight += 1;
        continue;
      }
      if (!WEIGHT_FILE.test(entry.name)) continue;
      try {
        if (fs.statSync(full).size > 0) out.weights += 1;
      } catch {
        /* unreadable: not counted */
      }
    }
  };
  walk(dir, depth);
  return out;
}

/**
 * "ready", "incomplete", "downloading" or "unverified" for one model folder. A record of this revision inside the folder
 * (`.friday-pin.json`, left by the verified copy) means ready. A folder a pin knows must hold every pinned file at its
 * size. A folder no pin knows is ready only when it holds model weights; one with a download leftover is downloading;
 * an empty or unreadable one is unverified, never ready. Sizes only, so a scan stays cheap: the hash pass is the model
 * check.
 */
function defaultFolderState(name, dir, folderPin = defaultFolderPin) {
  try {
    const pin = folderPin(name);
    if (!pin?.files) {
      const facts = folderFacts(dir);
      if (facts.inFlight) return "downloading";
      return facts.weights ? "ready" : "unverified";
    }
    const marker = require("./voice-pins.cjs").readMarker(dir);
    if (marker && marker.revision === pin.revision) return "ready";
    for (const [file, row] of Object.entries(pin.files)) {
      if (!sizeOnDisk(path.join(dir, ...file.split("/")), row.bytes)) {
        return folderFacts(dir).inFlight ? "downloading" : "incomplete";
      }
    }
    return "ready";
  } catch {
    return "unverified";
  }
}

/** Row fields for a folder state: only "ready" is installed; "unverified" is neither installed nor missing (null). */
const STATE_ROW = {
  ready: { installed: true, status: "Ready" },
  incomplete: { installed: false, status: "Incomplete" },
  downloading: { installed: false, status: "Downloading" },
  unverified: { installed: null, status: "Unverified" },
};
const stateRow = (state) => STATE_ROW[state] || STATE_ROW.unverified;

/**
 * Folder names under models/ that are part of the layout, not models: the canonical children of `models`
 * (friday-contract FOLDERS and TREES), the capability manifests and the candidate staging folder. Read lazily.
 */
function structuralModelFolders() {
  const names = new Set(["manifests", "candidates", "configs", "voice", "wake"]);
  try {
    const contract = require("./friday-contract.cjs");
    for (const name of contract.FOLDERS?.models?.children || []) names.add(name);
    for (const name of contract.TREES?.models?.segments || []) names.add(name);
  } catch {
    /* the fixed names above still apply */
  }
  return names;
}

/**
 * The FRIDAY name of a folder under the data root, by its place (`models/<name>` or `cache/stt/<size>`), from the
 * registry of electron/voice-weights.cjs. The folder keeps its real name; "" when no FRIDAY model lives there.
 */
function defaultFridayNames() {
  const names = new Map();
  try {
    for (const row of Object.values(require("./voice-weights.cjs").fridayRegistry()))
      if (row.fridayName) names.set(row.dir.join("/"), row.fridayName);
  } catch {
    /* no registry: the rows keep their folder names */
  }
  return names;
}

/** The voice and speech models whose files are whole on disk (voice-weights.voiceModelsOnDisk, the Models page's rule). */
function defaultVoiceOnDisk(root) {
  try {
    return require("./voice-weights.cjs").voiceModelsOnDisk(root, (file) => fs.existsSync(file));
  } catch {
    return [];
  }
}

/** Whether a cache/stt/<name> folder holds a whole faster-whisper set: the pinned size check for a known size. */
function sttReady(root, name, dir) {
  try {
    const weights = require("./voice-weights.cjs");
    const repo = weights.STT_REPOS?.[name];
    const pin = repo ? require("./voice-pins.cjs").pinForRepo(repo) : null;
    const sizeOf = (file) => {
      try {
        return fs.statSync(file).size;
      } catch {
        return -1;
      }
    };
    return weights.weightsReady(dir, (file) => fs.existsSync(file), pin ? { pin, sizeOf } : {});
  } catch {
    return false;
  }
}

const sameDir = (a, b) => foldCase(path.resolve(a)) === foldCase(path.resolve(b));

/**
 * Model and speech folders as they are on disk, each with the truth the voice code uses: a model folder is Ready only
 * when whole (pin, record or real weights), a speech folder only with its whole faster-whisper set; a folder being
 * written is Downloading, an empty or unknown one Unverified. Layout folders (models/local, models/configs, ...) are not
 * models; a voice model inside one (models/voice/supertonic-3) is listed by its own path from voiceModelsOnDisk.
 */
function diskRows(
  root,
  {
    folderState,
    folderPin,
    fridayNames = defaultFridayNames(),
    voiceOnDisk = defaultVoiceOnDisk,
    speechState,
    core,
  } = {},
) {
  if (!root) return [];
  const rows = [];
  const named = (place) => {
    const fridayName = fridayNames.get(place);
    return fridayName ? { fridayName } : {};
  };
  const structural = structuralModelFolders();
  const modelRow = (id, dir, state, extra = {}) => ({
    id,
    category: "Model",
    ...stateRow(state),
    version: null,
    latest: null,
    updateAvailable: false,
    manager: "files",
    home: "friday-models",
    path: dir,
    removedByDeleteAllData: true,
    ...extra,
  });
  for (const name of listDir(path.join(root, "models"))) {
    const dir = path.join(root, "models", name);
    if (!isDir(dir)) continue;
    if (structural.has(name) && typeof folderState !== "function") {
      // A layout folder is listed only when it holds weights itself (a trained wake word in models/wake).
      if (folderFacts(dir, 0).weights)
        rows.push(modelRow(name, dir, "ready", named(`models/${name}`)));
      continue;
    }
    const state =
      typeof folderState === "function"
        ? folderState(name, dir)
        : name === "friday-core"
          ? coreState(root, { core })
          : defaultFolderState(name, dir, folderPin);
    rows.push(modelRow(name, dir, state, named(`models/${name}`)));
  }
  // Voice models that live deeper than models/<name> (models/voice/<id>, a helper file) and are whole.
  let voice = [];
  try {
    voice = typeof voiceOnDisk === "function" ? voiceOnDisk(root) || [] : [];
  } catch {
    voice = [];
  }
  for (const found of voice) {
    if (!found?.path || !found.catalogId) continue;
    if (inside(found.path, path.join(root, "cache", "stt"))) continue;
    if (rows.some((row) => row.path && sameDir(row.path, found.path))) continue;
    if (rows.some((row) => row.id === found.catalogId)) continue;
    rows.push(modelRow(found.catalogId, found.path, "ready", { kind: found.kind || "voice" }));
  }
  for (const name of listDir(path.join(root, "cache", "stt"))) {
    const dir = path.join(root, "cache", "stt", name);
    if (!isDir(dir)) continue;
    let state;
    if (typeof speechState === "function") state = speechState(name, dir);
    else if (sttReady(root, name, dir)) state = "ready";
    else {
      const facts = folderFacts(dir);
      state = facts.inFlight ? "downloading" : facts.files ? "incomplete" : "unverified";
    }
    rows.push({
      id: `stt-${name}`,
      category: "Speech",
      ...stateRow(state),
      version: null,
      latest: null,
      updateAvailable: false,
      manager: "files",
      home: "friday-speech",
      path: dir,
      removedByDeleteAllData: true,
      ...named(`cache/stt/${name}`),
    });
  }
  return rows;
}

function isDir(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ the rest of the root
 * Pure producers, one per kind of thing setup or the app installs into the root (or reads from its own store). Each
 * reads the disk only and never throws.
 */

/** The llama.cpp engine folders (runtime/engines/llama.cpp/<tag>), from llama-runtime: the build in use first. */
function engineRows(root, { runtime } = {}) {
  if (!root) return [];
  try {
    const llama = runtime || require("./llama-runtime.cjs");
    const folders = llama.orderedFolders(llama.engineDir(root));
    if (!folders.length) return [];
    const build = llama.installedBuild(root);
    const active = folders[0];
    const marker = active.marker || {};
    const usable = Boolean(build);
    return [
      {
        id: "llama.cpp",
        category: "Engine",
        installed: usable,
        status: !usable ? "Incomplete" : build.trusted ? "Ready" : "Untrusted",
        version: String(marker.tag || active.name || "") || null,
        latest: null,
        updateAvailable: false,
        manager: "vendor",
        home: "friday-runtime",
        path: build?.server || active.dir,
        removedByDeleteAllData: true,
        engine: {
          backend: build?.backend || (typeof marker.backend === "string" ? marker.backend : null),
          tag: String(marker.tag || active.name || ""),
          trusted: Boolean(build?.trusted),
          folders: folders.map((row) => row.name),
        },
      },
    ];
  } catch {
    return [];
  }
}

const pythonIn = (dir) =>
  process.platform === "win32"
    ? path.join(dir, "Scripts", "python.exe")
    : path.join(dir, "bin", "python");

/** The fine-tune kit environments (<root>/training/envs/<name>, the path setup-training and finetune share). */
function trainingRows(root) {
  if (!root) return [];
  const base = path.join(root, "training", "envs");
  return listDir(base)
    .filter((name) => isDir(path.join(base, name)))
    .map((name) => {
      const dir = path.join(base, name);
      let record = null;
      try {
        record = JSON.parse(fs.readFileSync(path.join(dir, "friday-env.json"), "utf8"));
      } catch {
        record = null;
      }
      const python = fs.existsSync(pythonIn(dir));
      const state =
        python && record ? "ready" : folderFacts(dir).inFlight ? "downloading" : "incomplete";
      return {
        id: `training:${name}`,
        category: "Training kit",
        ...stateRow(state),
        version: record?.python ? String(record.python) : null,
        latest: null,
        updateAvailable: false,
        manager: "pip",
        home: "friday-training",
        path: dir,
        removedByDeleteAllData: true,
      };
    });
}

/** The managed Python environment (runtime/.venv) the kernel and the voice workers run in. */
function venvRows(root) {
  if (!root) return [];
  const dir = path.join(root, "runtime", ".venv");
  if (!isDir(dir)) return [];
  const python = fs.existsSync(pythonIn(dir));
  return [
    {
      id: "python-venv",
      category: "Runtime",
      ...stateRow(python ? "ready" : "incomplete"),
      version: null,
      latest: null,
      updateAvailable: false,
      manager: "pip",
      home: "friday-python-env",
      path: dir,
      removedByDeleteAllData: true,
    },
  ];
}

/** The models Ollama holds, read offline from its own store (local-library), so they count with the daemon stopped. */
function ollamaRows(root, { held, store } = {}) {
  let rows = held;
  let base = store;
  if (rows === undefined) {
    try {
      const library = require("./local-library.cjs");
      base = base || library.ollamaStoreDir(process.env);
      rows = library.ollamaHeldFromManifests(process.env, { store: base });
    } catch {
      rows = null;
    }
  }
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    id: `ollama:${row.name}`,
    category: "Model",
    installed: true,
    status: "Ready",
    version: null,
    latest: null,
    updateAvailable: false,
    manager: "ollama",
    home: "ollama-store",
    path: base || null,
    removedByDeleteAllData: Boolean(root && base && inside(base, root)),
    name: row.name,
    bytes: Number(row.size) || 0,
  }));
}

/** FRIDAY Core (models/friday-core): Ready only when a whole variant is on disk, Incomplete with some of its files. */
function coreState(root, { core } = {}) {
  try {
    const engine = core || require("./friday-core.cjs");
    const manifest = engine.read({});
    let some = false;
    for (const variant of manifest?.variants || []) {
      const plan = engine.planAssets(root, variant.id, {});
      if (!plan.ok || !plan.assets.length) continue;
      const present = plan.assets.filter((asset) => asset.present).length;
      if (present === plan.assets.length) return "ready";
      if (present) some = true;
    }
    return some ? "incomplete" : "unverified";
  } catch {
    return "unverified";
  }
}

/**
 * The Tesseract language data FRIDAY added outside the engine's own folder (the per-user tessdata folder setup falls back
 * to, diagram-ocr.userTessdataDir): one row naming the languages there, so the index knows the Hindi data exists.
 */
function ocrRows(root, { folder } = {}) {
  let dir = folder;
  if (dir === undefined) {
    try {
      dir = require("./diagram-ocr.cjs").userTessdataDir(process.env, process.platform);
    } catch {
      dir = "";
    }
  }
  if (!dir || !isDir(dir)) return [];
  const langs = listDir(dir)
    .filter((name) => name.endsWith(".traineddata"))
    .map((name) => name.slice(0, -".traineddata".length));
  if (!langs.length) return [];
  return [
    {
      id: "ocr:tessdata",
      category: "OCR data",
      installed: true,
      status: "Ready",
      version: null,
      latest: null,
      updateAvailable: false,
      manager: "files",
      home: root && inside(dir, root) ? "friday-runtime" : "machine",
      path: dir,
      removedByDeleteAllData: Boolean(root && inside(dir, root)),
      langs,
    },
  ];
}

/* ------------------------------------------------------------------ setup's own record
 * scripts/setup-ledger.cjs keeps what setup did with each item (runtime/setup-ledger.json) and where it put it
 * (runtime/install-inventory.json), bound to this PC's identity. Read through the same resource path toolchain.cjs uses
 * to write it; a record of another PC is ignored by the ledger itself.
 */
function defaultLedger() {
  try {
    const file = require("./resource-paths.cjs").resolveResourceFile("scripts/setup-ledger.cjs");
    return file ? require(file) : null;
  } catch {
    return null;
  }
}

const LEDGER_NOTE_STATES = new Set(["failed", "skipped", "reboot-required"]);

/**
 * `{ found, stale, records: Map<id, record> }`. A record: `{ id, state, stage, kind, reason, action, newest, version,
 * path, home, status }` where `status` is the ledger's inventoryStatus (ok, changed, missing, wrong-place, unknown).
 */
function setupRecords(root, { ledger } = {}) {
  const out = { found: false, stale: false, records: new Map() };
  if (!root) return out;
  const book = ledger === undefined ? defaultLedger() : ledger;
  if (!book) return out;
  try {
    const items = book.readLedger({ root });
    const places = book.readInventory({ root });
    out.stale = Boolean(items.stale || places.stale);
    const ids = new Set([...Object.keys(items.items || {}), ...Object.keys(places.entries || {})]);
    out.found = ids.size > 0 || out.stale;
    for (const id of ids) {
      const item = items.items?.[id] || {};
      const place = places.entries?.[id] || {};
      out.records.set(id, {
        id,
        state: String(item.state || (place.path ? "installed" : "planned")),
        stage: String(item.stage || ""),
        kind: String(item.kind || place.kind || ""),
        reason: String(item.reason || ""),
        action: String(item.action || ""),
        newest: String(item.newest || ""),
        version: String(item.version || place.version || ""),
        path: String(place.path || ""),
        home: String(place.home || ""),
        status: place.path ? String(book.inventoryStatus(id, { root }) || "unknown") : "unknown",
      });
    }
  } catch {
    /* no readable record: the rows stand on the live scan */
  }
  return out;
}

/**
 * Where setup left one item, when that place is still there unchanged (inventoryStatus "ok") and the record belongs to
 * this PC: the path, else null. The hook a live probe that missed calls before it reports Missing (`tool:<id>`,
 * `engine:llamacpp`, ...), so an item setup put outside PATH is found where it is and never fetched again.
 */
function setupPathFor(root, id, { ledger } = {}) {
  if (!root || !id) return null;
  const setup = setupRecords(root, ledger === undefined ? {} : { ledger });
  if (setup.stale) return null;
  const record = setup.records.get(String(id));
  return record && record.status === "ok" && record.path ? record.path : null;
}

/** The ledger keys that name one row: its own id, `tool:<id>`, `engine:<id>`, `<stage>:<id>` and its FRIDAY name. */
function rowKeys(row) {
  const keys = new Set([row.id]);
  const id = String(row.id || "");
  const low = id.toLowerCase();
  if (row.source === "scan") keys.add(`tool:${id}`);
  if (low === "ollama") keys.add("engine:ollama");
  if (low === "llama.cpp") keys.add("engine:llamacpp");
  if (row.id === "python-venv") keys.add("pip:venv");
  if (id.startsWith("training:")) keys.add(id.slice("training:".length));
  if (id.startsWith("ollama:")) keys.add(id.slice("ollama:".length));
  if (id.startsWith("stt-")) keys.add(id.slice(4));
  if (row.fridayName) keys.add(row.fridayName);
  return keys;
}

const CATEGORY_OF_KIND = {
  tool: "Tool",
  engine: "Engine",
  model: "Model",
  package: "Python package",
  "training-env": "Training kit",
};

/** The id a record answers to after its `<stage>:` prefix (`voice:friday-ear` -> friday-ear). */
const bareId = (id) => {
  const at = id.indexOf(":");
  return at > 0 ? id.slice(at + 1) : id;
};

/** One short note for the Install Manager row: what setup recorded when it did not leave the item ready. */
function setupNote(record) {
  if (!record) return "";
  if (record.state === "failed") return `Setup could not install it: ${record.reason || "failed"}`;
  if (record.state === "reboot-required")
    return `Setup installed it; ${record.reason || "Windows asks for a restart to finish it"}`;
  if (record.state === "skipped")
    return `Setup skipped it: ${record.reason || "not needed on this PC"}`;
  if (record.status === "missing") return "Setup installed it, but its files are gone";
  if (record.status === "wrong-place") return "Setup's copy is not where FRIDAY keeps it";
  return "";
}

/**
 * Attach each setup record to its row (`row.setup`) and add a row for a record no scan or folder lists (pip packages
 * the venv row sums up are folded into it, not listed one by one). A recorded item whose path is still there unchanged
 * and that the live scan did not find reads Ready with `foundBy: "setup"`: setup put it there, so it is not downloaded
 * again. A record of another PC (stale) is not used at all.
 */
function mergeSetup(rows, setup) {
  if (!setup || setup.stale || !setup.records.size) return rows;
  const byKey = new Map();
  for (const row of rows) for (const key of rowKeys(row)) if (!byKey.has(key)) byKey.set(key, row);
  const extra = [];
  for (const record of setup.records.values()) {
    const row = byKey.get(record.id) || byKey.get(bareId(record.id));
    const fields = {
      state: record.state,
      ...(record.stage ? { stage: record.stage } : {}),
      ...(record.reason ? { reason: record.reason } : {}),
      ...(record.action ? { action: record.action } : {}),
      ...(record.newest ? { newest: record.newest } : {}),
      ...(record.version ? { version: record.version } : {}),
      status: record.status,
    };
    const note =
      LEDGER_NOTE_STATES.has(record.state) || ["missing", "wrong-place"].includes(record.status)
        ? setupNote(record)
        : "";
    if (note) fields.note = note;
    if (row) {
      row.setup = fields;
      if (!row.installed && record.status === "ok" && record.path) {
        rememberScan(row);
        row.installed = true;
        row.status = "Ready";
        row.foundBy = "setup";
        if (!row.path) row.path = record.path;
        if (!row.version && record.version) row.version = record.version;
      }
      continue;
    }
    if (record.id.startsWith("pip:")) continue;
    const ok = record.status === "ok" && Boolean(record.path);
    const home = HOMES[record.home] ? record.home : "machine";
    extra.push({
      id: record.id,
      category: CATEGORY_OF_KIND[record.kind] || "Setup item",
      installed: ok ? true : record.state === "skipped" ? null : false,
      status: ok
        ? "Ready"
        : record.state === "skipped"
          ? "Skipped"
          : record.state === "failed"
            ? "Failed"
            : "Missing",
      version: record.version || null,
      latest: record.newest || null,
      updateAvailable: false,
      manager: "setup",
      home,
      path: record.path || null,
      removedByDeleteAllData: ok && HOMES[home].inRoot,
      foundBy: "setup",
      setup: fields,
    });
  }
  return [...rows, ...extra];
}

/**
 * A scan row's own state before the engine folder or setup's record lifted it (`scanState`), so a later index that keeps
 * the last scan's rows starts from what the scan found, not from the last merge: a record that is gone or changed since
 * never leaves a row Ready.
 */
function rememberScan(row) {
  if (row.source !== "scan" || row.scanState) return;
  row.scanState = {
    installed: row.installed,
    status: row.status,
    path: row.path ?? null,
    version: row.version ?? null,
  };
}

/** A kept tool row as the scan wrote it: the merge's fields (setup, engine, foundBy, localSource) are made again. */
function scanOnly(row) {
  const {
    setup: _setup,
    engine: _engine,
    foundBy: _foundBy,
    localSource: _local,
    scanState,
    ...rest
  } = row;
  return scanState ? { ...rest, ...scanState, source: "scan" } : { ...rest, source: "scan" };
}

/** Ready rows only, per home: the counts of the index. */
function totalsOf(items) {
  const byHome = {};
  for (const item of items) {
    if (!item.installed) continue;
    byHome[item.home] = (byHome[item.home] || 0) + 1;
  }
  return {
    items: items.length,
    installed: items.filter((item) => item.installed === true).length,
    missing: items.filter((item) => item.installed === false).length,
    unverified: items.filter((item) => item.installed === null).length,
    updatesAvailable: items.filter((item) => item.updateAvailable).length,
    setupNotes: items.filter((item) => item.setup?.note).length,
    byHome,
  };
}

/* ------------------------------------------------------------------ locally built copies
 * `localSources()` is injected (production: `local-sources.discoverLocalBundles`) and returns
 * `[{ origin, dir, bundle }]`. A model row gets `localSource: { origin, dir }` when a bundle lists that model and its
 * files are on this PC with the listed size. The SHA-256 is held by the copy step and by `adoptByHash`, so a scan
 * stays cheap; `verifyLocal` can be injected to be stricter. A row no bundle holds gets no key at all.
 */
const lastSegment = (dir) =>
  String(dir || "")
    .split("/")
    .filter(Boolean)
    .pop() || "";

function defaultBases(entry) {
  try {
    return require("./local-sources.cjs").baseRootsOf(entry);
  } catch {
    return [entry.dir];
  }
}

function sizeOnDisk(file, bytes) {
  try {
    const info = fs.statSync(file);
    return info.isFile() && info.size === bytes;
  } catch {
    return false;
  }
}

const foldCase = (value) =>
  process.platform === "win32" || process.platform === "darwin" ? value.toLowerCase() : value;

function realKey(dir) {
  try {
    return foldCase(path.resolve(fs.realpathSync.native(dir)));
  } catch {
    return foldCase(path.resolve(dir));
  }
}

/**
 * The folders of one build that hold a model. A base that is the FRIDAY folder itself is left out: a model already
 * inside it is installed, not "found in a local build".
 */
function basesFor(entry, root) {
  const home = root ? realKey(root) : "";
  return defaultBases(entry).filter((base) => !home || realKey(base) !== home);
}

function filesOnDisk(base, model) {
  const files = Array.isArray(model.files) ? model.files : [];
  if (!files.length) return false;
  return files.every((file) =>
    sizeOnDisk(
      path.resolve(base, ...String(model.dir).split("/"), ...String(file.path).split("/")),
      file.bytes,
    ),
  );
}

/**
 * Whether one build holds one model with its files on this PC. Remembered per entry object: the entries come from the
 * 30 s discovery memo in main.cjs, so a new discovery (new objects) is the moment the disk is read again and a polled
 * catalog does no stat per file in between.
 */
const presenceMemo = new WeakMap();

function defaultVerifyLocal(entry, model, root) {
  if (!entry || typeof entry !== "object" || !model || typeof model !== "object") return false;
  let perModel = presenceMemo.get(entry);
  if (!perModel) {
    perModel = new WeakMap();
    presenceMemo.set(entry, perModel);
  }
  let perRoot = perModel.get(model);
  if (!perRoot) {
    perRoot = new Map();
    perModel.set(model, perRoot);
  }
  const rootKey = root || "";
  if (!perRoot.has(rootKey)) {
    perRoot.set(
      rootKey,
      basesFor(entry, root).some((base) => filesOnDisk(base, model)),
    );
  }
  return perRoot.get(rootKey);
}

const buildBundle = require("./build-bundle.cjs");

/** The pin rows of every registered model (`voice-weights.bundlePinRows`), read once. Empty when they cannot be read. */
let configAssets = null;
function configPinOf(model) {
  if (configAssets === null) {
    try {
      configAssets = require("./voice-weights.cjs").bundlePinRows();
    } catch {
      configAssets = [];
    }
  }
  const pin = buildBundle.pinFromAssets(configAssets, model?.fridayId);
  return pin.files.length ? pin : null;
}

/**
 * The one matcher of a model name (`friday-ear`, or `voice:friday-ear` as the catalog writes it) against the local
 * builds. Returns `{ origin, dir }` for the first build that lists that model and has its files here, else null.
 * `root` is the FRIDAY folder (a model already inside it is not a local build); `verify(entry, model)` replaces the
 * default size check and is not remembered. `pinOf(model)` gives the config pin of a bundle model (`{ files }`, or null
 * when none is known, which holds nothing back); by default the pinned files of the registered models
 * (`voice-weights.bundlePinRows`). A pin that the bundle model does not match file for file (`pinWins`) rules the model
 * out before the disk is looked at.
 */
function localSourceFor(id, entries, { root = null, verify = null, pinOf = configPinOf } = {}) {
  const name = String(id)
    .replace(/^voice:/, "")
    .toLowerCase();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const models = Array.isArray(entry?.bundle?.models) ? entry.bundle.models : [];
    for (const model of models) {
      const matches =
        lastSegment(model.dir).toLowerCase() === name ||
        String(model.fridayId || "").toLowerCase() === name;
      if (!matches) continue;
      // The config pin always wins over a bundle: a model that lists other files or hashes than the pin is no source.
      const pin = typeof pinOf === "function" ? pinOf(model) : null;
      if (pin && !buildBundle.pinWins(model, pin)) continue;
      const present = verify ? verify(entry, model) : defaultVerifyLocal(entry, model, root);
      if (present) return { origin: entry.origin, dir: entry.dir };
    }
  }
  return null;
}

function withLocalSources(items, { localSources, verifyLocal, root = null, pinOf }) {
  if (typeof localSources !== "function" && !Array.isArray(localSources)) return items;
  let entries = [];
  try {
    entries = Array.isArray(localSources) ? localSources : localSources() || [];
  } catch {
    entries = [];
  }
  if (!Array.isArray(entries) || !entries.length) return items;
  const verify = typeof verifyLocal === "function" ? verifyLocal : null;
  return items.map((row) => {
    if (row.category !== "Model") return row;
    let found = null;
    try {
      found = localSourceFor(row.id, entries, { root, verify, ...(pinOf ? { pinOf } : {}) });
    } catch {
      found = null;
    }
    return found ? { ...row, localSource: found } : row;
  });
}

/**
 * The inventory object for one scan. Pure: tools come from `tools:detect`, `latest` from `tools:latest`, the folders and
 * stores from the disk, and setup's records from the ledger. Every producer can be injected for a test:
 * `engines`, `training`, `venv`, `ollama` (`{ held, store }`), `ocr` (`{ folder }`), `ledger` (null: none),
 * `voiceOnDisk`, `speechState`, `core`. `keepTools`: tool rows of the last index, used when this scan has none (the
 * index written before the first Install Manager scan keeps what an earlier scan found).
 */
/**
 * One row per toolkit of the Tools page (`kind: "toolkit"`), so the kernel's `friday.inventory` answers "which
 * toolkits are ready" from the same index: installed is the last health check (null when none ran yet), and the label
 * counts its actions and how many are on. `toolkits` is `[{id, name, category, actions: [{enabled}], healthy}]` with
 * `health` `{[id]: {ok}}`, both optional.
 */
function toolkitRows(toolkits, health) {
  const list = Array.isArray(toolkits) ? toolkits : [];
  const map = health && typeof health === "object" ? health : {};
  return list
    .filter((item) => item && typeof item.id === "string" && item.id)
    .map((item) => {
      const actions = Array.isArray(item.actions) ? item.actions : [];
      const on = actions.filter((action) => action && action.enabled).length;
      const checked = map[item.id];
      const installed =
        checked && typeof checked.ok === "boolean"
          ? checked.ok
          : item.healthy === false
            ? false
            : null;
      const missing = Array.isArray(checked?.missing)
        ? checked.missing.map((row) => String(row?.name || row?.bin || "")).filter(Boolean)
        : [];
      return {
        id: item.id,
        name: String(item.name || item.id),
        kind: "toolkit",
        category: String(item.category || ""),
        home: "friday-toolkits",
        installed,
        status: installed === true ? "ready" : installed === false ? "needs setup" : "not checked",
        label: `${actions.length} actions, ${on} on${missing.length ? `; needs ${missing.slice(0, 3).join(", ")}` : ""}`,
        manager: "tools",
      };
    });
}

function buildInventory(
  root,
  {
    tools = [],
    latest = null,
    version = "0.0.0",
    at = null,
    localSources,
    verifyLocal,
    pinOf,
    folderState,
    folderPin,
    voiceOnDisk,
    speechState,
    core,
    runtime,
    ollama,
    ocr,
    ledger,
    keepTools = [],
    toolkits = null,
    toolkitHealth = null,
  } = {},
) {
  const scanned = tools.filter((tool) => !tool.aliasOf).map((tool) => toolRow(tool, root, latest));
  const toolRows = scanned.length
    ? scanned
    : (Array.isArray(keepTools) ? keepTools : []).map(scanOnly);
  const rows = [
    ...toolRows,
    ...diskRows(root, {
      folderState,
      folderPin,
      ...(voiceOnDisk ? { voiceOnDisk } : {}),
      speechState,
      core,
    }),
  ];
  // The llama.cpp engine folder enriches the scan's llama.cpp row; it is its own row only when the scan has none.
  for (const engine of engineRows(root, { runtime })) {
    const same = rows.find((row) => row.id.toLowerCase() === engine.id.toLowerCase());
    if (same) {
      same.engine = engine.engine;
      if (!same.installed && engine.installed) {
        rememberScan(same);
        same.installed = true;
        same.status = engine.status;
        same.path = same.path || engine.path;
        same.version = same.version || engine.version;
        same.foundBy = "engine-folder";
      }
    } else rows.push(engine);
  }
  rows.push(
    ...trainingRows(root),
    ...venvRows(root),
    ...ollamaRows(root, ollama || {}),
    ...ocrRows(root, ocr || {}),
    ...toolkitRows(
      typeof toolkits === "function" ? safeCall(toolkits) : toolkits,
      typeof toolkitHealth === "function" ? safeCall(toolkitHealth) : toolkitHealth,
    ),
  );
  const setup = setupRecords(root, ledger === undefined ? {} : { ledger });
  const items = withLocalSources(mergeSetup(rows, setup), {
    localSources,
    verifyLocal,
    root,
    pinOf,
  });
  return {
    schemaVersion: SCHEMA,
    root,
    version: String(version),
    scannedAt: at ? new Date(at).toISOString() : null,
    homes: Object.fromEntries(
      Object.entries(HOMES).map(([key, row]) => [key, { label: row.label, inRoot: row.inRoot }]),
    ),
    setup: { found: setup.found, stale: setup.stale, records: setup.records.size },
    totals: totalsOf(items),
    items,
  };
}

/** A provider's answer, or null when it throws (an index is still written). */
function safeCall(fn) {
  try {
    return fn();
  } catch {
    return null;
  }
}

const stable = (inventory) => JSON.stringify({ ...inventory, scannedAt: null });

/**
 * Write <root>/inventory.json, only when the content changed. Never throws. The post-update model check
 * (`modelCheck`) lives in the same file: a rewrite from a new scan keeps the last record. A scan with no tools (the
 * index written before Install Manager ever scanned) keeps the tool rows of the last index written for this root.
 */
function writeInventory(root, scan, options = {}) {
  if (!root || !scan) return { written: false };
  try {
    const file = path.join(root, FILE);
    let previous = null;
    try {
      previous = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      /* first write */
    }
    const ours = previous && sameRoot(previous.root, root) ? previous : null;
    const inventory = buildInventory(root, {
      ...options,
      tools: scan.tools || [],
      at: scan.at,
      // Tool rows of the last index (schema 1 marked none: its tool rows are the ones not read from folders).
      keepTools: (ours?.items || []).filter(
        (item) =>
          item &&
          (item.source === "scan" || (ours.schemaVersion === 1 && item.manager !== "files")),
      ),
    });
    const kept = options.modelCheck || ours?.modelCheck;
    if (kept) inventory.modelCheck = kept;
    if (previous && stable(previous) === stable(inventory)) return { written: false, inventory };
    return atomicWrite(file, inventory) ? { written: true, inventory } : { written: false };
  } catch {
    return { written: false };
  }
}

const sameRoot = (a, b) =>
  Boolean(a && b) && foldCase(path.resolve(a)) === foldCase(path.resolve(b));

function atomicWrite(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return true;
}

function readInventory(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, FILE), "utf8"));
  } catch {
    return null;
  }
}

/**
 * The index as the app should read it: `{ inventory, fresh, notice }`. An index of an older schema, or one written for
 * another folder (the FRIDAY folder moved, or setup ran from another folder), is rebuilt here from the disk and setup's
 * record of THIS root (and written), so the app never shows another folder's state. `scan` is the last tools:detect scan
 * (or null); `rebuild` reads the disk again even for a current index (the tool rows of the last scan are kept, and the
 * file is rewritten only when something changed); `options` are writeInventory's. Never throws.
 */
function readIndex(root, { scan = null, rebuild = false, ...options } = {}) {
  if (!root) return { inventory: null, fresh: false, notice: "no FRIDAY folder is set" };
  const current = readInventory(root);
  const foreign = current && current.root && !sameRoot(current.root, root);
  const usable = current && current.schemaVersion === SCHEMA && !foreign;
  if (usable && !scan && !rebuild) return { inventory: current, fresh: false, notice: "" };
  const result = writeInventory(root, scan || { tools: [], at: Date.now() }, options);
  const inventory = result.inventory || (usable ? current : null);
  const notice = foreign
    ? "the last index was written for another folder; this folder was indexed again"
    : inventory && !inventory.setup?.found
      ? "setup has not recorded anything in this FRIDAY folder"
      : "";
  return { inventory, fresh: Boolean(result.inventory), notice };
}

/** What a worker can be handed: the providers are asked here, and a toolkit keeps what its row shows. */
function plainOptions({ localSources, toolkits, toolkitHealth, ...options }) {
  const value = (given) => (typeof given === "function" ? safeCall(given) : given);
  const listed = value(toolkits);
  return {
    ...options,
    ...(localSources === undefined ? {} : { localSources: value(localSources) || [] }),
    toolkitHealth: value(toolkitHealth) ?? null,
    toolkits: Array.isArray(listed)
      ? listed.map((item) => ({
          id: item?.id,
          name: item?.name,
          category: item?.category,
          healthy: item?.healthy,
          actions: (Array.isArray(item?.actions) ? item.actions : []).map((action) => ({
            enabled: Boolean(action?.enabled),
          })),
        }))
      : null,
  };
}

/**
 * `writeInventory` and `readIndex` for the running app: the same work in a worker thread, one after the other, because it
 * looks at every model, engine and package folder of the root.
 */
function writeInventoryAsync(root, scan, options = {}, { worker = diskWorker } = {}) {
  if (!root || !scan) return Promise.resolve({ written: false });
  const plain = plainOptions(options);
  const rows = { tools: scan.tools || [], at: scan.at };
  return worker.run({ job: "install-index", root, scan: rows, options: plain }, () =>
    writeInventory(root, rows, plain),
  );
}
function readIndexAsync(root, options = {}, { worker = diskWorker } = {}) {
  const plain = plainOptions(options);
  return worker.run({ job: "install-index", root, options: plain }, () => readIndex(root, plain));
}

/**
 * The index with every path made relative to the root (a path outside it is scrubbed by path-scrub), for the renderer,
 * chat and MCP: no absolute path of this PC leaves the main process.
 */
function scrubbedIndex(inventory, root) {
  if (!inventory || typeof inventory !== "object") return null;
  let scrub = (text) => text;
  try {
    scrub = require("./path-scrub.cjs").scrubPaths;
  } catch {
    /* the relative form below still hides the root */
  }
  const rel = (value) => {
    if (!value) return value ?? null;
    const text = String(value);
    if (root && (sameRoot(text, root) || inside(text, root)))
      return path.relative(root, text).split(path.sep).join("/") || ".";
    return scrub(text);
  };
  const clean = (row) => {
    const { scanState: _scanState, ...own } = row;
    const out = { ...own, path: rel(row.path) };
    if (row.setup?.reason) out.setup = { ...row.setup, reason: scrub(row.setup.reason) };
    if (out.setup?.note) out.setup = { ...out.setup, note: scrub(out.setup.note) };
    if (row.localSource) out.localSource = { ...row.localSource, dir: scrub(row.localSource.dir) };
    return out;
  };
  return { ...inventory, root: root ? "<root>" : null, items: (inventory.items || []).map(clean) };
}

/* ------------------------------------------------------------------ the check after an update
 * An update replaces <root>/App only; the downloaded weights live in the root and are not touched. This check reads
 * them once per app version and reports a file that no longer matches its pin. It only reads and reports: a bad file
 * is flagged for the Doctor repair (which fetches just that file again), never removed here.
 *   voice and speech weights   `voice-weights.pinChecks` (the same rows the voice Doctor shows)
 *   FRIDAY Core chat weights   `friday-core.planAssets` (pinned size and SHA-256 per file)
 * Size is always checked; the SHA-256 only with `hash` (a multi-GB file takes seconds, so the Doctor repair asks).
 */

async function coreProblems(root, deps, hash) {
  const core = deps.core || require("./friday-core.cjs");
  const stat = deps.stat || ((file) => fs.statSync(file, { throwIfNoEntry: false }));
  const coreDeps = {
    pack: null,
    ...(deps.manifest !== undefined ? { manifest: deps.manifest } : {}),
  };
  const verify = deps.verifySha || core.verifySha;
  const manifest = core.read(coreDeps);
  const out = { checked: 0, bad: [] };
  for (const variant of manifest?.variants || []) {
    const plan = core.planAssets(root, variant.id, { ...coreDeps, stat });
    if (!plan.ok) continue;
    const seen = plan.assets.map((asset) => ({ asset, info: stat(asset.dest) }));
    // A variant that was never downloaded is not a problem; one with some of its files is checked as a whole.
    if (!seen.some((row) => row.info && row.info.isFile())) continue;
    for (const { asset, info } of seen) {
      out.checked += 1;
      const flag = (detail) =>
        out.bad.push({
          source: "core",
          id: asset.disk,
          label: `FRIDAY Core ${variant.id}`,
          detail,
        });
      if (!info || !info.isFile()) flag(`${asset.disk} missing`);
      else if (info.size !== asset.bytes) flag(`${asset.disk} wrong size`);
      else if (hash) {
        const verdict = await verify(asset.dest, asset.sha256, { bytes: asset.bytes });
        if (!verdict.ok) flag(`${asset.disk} fails SHA-256`);
      }
    }
  }
  return out;
}

/**
 * Check every downloaded, pinned model against its pin. Never throws and never changes a file:
 * `{ ok, checked, hashed, bad: [{ source, id, label, detail }], errors }`. A source that could not be read is in
 * `errors` (unverified), not in `bad`.
 */
async function checkDownloadedModels(root, deps = {}) {
  const hash = deps.hash === true;
  const result = { ok: true, checked: 0, hashed: hash, bad: [], errors: [] };
  if (!root) return { ...result, errors: ["no FRIDAY folder is set"], ok: false };
  const exists = deps.exists || ((file) => fs.existsSync(file));
  try {
    const weights = deps.weights || require("./voice-weights.cjs");
    const rows = await weights.pinChecks(root, {
      exists,
      hash,
      ...(deps.stat ? { stat: deps.stat } : {}),
      ...(deps.hashFile ? { hashFile: deps.hashFile } : {}),
    });
    result.checked += rows.length;
    for (const row of rows) {
      if (!row.ok) {
        result.bad.push({ source: "voice", id: row.id, label: row.label, detail: row.detail });
      }
    }
  } catch (error) {
    result.errors.push(`voice weights: ${error?.message || error}`);
  }
  try {
    const found = await coreProblems(root, deps, hash);
    result.checked += found.checked;
    result.bad.push(...found.bad);
  } catch (error) {
    result.errors.push(`FRIDAY Core: ${error?.message || error}`);
  }
  result.ok = !result.bad.length && !result.errors.length;
  return result;
}

/** The one Doctor row for a check result. `badIds` are the files or rows the repair should fetch again. */
function modelCheckRow(result) {
  const bad = result.bad || [];
  const errors = result.errors || [];
  const how = result.hashed ? "size and SHA-256" : "size";
  const row = {
    id: "models-after-update",
    label: "Downloaded models match their pins after the update",
    ok: result.ok === true,
    optional: true,
    required: false,
    badIds: bad.map((item) => item.id),
    detail: `${result.checked} downloaded file(s) checked by ${how}`,
    // No Doctor handler fixes this row, so it never claims one: the owner repairs the model by hand.
    fixable: false,
  };
  if (bad.length) {
    const shown = bad
      .slice(0, 5)
      .map((item) => `${item.id} (${item.detail})`)
      .join(", ");
    row.detail = `${bad.length} flagged, not deleted: ${shown}${bad.length > 5 ? ", ..." : ""}`;
    row.fix =
      "Open Install Manager, find the model and use Repair: it fetches only the flagged files again. Nothing was changed on disk.";
  } else if (errors.length) {
    row.detail = `could not be checked, so unverified: ${errors.join("; ")}`;
  }
  return row;
}

const previousCheck = (root) => readInventory(root)?.modelCheck || null;

/** True when the models have not been checked for this app version yet. */
function needsModelCheck(root, version) {
  return previousCheck(root)?.version !== String(version);
}

/** Note the outcome in inventory.json (only when that file exists). Returns whether it was written. */
function recordModelCheck(root, result, version, now) {
  try {
    const file = path.join(root, FILE);
    const current = JSON.parse(fs.readFileSync(file, "utf8"));
    current.modelCheck = {
      version: String(version),
      at: Number.isFinite(now) ? new Date(now).toISOString() : null,
      ok: result.ok === true,
      hashed: result.hashed === true,
      checked: result.checked,
      bad: result.bad.map((item) => item.id),
    };
    return atomicWrite(file, current);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ adopt by hash, and busy files
 * A file already in its canonical place with the pinned size and SHA-256 is kept where it is and counts as
 * installed: nothing is downloaded or copied for it. The size is read first (a stat does not touch the data of a
 * cloud-synced file); the full hash is read only on a size match, so a mismatch never makes OneDrive fetch it.
 * Nothing here deletes, moves or rewrites a file.
 */
const hashOfFile = (file) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });

/**
 * `items` are `[{ id, dest, bytes, sha256 }]` (the pin). Returns `{ adopted: [id], pending: [id], items }` where each
 * item reports a `state`: adopted, missing, size, sha256, unreadable or no-pin. `pending` is what still needs a copy
 * or a download. Never throws.
 */
async function adoptByHash(items, deps = {}) {
  const stat = deps.stat || ((file) => fs.statSync(file, { throwIfNoEntry: false }));
  const hashFile = deps.hashFile || hashOfFile;
  const rows = [];
  for (const item of Array.isArray(items) ? items : []) {
    const base = { id: item.id, dest: item.dest };
    const done = (state) => rows.push({ ...base, state, adopted: state === "adopted" });
    if (!item.sha256 || typeof item.sha256 !== "string") {
      done("no-pin");
      continue;
    }
    let info = null;
    try {
      info = stat(item.dest);
    } catch {
      done("unreadable");
      continue;
    }
    if (!info || !info.isFile()) done("missing");
    else if (info.size !== item.bytes) done("size");
    else {
      try {
        const seen = String(await hashFile(item.dest)).toLowerCase();
        done(seen === item.sha256.toLowerCase() ? "adopted" : "sha256");
      } catch {
        done("unreadable");
      }
    }
  }
  return {
    adopted: rows.filter((row) => row.adopted).map((row) => row.id),
    pending: rows.filter((row) => !row.adopted).map((row) => row.id),
    items: rows,
  };
}

// Five tries; a short wait that doubles from 100 ms and stops at 800 ms. A scanner or a sync client holds a file
// for a moment, so EBUSY and EPERM are waited out; any other error is a real failure and ends at once.
const BUSY_RETRY = { tries: 5, delays: [100, 200, 400, 800] };
const BUSY_CODES = new Set(["EBUSY", "EPERM"]);
const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function retryBusy(op, deps = {}) {
  const sleep = deps.sleep || realSleep;
  let last = null;
  for (let attempt = 1; attempt <= BUSY_RETRY.tries; attempt += 1) {
    try {
      return { ok: true, value: await op(), tries: attempt };
    } catch (error) {
      last = error;
      if (!BUSY_CODES.has(error?.code) || attempt === BUSY_RETRY.tries)
        return { ok: false, tries: attempt, code: error?.code || "UNKNOWN", error };
      await sleep(BUSY_RETRY.delays[attempt - 1]);
    }
  }
  return { ok: false, tries: BUSY_RETRY.tries, code: last?.code || "UNKNOWN", error: last };
}

/**
 * Move a verified new copy over `dest`. When the file stays locked, the OLD copy is kept as it is, the new file stays
 * where it was written, and the result says so. `{ ok, tries }` or `{ ok: false, kept: "old", code, tries, src, dest, detail }`.
 */
async function replaceKeepingOld(src, dest, deps = {}) {
  const rename = deps.rename || fs.renameSync;
  const out = await retryBusy(() => rename(src, dest), deps);
  if (out.ok) return { ok: true, tries: out.tries };
  const busy = BUSY_CODES.has(out.code);
  return {
    ok: false,
    kept: "old",
    code: out.code,
    tries: out.tries,
    src,
    dest,
    detail: busy
      ? `old copy kept: ${path.basename(dest)} stayed busy (${out.code}) after ${out.tries} tries; the new file is left at ${src}`
      : `old copy kept: ${path.basename(dest)} could not be replaced (${out.code})`,
  };
}

async function runCheck(root, deps) {
  const result = await checkDownloadedModels(root, deps);
  const persisted = result.errors.length
    ? false
    : recordModelCheck(root, result, deps.version, deps.now);
  return { ran: true, result, row: modelCheckRow(result), persisted };
}

/** The cheap check after an update: size only, once per app version. `{ ran: false }` when already done. */
async function postUpdateCheck(root, deps = {}) {
  const version = String(deps.version || "");
  if (!root || !version) return { ran: false, reason: "no FRIDAY folder or version" };
  if (!needsModelCheck(root, version))
    return { ran: false, reason: "already checked for this version" };
  return runCheck(root, { ...deps, version, hash: false });
}

/** The full check from the Doctor repair: size and SHA-256 of every pinned file, whenever it is asked for. */
async function verifyModelHashes(root, deps = {}) {
  if (!root) return { ran: false, reason: "no FRIDAY folder" };
  return runCheck(root, { ...deps, version: String(deps.version || ""), hash: true });
}

module.exports = {
  FILE,
  SCHEMA,
  HOMES,
  homeOf,
  buildInventory,
  toolkitRows,
  writeInventory,
  readInventory,
  readIndexAsync,
  writeInventoryAsync,
  readIndex,
  scrubbedIndex,
  setupRecords,
  setupPathFor,
  setupNote,
  engineRows,
  trainingRows,
  venvRows,
  ollamaRows,
  ocrRows,
  diskRows,
  newer,
  localSourceFor,
  checkDownloadedModels,
  modelCheckRow,
  needsModelCheck,
  postUpdateCheck,
  verifyModelHashes,
  adoptByHash,
  BUSY_RETRY,
  retryBusy,
  replaceKeepingOld,
};
