// FRIDAY · module runtime.
//
// A tool does one action. A module is a small app of its own: a form to fill in, a report to look at and records it
// keeps, built from Python or JavaScript code. Discovery is capabilities.list() (tree === modules); what a manifest means
// is read in one place (module-manifest.cjs), every run goes through the one sandbox runner (module-runner.cjs), saved
// records through module-data.cjs, and an answer becomes a report in module-views.cjs. Whether an added module may run at
// all is decided by tool-lifecycle.cjs mayRun, as for every other added capability.
const fs = require("fs");
const os = require("os");
const path = require("path");

const capabilities = require("./capabilities.cjs");
const { isQuitting } = require("./app-lifecycle.cjs");
const { lazyModule } = require("./lazy-module.cjs");
const moduleManifest = require("./module-manifest.cjs");
const moduleData = require("./module-data.cjs");

const lifecycle = lazyModule(() => require("./tool-lifecycle.cjs"));
const runner = lazyModule(() => require("./module-runner.cjs"));
const moduleViews = lazyModule(() => require("./module-views.cjs"));
const agentFiles = lazyModule(() => require("./agent-files.cjs"));
const runLog = lazyModule(() => require("./capability-runs.cjs"));
const toolkitRuntime = lazyModule(() => require("./toolkit-runtime.cjs"));
const tools = lazyModule(() => require("./tools.cjs"));

const { isPlain, maxRisk, normalizeManifest, pickAction } = moduleManifest;
const CHECK_TIMEOUT_MS = 45_000;
const MAX_VALUE_CHARS = 2_000_000;
const NOT_RUNNABLE = "This module has no main.py or index.cjs to run.";
/** What a chat turn, a workflow or a page sends beside the parameters. */
const RUNTIME_KEYS = new Set(["prompt", "previous", "root", "action", "args", "file", "input"]);

function isRoots(value) {
  return Boolean(
    value && typeof value === "object" && (value.appRoot || value.workspaceRoot || value.root),
  );
}

function normalizeRoots(rootOrRoots) {
  if (isRoots(rootOrRoots)) {
    return {
      appRoot: rootOrRoots.appRoot || null,
      workspaceRoot: rootOrRoots.workspaceRoot || rootOrRoots.root || null,
    };
  }
  return { appRoot: null, workspaceRoot: rootOrRoots || null };
}

/**
 * The decorated items of this tree, built once per index generation (capabilities.derived) and
 * shared: the runnable check and the id lookup are no longer repeated for every call.
 */
function decorated(roots) {
  return capabilities.derived(roots, "modules:runnable", (report) =>
    (report.items || []).filter((item) => item.tree === "modules").map(withRunnable),
  );
}

function list(rootOrRoots) {
  const modules = decorated(normalizeRoots(rootOrRoots));
  return { ok: true, modules };
}

/** A module by its id, by the last part of it, or by an id it had before (`aliases` of a merged module). */
function find(rootOrRoots, id) {
  const wanted = String(id || "").split("#")[0];
  if (!wanted) return null;
  const items = decorated(normalizeRoots(rootOrRoots));
  return capabilities.findIn(items, wanted) || capabilities.findByAlias(items, wanted) || null;
}

/* --------------------------------------------------------------- listing */

function entryFile(item) {
  if (!item || !item.path) return null;
  const names = [
    item.entry,
    "main.py",
    "module.py",
    "index.py",
    "index.cjs",
    "index.js",
    "index.mjs",
  ];
  for (const name of names) {
    if (!name) continue;
    const file = path.resolve(item.path, String(name));
    // An entry that leads out of the module's own folder is nobody's code to run.
    const rel = path.relative(path.resolve(item.path), file);
    if (!rel || path.isAbsolute(rel) || rel.split(path.sep)[0] === "..") continue;
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
  }
  return null;
}

function inspectPythonInputs(file) {
  if (!file) return [];
  try {
    return Object.keys(moduleManifest.signatureParams(fs.readFileSync(file, "utf8")).properties);
  } catch {
    return [];
  }
}

function readText(file) {
  try {
    return file && /\.pyw?$/i.test(file) ? fs.readFileSync(file, "utf8") : "";
  } catch {
    return "";
  }
}

