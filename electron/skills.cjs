// FRIDAY · her own skills.
//
// Three kinds of skill live side by side (electron/skill-runtime.cjs says what each one is):
//   • native skills: real capabilities implemented here (web, files, system);
//   • code skills: folders with a skill.json and a skill.mjs, only ever run inside the sandbox;
//   • instruction skills: folders with a SKILL.md (the open standard), a method the model follows.
//
// What is installed, switched on and trusted is read from one place, the capability index and tool-lifecycle.cjs, so the
// registry, the Skills page and the brain all see the same thing. A shipped skill runs from the app folder and is never
// copied to be switched or run.
const fs = require("fs");
const path = require("path");

const { lazyModule } = require("./lazy-module.cjs");

// These load the first time a skill that needs them runs, not when this file is read: the browser, the sandbox and the
// document readers cost 60 to 90 ms each to compile, and most sessions never use most of them.
const browser = lazyModule(() => require("./browser.cjs"));
const sandbox = lazyModule(() => require("./sandbox.cjs"));
const documents = lazyModule(() => require("./document-extract.cjs"));
const tenderExtract = lazyModule(() => require("./tender-extract.cjs"));
const live = lazyModule(() => require("./browser-live.cjs"));
const capabilities = lazyModule(() => require("./capabilities.cjs"));
const lifecycle = lazyModule(() => require("./tool-lifecycle.cjs"));
const skillRuntime = lazyModule(() => require("./skill-runtime.cjs"));

function speakableBuiltinError(value) {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object") {
    const message = value.error || value.message || value.detail;
    if (typeof message === "string" && message.trim() && message !== "[object Object]") {
      return message.trim();
    }
  }
  const text = value == null ? "" : String(value);
  if (text && text !== "[object Object]") return text;
  return "skill failed";
}

/** FRIDAY's own program folder: what stands there shipped with her, however a caller names the root. */
const APP_FOLDER = path.resolve(__dirname, "..");

/** `{ appRoot, workspaceRoot }`, or a workspace path. */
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
  const root = rootOrRoots ? String(rootOrRoots) : null;
  return root && path.resolve(root) === APP_FOLDER
    ? { appRoot: root, workspaceRoot: null }
    : { appRoot: null, workspaceRoot: root };
}

/* ------------------------------------------------------------------ built-in */

// `capabilityId` is the listing on the Skills page; its switch in config/capabilities.json is the switch of the skill.
const BUILTIN = [
  {
    id: "web.search",
    capabilityId: "skills/core/web.search",
    name: "Web search",
    summary: "Search the web and return ranked results with snippets.",
    category: "web",
    capabilities: ["web.access"],
    risk: "safe",
    inputs: ["query", "limit"],
  },
  {
    id: "web.read",
    capabilityId: "skills/core/web.read",
    name: "Read a page",
    summary: "Open a URL and return its readable text and links.",
    category: "web",
    capabilities: ["web.access"],
    risk: "safe",
    inputs: ["url", "render"],
  },
  {
    id: "web.download",
    capabilityId: "skills/system/web.download",
    name: "Download a file",
    summary: "Download a file from the web into the workspace downloads folder.",
    category: "web",
    capabilities: ["web.access", "fs.write"],
    risk: "write",
    inputs: ["url", "name"],
  },
  {
    id: "project.summarise",
    capabilityId: "skills/system/project.summarise",
    name: "Summarise the workspace",
    summary: "Count and describe what currently lives in the FRIDAY workspace.",
    category: "project",
    capabilities: ["fs.read"],
    risk: "safe",
    inputs: [],
  },
  {
    id: "file.organise",
    capabilityId: "skills/system/file.organise",
    name: "Organise a folder",
    summary: "Group loose files in a folder into typed subfolders.",
    category: "files",
    capabilities: ["fs.write"],
    risk: "write",
    inputs: ["folder", "dryRun"],
  },
  {
    id: "system.report",
    capabilityId: "skills/system/system.report",
    name: "System report",
    summary: "Report CPU, memory, platform and uptime of this machine.",
    category: "system",
    capabilities: ["system.read"],
    risk: "safe",
    inputs: [],
  },
  {
    id: "sandbox.run",
    capabilityId: "skills/system/sandbox.run",
    // It runs programs, so like every such action it is off until the owner turns it on.
    shipsOff: true,
    name: "Run code safely",
    summary: "Execute Node or Python code in an isolated sandbox and return its output.",
    category: "developer",
    capabilities: ["sandbox.exec"],
    risk: "exec",
    inputs: ["code", "language", "allowNetwork"],
  },
  {
    id: "docs.extract",
    capabilityId: "skills/core/docs.extract",
    name: "Extract document text",
    summary: "Read real text and rows out of CSV, XLSX, DOCX and text-based PDFs.",
    category: "documents",
    capabilities: ["fs.read", "web.access"],
    risk: "safe",
    inputs: ["path", "filename", "text", "url", "prompt"],
  },
  {
    id: "tender.read",
    capabilityId: "skills/core/tender.read",
    name: "Read a tender",
    summary:
      "Extract stated tender/RFP clauses (scope, eligibility, deadline, BOQ) from a document or URL.",
    category: "documents",
    capabilities: ["fs.read", "web.access"],
    risk: "safe",
    inputs: ["path", "url", "filename", "text", "prompt"],
  },
];

