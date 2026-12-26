/**
 * FRIDAY · root registry, integrity and boot record
 *
 * The selected FRIDAY root is the only authoritative store, so the root itself
 * must be self-describing: a machine-readable pointer (root.json), a live
 * component registry rebuilt from what is really on disk (registry.json), a
 * structural integrity report (integrity.json) and the outcome of the last
 * boot (boot.json).
 *
 * Hard rules implemented here:
 *   * a component is NOT installed merely because its folder exists — it must
 *     have a parsable manifest and, when it declares an entry, that entry file
 *     must exist on disk. Anything else is reported as `invalid`.
 *   * nothing is invented: every field comes from a real filesystem read.
 *   * writes are atomic (tmp + rename) so a crash can never leave a half file.
 *
 * integrity.json is also where the last look at the whole folder is kept (`own`, folder-report.cjs): Doctor, the Self
 * Atlas and FRIDAY's answers about her own files read it from there.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const { writeJsonSafe, writeJsonSafeAsync } = require("./safe-write.cjs");
const path = require("node:path");
const { drain, runSliced } = require("./slice.cjs");

/** Root-level descriptors this module owns. */
const DESCRIPTOR_FILES = [
  "root.json",
  "permissions.json",
  "registry.json",
  "integrity.json",
  "boot.json",
  "inventory.json",
];

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Atomic JSON write — a crash mid-write can never truncate the real file. */
function writeJson(file, value) {
  try {
    writeJsonSafe(file, value);
    return true;
  } catch {
    return false;
  }
}

async function writeJsonAsync(file, value) {
  try {
    await writeJsonSafeAsync(file, value);
    return true;
  } catch {
    return false;
  }
}

function writeIfAbsent(file, value) {
  if (fs.existsSync(file)) return false;
  return writeJson(file, value);
}

/** What a new root is given: the two JSON descriptors and the changelog text. One plan for both callers. */
function descriptorPlan(root, options) {
  const version = String(options.version || "0.0.0");
  const now = new Date().toISOString();
  return {
    json: [
      [
        "root.json",
        {
          kind: "friday-root",
          schemaVersion: 1,
          root,
          createdAt: now,
          createdByVersion: version,
        },
      ],
      [
        "permissions.json",
        {
          schemaVersion: 1,
          paidModels: false,
          autoApproveExec: false,
          allowShell: false,
          allowNetwork: true,
          allowScreenCapture: false,
          allowRemoteControl: false,
        },
      ],
    ],
    changelog: `# FRIDAY workspace changelog\n\nEvery applied update is appended here by the updater.\n\n## ${version}\n- Workspace initialised on ${now}.\n`,
  };
}

/**
 * The stable pointer that makes a folder recognisable as a FRIDAY root, plus
 * the permission defaults every subsystem reads. Never overwritten: an existing
 * root keeps the owner's choices.
 */
function ensureRootDescriptors(root, options = {}) {
  if (!root) return { created: [] };
  const created = [];
  const plan = descriptorPlan(root, options);
  for (const [name, value] of plan.json)
    if (writeIfAbsent(path.join(root, name), value)) created.push(name);
  const changelog = path.join(root, "CHANGELOG.md");
  if (!fs.existsSync(changelog)) {
    try {
      fs.writeFileSync(changelog, plan.changelog);
      created.push("CHANGELOG.md");
    } catch {
      /* read-only root is reported by the integrity pass */
    }
  }
  return { created };
}

const exists = (file) =>
  fs.promises.access(file).then(
    () => true,
    () => false,
  );

/** `ensureRootDescriptors` without blocking the thread: the same files, the same rules. */
async function ensureRootDescriptorsAsync(root, options = {}) {
  if (!root) return { created: [] };
  const created = [];
  const plan = descriptorPlan(root, options);
  for (const [name, value] of plan.json) {
    const file = path.join(root, name);
    if (!(await exists(file)) && (await writeJsonAsync(file, value))) created.push(name);
  }
  const changelog = path.join(root, "CHANGELOG.md");
  if (!(await exists(changelog))) {
    try {
      await fs.promises.writeFile(changelog, plan.changelog);
      created.push("CHANGELOG.md");
    } catch {
      /* read-only root is reported by the integrity pass */
    }
  }
  return { created };
}