function readManifest(item) {
  try {
    const value = JSON.parse(fs.readFileSync(item.manifestFile, "utf8").replace(/^\uFEFF/, ""));
    return isPlain(value) ? value : {};
  } catch {
    return {};
  }
}

/** The highest tier a listed module can reach: what it declares, never less than its permissions call for. */
function inferRisk(item) {
  const explicit = String((item && item.risk) || "safe");
  return maxRisk(moduleManifest.permissionRisk(item && item.permissions), explicit);
}

const isAdded = (item) => item.origin === "workspace";

/**
 * The tier of one action. A shipped module is believed. An added one is what its code reads as (Python always counts as
 * code that can start programs), except that an action declared safe stays safe when the code only writes and Node itself
 * refuses every write of that run.
 */
function riskOfAction(action, derived, added) {
  if (!added) return action.risk;
  const held = action.risk === "safe" && derived === "write";
  return held && lifecycle.guardArgs("safe", false).length > 0
    ? "safe"
    : maxRisk(action.risk, derived);
}

/** `{ "modules/system/disk-usage": "sizes" }`: which action an old id means. */
function aliasActions(raw) {
  const out = {};
  if (Array.isArray(raw)) for (const id of raw) out[String(id)] = "";
  else if (isPlain(raw))
    for (const [id, action] of Object.entries(raw))
      out[id] = String(isPlain(action) ? action.action || "" : action || "");
  return out;
}

/** The action an old id of this module means, by the whole id or its last part. */
function aliasAction(item, id) {
  const known = item.aliasActions || {};
  const wanted = String(id || "");
  const key = Object.hasOwn(known, wanted)
    ? wanted
    : Object.keys(known).find((old) => old.endsWith(`/${wanted}`));
  return key ? known[key] : "";
}

function withRunnable(item) {
  const file = entryFile(item);
  const raw = readManifest(item);
  const manifest = normalizeManifest(raw, { source: readText(file) });
  const added = isAdded(item);
  const actions = Object.values(manifest.actions).map(
    ({ function: _function, preset: _preset, ...action }) => ({
      ...action,
      risk: riskOfAction(action, added ? inferRisk(item) : "safe", added),
    }),
  );
  const named = Object.values(manifest.actions).flatMap((action) =>
    Object.keys(action.params.properties),
  );
  return {
    ...item,
    runnable: Boolean(file),
    inputs:
      Array.isArray(item.inputs) && item.inputs.length
        ? item.inputs.map(String)
        : [...new Set([...named, ...(manifest.legacy ? inspectPythonInputs(file) : [])])],
    risk: added
      ? maxRisk(inferRisk(item), ...actions.map((action) => action.risk))
      : maxRisk(...actions.map((action) => action.risk)),
    schema: manifest.schema,
    title: manifest.title,
    // The kernel knows a module by the name in its manifest, not by its title.
    packName: String(raw.name || item.id.split("/").pop()),
    icon: manifest.icon,
    summary: manifest.summary,
    phrases: manifest.phrases,
    ...(manifest.keywords.length ? { keywords: manifest.keywords } : {}),
    actions,
    views: manifest.views,
    data: manifest.data,
    private: manifest.private,
    aliasActions: aliasActions(raw.aliases),
  };
}

/* ----------------------------------------------------------------- input */

function asRecord(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return { ...value };
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return { prompt: String(value) };
  }
  return {};
}