const TYPE_FOLDERS = {
  images: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico"],
  documents: [".pdf", ".doc", ".docx", ".txt", ".md", ".rtf", ".odt"],
  archives: [".zip", ".7z", ".rar", ".tar", ".gz"],
  code: [".ts", ".tsx", ".js", ".jsx", ".py", ".cjs", ".mjs", ".json", ".yaml", ".yml"],
  models: [".gguf", ".safetensors", ".bin", ".onnx", ".pt"],
  media: [".mp3", ".wav", ".mp4", ".mkv", ".mov"],
};

function extractUrl(text) {
  const match = String(text || "").match(/https?:\/\/[^\s<>"']+/i);
  return match ? match[0] : "";
}

function looksLikePath(text) {
  const value = String(text || "").trim();
  if (!value || value.length > 400 || extractUrl(value) || /[\n\r]/.test(value)) return false;
  return /[\\/]/.test(value) || /\.[a-z0-9]{1,8}$/i.test(value);
}

function enrichBuiltin(skill, raw, workspaceRoot) {
  // Reuse the catalog tool mapper so chat/agent `{ prompt }` fills query/url/path.
  const tools = require("./tools.cjs");
  return tools.enrichInput({ inputs: skill.inputs || [] }, raw, workspaceRoot);
}

async function fetchBytes(url) {
  const response = await live.sessionFetch(url, { redirect: "follow" });
  if (!response || !response.ok) {
    const status = response && response.status != null ? response.status : "offline";
    throw new Error(`request failed [${status}]`);
  }
  return Buffer.from(await response.arrayBuffer());
}

function filenameFromUrl(url, fallback) {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "");
    return name || fallback;
  } catch {
    return fallback;
  }
}

async function loadDocument(input) {
  let bytes = input.bytes || null;
  let text = input.text ? String(input.text) : "";
  let filename = String(input.filename || input.path || "");
  const filePath = String(input.path || "").trim();
  const url = String(input.url || extractUrl(text) || "").trim();

  if (!bytes && filePath && fs.existsSync(filePath)) {
    bytes = fs.readFileSync(filePath);
    filename = filename || filePath;
  }

  if (!bytes && !url && looksLikePath(text) && fs.existsSync(text.trim())) {
    const found = text.trim();
    bytes = fs.readFileSync(found);
    filename = filename || found;
    text = "";
  }

  if (!bytes && url && /^https?:\/\//i.test(url)) {
    const nameHint = filename || filenameFromUrl(url, "download.bin");
    const binary =
      /\.(pdf|docx|xlsx|xlsm|csv|tsv)(\?|$)/i.test(url) ||
      /\.(pdf|docx|xlsx|xlsm|csv|tsv)$/i.test(nameHint);
    if (binary) {
      bytes = await fetchBytes(url);
      filename = nameHint;
      text = "";
    } else {
      const page = await browser.open(url, {
        render: Boolean(input.render),
        checkUrl: require("./toolkit-runtime.cjs").checkUrl,
      });
      if (page?.ok === false) return page;
      return {
        kind: "html",
        text: page.text || "",
        title: page.title || url,
        url: page.url || url,
        links: page.links || [],
        rows: [],
      };
    }
  }

  return documents.extractAsync({ filename, text, bytes });
}