/** A declared entry file must actually exist before we call a component real. */
function entryPresent(item) {
  if (!item.entry) return true;
  const base = item.manifestFile ? path.dirname(item.manifestFile) : item.path;
  try {
    return fs.existsSync(path.isAbsolute(item.entry) ? item.entry : path.join(base, item.entry));
  } catch {
    return false;
  }
}

/**
 * Validate one discovered capability. Returns the registry record with a real
 * status and, when it is not usable, the concrete reason.
 */
function validateComponent(item) {
  const reasons = [];
  let exists = false;
  try {
    exists = fs.existsSync(item.path);
  } catch {
    exists = false;
  }
  if (!exists) reasons.push("path missing on disk");
  if (!item.configured || !item.manifestFile) reasons.push("no readable manifest");
  else if (!readJson(item.manifestFile)) reasons.push("manifest is not valid JSON");
  if (exists && item.configured && !entryPresent(item))
    reasons.push(`entry not found: ${item.entry}`);

  return {
    id: item.id,
    tree: item.tree,
    segment: item.segment,
    origin: item.origin,
    name: item.name,
    version: item.version,
    path: item.path,
    manifestFile: item.manifestFile || null,
    entry: item.entry || null,
    risk: item.risk,
    enabled: Boolean(item.enabled),
    status: reasons.length ? "invalid" : "registered",
    reasons,
    checkedAt: Date.now(),
  };
}

function* registrySteps(root, scan, options) {
  const items = Array.isArray(scan.items) ? scan.items : [];
  const components = [];
  for (const item of items) {
    components.push(validateComponent(item));
    yield;
  }
  const counts = {};
  for (const record of components) {
    const bucket = (counts[record.tree] = counts[record.tree] || {
      total: 0,
      registered: 0,
      invalid: 0,
      enabled: 0,
    });
    bucket.total += 1;
    bucket[record.status === "registered" ? "registered" : "invalid"] += 1;
    if (record.enabled && record.status === "registered") bucket.enabled += 1;
  }
  const registry = {
    schemaVersion: 1,
    root,
    version: String(options.version || "0.0.0"),
    rebuiltAt: new Date().toISOString(),
    totals: {
      components: components.length,
      registered: components.filter((c) => c.status === "registered").length,
      invalid: components.filter((c) => c.status !== "registered").length,
    },
    counts,
    components,
  };
  return registry;
}

/**
 * Rebuild <root>/registry.json from a live capability scan. Callers pass the
 * result of capabilities.list() so there is exactly one discovery engine.
 */
function rebuildRegistry(root, scan = {}, options = {}) {
  const registry = drain(registrySteps(root, scan, options));
  if (root) writeJson(path.join(root, "registry.json"), registry);
  return registry;
}

/**
 * `rebuildRegistry` for the start path: the components are validated in short slices (one manifest read and a few
 * stats each, thousands of them on a large root) and registry.json is written without blocking the thread.
 */
async function rebuildRegistryAsync(root, scan = {}, options = {}) {
  const registry = await runSliced(registrySteps(root, scan, options), options);
  if (root) await writeJsonAsync(path.join(root, "registry.json"), registry);
  return registry;
}

const sha256 = (file) => {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
};

/** The same digest, streamed in small chunks: a large registry.json never holds the thread for its whole hash. */
const sha256Async = (file) =>
  new Promise((resolve) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", () => resolve(null));
  });

const INTEGRITY_FILES = [...DESCRIPTOR_FILES, "version.json", "manifest.json", "workspace.json"];

function integrityReport(root, options, present, missing, files) {
  const own = readJson(path.join(root, "integrity.json"))?.own;
  return {
    schemaVersion: 2,
    root,
    version: String(options.version || "0.0.0"),
    checkedAt: new Date().toISOString(),
    folders: { present: present.length, missing },
    files,
    ok: missing.length === 0,
    ...(own ? { own } : {}),
  };
}

/**
 * Structural integrity of the root: which canonical folders are present, which
 * descriptors exist and their current digests, beside the last look at FRIDAY's
 * own files.
 */
function writeIntegrity(root, folders = [], options = {}) {
  if (!root) return null;
  const present = [];
  const missing = [];
  for (const folder of folders) {
    const target = path.isAbsolute(folder) ? folder : path.join(root, folder);
    (fs.existsSync(target) ? present : missing).push(path.relative(root, target) || ".");
  }
  const files = {};
  for (const name of INTEGRITY_FILES) {
    const file = path.join(root, name);
    files[name] = fs.existsSync(file)
      ? { sha256: sha256(file), bytes: fs.statSync(file).size }
      : null;
  }
  const report = integrityReport(root, options, present, missing, files);
  writeJson(path.join(root, "integrity.json"), report);
  return report;
}