function valueToText(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    const lastOk = [...value]
      .reverse()
      .find((item) => item && typeof item === "object" && item.ok !== false && item.value != null);
    if (lastOk) return valueToText(lastOk.value);
    if (value.length && (typeof value[0] === "string" || typeof value[0] === "number")) {
      return value.map(String).join("\n");
    }
    return "";
  }
  if (typeof value === "object") {
    if (typeof value.text === "string") return value.text;
    if (typeof value.folder === "string") return value.folder;
    if (typeof value.path === "string") return value.path;
    if (typeof value.content === "string") return value.content;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function previousText(input) {
  if (!input || input.previous == null || input.previous === "") return "";
  return valueToText(input.previous);
}

function extractUrl(text) {
  const match = String(text || "").match(/https?:\/\/[^\s<>"']+/i);
  return match ? match[0] : "";
}

function looksLikePath(text) {
  const value = String(text || "").trim();
  if (!value || value.length > 400 || extractUrl(value) || /[\n\r]/.test(value)) return false;
  if (value === "." || value === "..") return true;
  if (/^[\w ()+.@-]+$/.test(value) && value.split(/\s+/).length > 3) return false;
  return (
    /^[A-Za-z]:[\\/]?/.test(value) ||
    /^[\w.~-]*[\\/]\S/.test(value) ||
    /^\S+\.[a-z0-9]{1,8}$/i.test(value)
  );
}

const OWN_FOLDER = /(?:^|\s)(downloads?|documents?|desktop|pictures|videos|music)(?=\s|[,.!?]|$)/i;
/**
 * The files and folders a sentence names: in quotes, as a drive or a path, as a file name, or as one of the owner's own
 * folders. A path with spaces is followed as far as it really exists on the disk.
 */
function pathsIn(sentence, exists = fs.existsSync) {
  const said = String(sentence || "").replace(/https?:\/\/\S+/gi, " ");
  if (!said.trim() || said.length > 4000) return [];
  const found = [];
  const rest = said.replace(/["'“”‘’`]([^"'“”‘’`\n]{1,300})["'“”‘’`]/g, (_all, inner) => {
    if (/[\\/]|\.[a-z0-9]{1,8}$/i.test(inner.trim()))
      found.push([said.indexOf(inner), inner.trim()]);
    return " ".repeat(inner.length + 2);
  });
  const start = /(?:^|\s)((?:[A-Za-z]:[\\/]|\\\\|~?\/|\.{1,2}[\\/])[^\n"]*)/g;
  let left = rest;
  for (const match of rest.matchAll(start)) {
    const words = match[1].split(" ");
    let taken = words[0];
    for (let n = words.length; n > 1; n -= 1) {
      const longer = words
        .slice(0, n)
        .join(" ")
        .replace(/[\s,;!?]+$/, "");
      if (exists(longer)) {
        taken = longer;
        break;
      }
    }
    taken = taken.replace(/[,;!?]+$/, "");
    found.push([match.index, taken]);
    left = left.replace(taken, " ".repeat(taken.length));
  }
  for (const match of left.matchAll(
    /(?:^|\s)([\w@()+-][\w@()+.\\/-]*\.[a-z0-9]{1,8})(?=\s|[,;!?]|$)/gi,
  ))
    if (/[a-z]/i.test(match[1])) found.push([match.index, match[1]]);
  if (!found.length) {
    const own = OWN_FOLDER.exec(left);
    if (own) found.push([own.index, own[1]]);
  }
  return found.sort((a, b) => a[0] - b[0]).map(([, one]) => one);
}

function missing(input, key) {
  return input[key] == null || input[key] === "";
}

function declaredInputs(item) {
  return new Set(Array.isArray(item && item.inputs) ? item.inputs.map(String) : []);
}

/**
 * A chat turn or a workflow step often sends only `{ prompt }`. Fills the declared places (`path`, `folder`, `url`,
 * `left`/`right`) that the words name, and nothing else: a sentence is never taken as a path, and `apply` is never set
 * from a prompt.
 */
function enrichInput(item, raw, workspaceRoot) {
  const input = asRecord(raw);
  const declared = declaredInputs(item);
  const prompt = input.prompt != null && input.prompt !== "" ? String(input.prompt) : "";
  const fromPrev = previousText(input);
  const source = fromPrev || prompt;

  if (missing(input, "prompt") && source) input.prompt = source;

  if (source) {
    const url = extractUrl(prompt || source);
    if (url && declared.has("url") && missing(input, "url")) input.url = url;

    const named = looksLikePath(prompt)
      ? [prompt.trim()]
      : pathsIn(prompt).length
        ? pathsIn(prompt)
        : looksLikePath(source)
          ? [String(source).trim()]
          : [];
    let next = 0;
    for (const key of ["path", "folder", "file", "left", "right", "dest"]) {
      if (!named.length || !declared.has(key) || !missing(input, key)) continue;
      const hint = named.length > 1 ? named[next] : named[0];
      next += 1;
      if (hint) input[key] = hint;
    }
  }

  if (declared.has("folder") && missing(input, "folder")) input.folder = ".";
  if (workspaceRoot && missing(input, "root")) input.root = workspaceRoot;
  if (input.apply !== undefined) input.apply = input.apply === true || input.apply === "true";
  return input;
}

/** What to ask for when a needed value is missing. */
function askFor(action, names) {
  const wants = names.map((name) => {
    const schema = action.params.properties[name] || {};
    if (schema.format === "folder") return "which folder";
    if (schema.format === "file") return "which file";
    if (schema.format === "save") return "where to save it";
    return `the ${(schema.title || moduleManifest.titled(name)).toLowerCase()}`;
  });
  return `Tell me ${wants.join(" and ")}.`;
}

/**
 * The arguments of one action, checked: defaults filled, plain strings read as the declared type, and every file or
 * folder turned into a full path inside the folders the owner allows. `{ ok, args, given }` or the reason.
 */
function prepareArgs({ item, manifest, action, input, folders, checking = false }) {
  const properties = action.params.properties;
  const record = asRecord(input);
  let wanted;
  if (isPlain(record.args)) wanted = { ...record.args };
  else {
    const names = Object.keys(properties);
    const filled = enrichInput({ inputs: names }, record, null);
    wanted = Object.fromEntries(
      Object.entries(filled).filter(
        ([name, value]) =>
          value !== undefined &&
          (names.includes(name) ||
            (!RUNTIME_KEYS.has(name) && !(manifest.legacy && name === "apply"))),
      ),
    );
    // The folder nobody named is not guessed for a module that must have one, and is said out loud when it has a default.
    if (!Object.hasOwn(record, "folder") && wanted.folder === "." && properties.folder)
      if (properties.folder.default === undefined && action.params.required.includes("folder"))
        delete wanted.folder;
    // An old caller sends more than an old module takes; only a declared parameter counts there.
    if (manifest.legacy)
      for (const name of Object.keys(wanted)) if (!names.includes(name)) delete wanted[name];
  }
  if (
    !isPlain(record.args) &&
    record.apply === true &&
    manifest.legacy &&
    !Object.hasOwn(properties, "apply")
  )
    delete wanted.apply;
  const checked = tools.validateArgs(action.params, wanted);
  const absent = action.params.required.filter((name) => missing(checked.value, name));
  if (absent.length)
    return {
      ok: false,
      invalid: true,
      needsInput: absent,
      error: `missing required input: ${absent.join(", ")}. ${askFor(action, absent)}`,
    };
  if (!checked.ok) return { ok: false, invalid: true, error: `${checked.errors.join("; ")}.` };
  const args = checked.value;
  const given = [];
  for (const [name, schema] of Object.entries(properties)) {
    if (!moduleManifest.PATH_FORMATS.has(schema.format) || missing(args, name)) continue;
    const saves = schema.format === "save" || (manifest.legacy && action.risk !== "safe");
    // "Downloads" is the owner's own folder of that name.
    const own = schema.format === "folder" ? agentFiles.namedFolder(args[name]) : "";
    const named = own && own !== path.normalize(os.homedir()) ? own : "";
    const place = toolkitRuntime[saves ? "resolveWrite" : "resolveRead"](
      { folders },
      named || args[name],
    );
    if (!place.ok)
      return {
        ok: false,
        invalid: true,
        error: named ? `${place.error} Pick ${args[name]} with the folder button.` : place.error,
      };
    if (!manifest.legacy && schema.format !== "save") {
      const stat = fs.statSync(place.path, { throwIfNoEntry: false });
      if (!stat) return { ok: false, invalid: true, error: `${args[name]} is not there.` };
      if (schema.format === "folder" ? !stat.isDirectory() : !stat.isFile())
        return {
          ok: false,
          invalid: true,
          error: `${args[name]} is ${stat.isDirectory() ? "a folder: name a file in it" : "a file: name a folder"}.`,
        };
    }
    args[name] = place.path;
    if (!saves) given.push(place.path);
  }
  return { ok: true, args, given, item, checking };
}

/* ------------------------------------------------------------------- run */

const foldersOf = (roots, given) => ({
  workspace: roots.workspaceRoot || roots.appRoot,
  read: [],
  write: [],
  readOnly: [],
  ...(isPlain(given) ? given : {}),
});

/** Which action a call means, with its tier, before anything runs. For the gate. */
function describeCall(rootOrRoots, id, input = {}) {
  const item = find(rootOrRoots, id);
  if (!item) return null;
  const wanted =
    String(id).split("#")[1] || (isPlain(input) && input.action) || aliasAction(item, id);
  const known = Object.fromEntries(item.actions.map((action) => [action.name, action]));
  const action =
    isPlain(input) && input.apply === true && !wanted && known.apply
      ? known.apply
      : pickAction({ actions: known }, String(wanted));
  return { item, action, wanted: String(wanted) };
}

const MAX_LIST = 2000;
/** An answer small enough to hand on: a long list keeps its first rows and `cutLists` says how many there were. */
function cut(value) {
  if ((JSON.stringify(value) || "").length <= MAX_VALUE_CHARS / 4 || !isPlain(value)) return value;
  const cutLists = {};
  const short = Object.fromEntries(
    Object.entries(value).map(([name, entry]) => {
      if (!Array.isArray(entry) || entry.length <= MAX_LIST) return [name, entry];
      cutLists[name] = entry.length;
      return [name, entry.slice(0, MAX_LIST)];
    }),
  );
  if (JSON.stringify(short).length > MAX_VALUE_CHARS)
    return { ok: true, tooLarge: true, note: "The answer was too large to show." };
  return Object.keys(cutLists).length ? { ...short, cutLists } : short;
}

async function runAction(roots, { item, action: listed }, pack, input, ctx) {
  const python = pack.language === "python";
  const entry = pack.files.find((file) => file.path === pack.entry);
  const manifest = normalizeManifest(pack.manifest, {
    source: python && entry ? entry.data.toString("utf8") : "",
  });
  const action = manifest.actions[listed.name];
  if (!action) return { ok: false, error: "This module changed. Test it again before it can run." };
  const folders = foldersOf(roots, ctx.folders);
  const prepared = prepareArgs({ item, manifest, action, input, folders });
  if (!prepared.ok) return prepared;
  // The owner is asked only about a run that can start, with the exact places it will use.
  const verdict = ctx.approve
    ? await ctx.approve({ item, action: listed, args: prepared.args })
    : { allowed: true };
  if (!verdict.allowed)
    return {
      ok: false,
      denied: true,
      error: verdict.reason,
      ...(verdict.halted ? { halted: true } : {}),
      ...(verdict.timedOut ? { timedOut: true } : {}),
    };
  const saved = moduleData.readData(roots.workspaceRoot, item.id, manifest.data);
  if (!saved.ok) return { ok: false, error: saved.error };
  const done = await runner.runJobs({
    root: runRoot(roots),
    pack,
    tier: action.risk,
    network: action.network,
    timeoutMs: action.timeoutMs,
    runPack: ctx.runPack || lifecycle.runPack,
    jobs: [
      {
        ...runner.jobOf({
          manifest,
          raw: pack.manifest,
          action,
          folders,
          given: prepared.given,
          shipped: !isAdded(item),
          data: saved.collections,
        }),
        op: "action",
        args: prepared.args,
      },
    ],
  });
  if (!done.ok) return done;
  const [answer] = done.answers;
  if (!answer?.ok) {
    const { value = null, error, needsInstall, unsupported, offline } = answer || {};
    return {
      ok: false,
      error: String(error || "The module gave no answer."),
      value,
      ...(needsInstall ? { needsInstall } : {}),
      ...(unsupported ? { unsupported: true } : {}),
      ...(offline ? { offline: true } : {}),
    };
  }
  let data = saved.collections;
  let kept = 0;
  if (answer.changes?.length) {
    const stored = moduleData.changeData(
      roots.workspaceRoot,
      item.id,
      manifest.data,
      answer.changes,
    );
    if (!stored.ok)
      return {
        ok: false,
        error: `It ran, but its records were not saved: ${stored.error}`,
        value: cut(answer.value),
      };
    data = stored.collections;
    kept = stored.changed;
  }
  const value = cut(answer.value);
  const read = Object.entries(action.params.properties).find(
    ([name, schema]) => schema.format === "folder" && prepared.args[name],
  );
  return {
    ok: true,
    action: action.name,
    value,
    views: moduleViews.resolveViews(manifest, { action: action.name, value: answer.value, data }),
    ...(kept ? { saved: kept } : {}),
    ...(read ? { folder: prepared.args[read[0]] } : {}),
    ...(manifest.private ||
    action.private ||
    done.private ||
    Object.values(manifest.data).some((one) => one.private)
      ? { private: true }
      : {}),
  };
}

/** The sandbox keeps its run folders under a workspace; without one (a first start) the temp folder serves. */
const runRoot = (roots) => roots.workspaceRoot || path.join(os.tmpdir(), "friday-modules");

/**
 * Runs one action of a module: `{ ok, id, action, value, views, saved?, folder?, ms }`. `input` is `{ action, args }`,
 * or the older flat form a chat turn sends (`{ prompt, path, … }`). Every run is one row of the run log.
 */
async function invoke(rootOrRoots, id, input = {}, ctx = {}) {
  const started = Date.now();
  const roots = normalizeRoots(rootOrRoots);
  const meant = describeCall(roots, id, input);
  const answer = (result) => ({ ...result, id: meant?.item.id || id, ms: Date.now() - started });
  if (!meant) return answer({ ok: false, error: "Module not found." });
  if (isQuitting()) return answer({ ok: false, halted: true, error: "FRIDAY is closing." });
  const { item, action, wanted } = meant;
  if (!item.enabled && !ctx.allowDisabled)
    return answer({
      ok: false,
      disabled: true,
      error: item.changedReason || "Module is disabled.",
      ...(item.changedOnDisk ? { changed: true } : {}),
    });
  if (!item.runnable) return answer({ ok: false, error: NOT_RUNNABLE });
  if (!action)
    return answer({
      ok: false,
      invalid: true,
      error: `${item.title} has no action "${wanted.slice(0, 60)}".`,
    });
  let result;
  try {
    const allowed = lifecycle.mayRun(roots, item.id, {
      allowDisabled: ctx.allowDisabled === true,
      test: ctx.test === true,
      dir: item.path,
    });
    result = allowed.ok ? await runAction(roots, meant, allowed.pack, input, ctx) : allowed;
  } catch (error) {
    result = { ok: false, error: String(error?.message || error) };
  }
  const done = answer({ action: action.name, ...result });
  const record = ctx.record || ((row) => runLog.recordRun(roots.workspaceRoot, row));
  if (roots.workspaceRoot)
    record({
      at: started,
      id: item.id,
      action: action.name,
      trigger: ctx.trigger || "page",
      ok: done.ok,
      ms: done.ms,
      risk: action.risk,
      decision: done.denied ? "deny" : "allow",
      ...(done.ok ? {} : { error: done.error, failure: runLog.failureClass(done) }),
      ...(done.private ? { private: true } : {}),
    });
  return done;
}

/* --------------------------------------------------- the mini app itself */

function openModule(rootOrRoots, id) {
  const roots = normalizeRoots(rootOrRoots);
  const item = find(roots, id);
  if (!item) return { ok: false, id, error: "Module not found." };
  return {
    ok: true,
    roots,
    item,
    manifest: normalizeManifest(readManifest(item), { source: readText(entryFile(item)) }),
  };
}

/** A module before anything ran: its forms, its saved records and the views over them. */
function report(rootOrRoots, id) {
  const opened = openModule(rootOrRoots, id);
  if (!opened.ok) return opened;
  const { roots, item, manifest } = opened;
  const saved = moduleData.readData(roots.workspaceRoot, item.id, manifest.data);
  return {
    ok: saved.ok,
    id: item.id,
    title: item.title,
    summary: item.summary,
    enabled: item.enabled,
    home: manifest.home,
    actions: item.actions,
    views: moduleViews.resolveViews(manifest, { data: saved.collections }),
    data: Object.fromEntries(
      Object.entries(manifest.data).map(([name, { title, key, fields, limit }]) => [
        name,
        { title, key, fields, limit, rows: saved.collections[name] },
      ]),
    ),
    ...(saved.ok ? {} : { error: saved.error }),
  };
}

/** The owner's own change of a saved record from the page: put, remove or clear. */
function dataChange(rootOrRoots, id, change) {
  const opened = openModule(rootOrRoots, id);
  if (!opened.ok) return opened;
  const { roots, item, manifest } = opened;
  const done = moduleData.changeData(roots.workspaceRoot, item.id, manifest.data, [
    isPlain(change) ? change : {},
  ]);
  if (!done.ok) return done;
  const now = report(roots, item.id);
  return { ok: true, id: item.id, changed: done.changed, data: now.data, views: now.views };
}

/* ----------------------------------------------------------------- check */

/** Small made-up files the examples of a check may read, so a check never opens a file of the owner. */
const SAMPLE_FILES = {
  "notes.txt": "Buy milk\nTODO call the bank\n",
  "report.md": "# Report\n\n## Sales\n\nSee [the site](https://example.com).\n",
  "data.csv": "name,amount,date\nAsha,1200,2026-01-05\nRavi,850,2026-01-09\n",
  "data.json": '{"name":"sample","items":[1,2,3]}\n',
  "photos/one.txt": "one\n",
};

function sampleWorkspace(root, pack) {
  const base = path.join(root, "temporary", "processing");
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, "module-check-"));
  const own = pack.files
    .filter((file) => file.path.startsWith("samples/"))
    .map((file) => [file.path.slice("samples/".length), file.data]);
  for (const [name, content] of [...Object.entries(SAMPLE_FILES), ...own]) {
    const target = path.join(dir, ...name.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return dir;
}

/**
 * Runs the real module with its own examples and its self-test, in the sandbox, with sample files and sample records:
 * `{ ok, checks: [{ name, ok, detail }], error? }`. Nothing of the owner is read and nothing is saved.
 * `deps`: `{ root, runPack?, timeoutMs? }`.
 */
async function checkPack(pack, deps = {}) {
  const checks = [];
  const note = (name, ok, detail = "") =>
    checks.push({ name, ok, detail: String(detail).slice(0, 600) });
  const finish = () => {
    const bad = checks.find((check) => !check.ok);
    return { ok: !bad, checks, ...(bad ? { error: `${bad.name}: ${bad.detail}` } : {}) };
  };
  const source =
    pack.language === "python"
      ? (pack.files.find((file) => file.path === pack.entry)?.data.toString("utf8") ?? "")
      : "";
  const manifest = normalizeManifest(pack.manifest, { source });
  note(
    "Manifest",
    !manifest.problems.length,
    manifest.problems.join("; ") || `${Object.keys(manifest.actions).length} action(s)`,
  );
  if (!pack.entry) {
    note("Code", false, NOT_RUNNABLE);
    return finish();
  }
  const root = deps.root || runRoot({ workspaceRoot: null });
  const workspace = sampleWorkspace(root, pack);
  try {
    const folders = { workspace, read: [], write: [workspace], readOnly: [] };
    const samples = {};
    for (const [name, collection] of Object.entries(manifest.data)) {
      const rows = moduleData.applyChanges(
        manifest.data,
        { [name]: [] },
        (collection.sample || []).map((record) => ({ op: "put", collection: name, record })),
      );
      if (!rows.ok) note(`Sample records of ${collection.title}`, false, rows.error);
      samples[name] = rows.ok ? rows.collections[name] : [];
    }
    const jobFor = (action, given) =>
      runner.jobOf({
        manifest,
        raw: pack.manifest,
        action,
        folders,
        given,
        shipped: false,
        data: samples,
        checking: true,
        tier: action?.risk || "safe",
      });
    const actions = Object.values(manifest.actions);
    const names = [];
    const jobs = [
      {
        ...jobFor(null, []),
        op: "probe",
        names: [...new Set([...actions.map((one) => one.function), "run"])],
      },
    ];
    const declared =
      manifest.selfTest ||
      (/^def self_test\(/m.test(source) ? { export: "self_test", input: {} } : null);
    if (declared) {
      names.push("Self-test");
      // The module's own test makes its own folder in the run folder; it may write there and nowhere else.
      jobs.push({ ...jobFor(null, []), op: "self-test", selfTest: declared });
    }
    // An old module says nothing about its examples, so only its self-test speaks for it.
    for (const action of manifest.legacy ? [] : actions) {
      const prepared = prepareArgs({
        item: {},
        manifest,
        action,
        input: { args: action.example },
        folders,
        checking: true,
      });
      if (!prepared.ok) {
        note(action.title, false, `its example cannot run: ${prepared.error}`);
        continue;
      }
      names.push(action.title);
      jobs.push({ ...jobFor(action, prepared.given), op: "action", args: prepared.args });
    }
    // Node holds a whole process to one tier, so each JavaScript job is checked under the limits it will really run with.
    const tiers = pack.language === "python" ? [""] : [...new Set(jobs.map((job) => job.tier))];
    const answered = new Map();
    for (const tier of tiers) {
      const group = jobs.filter((job) => !tier || job.tier === tier);
      const done = await runner.runJobs({
        root,
        pack,
        jobs: group,
        tier: tier || maxRisk(...jobs.map((job) => job.tier)),
        network: actions.some((action) => action.network),
        timeoutMs: deps.timeoutMs || CHECK_TIMEOUT_MS,
        runPack: deps.runPack || lifecycle.runPack,
      });
      if (!done.ok) {
        note("Run", false, done.error);
        return finish();
      }
      group.forEach((job, index) => answered.set(job, done.answers[index]));
    }
    const [probe, ...answers] = jobs.map((job) => answered.get(job));
    const there = new Set(probe.value?.functions || []);
    const absent = actions.filter((action) => !there.has(action.function) && !there.has("run"));
    note(
      "Code",
      probe.ok && !absent.length,
      probe.ok
        ? absent.length
          ? `it defines neither ${absent.map((action) => `${action.function}()`).join(", ")} nor run()`
          : pack.entry
        : probe.error,
    );
    answers.forEach((answer, index) => {
      const honest = ["needsInstall", "unsupported", "offline"].find((fact) => answer[fact]);
      const saved =
        answer.ok && answer.changes?.length
          ? moduleData.applyChanges(manifest.data, samples, answer.changes)
          : { ok: true };
      note(
        names[index],
        (answer.ok && saved.ok) || Boolean(honest),
        answer.ok ? saved.error || "answered" : answer.error,
      );
    });
    return finish();
  } catch (error) {
    note("Run", false, error?.message || error);
    return finish();
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 3 });
  }
}

/* ---------------------------------------------------------------- switch */

/**
 * Persist Enable through capabilities.json (same store as the Modules page)
 * and tell the kernel `module.toggle`, whose list a phone reads.
 * A kernel miss does not undo the desktop override.
 */
async function setEnabled(rootOrRoots, id, enabled, options = {}) {
  const roots = normalizeRoots(rootOrRoots);
  const wanted = String(id || "");
  const item = find(roots, wanted);
  if (!item) return { ok: false, id: wanted, error: `Module "${id}" was not found.` };
  let cap = { ok: false, error: "could not write config/capabilities.json" };
  if (roots.workspaceRoot)
    cap = capabilities.setEnabled(
      { workspaceRoot: roots.workspaceRoot },
      item.id,
      Boolean(enabled),
    );
  const name = item.packName;
  let kernel = null;
  if (typeof options.kernelToggle === "function" && name) {
    try {
      kernel = await options.kernelToggle(name, Boolean(enabled));
    } catch (error) {
      kernel = { ok: false, error: String(error && error.message ? error.message : error) };
    }
  }
  if (!cap.ok) {
    return {
      ok: false,
      id: item.id,
      name,
      enabled: Boolean(enabled),
      error: cap.error || "could not write config/capabilities.json",
      kernel,
    };
  }
  return {
    ok: true,
    id: item.id,
    name,
    enabled: Boolean(enabled),
    kernel: Boolean(kernel && kernel.ok !== false),
    kernelResult: kernel,
  };
}

/** What the kernel's list of modules holds: every module of this PC, the owner's own too. Data only, no code. */
function kernelRows(rootOrRoots) {
  return decorated(normalizeRoots(rootOrRoots)).map((item) => ({
    id: item.id,
    name: item.packName,
    title: item.title,
    version: item.version || "0.0.0",
    description: item.summary || item.description || "",
    permissions: item.permissions || [],
    risk: item.risk,
    origin: item.origin,
    enabled: item.enabled === true,
  }));
}

module.exports = {
  list,
  find,
  invoke,
  describeCall,
  report,
  dataChange,
  checkPack,
  setEnabled,
  kernelRows,
  enrichInput,
  pathsIn,
  prepareArgs,
  entryFile,
  inferRisk,
  inspectPythonInputs,
};