/** A name in the downloads folder that no file has: "report.pdf", then "report (2).pdf". */
function freeDownloadName(root, url, wanted) {
  const name =
    path
      .basename(String(wanted || filenameFromUrl(url, "download.bin")))
      .replace(/[\\/:*?"<>|]/g, "_") || "download.bin";
  const paths = require("./friday-paths.cjs");
  paths.setRoot(root);
  const dir = paths.ensureDir("downloads");
  const { name: stem, ext } = path.parse(name);
  let free = name;
  for (let n = 2; fs.existsSync(path.join(dir, free)); n += 1) free = `${stem} (${n})${ext}`;
  return free;
}

async function runBuiltin(id, input, ctx) {
  const root = ctx.root;
  switch (id) {
    case "web.search":
      return browser.search(input.query || input.prompt, { limit: Number(input.limit) || 8 });
    case "web.read":
      return browser.open(input.url || extractUrl(input.prompt || input.text || ""), {
        checkUrl: require("./toolkit-runtime.cjs").checkUrl,
        render: Boolean(input.render),
      });
    case "web.download": {
      const url = String(input.url || extractUrl(input.prompt || ""));
      if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
      return browser.download(url, {
        checkUrl: require("./toolkit-runtime.cjs").checkUrl,
        root,
        name: freeDownloadName(root, url, input.name),
      });
    }
    case "project.summarise": {
      if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
      const entries = fs.readdirSync(root, { withFileTypes: true });
      const folders = entries.filter((e) => e.isDirectory()).map((e) => e.name);
      const counts = {};
      for (const name of folders) {
        try {
          counts[name] = fs.readdirSync(path.join(root, name)).length;
        } catch {
          counts[name] = 0;
        }
      }
      return {
        ok: true,
        root,
        folders: folders.length,
        files: entries.length - folders.length,
        counts,
      };
    }
    case "file.organise": {
      const folder = String(input.folder || "");
      if (!folder || !fs.existsSync(folder)) return { ok: false, error: "Folder not found." };
      const dryRun = input.dryRun !== false;
      const moved = [];
      const skipped = [];
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        const bucket =
          Object.keys(TYPE_FOLDERS).find((key) => TYPE_FOLDERS[key].includes(ext)) || "other";
        const to = path.join(folder, bucket, entry.name);
        const row = { from: entry.name, to: path.join(bucket, entry.name) };
        if (dryRun) {
          moved.push(row);
          continue;
        }
        // Never over a file that is there, and only what really moved is reported.
        if (fs.existsSync(to)) {
          skipped.push({ ...row, reason: "exists" });
          continue;
        }
        try {
          fs.mkdirSync(path.join(folder, bucket), { recursive: true });
          fs.renameSync(path.join(folder, entry.name), to);
          moved.push(row);
        } catch {
          skipped.push({ ...row, reason: "in use" });
        }
      }
      return { ok: true, dryRun, moved, ...(skipped.length ? { skipped } : {}) };
    }
    case "system.report": {
      const os = require("node:os");
      return {
        ok: true,
        platform: `${os.platform()} ${os.release()}`,
        arch: os.arch(),
        cpus: os.cpus().length,
        cpuModel: os.cpus()[0]?.model ?? "unknown",
        totalMemGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
        freeMemGb: Math.round((os.freemem() / 1024 ** 3) * 10) / 10,
        uptimeHours: Math.round((os.uptime() / 3600) * 10) / 10,
      };
    }
    case "sandbox.run":
      return sandbox.runIsolated({
        root,
        code: input.code,
        language: input.language === "python" ? "python" : "node",
        allowNetwork: Boolean(input.allowNetwork),
        timeoutMs: Number(input.timeoutMs) || 30000,
      });
    case "docs.extract": {
      try {
        const extracted = await loadDocument(input);
        if (extracted && extracted.ok === false) return extracted;
        return extracted?.error ? { ok: false, ...extracted } : { ok: true, ...extracted };
      } catch (error) {
        return { ok: false, error: String(error.message || error) };
      }
    }
    case "tender.read": {
      try {
        const extracted = await loadDocument(input);
        if (extracted && extracted.ok === false) return extracted;
        if (extracted?.error) return { ok: false, ...extracted };
        const body = String(extracted?.text || input.text || input.prompt || "");
        const tender = tenderExtract.extractTender(body);
        return {
          ok: true,
          kind: extracted?.kind || "text",
          text: tenderExtract.formatTenderExtract(tender),
          tender,
          sourceChars: tender.sourceChars,
          ...(extracted?.url ? { url: extracted.url } : {}),
        };
      } catch (error) {
        return { ok: false, error: String(error.message || error) };
      }
    }
    default:
      return { ok: false, error: `Unknown built-in skill: ${id}` };
  }
}

/* ------------------------------------------------------------------ registry */

const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const strings = (value, max, size) =>
  Array.isArray(value)
    ? value
        .filter((item) => typeof item === "string" && item.trim().length >= 2)
        .map((item) => item.trim().slice(0, size))
        .slice(0, max)
    : [];

const manifestCache = new Map();
/** What a skill's manifest says beyond the index row; read again only when the manifest changed. */
function detailsOf(item) {
  const hit = manifestCache.get(item.path);
  if (hit && hit.hash === item.manifestHash && hit.at === item.updatedAt) return hit.details;
  const manifest = skillRuntime.readSkillManifest(item.path) || {};
  const kind = skillRuntime.kindOf(manifest, namesIn(item.path));
  const details = {
    kind,
    capabilities: strings(manifest.capabilities, 40, 80),
    inputs: Array.isArray(manifest.inputs) ? manifest.inputs.map(String) : [],
    version: Number(manifest.version) || manifest.version || 1,
    author: String(manifest.author || "friday"),
    // Phrases that should reach this skill; a skill that holds several tools lists the topics of each here.
    triggers: strings(manifest.triggers, 80, 60),
    phrases: strings(manifest.phrases, 60, 160),
    parts: Array.isArray(manifest.parts)
      ? manifest.parts.filter((part) => part && part.id && part.name).slice(0, 60)
      : [],
    params: skillRuntime.paramsOf(manifest),
    examples: skillRuntime.examplesOf(manifest),
    private: manifest.private === true,
    ...(kind === "instructions" && typeof manifest.compute === "string"
      ? { compute: manifest.compute }
      : {}),
    ...(kind === "instructions" && Array.isArray(manifest.allowedTools)
      ? { asksFor: strings(manifest.allowedTools, 60, 120) }
      : {}),
    ...(manifest.license ? { license: String(manifest.license).slice(0, 200) } : {}),
  };
  if (manifestCache.size > 2000) manifestCache.clear();
  manifestCache.set(item.path, { hash: item.manifestHash, at: item.updatedAt, details });
  return details;
}

function namesIn(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

const bareId = (id) =>
  String(id || "")
    .split("#")[0]
    .split("/")
    .pop();

const rowsCache = new WeakMap();
/**
 * The skills of the capability index as rows, one per name, and the shipped listings of the native ones. The index hands
 * out the same list while nothing changed, so the rows are made once for it.
 */
function indexed(roots) {
  if (!roots.appRoot && !roots.workspaceRoot) return { rows: [], behind: [], shipped: new Map() };
  const { items } = capabilities.list(roots);
  const hit = rowsCache.get(items);
  if (hit) return hit;
  const own = items.filter((item) => item.tree === "skills");
  const seen = new Set(BUILTIN.map((skill) => skill.id));
  const rows = [];
  // A shipped one with the name of one of his is still found by its full id.
  const behind = [];
  // The owner's own skill of a name wins over a shipped one that stands in another folder.
  for (const origin of ["workspace", "app"])
    for (const item of own) {
      const id = bareId(item.id);
      if (item.origin !== origin) continue;
      if (seen.has(id)) {
        if (!BUILTIN.some((skill) => skill.id === id)) behind.push(rowOf(item));
        continue;
      }
      seen.add(id);
      rows.push(rowOf(item));
    }
  const made = {
    rows: rows.sort((a, b) => (a.capabilityId < b.capabilityId ? -1 : 1)),
    behind,
    shipped: new Map(own.filter((item) => item.origin === "app").map((item) => [item.id, item])),
  };
  rowsCache.set(items, made);
  return made;
}

function rowOf(item) {
  const details = detailsOf(item);
  return {
    id: bareId(item.id),
    capabilityId: item.id,
    name: item.name,
    summary: item.summary,
    description: item.description,
    category: item.category,
    risk: item.risk,
    ...details,
    ...(details.inputs.length ? {} : { inputs: item.inputs || [] }),
    enabled: item.enabled === true,
    builtin: false,
    origin: item.origin,
    segment: item.segment,
    dir: item.path,
    updatedAt: item.updatedAt,
    aliases: Array.isArray(item.aliases) ? item.aliases : [],
    keywords: item.keywords || [],
    ...(item.phrases?.length ? { phrases: item.phrases } : {}),
    ...Object.fromEntries(
      [
        "draft",
        "untested",
        "changedOnDisk",
        "changedReason",
        "warnings",
        "needs",
        "source",
        "language",
        "editable",
      ]
        .filter((key) => item[key] !== undefined && item[key] !== null)
        .map((key) => [key, item[key]]),
    ),
    // An instruction skill is text; each of its scripts is weighed when it is asked for (riskOf).
    ...(details.kind === "instructions" ? { risk: "safe" } : {}),
  };
}

/** The owner's switch of a native skill, or his word about those it took over; without one it is as it ships. */
function nativeOn(workspaceRoot, skill, item) {
  const record = workspaceRoot ? capabilities.readStateFile(workspaceRoot).value : {};
  const chosen = item ? capabilities.switchOf(item, record) : record?.[skill.capabilityId];
  if (typeof chosen === "boolean") return chosen;
  const ships = skill.shipsOff !== true;
  return item ? capabilities.inheritSwitch({ ...item, enabled: ships }, record).enabled : ships;
}

function nativeRow(roots, { shipsOff, ...skill }, item) {
  const details = item ? detailsOf(item) : null;
  return {
    description: item?.description || skill.summary,
    triggers: details?.triggers || [],
    phrases: details?.phrases || [],
    params: details?.params || skillRuntime.paramsOf(skill),
    examples: details?.examples || [],
    aliases: Array.isArray(item?.aliases) ? item.aliases : [],
    keywords: item?.keywords || [],
    ...skill,
    kind: "native",
    version: details?.version || 1,
    author: "friday-core",
    enabled: nativeOn(roots.workspaceRoot, { ...skill, shipsOff }, item),
    builtin: true,
    origin: "app",
    segment: skill.capabilityId.split("/")[1],
    dir: null,
  };
}

/** How a skill did, from the one run log: never from its own folder, and a skill that never ran says nothing. */
function withStats(rows, workspaceRoot) {
  const all = workspaceRoot ? require("./capability-runs.cjs").stats(workspaceRoot) : {};
  return rows.map((row) => {
    const found = all[row.capabilityId];
    const runs = Number(found?.uses) || 0;
    return {
      ...row,
      runs,
      failures: found?.success == null ? 0 : Math.round((runs * (100 - found.success)) / 100),
      ...(found || {}),
    };
  });
}

/** Every skill once: the native ones first, then what the capability index holds. */
function list(rootOrRoots) {
  const roots = normalizeRoots(rootOrRoots);
  const { rows, shipped } = indexed(roots);
  const native = BUILTIN.map((skill) => nativeRow(roots, skill, shipped.get(skill.capabilityId)));
  return { ok: true, skills: withStats([...native, ...rows], roots.workspaceRoot) };
}

/** One skill by its id, with or without its folder ("cal-date-time", "skills/core/cal-date-time"). */
function find(rootOrRoots, id) {
  const wanted = String(id || "").split("#")[0];
  if (!wanted) return null;
  const { skills } = list(rootOrRoots);
  return (
    skills.find((skill) => skill.capabilityId === wanted) ||
    (wanted.includes("/") ? null : skills.find((skill) => skill.id === wanted)) ||
    indexed(normalizeRoots(rootOrRoots)).behind.find((skill) => skill.capabilityId === wanted) ||
    capabilities.findByAlias(skills, wanted) ||
    null
  );
}

function read(rootOrRoots, id) {
  const skill = find(rootOrRoots, id);
  if (!skill) return fail("Skill not found.");
  if (skill.kind === "native") return { ok: true, skill, code: "" };
  let code = "";
  try {
    code = fs.readFileSync(
      path.join(skill.dir, skill.kind === "instructions" ? "SKILL.md" : "skill.mjs"),
      "utf8",
    );
  } catch {
    /* a manifest without code is still readable */
  }
  return { ok: true, skill, code };
}

/* ------------------------------------------------------------------- changes */

/**
 * Writes a skill of the owner's through the one installer: off, with the version it replaces kept. A name that is taken is
 * answered `{ ok: false, exists: true, suggestedId }` unless `replace` says so. The caller runs the check afterwards.
 */
function write(rootOrRoots, skill, options = {}) {
  const roots = normalizeRoots(rootOrRoots);
  if (!roots.workspaceRoot) return fail("No FRIDAY workspace is selected.");
  const body = isPlain(skill) ? skill : {};
  let pack = { ...body, tree: "skills" };
  if (body.kind === "instructions" && typeof body.skillMd === "string") {
    const made = skillRuntime.skillMdPack({
      text: body.skillMd,
      files: body.files || [],
      folderName: body.id || body.name,
    });
    if (!made.ok) return made;
    pack = { ...made.pack, ...(body.category ? { category: body.category } : {}) };
  }
  // A file the owner pasted is somebody's text; what he wrote in FRIDAY, or she learned with him, is his own.
  return capabilities.installPack(roots, pack, "skills", {
    replace: options.replace === true,
    provenance: body.pasted === true ? "import" : "user",
    source: { type: body.pasted === true ? "file" : "forge" },
    ...(options.reason ? { reason: options.reason } : {}),
  });
}

/** The capability id of a skill in the owner's workspace, or "". */
function ownId(rootOrRoots, id) {
  const skill = find(rootOrRoots, id);
  return skill && skill.origin === "workspace" ? skill.capabilityId : "";
}

function remove(rootOrRoots, id) {
  const roots = normalizeRoots(rootOrRoots);
  if (!roots.workspaceRoot) return fail("No FRIDAY workspace is selected.");
  const own = ownId(roots, id);
  if (!own)
    return fail(
      find(roots, id) ? "This skill ships with FRIDAY. Switch it off instead." : "Skill not found.",
    );
  return capabilities.uninstallPack(roots, own);
}

/** The version kept last, back in place and off: the caller runs the check, as for every change. */
function rollback(rootOrRoots, id) {
  const roots = normalizeRoots(rootOrRoots);
  const own = ownId(roots, id);
  if (!own) return fail("There is no older version of this skill.");
  const [last] = lifecycle.listVersions(own, roots).versions || [];
  return last
    ? lifecycle.restoreVersion(own, last.stamp, roots)
    : fail("There is no older version of this skill.");
}

/** The one switch: the row in config/capabilities.json that the Skills page writes too. */
function setEnabled(rootOrRoots, id, enabled) {
  const roots = normalizeRoots(rootOrRoots);
  if (!roots.workspaceRoot) return fail("No FRIDAY workspace is selected.");
  const skill = find(roots, id);
  if (!skill) return fail("Skill not found.");
  const done = capabilities.setEnabled(roots, skill.capabilityId, Boolean(enabled));
  return done?.ok === false ? done : { ok: true, skill: find(roots, skill.capabilityId) };
}

/** Tests a skill nobody has installed: from its code alone, or a whole pack. Nothing is written but the run folder. */
async function verifyCandidate(root, candidate) {
  const body = isPlain(candidate) ? candidate : {};
  const started = Date.now();
  const toolPack = require("./tool-pack.cjs");
  const files = [
    ...(body.code ? [{ path: "skill.mjs", data: Buffer.from(String(body.code), "utf8") }] : []),
    ...(typeof body.skillMd === "string"
      ? [{ path: "SKILL.md", data: Buffer.from(body.skillMd, "utf8") }]
      : []),
    ...(Array.isArray(body.files) ? body.files : []).flatMap((file) => {
      const name = toolPack.packRelative(file?.path);
      return name && !/^skill\.(?:mjs|json)$/i.test(name)
        ? [
            {
              path: name,
              data: Buffer.from(
                String(file.content ?? ""),
                file.encoding === "base64" ? "base64" : "utf8",
              ),
            },
          ]
        : [];
    }),
  ];
  const manifest = {
    ...(isPlain(body.manifest) ? body.manifest : {}),
    ...(body.skillMd ? { kind: "instructions" } : {}),
    ...(isPlain(body.sample) && Object.keys(body.sample).length
      ? { examples: [{ input: body.sample }] }
      : {}),
    ...(body.allowNetwork === true
      ? { capabilities: ["web.access"], permissions: ["network"] }
      : {}),
  };
  const derived = skillRuntime.derivedRisk(manifest, files);
  const result = await skillRuntime.checkPack(
    { manifest, files, entry: "skill.mjs", language: "js", derived },
    { root },
  );
  return {
    ...result,
    output: result.output || result.error || "",
    derivedRisk: derived,
    ms: Date.now() - started,
  };
}

/* ----------------------------------------------------------------------- run */

/** The names a skill says it still needs: its own `needs`, or the declared inputs its refusal speaks of. */
function neededInputs(skill, value, missing = []) {
  const said = [value?.needsInput, value?.needs, value?.missing].find(Array.isArray);
  if (said) return said.map(String).slice(0, 12);
  if (missing.length) return missing;
  const text = String(value?.error || "");
  return Object.keys(skill.params?.properties || {})
    .filter((name) => name.length > 2 && new RegExp(`(?<![\\w])${name}(?![\\w])`).test(text))
    .slice(0, 12);
}

/**
 * The input as a run gets it: declared fields in their own type and with their defaults, and the words of the request
 * beside them. A field that is not given is named; whether that ends the run is for the skill to say, because most of them
 * read the sentence too.
 */
function prepareInput(skill, input) {
  const given = isPlain(input) ? { ...input } : {};
  const schema = skill.params;
  if (!isPlain(schema?.properties)) return { input: given, missing: [], errors: [] };
  const known = Object.fromEntries(
    Object.entries(given).filter(([key]) => Object.hasOwn(schema.properties, key)),
  );
  const checked = require("./tools.cjs").validateArgs(schema, known);
  const missing = (Array.isArray(schema.required) ? schema.required : []).filter(
    (key) => checked.value[key] === undefined || checked.value[key] === "",
  );
  const errors = checked.errors.filter((line) => !/ is required$/.test(line));
  return { input: { ...given, ...checked.value }, missing, errors };
}

/** Asked by the id of a small skill it took over, a big one answers with that part of itself. */
function asPart(skill, id, input) {
  const old = bareId(id);
  const known = old !== skill.id && skill.parts?.some((part) => part.id === old);
  return known && isPlain(input) && input.part === undefined ? { ...input, part: old } : input;
}

/** Today on this PC, as YYYY-MM-DD: which year's rules hold and how long is left are counted from it. */
function localDay(now = new Date()) {
  const two = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/**
 * The method of an instruction skill. One that names a `compute` script gets its arithmetic done beside it: the script runs
 * in the sandbox on the typed inputs and the words of the request, and what it says stands under `computed`. Only a script
 * that touches nothing (tier safe) runs without being asked for.
 */
async function openMethod(skill, pack, input, root) {
  const opened = skillRuntime.openInstructions(pack, input);
  if (!opened.ok || input.section || input.reference || !skill.compute) return opened;
  const { prompt, budget: _budget, previous: _previous, part, ...rest } = input;
  if (!prompt && !Object.keys(rest).length) return opened;
  if (skillRuntime.scriptRisk(pack.files, skill.compute) !== "safe") return opened;
  const done = await skillRuntime.compute(
    pack,
    skill.compute,
    { today: localDay(), ...input },
    { root },
  );
  return { ...opened, value: { ...opened.value, ...(part ? { part } : {}), computed: done } };
}

/** The tier of exactly this call: a script of an instruction skill has its own, opening the method is only reading. */
function riskOf(rootOrRoots, id, input = {}) {
  return callRisk(find(rootOrRoots, id), input);
}

function callRisk(skill, input) {
  if (!skill) return "exec";
  if (skill.kind !== "instructions")
    return ["safe", "write", "exec"].includes(skill.risk) ? skill.risk : "exec";
  if (!input?.script) return "safe";
  const pack = lifecycle.loadPack(skill.dir, "skills");
  return pack.ok ? skillRuntime.scriptRisk(pack.files, String(input.script)) : "exec";
}

/**
 * Runs any skill: a native one here, code in the sandbox, a method by opening the part that was asked for. The gate is the
 * caller's (it weighs `riskOf`). An answer of `{ok:false}` from the skill itself is a refusal and never an answer: `ok` is
 * false, `needsInput` names what was missing, and `value` keeps what it said. `ctx.onRun(entry)` hears how each run ended.
 */
async function invoke(rootOrRoots, id, input = {}, ctx = {}) {
  const started = Date.now();
  const roots = normalizeRoots(rootOrRoots);
  const workspace = roots.workspaceRoot || roots.appRoot;
  const skill = find(roots, id);
  const risk = skill ? callRisk(skill, input) : null;
  const finish = (result) => {
    const out = {
      ...result,
      id: skill?.id || String(id || ""),
      ...(skill
        ? {
            capabilityId: skill.capabilityId,
            kind: skill.kind,
            risk,
            // What a skill gives back is data; only a method the owner switched on is guidance.
            untrusted: result.value?.kind !== "instructions",
            ...(skill.private || result.value?.private === true ? { private: true } : {}),
          }
        : {}),
      ms: Date.now() - started,
    };
    if (skill && typeof ctx.onRun === "function") {
      try {
        ctx.onRun({
          at: started,
          id: skill.capabilityId,
          tree: "skills",
          action: input?.script ? "script" : null,
          risk,
          decision: ctx.decision ?? null,
          trigger: ctx.trigger ?? null,
          ok: out.ok,
          ms: out.ms,
          error: out.ok ? null : out.error,
          ...(out.ok ? {} : { failure: require("./tools.cjs").failureClass(out) }),
          private: out.private === true,
        });
      } catch {
        /* a listener never breaks a run */
      }
    }
    return out;
  };
  if (!skill) return finish(fail("Skill not found."));
  if (!skill.enabled && !ctx.allowDisabled)
    return finish(
      fail(
        skill.changedReason || (skill.draft ? "This skill has no code yet." : "Skill is disabled."),
        {
          disabled: true,
          ...(skill.changedOnDisk ? { changed: true } : {}),
          ...(skill.draft ? { draft: true } : {}),
        },
      ),
    );
  try {
    if (skill.kind === "native") {
      const args = enrichBuiltin(skill, input || {}, workspace);
      return finish(answerOf(skill, await runBuiltin(skill.id, args, { root: workspace, ...ctx })));
    }
    const may = lifecycle.mayRun(
      { appRoot: roots.appRoot, workspaceRoot: roots.workspaceRoot },
      skill.capabilityId,
      { allowDisabled: ctx.allowDisabled === true, test: ctx.test === true },
    );
    if (!may.ok) {
      const why = ["changed", "untested", "draft", "disabled"].filter((key) => may[key] === true);
      return finish(fail(may.error, Object.fromEntries(why.map((key) => [key, true]))));
    }
    if (skill.kind === "instructions") {
      if (input?.script)
        return finish(await skillRuntime.runScript(may.pack, input, { root: workspace }));
      const asked = prepareInput(skill, input);
      return finish(
        await openMethod(
          skill,
          may.pack,
          asPart(skill, id, asked.errors.length ? input || {} : asked.input),
          workspace,
        ),
      );
    }
    const prepared = prepareInput(skill, input);
    if (prepared.errors.length)
      return finish(fail(`Bad input: ${prepared.errors.join("; ")}`, { invalid: true }));
    const result = await lifecycle.runPack({
      root: workspace,
      pack: may.pack,
      calls: [{ name: "run", input: asPart(skill, id, prepared.input), ctx: { action: "run" } }],
      timeoutMs: 60_000,
    });
    if (!result.ok || !result.result?.ok)
      return finish(
        fail(
          String(result.output || "The skill ended without an answer.")
            .trim()
            .slice(-800),
          {
            value: null,
            ...(result.timedOut ? { timedOut: true } : {}),
            ...(result.halted ? { halted: true } : {}),
          },
        ),
      );
    return finish(answerOf(skill, result.result.value ?? null, prepared.missing));
  } catch (error) {
    return finish(fail(speakableBuiltinError(error)));
  }
}

/** What a skill answered, told apart from its refusal. */
function answerOf(skill, value, missing = []) {
  if (!isPlain(value) || value.ok !== false) return { ok: true, value };
  const needs = neededInputs(skill, value, missing);
  const facts = Object.fromEntries(
    ["offline", "unsupported", "needsInstall", "timedOut", "halted"]
      .filter((key) => value[key])
      .map((key) => [key, value[key]]),
  );
  return fail(speakableBuiltinError(value), {
    value,
    // Not a fault of the skill: the request was not for it, or it lacked something.
    ...(skill.kind === "native" ? {} : { refused: true, invalid: true }),
    ...(needs.length ? { needsInput: needs } : {}),
    ...facts,
  });
}

module.exports = {
  BUILTIN,
  list,
  find,
  read,
  write,
  remove,
  rollback,
  setEnabled,
  riskOf,
  invoke,
  verifyCandidate,
};