/**
 * `writeIntegrity` for the start path: the same report, the digests streamed and the files read with promises, so the
 * main thread keeps answering its window while the root is checked.
 */
async function writeIntegrityAsync(root, folders = [], options = {}) {
  if (!root) return null;
  const present = [];
  const missing = [];
  for (const folder of folders) {
    const target = path.isAbsolute(folder) ? folder : path.join(root, folder);
    ((await exists(target)) ? present : missing).push(path.relative(root, target) || ".");
  }
  const files = {};
  for (const name of INTEGRITY_FILES) {
    const file = path.join(root, name);
    files[name] = (await exists(file))
      ? { sha256: await sha256Async(file), bytes: (await fs.promises.stat(file)).size }
      : null;
  }
  const report = integrityReport(root, options, present, missing, files);
  await writeJsonAsync(path.join(root, "integrity.json"), report);
  return report;
}

let looking = null;
/**
 * Looks at the whole FRIDAY folder in the scan worker and keeps the answer in integrity.json. Calls made while one runs
 * share it, unless a deep look is asked for while a quick one runs. `run` is injectable for tests.
 */
function folderReport(options, { run } = {}) {
  if (looking && looking.root === options.root && (looking.deep || !options.deep))
    return looking.work;
  const start = run || require("./architecture-index.cjs").runScanJob;
  const before = looking?.root === options.root ? looking.work.catch(() => null) : null;
  const work = Promise.resolve(before)
    .then(() => start({ ...options, job: "folder" }))
    .then(async (seen) => {
      if (!seen?.counts) return seen;
      const file = path.join(options.root, "integrity.json");
      const current = readJson(file) || { root: options.root };
      const known = new Set((current.own?.rows || []).map((row) => `${row.state} ${row.path}`));
      await writeJsonAsync(file, { ...current, schemaVersion: 2, own: seen });
      // What was not there at the last look, for the one time the owner is told of it.
      return {
        ...seen,
        news: seen.rows.filter(
          (row) => row.fix !== "name" && !known.has(`${row.state} ${row.path}`),
        ),
      };
    })
    .finally(() => {
      if (looking?.work === work) looking = null;
    });
  looking = { root: options.root, deep: options.deep === true, work };
  return work;
}

/** The last look, or null when nobody looked yet. */
const lastFolderReport = (root) =>
  (root && readJson(path.join(root, "integrity.json"))?.own) || null;

function bootRecordValue(root, record, previous) {
  const entry = {
    at: new Date().toISOString(),
    version: String(record.version || "0.0.0"),
    ok: Boolean(record.ok),
    ms: Number(record.ms) || 0,
    components: Number(record.components) || 0,
    invalid: Number(record.invalid) || 0,
    notes: Array.isArray(record.notes) ? record.notes.map(String).slice(0, 20) : [],
  };
  const history = Array.isArray(previous?.history) ? previous.history : [];
  return { schemaVersion: 1, root, last: entry, history: [entry, ...history].slice(0, 20) };
}

/** Record the outcome of this boot so the next start can see what happened. */
function writeBootRecord(root, record = {}) {
  if (!root) return null;
  const value = bootRecordValue(root, record, readJson(path.join(root, "boot.json")));
  writeJson(path.join(root, "boot.json"), value);
  return value;
}

async function writeBootRecordAsync(root, record = {}) {
  if (!root) return null;
  let previous = null;
  try {
    previous = JSON.parse(await fs.promises.readFile(path.join(root, "boot.json"), "utf8"));
  } catch {
    /* a first boot, or a damaged record: the history starts again */
  }
  const value = bootRecordValue(root, record, previous);
  await writeJsonAsync(path.join(root, "boot.json"), value);
  return value;
}

module.exports = {
  DESCRIPTOR_FILES,
  ensureRootDescriptors,
  ensureRootDescriptorsAsync,
  validateComponent,
  rebuildRegistry,
  rebuildRegistryAsync,
  writeIntegrity,
  writeIntegrityAsync,
  folderReport,
  lastFolderReport,
  writeBootRecord,
  writeBootRecordAsync,
};
