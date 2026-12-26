// FRIDAY · the life of an added (workspace) capability after it is installed: a tool, skill, plugin, agent, workflow or
// module.
//
// capabilities.installPack stays the one writer and capabilities.markVerified the one judge. This module
// holds what they and the runtimes share, and what the pages ask for:
//
//   run        one sandbox layout for the check and for every run (runPack): the whole pack is copied beside
//              the harness, so a helper or data file that passed the check is there when it runs.
//   pin        the hash of what the check really tested, kept in FRIDAY's own record (capability-trust.cjs) and
//              compared with the bytes about to run (mayRun, diskState).
//   versions   the version a change replaces is kept (newest five) and can be put back.
//   read, export, duplicate, a sample of each kind.
//   settings   a tool's own plain settings, and keys: one key for one https host, used only by the broker
//              here in the main process. The sandboxed code asks for a request and never sees the key.
//
// What differs between the kinds stands in capability-kinds.cjs. `ctx` is `{ appRoot, workspaceRoot, keyRoot? }`, or a
// workspace path. Nothing here throws at a caller.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const { lazyModule } = require("./lazy-module.cjs");
const toolPack = require("./tool-pack.cjs");
const kinds = require("./capability-kinds.cjs");
const trust = require("./capability-trust.cjs");
const safeWrite = require("./safe-write.cjs");
const archiveSafe = require("./archive-safe.cjs");

const capabilities = lazyModule(() => require("./capabilities.cjs"));
const sandbox = lazyModule(() => require("./sandbox.cjs"));

const KEEP_VERSIONS = 5;
const TEXT_LIMIT = 256 * 1024;
const NO_CODE = kinds.KINDS.tools.noCode;
const nounOf = (id) => kinds.kindOf(id)?.noun || "item";
const changedText = (noun) =>
  `This ${noun} changed since it was checked. Test it again before it can run.`;
const unpinnedText = (noun) =>
  `This ${noun} was checked by an earlier FRIDAY. Test it once more, so FRIDAY can notice when its files change.`;
const untestedText = (noun) =>
  `This ${noun} was put here without FRIDAY, so nobody has checked it. Test it before it can run.`;
const waitingText = (noun) => `This ${noun} waits for its check. Test it before it can run.`;
const CHANGED = changedText("tool");
const UNPINNED = unpinnedText("tool");

const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const messageOf = (error) => String(error?.message || error);

function rootsOf(ctx) {
  if (typeof ctx === "string") return { appRoot: null, workspaceRoot: ctx, keyRoot: ctx };
  const workspaceRoot = ctx?.workspaceRoot || ctx?.root || null;
  return { appRoot: ctx?.appRoot || null, workspaceRoot, keyRoot: ctx?.keyRoot || workspaceRoot };
}

const plainId = (id) => String(id || "").split("#")[0];

function readJson(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    return isPlain(value) ? value : null;
  } catch {
    return null;
  }
}

const manifestIn = (dir, tree = "tools") => kinds.manifestIn(dir, tree).manifest;

/** The workspace folder of an added item of any kind, or null. */
function addedDir(roots, id) {
  if (!roots.workspaceRoot || !kinds.isPackId(id)) return null;
  const dir = capabilities.packPath(roots.workspaceRoot, id);
  return dir && fs.existsSync(dir) ? dir : null;
}

/* ------------------------------------------------------------------- pin */

/**
 * Everything a run or a check needs, read once: `{ ok, id, tree, dir, manifest, files, entry, language, sha256, derived,
 * draft }`. An entry that leaves the pack, a link, or a dependency folder nobody can read is refused here, for every kind.
 */
function loadPack(dir, tree = "tools", id = "") {
  const kind = kinds.KINDS[tree];
  if (!kind) return fail("That is not a capability FRIDAY can read.");
  const found = kinds.manifestIn(dir, tree);
  const { manifest } = found;
  if (!manifest) return fail(`This ${kind.noun} has no readable ${kind.write}.`);
  const bad = tree === "tools" ? "" : kinds.entryProblem(manifest.entry);
  if (bad) return fail(bad.replace(", so nothing was written.", "."));
  const read = toolPack.readPackFiles(dir, { tree, manifest: found.name });
  if (!read.ok) return read;
  // What was read as the manifest must be hashed as it stands: a SKILL.md is its instructions too.
  const files = kinds.isSkillText(found.name)
    ? [{ path: found.name, data: Buffer.from(found.raw, "utf8") }, ...read.files]
    : read.files;
  const names = new Set(files.map((file) => file.path));
  const entry = kinds.entryOf(tree, manifest, names);
  return {
    ok: true,
    id,
    tree,
    dir,
    manifest,
    files,
    entry,
    language: /\.pyw?$/i.test(entry || String(manifest.entry || "")) ? "python" : "js",
    sha256: toolPack.packHash(manifest, files, { tree }),
    derived: kinds.deriveRisk(tree, files, manifest),
    draft:
      manifest.draft === true || (tree !== "tools" && !entry && !kind.hasWork(manifest, files)),
  };
}

/**
 * Why an added item may not run as it is, or "". Only FRIDAY's own record counts: the row that names the exact hash that
 * passed, or that the owner switched on. What the manifest says about a check is its author's word.
 */
function pinProblem(manifest, sha256, { row = null, noun = "tool" } = {}) {
  if (trust.isTrusted(row, sha256)) return "";
  if (trust.wasTrusted(row)) return changedText(noun);
  if (row) return row.error || waitingText(noun);
  const check = isPlain(manifest?.verification) ? manifest.verification : {};
  return check.status === "verified" && !check.sha256 ? unpinnedText(noun) : untestedText(noun);
}

const stateCache = new Map();
/** A cheap stamp of every file below an item's folder; a change of any of them reads it again. */
function stampOf(dir) {
  const parts = [];
  const top = fs.statSync(dir);
  if (top.isFile()) return `${dir}:${top.size}:${top.mtimeMs}:${top.ctimeMs}`;
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") {
        parts.push(entry.name);
        continue;
      }
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isSymbolicLink()) parts.push(`${full}@`);
      else if (entry.isFile() && parts.length < 2000) {
        const stat = fs.statSync(full);
        parts.push(`${full}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`);
      }
    }
  };
  walk(dir);
  return parts.join("|");
}

/** What the files of an item say, read again only when one of them changed. */
function diskFacts(dir, tree) {
  const stamp = stampOf(dir);
  const hit = stateCache.get(dir);
  if (hit && hit.stamp === stamp) return hit.facts;
  const pack = loadPack(dir, tree);
  const manifest = pack.ok ? pack.manifest : manifestIn(dir, tree) || {};
  const facts = {
    manifest,
    sha256: pack.ok ? pack.sha256 : "",
    error: pack.ok ? "" : pack.error,
    derived: pack.ok ? pack.derived : "exec",
    draft: pack.ok ? pack.draft : manifest.draft === true,
    language: pack.ok ? pack.language : toolPack.languageOf(manifest),
    warnings: toolPack.scanDescriptions(manifest),
    views: new Map(),
  };
  if (stateCache.size > 2000) stateCache.clear();
  stateCache.set(dir, { stamp, facts });
  return facts;
}

/**
 * What the disk and FRIDAY's record say about an added item now, for the listing and the gate:
 * `{ derived, problem, draft, untested, changed, language, source, installedAt, warnings, sha256 }`. The same object comes
 * back while neither changed.
 */
function diskState(dir, { id = "", workspaceRoot = null } = {}) {
  const tree = kinds.treeOf(id) || "tools";
  const noun = nounOf(tree);
  try {
    const facts = diskFacts(dir, tree);
    const row = id ? trust.trustOf(workspaceRoot, id) : null;
    const key = JSON.stringify([id, row]);
    const known = facts.views.get(key);
    if (known) return known;
    const { manifest } = facts;
    const problem = facts.error || pinProblem(manifest, facts.sha256, { row, noun });
    const state = {
      derived: facts.derived,
      problem,
      draft: facts.draft,
      untested: Boolean(problem) && !facts.error && !trust.wasTrusted(row),
      changed: Boolean(problem) && (Boolean(facts.error) || trust.wasTrusted(row)),
      language: facts.language,
      source: publicSource(row?.source),
      installedAt: Number(manifest.installedAt) || 0,
      // Read from the words themselves, so a tool switched on without a test shows its warning too.
      warnings: row?.check?.warningsCleared === true ? [] : facts.warnings,
      sha256: facts.sha256,
    };
    if (facts.views.size > 8) facts.views.clear();
    facts.views.set(key, state);
    return state;
  } catch (error) {
    return {
      derived: "exec",
      problem: messageOf(error),
      draft: false,
      untested: false,
      changed: true,
      language: "js",
      source: null,
      installedAt: 0,
      warnings: [],
      sha256: "",
    };
  }
}

/**
 * May this item run now, and with which bytes? `{ ok: true, pack, manifest, dir, item }` or a plain reason with what it is
 * about (`disabled`, `changed`, `untested`, `draft`, `missing`). Every runtime asks this at each run and then runs
 * `pack.files`, so what was checked is what runs. `allowDisabled` lets a switched-off item run, never a changed or
 * untested one; `test` is the owner's own Test, which is how something untested becomes checked.
 */
function mayRun(ctx, id, { allowDisabled = false, test = false } = {}) {
  const roots = rootsOf(ctx);
  const itemId = capabilities.currentId(roots, plainId(id));
  const tree = kinds.treeOf(itemId);
  const noun = nounOf(itemId);
  const item = tree ? capabilities.getById(roots, itemId) : null;
  if (!item?.path) return fail(`This ${noun} was not found.`, { missing: true });
  const pack = loadPack(item.path, tree, itemId);
  const found = { manifest: pack.manifest, dir: item.path, item };
  if (!pack.ok) return fail(pack.error, { item, changed: true });
  if (pack.draft || (!pack.entry && !kinds.KINDS[tree].hasWork(pack.manifest, pack.files)))
    return fail(kinds.KINDS[tree].noCode, { ...found, draft: true });
  if (item.origin === "workspace" && !test) {
    const row = trust.trustOf(roots.workspaceRoot, itemId);
    const problem = pinProblem(pack.manifest, pack.sha256, { row, noun });
    if (problem)
      return fail(problem, {
        ...found,
        ...(trust.wasTrusted(row) ? { changed: true } : { untested: true }),
      });
  }
  if (!item.enabled && !allowDisabled && !test)
    return fail(`${item.name} is switched off. Turn it on first.`, { ...found, disabled: true });
  return { ok: true, pack, ...found };
}

const SOURCE_TYPES = new Set([
  "file",
  "folder",
  "zip",
  "git",
  "github",
  "url",
  "marketplace",
  "forge",
  "dialog",
  "duplicate",
  "template",
]);
/**
 * Where a tool came from, as the main process says (never the pack body): `{ type, url, ref, subfolder, sha256 }`. A url
 * is kept only as plain https, without a user name, password or query, so no token is ever stored with a tool.
 */
function cleanSource(source) {
  if (!isPlain(source) || !SOURCE_TYPES.has(source.type)) return null;
  const out = { type: source.type };
  try {
    const url = new URL(String(source.url || ""));
    // A pack address that needs its query is not the same address without it, and the query may hold a token: neither is kept.
    if (url.protocol === "https:" && !(source.type === "url" && url.search))
      out.url = `https://${url.host}${url.pathname}`;
  } catch {
    /* no address to remember */
  }
  for (const key of ["ref", "subfolder", "sha256"]) {
    const value = String(source[key] || "").replace(/\\/g, "/");
    if (value && value.length <= 200 && /^[\w./@+-]+$/.test(value) && !value.includes(".."))
      out[key] = value;
  }
  return out;
}
const publicSource = (source) => cleanSource(source);

/**
 * The public address a manifest gives as its home (`github`, `repository`), as a place to look for a newer version when
 * FRIDAY did not fetch the item from anywhere herself. Only looked at when the owner asks for an update, and whatever
 * comes from it is shown, tested and undoable like every update.
 */
function homeOf(manifest) {
  for (const said of [manifest?.github, manifest?.repository, manifest?.homepage]) {
    const text = String((isPlain(said) ? said.url : said) || "").replace(/^git\+/, "");
    const match =
      /^(?:https:\/\/github\.com\/)?([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(text) || null;
    if (match) return { type: "github", url: `https://github.com/${match[1]}/${match[2]}` };
  }
  return null;
}

/* ------------------------------------------------------------------- run */

const BROKER_WAIT_MS = 65_000;

const NODE_RUNNER = `import { createRequire, syncBuiltinESMExports } from "node:module";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import dgram from "node:dgram";
import dns from "node:dns";
import net from "node:net";
// The run folder as it was given (its short Windows name included): Node's own write limit is on exactly that path.
const here = existsSync(join(process.cwd(), "input.json")) ? process.cwd() : dirname(fileURLToPath(import.meta.url));
const job = JSON.parse(readFileSync(join(here, "input.json"), "utf8"));
rmSync(join(here, "input.json"), { force: true });
const home = join(here, "pack");
mkdirSync(home, { recursive: true });
for (const file of job.files) {
  const target = join(home, ...file.path.split("/"));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, Buffer.from(file.data, "base64"));
}
if (!job.files.some((file) => file.path === "package.json"))
  writeFileSync(join(home, "package.json"), JSON.stringify({ type: job.type }));
if (!job.network) {
  const refuse = () => { throw Object.assign(new Error(job.noNetwork), { code: "EACCES" }); };
  const shut = (holder, name) => { try { Object.defineProperty(holder, name, { value: refuse, writable: false, configurable: false }); } catch { /* not there */ } };
  shut(net.Socket.prototype, "connect");
  shut(net.Server.prototype, "listen");
  for (const name of ["bind", "connect", "send"]) shut(dgram.Socket.prototype, name);
  for (const holder of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype])
    for (const name of Object.getOwnPropertyNames(holder)) if (/^(?:lookup|resolve|reverse)/.test(name)) shut(holder, name);
  globalThis.fetch = async () => refuse();
  // An ES module takes these by name, from a copy made before they were shut.
  syncBuiltinESMExports();
}
let adapter = null;
if (job.adapter) {
  // The runtime's own way to start this kind of pack (a plugin's hook, a module's tools).
  writeFileSync(join(here, "adapter.mjs"), job.adapter);
  adapter = await import(pathToFileURL(join(here, "adapter.mjs")).href);
}
let asked = 0;
const secrets = {
  fetch: async (id, url, options = {}) => {
    if (!job.broker) return job.noBroker;
    const n = (asked += 1);
    const body = options.body;
    const line = JSON.stringify({ id, url, options: { ...options, body: body == null || typeof body === "string" ? body : JSON.stringify(body) } });
    writeFileSync(join(here, "broker", "req-" + n + ".tmp"), line);
    renameSync(join(here, "broker", "req-" + n + ".tmp"), join(here, "broker", "req-" + n + ".json"));
    const answer = join(here, "broker", "res-" + n + ".json");
    for (const until = Date.now() + ${BROKER_WAIT_MS}; Date.now() < until; ) {
      if (existsSync(answer)) return JSON.parse(readFileSync(answer, "utf8"));
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return { ok: false, timedOut: true, error: "FRIDAY did not answer the request in time." };
  },
};
const contextOf = (ctx) => (job.secrets ? { ...ctx, secrets } : ctx);
const environmentOf = (value) => value && typeof value === "object" && value.ok === false
  ? value.needsInstall ? "needsInstall" : value.unsupported ? "unsupported" : value.offline ? "offline" : ""
  : "";
try {
  const file = join(home, job.entry);
  const isModule = !job.entry.endsWith(".cjs");
  const mod = isModule ? await import(pathToFileURL(file).href) : createRequire(file)(file);
  const kept = isModule ? mod.default : null;
  const plain = job.method === "run" ? [mod?.run, kept?.run, kept, mod] : [mod?.[job.method], kept?.[job.method]];
  const run = adapter ? (input, ctx) => adapter.call(kept && !Object.keys(mod).some((name) => name !== "default") ? kept : mod, input, ctx, job) : plain.find((one) => typeof one === "function") ?? null;
  const environment = {};
  let value = null;
  if (job.mode === "load") {
    if (!mod || (typeof mod !== "object" && typeof mod !== "function") || (isModule && !Object.keys(mod).length)) throw new Error("entry file exported nothing");
  } else if (job.mode === "self-test") {
    const named = mod && typeof mod[job.selfTest.export] === "function" ? mod[job.selfTest.export] : typeof kept?.[job.selfTest.export] === "function" ? kept[job.selfTest.export] : run;
    if (!named) throw new Error("pack declares a self-test but exports no runnable function");
    value = (await named(job.selfTest.input, contextOf(job.calls[0].ctx))) ?? null;
  } else {
    if (!run) throw new Error(job.noun + " does not export " + job.method + "(input, ctx)");
    const failed = [];
    const answers = {};
    for (const call of job.calls) {
      const answer = (await run(call.input, contextOf(call.ctx))) ?? null;
      answers[call.name] = answer;
      if (job.mode !== "actions" || !answer || typeof answer !== "object" || answer.ok !== false) continue;
      const honest = environmentOf(answer);
      if (honest) environment[call.name] = honest;
      else failed.push(call.name + ": " + String(answer.error || "answered ok:false").slice(0, 200));
    }
    if (failed.length) throw new Error(job.noun + " actions failed their own example: " + failed.join("; "));
    value = job.mode === "actions" ? answers : answers[job.calls[0].name];
  }
  writeFileSync(join(here, "result.json"), JSON.stringify({ ok: true, value, environment }));
  // The answer is written: a timer or a kept connection the tool left open does not hold the run any longer.
  process.stdout.write(job.mode === "run" ? job.noun + " finished\\n" : job.noun + " actions answered\\n", () => process.exit(0));
} catch (error) {
  console.error(String((error && error.stack) || error));
  process.exit(1);
}
`;

const PYTHON_RUNNER = `import base64, importlib.util, inspect, asyncio, json, os, sys, time, traceback
here = os.path.dirname(os.path.abspath(__file__))
# Print and answer in UTF-8 whatever the PC's own code page is.
for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
with open(os.path.join(here, "input.json"), encoding="utf-8") as f:
    job = json.load(f)
os.remove(os.path.join(here, "input.json"))
home = os.path.join(here, "pack")
os.makedirs(home, exist_ok=True)
for item in job["files"]:
    target = os.path.join(home, *item["path"].split("/"))
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with open(target, "wb") as f:
        f.write(base64.b64decode(item["data"]))

if not job["network"]:
    import socket
    LOCAL = ("127.0.0.1", "::1", "localhost")
    def guard(name):
        real = getattr(socket.socket, name)
        def call_it(self, *args):
            where = args[-1] if args else None
            # A pair of sockets of this very process (asyncio on Windows) stays on this PC.
            if isinstance(where, tuple) and where and where[0] not in LOCAL:
                raise PermissionError(job["noNetwork"])
            return real(self, *args)
        setattr(socket.socket, name, call_it)
    for name in ("connect", "connect_ex", "sendto"):
        guard(name)
    look_up = socket.getaddrinfo
    def getaddrinfo(host, *args, **kwargs):
        if host not in (None, "") and host not in LOCAL:
            raise PermissionError(job["noNetwork"])
        return look_up(host, *args, **kwargs)
    socket.getaddrinfo = getaddrinfo

def plain(value):
    # JSON has no NaN or Infinity: they become null, so one odd number never loses the whole answer.
    if isinstance(value, float) and (value != value or value in (float("inf"), float("-inf"))):
        return None
    if isinstance(value, dict):
        return {str(key): plain(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [plain(item) for item in value]
    return value

class Secrets:
    asked = 0
    def ask(self, id, url, **options):
        if not job["broker"]:
            return job["noBroker"]
        Secrets.asked += 1
        n = str(Secrets.asked)
        body = options.get("body")
        if body is not None and not isinstance(body, str):
            options["body"] = json.dumps(body)
        base = os.path.join(here, "broker")
        with open(os.path.join(base, "req-" + n + ".tmp"), "w", encoding="utf-8") as f:
            json.dump({"id": id, "url": url, "options": options}, f)
        os.replace(os.path.join(base, "req-" + n + ".tmp"), os.path.join(base, "req-" + n + ".json"))
        answer = os.path.join(base, "res-" + n + ".json")
        until = time.time() + ${BROKER_WAIT_MS / 1000}
        while time.time() < until:
            if os.path.exists(answer):
                with open(answer, encoding="utf-8") as f:
                    return json.load(f)
            time.sleep(0.04)
        return {"ok": False, "timedOut": True, "error": "FRIDAY did not answer the request in time."}
    fetch = ask

def call(fn, value, ctx):
    ctx = dict(ctx)
    if job["secrets"]:
        ctx["secrets"] = Secrets()
    kinds = [p.kind for p in inspect.signature(fn).parameters.values()]
    takes = sum(k in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD) for k in kinds)
    out = fn(value, ctx) if takes > 1 or inspect.Parameter.VAR_POSITIONAL in kinds else fn(value)
    return asyncio.run(out) if inspect.iscoroutine(out) else out

try:
    sys.path.insert(0, home)
    spec = importlib.util.spec_from_file_location("friday_tool", os.path.join(home, *job["entry"].split("/")))
    mod = importlib.util.module_from_spec(spec)
    sys.modules["friday_tool"] = mod
    spec.loader.exec_module(mod)
    run = getattr(mod, job["method"], None)
    if job["adapter"]:
        space = {"__name__": "friday_adapter"}
        exec(compile(job["adapter"], "friday_adapter", "exec"), space)
        def run(value, ctx):
            return space["call_pack"](mod, value, ctx, job)
    if not callable(run):
        raise RuntimeError(job["noun"] + " does not define " + job["method"] + "(input)")
    answers, failed, environment = {}, [], {}
    for item in job["calls"] if job["mode"] != "load" else []:
        answer = call(run, item["input"], item["ctx"])
        answers[item["name"]] = answer
        if job["mode"] != "actions" or not isinstance(answer, dict) or answer.get("ok") is not False:
            continue
        honest = next((k for k in ("needsInstall", "unsupported", "offline") if answer.get(k)), "")
        if honest:
            environment[item["name"]] = honest
        else:
            failed.append(item["name"] + ": " + str(answer.get("error") or "answered ok:false")[:200])
    if failed:
        raise RuntimeError(job["noun"] + " actions failed their own example: " + "; ".join(failed))
    value = None if job["mode"] == "load" else answers if job["mode"] == "actions" else answers[job["calls"][0]["name"]]
    text = json.dumps({"ok": True, "value": plain(value), "environment": environment}, default=str, allow_nan=False)
    with open(os.path.join(here, "result.json"), "w", encoding="utf-8") as f:
        f.write(text)
    print(job["noun"] + " finished", flush=True)
    # The answer is written: a thread the tool left behind does not hold the run any longer.
    os._exit(0)
except BaseException:
    traceback.print_exc()
    sys.exit(1)
`;

/** The run folder that carries `mark` in its first line. runIsolated makes it before it returns its promise. */
function findRunDir(root, language, mark) {
  const base = path.join(root, "temporary", "processing");
  const file = language === "python" ? "main.py" : "main.mjs";
  for (const name of fs.readdirSync(base).filter((entry) => entry.startsWith("run-"))) {
    let fd = null;
    try {
      fd = fs.openSync(path.join(base, name, file), "r");
      const head = Buffer.alloc(mark.length);
      fs.readSync(fd, head, 0, head.length, 0);
      if (head.toString("utf8") === mark) return path.join(base, name);
    } catch {
      /* another run's folder, already going away */
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  }
  return null;
}

const MAX_BROKER_REQUESTS = 20;
const MAX_REQUEST_BYTES = 300 * 1024;

/**
 * Answers the key requests of one running tool: small files in its own run folder, read in order, one at a time, at most
 * 20 a run. Works the same in a container, which sees only that folder. Returns the function that ends it.
 */
function serveBroker(dir, handle) {
  const box = path.join(dir, "broker");
  fs.mkdirSync(box, { recursive: true });
  let next = 1;
  let busy = false;
  let ended = false;
  const step = async () => {
    if (busy || ended) return;
    busy = true;
    try {
      const file = path.join(box, `req-${next}.json`);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) return;
      let answer;
      if (next > MAX_BROKER_REQUESTS)
        answer = fail(`One run may use a key at most ${MAX_BROKER_REQUESTS} times.`);
      else if (!stat.isFile() || stat.size > MAX_REQUEST_BYTES)
        answer = fail("That request is too large.");
      else {
        try {
          answer = await handle(JSON.parse(fs.readFileSync(file, "utf8")));
        } catch (error) {
          answer = fail(messageOf(error));
        }
      }
      if (ended || !fs.lstatSync(box).isDirectory()) return;
      const part = path.join(box, `${crypto.randomBytes(8).toString("hex")}.part`);
      fs.writeFileSync(part, JSON.stringify(answer), { encoding: "utf8", flag: "wx" });
      fs.renameSync(part, path.join(box, `res-${next}.json`));
      next += 1;
    } catch {
      /* the run ended and its folder is going away */
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void step(), 40);
  return () => {
    ended = true;
    clearInterval(timer);
  };
}

/** The sandbox runs going on now. */
const runsNow = new Set();
const STOPPED = "Stop everything was pressed, so this run was stopped.";
const HALTED = "Stop everything is on, so nothing new is started.";
let halted = () => false;
/** Main says here whether Stop everything is on; while it is, no added item of any kind is started. */
function setHalted(read) {
  halted = typeof read === "function" ? read : () => false;
}

/**
 * Ends every sandbox run of an added item. `kill()` ends the processes; it is called again until each run has ended,
 * because one that was just starting has no process yet. Answers how many were stopped.
 */
function stopRuns(kill) {
  const stopping = [...runsNow];
  for (const run of stopping) run.stopped = true;
  const again = (left) => {
    if (!left || !stopping.some((run) => runsNow.has(run))) return;
    try {
      kill();
      sandbox.stopContainers();
    } catch {
      /* the run's own time limit still ends it */
    }
    setTimeout(() => again(left - 1), 250).unref?.();
  };
  if (stopping.length) again(40);
  else sandbox.stopContainers();
  return stopping.length;
}

/**
 * How Node reads the plain .js files of a tool that has no package.json of its own: CommonJS, or ES modules beside an ES
 * module entry. A mix of both is left to Node, which then looks into each file.
 */
function scriptKind(pack) {
  if (/\.cjs$/i.test(pack.entry)) return "commonjs";
  const kinds = new Set(
    pack.files
      .filter((file) => /\.js$/i.test(file.path))
      .map((file) => (toolPack.isModuleCode(file.data.toString("utf8")) ? "module" : "commonjs")),
  );
  return kinds.size > 1 ? undefined : ([...kinds][0] ?? "commonjs");
}

/**
 * The files of a skill as they are run: older skills define run() and never export it, so its entry gets the one line that
 * hands it out. Nothing else of the pack is touched, and the hash is of the files as they are.
 */
function runnableFiles(pack) {
  if (pack.tree !== "skills" || !/\.m?js$/i.test(pack.entry)) return pack.files;
  return pack.files.map((file) => {
    if (file.path !== pack.entry) return file;
    const code = file.data.toString("utf8");
    const defines =
      /(?:^|[;}\n])\s*(?:async\s+)?(?:function\s+run\s*\(|(?:const|let|var)\s+run\s*=)/.test(code);
    const exportsIt =
      /\bexport\s*(?:default\b|\{[^}]*\brun\b|(?:async\s+)?function\s+run\b|(?:const|let|var)\s+run\b)|\bexports\b/.test(
        code,
      );
    return defines && !exportsIt
      ? { path: file.path, data: Buffer.from(`${code}\nexport { run };\n`, "utf8") }
      : file;
  });
}

/**
 * Runs a loaded pack of any kind in the sandbox: `mode` "run" (one call), "actions" (every example, an {ok:false} fails),
 * "self-test" or "load". The bytes that run are the bytes in `pack.files`, so what was hashed is what runs.
 *   method     the exported function to call ("run"; an agent also has "plan")
 *   adapter    the runtime's own source that starts the pack: an ES module exporting `call(mod, input, ctx, job)`, or
 *              Python defining `call_pack(mod, input, ctx, job)`
 *   tier       holds the run to a lower tier than its code reads as (plan() only looks)
 *   writable   folders a safe run may write besides its own run folder (a plugin's data)
 *   broker     `broker(request)` answers a tool that declared a key; without one its request says that keys are not used
 */
async function runPack({
  root,
  pack,
  calls = [],
  mode = "run",
  method = "run",
  adapter = "",
  tier = "",
  writable = [],
  selfTest = null,
  timeoutMs,
  broker,
}) {
  const tree = pack.tree || "tools";
  const noun = nounOf(tree);
  const language = pack.language === "python" ? "python" : "node";
  if (!pack.entry) return { ok: false, output: `This ${noun} has no code to run.`, result: null };
  if (halted()) return { ok: false, halted: true, output: HALTED, result: null };
  const declares = secretsOf(pack.manifest).length > 0;
  const network = kinds.KINDS[tree].network(pack.manifest);
  const held = TIERS.indexOf(tier) >= 0 && TIERS.indexOf(tier) < TIERS.indexOf(pack.derived);
  const mark = `${language === "python" ? "#" : "//"} friday-tool ${crypto.randomBytes(12).toString("hex")}`;
  const running = sandbox.runIsolated({
    root,
    language,
    code: `${mark}\n${language === "python" ? PYTHON_RUNNER : NODE_RUNNER}`,
    input: {
      files: runnableFiles(pack).map((file) => ({
        path: file.path,
        data: file.data.toString("base64"),
      })),
      entry: pack.entry,
      type: scriptKind(pack),
      noun,
      mode,
      method,
      adapter: String(adapter || ""),
      calls,
      selfTest,
      secrets: declares,
      broker: declares && typeof broker === "function",
      network,
      noNetwork: noNetworkText(noun),
      noBroker: {
        ok: false,
        offline: true,
        error: `Keys are not used while FRIDAY tests a ${noun}.`,
      },
    },
    timeoutMs,
    allowNetwork: network,
    extraBinds: writable,
    nodeArgs: guardArgs(held ? tier : pack.derived, network, { writable }),
  });
  let end = () => {};
  if (declares && typeof broker === "function") {
    try {
      const dir = findRunDir(root, language, mark);
      if (dir) end = serveBroker(dir, broker);
    } catch {
      /* the tool then hears that FRIDAY did not answer */
    }
  }
  const run = { stopped: false };
  runsNow.add(run);
  try {
    const done = await running;
    return run.stopped ? { ...done, ok: false, halted: true, output: STOPPED, result: null } : done;
  } finally {
    runsNow.delete(run);
    end();
  }
}

const TIERS = ["safe", "write", "exec"];
const noNetworkText = (noun) =>
  `This ${noun} did not ask for the internet, so it is not let on it. Open Edit and save it; FRIDAY then adds the network permission.`;

/**
 * What Node itself holds a tool to, by the tier its code was read as: a safe tool may write only in its own run folder and
 * a writing one anywhere, and neither can start a program, a worker or native code. So code that hides what it does from
 * the reading still cannot do it. A tool that is exec asks before each run, and no such limit is put on it. `writable`
 * names the folders a safe run may write too (a plugin's own data).
 */
function guardArgs(derived, network, { writable = [] } = {}) {
  if (derived !== "safe" && derived !== "write") return [];
  const knows = process.allowedNodeEnvironmentFlags;
  if (!knows.has("--permission")) return [];
  return [
    "--permission",
    "--allow-fs-read=*",
    `--allow-fs-write=${derived === "write" ? "*" : "."}`,
    ...(derived === "safe"
      ? writable.filter(Boolean).map((dir) => `--allow-fs-write=${path.resolve(dir)}`)
      : []),
    ...(network && knows.has("--allow-net") ? ["--allow-net"] : []),
  ];
}

/* -------------------------------------------------------- settings, keys */

const settingsFile = (workspaceRoot) => safeWrite.privateFile(workspaceRoot, "tool-settings.json");

function readRecord(workspaceRoot) {
  if (!workspaceRoot) return { schema: 1, tools: {} };
  const file = settingsFile(workspaceRoot);
  const raw = readJson(file) || (fs.existsSync(`${file}.bak`) ? readJson(`${file}.bak`) : null);
  return { schema: 1, tools: isPlain(raw?.tools) ? raw.tools : {} };
}

/** One guarded edit of a tool's row in config/security/tool-settings.json; an empty row is removed. */
function editRow(workspaceRoot, id, mutate) {
  if (!workspaceRoot) return fail("No FRIDAY workspace is selected.");
  if (id === "__proto__" || !id) return fail("That is not a tool.");
  try {
    const record = readRecord(workspaceRoot);
    const row = own(record.tools, id) && isPlain(record.tools[id]) ? { ...record.tools[id] } : {};
    mutate(row);
    if (Object.keys(row).length) record.tools[id] = row;
    else delete record.tools[id];
    safeWrite.writeJsonSafe(settingsFile(workspaceRoot), record);
    return { ok: true };
  } catch (error) {
    return fail(messageOf(error));
  }
}

function rowOf(workspaceRoot, id) {
  const { tools } = readRecord(workspaceRoot);
  return own(tools, id) && isPlain(tools[id]) ? tools[id] : {};
}

const settingsSpec = (manifest) => {
  const checked = toolPack.normalizeSettings(manifest?.settings);
  return checked.ok && checked.settings ? checked.settings : {};
};
const secretsOf = (manifest) => {
  const checked = toolPack.normalizeSecrets(manifest?.requires, manifest?.permissions);
  return checked.ok ? checked.secrets : [];
};

/** The value of every declared setting: the owner's when it still fits the declaration, else the default. */
function settingValues(manifest, row) {
  const stored = isPlain(row?.settings) ? row.settings : {};
  const values = {};
  for (const [key, field] of Object.entries(settingsSpec(manifest))) {
    const checked = own(stored, key) ? toolPack.checkSetting({ key, ...field }, stored[key]) : null;
    if (checked?.ok) values[key] = checked.value;
    else if (field.default !== undefined) values[key] = field.default;
    else if (field.type === "boolean") values[key] = false;
    else if (field.type === "text") values[key] = "";
  }
  return values;
}

/** The part of a run's ctx that comes from the tool's own declaration: `settings`, only when it declares some. */
function runContext(manifest, workspaceRoot, id) {
  if (!Object.keys(settingsSpec(manifest)).length) return {};
  return { settings: settingValues(manifest, workspaceRoot ? rowOf(workspaceRoot, id) : {}) };
}

const secretKey = (id, secretId) => `tool:${id}:${secretId}`;
const granted = (row, secret) =>
  isPlain(row?.secrets) &&
  isPlain(row.secrets[secret.id]) &&
  row.secrets[secret.id].host === secret.host;

function addedTool(ctx, id) {
  const roots = rootsOf(ctx);
  const toolId = plainId(id);
  const dir = addedDir(roots, toolId);
  const manifest = dir ? manifestIn(dir, kinds.treeOf(toolId)) : null;
  if (!manifest) return fail(`That is not a ${nounOf(toolId)} you added.`);
  return { ok: true, roots, id: toolId, dir, manifest };
}

/**
 * The item whose settings are read or set: an added one, or a shipped plugin, skill, agent, workflow or module that
 * declares some (a shipped toolkit has its settings in the app's own preferences). Its folder is never written to.
 */
function withSettings(ctx, id) {
  const added = addedTool(ctx, id);
  if (added.ok) return added;
  const roots = rootsOf(ctx);
  const toolId = plainId(id);
  const tree = kinds.treeOf(toolId);
  if (!roots.appRoot || tree === "tools" || !kinds.isPackId(toolId)) return added;
  const dir = path.join(roots.appRoot, ...toolId.split("/"));
  const manifest = manifestIn(dir, tree);
  return manifest ? { ok: true, roots, id: toolId, dir, manifest } : added;
}

/**
 * What the Tools page shows for a tool's own settings:
 * `{ ok, id, fields: [{ key, type, label, … }], values, secrets: [{ id, host, label, granted }] }`. Never a key's value.
 */
function toolSettings(id, ctx) {
  const tool = withSettings(ctx, id);
  if (!tool.ok) return { ...tool, fields: [], values: {}, secrets: [] };
  const row = rowOf(tool.roots.workspaceRoot, tool.id);
  return {
    ok: true,
    id: tool.id,
    fields: Object.entries(settingsSpec(tool.manifest)).map(([key, field]) => ({ key, ...field })),
    values: settingValues(tool.manifest, row),
    secrets: secretsOf(tool.manifest).map((secret) => ({
      id: secret.id,
      host: secret.host,
      label: secret.label,
      granted: granted(row, secret),
    })),
  };
}

/** Changes a tool's own settings. A null clears one back to its default; an unknown name or a bad value changes nothing. */
function setToolSettings(id, patch, ctx) {
  const tool = withSettings(ctx, id);
  if (!tool.ok) return tool;
  if (!isPlain(patch)) return fail("No settings to change.");
  const spec = settingsSpec(tool.manifest);
  const changes = [];
  for (const [key, value] of Object.entries(patch)) {
    if (!own(spec, key)) return fail(`This tool has no setting "${key}".`);
    if (value === null) {
      changes.push([key, undefined]);
      continue;
    }
    const checked = toolPack.checkSetting({ key, ...spec[key] }, value);
    if (!checked.ok) return checked;
    changes.push([key, checked.value]);
  }
  const written = editRow(tool.roots.workspaceRoot, tool.id, (row) => {
    const settings = isPlain(row.settings) ? { ...row.settings } : {};
    for (const [key, value] of changes) {
      if (value === undefined) delete settings[key];
      else settings[key] = value;
    }
    if (Object.keys(settings).length) row.settings = settings;
    else delete row.settings;
  });
  return written.ok ? toolSettings(tool.id, ctx) : written;
}

/**
 * Gives a tool one of the keys it declared, for exactly the https host it named; an empty value takes it back. The value
 * goes to the secrets store (encrypted by the OS) and only the grant, never the value, is written beside the settings.
 */
async function grantToolSecret(id, secretId, value, ctx) {
  const tool = addedTool(ctx, id);
  if (!tool.ok) return tool;
  const secret = secretsOf(tool.manifest).find((entry) => entry.id === String(secretId || ""));
  const text = typeof value === "string" ? value.trim() : "";
  if (!secret) return fail(`This tool does not ask for a key named "${secretId}".`);
  if (text.length > 8192 || /[\r\n\0]/.test(text))
    return fail("That is not a key: it is one line.");
  try {
    const stored = await require("./credentials.cjs").setSecret(
      tool.roots.keyRoot,
      secretKey(tool.id, secret.id),
      text,
    );
    if (!stored.ok) return fail(stored.error || "The key could not be stored.");
  } catch (error) {
    return fail(messageOf(error));
  }
  const written = editRow(tool.roots.workspaceRoot, tool.id, (row) => {
    const secrets = isPlain(row.secrets) ? { ...row.secrets } : {};
    if (text) secrets[secret.id] = { host: secret.host, at: Date.now() };
    else delete secrets[secret.id];
    if (Object.keys(secrets).length) row.secrets = secrets;
    else delete row.secrets;
  });
  return written.ok
    ? { ok: true, id: tool.id, secretId: secret.id, host: secret.host, granted: Boolean(text) }
    : written;
}

/** Drops the settings, grants and stored keys of a removed tool. A grant goes first, so a leftover key is unusable. */
async function forgetTool(id, ctx) {
  const roots = rootsOf(ctx);
  const toolId = plainId(id);
  const secrets = Object.keys(rowOf(roots.workspaceRoot, toolId).secrets || {});
  if (!own(readRecord(roots.workspaceRoot).tools, toolId)) return { ok: true };
  const dropped = editRow(roots.workspaceRoot, toolId, (row) => {
    for (const key of Object.keys(row)) delete row[key];
  });
  for (const secretId of secrets) {
    try {
      await require("./credentials.cjs").setSecret(roots.keyRoot, secretKey(toolId, secretId), "");
    } catch {
      /* without its grant the stored key is not used by anything */
    }
  }
  return dropped;
}

const BROKER_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);

/**
 * The broker of one run: checks a request against what the tool declared and what the owner granted, then sends it with
 * the main process's own secret fetch (`fetchWithSecret(storeId, url, options)`, https only, the key dropped at a redirect
 * to another site and cut from the answer).
 */
function secretBroker({ id, manifest, workspaceRoot, fetchWithSecret }) {
  const declared = secretsOf(manifest);
  return async (request) => {
    const secret = declared.find((entry) => entry.id === String(request?.id || ""));
    if (!secret) return fail(`This tool did not declare the key "${request?.id}".`);
    let url = null;
    try {
      url = new URL(String(request.url || ""));
    } catch {
      return fail("That is not an address.");
    }
    if (url.protocol !== "https:" || url.host !== secret.host || url.username || url.password)
      return fail(`The key "${secret.id}" is only sent to https://${secret.host}.`);
    if (!granted(rowOf(workspaceRoot, id), secret))
      return fail(`Give this tool its key "${secret.label}" in Tools first.`, {
        needsSecret: true,
      });
    if (typeof fetchWithSecret !== "function") return fail("Keys are not available here.");
    const given = isPlain(request.options) ? request.options : {};
    const method = String(given.method || "GET").toUpperCase();
    if (!BROKER_METHODS.has(method)) return fail(`${method} is not a request a tool may send.`);
    const headers = {};
    for (const [name, value] of Object.entries(isPlain(given.headers) ? given.headers : {}).slice(
      0,
      20,
    ))
      if (
        /^[A-Za-z][A-Za-z0-9-]{0,63}$/.test(name) &&
        ![
          "host",
          "cookie",
          "authorization",
          "proxy-authorization",
          secret.header.toLowerCase(),
        ].includes(name.toLowerCase()) &&
        typeof value === "string" &&
        value.length <= 2000 &&
        !/[\r\n]/.test(value)
      )
        headers[name] = value;
    const answer = await fetchWithSecret(secretKey(id, secret.id), url.toString(), {
      method,
      headers,
      ...(typeof given.body === "string" ? { body: given.body } : {}),
      header: secret.header,
      prefix: secret.prefix,
      timeoutMs: Math.min(Math.max(Number(given.timeoutMs) || 20_000, 1_000), 60_000),
      maxBytes: 1024 * 1024,
    });
    if (answer?.needsSecret)
      return fail(`Give this tool its key "${secret.label}" in Tools first.`, {
        needsSecret: true,
      });
    return {
      ok: answer?.ok === true,
      status: Number(answer?.status) || 0,
      text: typeof answer?.text === "string" ? answer.text : "",
      ...(answer?.headers ? { headers: answer.headers } : {}),
      ...(answer?.truncated ? { truncated: true } : {}),
      ...(answer?.offline ? { offline: true } : {}),
      ...(answer?.error ? { error: String(answer.error).slice(0, 300) } : {}),
    };
  };
}

/* ------------------------------------------------------------ reliability */

/** When the owner last reset a tool's reliability: `{ "<id>" | "<id>#<action>": time }`. */
function reliabilityResets(workspaceRoot) {
  const out = {};
  for (const [id, row] of Object.entries(readRecord(workspaceRoot).tools))
    if (Number(row?.reliabilityResetAt)) out[id] = Number(row.reliabilityResetAt);
  return out;
}

/** Forgets the recent failures of a tool (or of one action), so it is offered again at once. The run log stays. */
function resetReliability(workspaceRoot, id, now = Date.now()) {
  const key = String(id || "");
  if (!kinds.treeOf(key)) return fail("That is not something FRIDAY runs.");
  return editRow(workspaceRoot, key, (row) => {
    row.reliabilityResetAt = now;
  });
}

/* --------------------------------------------------------------- versions */

const versionsDir = (workspaceRoot) => path.join(workspaceRoot, "backup", "capabilities");
const versionPrefix = (id) => `${id.replace(/\//g, "__")}-v-`;
const STAMP = /^\d{8}T\d{9}(?:-\d+)?$/;

function versionFolders(workspaceRoot, id) {
  const prefix = versionPrefix(id);
  let names = [];
  try {
    names = fs.readdirSync(versionsDir(workspaceRoot));
  } catch {
    return [];
  }
  return names
    .filter((name) => name.startsWith(prefix) && STAMP.test(name.slice(prefix.length)))
    .map((name) => ({
      stamp: name.slice(prefix.length),
      dir: path.join(versionsDir(workspaceRoot), name),
    }))
    .map((row) => ({ ...row, meta: readJson(path.join(row.dir, "version.json")) }))
    .filter((row) => row.meta && row.meta.id === id && fs.existsSync(path.join(row.dir, "pack")))
    .sort((a, b) => Number(b.meta.at) - Number(a.meta.at) || (a.stamp < b.stamp ? 1 : -1));
}

/** The owner's switches of one item in the capability record. */
function switchesOf(workspaceRoot, id) {
  const record = capabilities.readStateFile(workspaceRoot).value;
  return Object.fromEntries(
    Object.entries(record).filter(
      ([key, value]) => (key === id || key.startsWith(`${id}#`)) && typeof value === "boolean",
    ),
  );
}

function writeSwitches(workspaceRoot, id, switches) {
  return capabilities.editState(workspaceRoot, (record) => {
    for (const key of Object.keys(record))
      if (key === id || key.startsWith(`${id}#`)) delete record[key];
    for (const [key, value] of Object.entries(isPlain(switches) ? switches : {}))
      if ((key === id || key.startsWith(`${id}#`)) && typeof value === "boolean")
        record[key] = value;
  });
}

/**
 * Keeps the installed copy of an item, with its switches and FRIDAY's record of its check, before it is replaced or
 * removed. `{ ok, stamp }`; the newest five stay.
 */
function archiveVersion(roots, id, reason, now = Date.now(), { data = null } = {}) {
  const dir = addedDir(roots, id);
  if (!dir) return fail("There is no installed copy to keep.");
  const tree = kinds.treeOf(id);
  const manifest = manifestIn(dir, tree) || {};
  const row = trust.trustOf(roots.workspaceRoot, id);
  const base = new Date(now).toISOString().replace(/[-:.]/g, "").replace("Z", "");
  let stamp = base;
  const folder = (value) =>
    path.join(versionsDir(roots.workspaceRoot), `${versionPrefix(id)}${value}`);
  for (let n = 2; fs.existsSync(folder(stamp)); n += 1) stamp = `${base}-${n}`;
  const target = folder(stamp);
  try {
    fs.mkdirSync(target, { recursive: true });
    fs.cpSync(dir, path.join(target, "pack"), { recursive: true, errorOnExist: true });
    if (data && fs.existsSync(data))
      fs.cpSync(data, path.join(target, "data"), { recursive: true, errorOnExist: true });
    const settings = rowOf(roots.workspaceRoot, id).settings;
    safeWrite.writeJsonSafe(
      path.join(target, "version.json"),
      {
        id,
        version: String(manifest.version || "1.0.0"),
        at: now,
        reason: String(reason || "Updated").slice(0, 200),
        actions: isPlain(manifest.actions) ? Object.keys(manifest.actions) : ["run"],
        switches: switchesOf(roots.workspaceRoot, id),
        ...(row ? { trust: row } : {}),
        ...(isPlain(settings) ? { settings } : {}),
      },
      2,
      { keepBackup: false },
    );
  } catch (error) {
    archiveSafe.removeTree(target);
    return fail(
      `The version in use could not be kept, so nothing was changed: ${messageOf(error)}`,
    );
  }
  // The version a failed check would go back to is never pruned while a newer one waits for its check.
  const needed = row?.check?.previous;
  for (const old of versionFolders(roots.workspaceRoot, id).slice(KEEP_VERSIONS))
    if (old.stamp !== needed) archiveSafe.removeTree(old.dir);
  return { ok: true, stamp };
}

/**
 * Which kept version a failed check of the next one goes back to: the copy in use (`stamp`) when it worked, else the last
 * one that did, else none, because a broken version is not worth going back to. `check` is FRIDAY's record of the copy in
 * use.
 */
function fallbackStamp(check, stamp) {
  const status = check?.status;
  return !status || status === "verified" || status === "owner" ? stamp : check.previous || null;
}

/** The kept versions of an added item, newest first: `{ ok, versions: [{ stamp, version, at, reason, actions }] }`. */
function listVersions(id, ctx) {
  const roots = rootsOf(ctx);
  const toolId = plainId(id);
  if (!roots.workspaceRoot) return fail("No FRIDAY workspace is selected.", { versions: [] });
  if (!kinds.isPackId(toolId))
    return fail(`That is not a ${nounOf(toolId)} you added.`, { versions: [] });
  return {
    ok: true,
    versions: versionFolders(roots.workspaceRoot, toolId).map(({ stamp, meta }) => ({
      stamp,
      version: String(meta.version || ""),
      at: Number(meta.at) || 0,
      reason: String(meta.reason || ""),
      actions: Array.isArray(meta.actions) ? meta.actions.map(String) : [],
    })),
  };
}

/**
 * Puts a folder in place of an item's folder. It is made ready beside it, the old one is moved away whole and the new one
 * moved in, so a file somebody holds open (a Windows editor) leaves the old tool as it was, never half of it.
 */
function placePack(workspaceRoot, dir, fill) {
  const work = path.join(
    workspaceRoot,
    "temporary",
    "processing",
    `tool-${crypto.randomBytes(6).toString("hex")}`,
  );
  const staged = path.join(work, "new");
  const kept = path.join(work, "old");
  try {
    fs.mkdirSync(staged, { recursive: true });
    fill(staged);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const had = fs.existsSync(dir);
    if (had) {
      const moved = archiveSafe.renameWithRetry(dir, kept);
      if (!moved.ok)
        return fail(
          `A file of it is in use, so nothing was changed. Close it and try again. (${messageOf(moved.error)})`,
        );
    }
    const placed = archiveSafe.renameWithRetry(staged, dir);
    if (placed.ok) return { ok: true };
    const back = had ? archiveSafe.renameWithRetry(kept, dir) : { ok: true };
    if (!back.ok) fs.cpSync(kept, dir, { recursive: true });
    return fail(messageOf(placed.error));
  } catch (error) {
    return fail(messageOf(error));
  } finally {
    archiveSafe.removeTree(work);
    capabilities.invalidate();
  }
}

/**
 * Puts a kept version back exactly as it was, switches, record and data included. Used when a new version fails its check
 * and to undo a removal. A kept copy whose bytes are no longer the ones that passed comes back switched off.
 */
function reinstateVersion(roots, id, stamp) {
  const row = versionFolders(roots.workspaceRoot, id).find((entry) => entry.stamp === stamp);
  const dir = capabilities.packPath(roots.workspaceRoot, id);
  if (!row || !dir) return fail("The previous version is no longer kept.");
  const placed = placePack(roots.workspaceRoot, dir, (staged) =>
    fs.cpSync(path.join(row.dir, "pack"), staged, { recursive: true }),
  );
  if (!placed.ok) return placed;
  const now = loadPack(dir, kinds.treeOf(id), id);
  const kept = isPlain(row.meta.trust) ? row.meta.trust : null;
  const same = !kept || !trust.wasTrusted(kept) || (now.ok && now.sha256 === kept.sha256);
  const noun = nounOf(id);
  trust.setTrust(
    roots.workspaceRoot,
    id,
    same ? kept : { status: "failed", at: Date.now(), error: changedText(noun) },
  );
  const switched = writeSwitches(
    roots.workspaceRoot,
    id,
    same ? row.meta.switches : { [id]: false },
  );
  if (isPlain(row.meta.settings))
    editRow(roots.workspaceRoot, id, (settings) => {
      settings.settings ??= row.meta.settings;
    });
  const data = kinds.dataPath(id);
  const home = data ? path.join(roots.workspaceRoot, data) : "";
  if (home && fs.existsSync(path.join(row.dir, "data")) && !fs.existsSync(home)) {
    fs.mkdirSync(path.dirname(home), { recursive: true });
    fs.cpSync(path.join(row.dir, "data"), home, { recursive: true });
  }
  archiveSafe.removeTree(row.dir);
  capabilities.invalidate();
  return {
    ok: true,
    id,
    version: String(row.meta.version || ""),
    ...(switched.ok ? {} : { warning: switched.error }),
  };
}

/**
 * Rolls an added item back to a kept version. The version in use is kept first, every switch goes off, and the caller then
 * runs the check (capabilities:verify): a pass turns on only what is safe and the owner has not switched off, and a
 * failure puts the version in use back. With nothing installed any more, the removal is undone instead: the copy comes
 * back as it was, and `needsVerification` is false.
 */
function restoreVersion(id, stamp, ctx) {
  const roots = rootsOf(ctx);
  const itemId = plainId(id);
  const tree = kinds.treeOf(itemId);
  if (!roots.workspaceRoot) return fail("No FRIDAY workspace is selected.");
  const row = kinds.isPackId(itemId)
    ? versionFolders(roots.workspaceRoot, itemId).find((entry) => entry.stamp === String(stamp))
    : null;
  if (!row) return fail("That version is no longer kept.");
  const dir = capabilities.packPath(roots.workspaceRoot, itemId);
  const found = kinds.manifestIn(path.join(row.dir, "pack"), tree);
  const { manifest } = found;
  if (!manifest) return fail(`That version has no readable ${kinds.KINDS[tree].write}.`);
  if (!addedDir(roots, itemId)) {
    const back = reinstateVersion(roots, itemId, row.stamp);
    return back.ok ? { ...back, needsVerification: false } : back;
  }
  const pending = capabilities.pendingVerification(roots.workspaceRoot, itemId, null);
  // Staged before the archive, so the pruning of old versions can never take the one being restored.
  const hold = path.join(
    roots.workspaceRoot,
    "temporary",
    "processing",
    `tool-${crypto.randomBytes(6).toString("hex")}`,
  );
  try {
    fs.cpSync(path.join(row.dir, "pack"), hold, { recursive: true });
    const before = trust.trustOf(roots.workspaceRoot, itemId);
    const kept = archiveVersion(roots, itemId, `Before going back to ${row.meta.version}`);
    if (!kept.ok) return kept;
    const back = fallbackStamp(before?.check, kept.stamp);
    if (back) pending.previous = back;
    const check = isPlain(row.meta.trust?.check) ? row.meta.trust.check : {};
    if (Array.isArray(check.warnings))
      Object.assign(pending, {
        warnings: check.warnings,
        ...(check.warningsCleared === true ? { warningsCleared: true } : {}),
      });
    const switches = switchesOf(roots.workspaceRoot, itemId);
    const off = capabilities.switchOff(roots.workspaceRoot, itemId, manifest);
    if (!off.ok) return off;
    const placed = placePack(roots.workspaceRoot, dir, (staged) => {
      fs.cpSync(hold, staged, { recursive: true });
      if (kinds.isSkillText(found.name)) return;
      fs.writeFileSync(
        path.join(staged, found.name),
        `${JSON.stringify({ ...manifest, enabled: false, verification: pending }, null, 2)}\n`,
      );
    });
    if (!placed.ok) {
      writeSwitches(roots.workspaceRoot, itemId, switches);
      return placed;
    }
    trust.setTrust(roots.workspaceRoot, itemId, {
      status: "pending",
      at: Date.now(),
      check: pending,
      ...(row.meta.trust?.source || before?.source
        ? { source: row.meta.trust?.source || before.source }
        : {}),
    });
    return {
      ok: true,
      id: itemId,
      version: String(row.meta.version || ""),
      needsVerification: true,
    };
  } catch (error) {
    return fail(messageOf(error));
  } finally {
    archiveSafe.removeTree(hold);
  }
}

/* --------------------------------------------- read, export, duplicate */

function catalogItem(roots, id) {
  const itemId = capabilities.currentId(roots, plainId(id));
  return kinds.treeOf(itemId) ? capabilities.getById(roots, itemId) || null : null;
}

/**
 * One item as it is on disk, for View code and Edit. An added one may be edited; what ships with FRIDAY is read only.
 * `text` is there for text files up to 256 KB. A copy that waits for its check is read from where it lies.
 */
function readPack(id, ctx) {
  const roots = rootsOf(ctx);
  const itemId = plainId(id);
  const tree = kinds.treeOf(itemId);
  try {
    const item = catalogItem(roots, itemId);
    if (!item?.path)
      return fail(
        tree === "tools" || !tree ? "Tool not found." : `This ${nounOf(tree)} was not found.`,
      );
    const pack = loadPack(item.path, tree, item.id);
    if (!pack.ok) return pack;
    const workspace = item.origin === "workspace";
    const row = workspace ? trust.trustOf(roots.workspaceRoot, item.id) : null;
    const check =
      row?.check || (isPlain(pack.manifest.verification) ? pack.manifest.verification : null);
    const state = workspace ? diskState(item.path, { id: item.id, ...roots }) : null;
    const entry = pack.files.find((file) => file.path === pack.entry);
    return {
      ok: true,
      id: item.id,
      name: item.name,
      version: item.version || "",
      origin: workspace ? "workspace" : "app",
      editable: workspace,
      manifest: pack.manifest,
      code: entry ? entry.data.toString("utf8") : "",
      language: pack.language,
      files: pack.files.map((file) => ({
        path: file.path,
        size: file.data.length,
        ...(file.data.length <= TEXT_LIMIT && !toolPack.isBinary(file.data)
          ? { text: file.data.toString("utf8") }
          : {}),
      })),
      source: publicSource(row?.source),
      home: homeOf(pack.manifest),
      verification: check,
      ...(state?.changed ? { changedOnDisk: true } : {}),
      ...(state?.untested && !row ? { untested: true } : {}),
      ...(pack.draft ? { draft: true } : {}),
    };
  } catch (error) {
    return fail(messageOf(error));
  }
}

/** A manifest without what belongs to this PC: its switches, its check, where it came from and when. */
function shareableManifest(manifest) {
  const {
    enabled: _enabled,
    verification: _verification,
    installedAt: _installedAt,
    updatedAt: _updatedAt,
    provenance: _provenance,
    releaseSha256: _releaseHash,
    source: _source,
    shadowedSwitches: _shadowed,
    riskDerived: _riskDerived,
    ...rest
  } = manifest;
  return rest;
}

/**
 * The files of an exported pack: its own, and the manifest as another FRIDAY reads it. A method in the open SKILL.md form
 * leaves as the plain folder every program that knows the form can use.
 */
function sharedFiles(pack) {
  const [, segment, slug] = pack.id.split("/");
  const kind = kinds.KINDS[pack.tree];
  // What a plugin remembers for itself is the owner's data, not part of what he shares.
  const files = pack.files.filter((file) => pack.tree !== "plugins" || file.path !== "config.json");
  if (pack.tree === "skills" && pack.manifest.kind === "instructions" && !pack.entry) return files;
  const about = shareableManifest(pack.manifest);
  if (pack.tree === "skills")
    for (const key of ["createdAt", "runs", "failures"]) delete about[key];
  return [
    ...files,
    {
      path: kind.write,
      data: Buffer.from(
        `${JSON.stringify(
          {
            ...(pack.tree === "tools" ? {} : { tree: pack.tree, segment }),
            ...about,
            id: slug || segment,
          },
          null,
          2,
        )}\n`,
      ),
    },
  ];
}

/** Writes an added item as a zip that imports again anywhere. No key, setting value, switch or local path is in it. */
async function exportPack(id, destZip, ctx) {
  const noun = nounOf(id);
  const tool = addedTool(ctx, id);
  if (!tool.ok) return fail(`Only a ${noun} you added can be exported. Duplicate this one first.`);
  const dest = String(destZip || "");
  if (!/\.zip$/i.test(dest)) return fail("Choose a .zip file to save to.");
  const pack = loadPack(tool.dir, kinds.treeOf(tool.id), tool.id);
  if (!pack.ok) return pack;
  const work = path.join(
    tool.roots.workspaceRoot,
    "temporary",
    "processing",
    `export-${crypto.randomBytes(6).toString("hex")}`,
  );
  const folder = path.join(work, tool.id.split("/").pop());
  try {
    for (const file of sharedFiles(pack)) {
      const target = path.join(folder, ...file.path.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.data);
    }
    // The save dialog already asked about an existing file.
    const packed = await require("./importer.cjs").createArchive(folder, dest, { overwrite: true });
    return packed.ok ? { ok: true, path: dest } : fail(packed.error);
  } catch (error) {
    return fail(messageOf(error));
  } finally {
    archiveSafe.removeTree(work);
  }
}

/** Why a toolkit cannot run on its own in the sandbox (it leans on FRIDAY's code, kernel or services), or "". */
function boundToFriday(pack) {
  // A module runs with the tools FRIDAY hands it wherever it lies; a workflow has no code at all.
  if (pack.tree === "modules" || pack.tree === "workflows") return "";
  const actions = Object.values(isPlain(pack.manifest.actions) ? pack.manifest.actions : {});
  if (actions.some((action) => action?.kernelTool)) return "it runs in FRIDAY's kernel";
  for (const file of pack.files) {
    if (/\.pyw?$|\.ps1$/i.test(file.path)) return "it uses FRIDAY's own helper scripts";
    if (!/\.(?:c|m)?js$/i.test(file.path)) continue;
    const text = file.data.toString("utf8");
    if (
      toolPack.reachesOutside(text, file.path) ||
      /\brequire\s*\(\s*(?!["'`]|[A-Za-z_$][\w$]*\s*=>)/.test(text) ||
      /\belectron["'`]/.test(text)
    )
      return "it uses FRIDAY's own code";
    if (
      /\bctx\s*(?:\?\.|\.)\s*(?:runtime|services|folders|root)\b|\b(?:runtime|services|folders)\s*[,}][^\n]*=\s*ctx\b/.test(
        text,
      )
    )
      return "it uses FRIDAY's own services";
  }
  return "";
}

/**
 * Copies an item under a new id beside the owner's own, off, for the caller to check. One that ships with FRIDAY is copied
 * only when it stands on its own; one that leans on FRIDAY's code or services would not run there, and says so.
 */
function duplicatePack(id, name, ctx) {
  const roots = rootsOf(ctx);
  if (!roots.workspaceRoot) return fail("No FRIDAY workspace is selected.");
  try {
    const item = catalogItem(roots, id);
    if (!item?.path) return fail(`This ${nounOf(id)} was not found.`);
    const { tree } = item;
    const pack = loadPack(item.path, tree, item.id);
    if (!pack.ok) return pack;
    if (item.origin !== "workspace") {
      const reason = boundToFriday(pack);
      if (reason)
        return fail(`${item.name} cannot be copied: ${reason}, which a copy does not have.`);
    }
    const title =
      String(name || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80) || `${item.name} copy`;
    const kind = kinds.KINDS[tree];
    const slug = toolPack.slugify(title, kind.noun) || `${item.id.split("/").pop()}-copy`;
    const entry = pack.files.find((file) => file.path === pack.entry);
    const { aliases: _aliases, ...manifest } = shareableManifest(pack.manifest);
    const copy = {
      ...manifest,
      id: freeSlug(roots, kind.segment, slug, tree),
      slug: undefined,
      name: title,
      segment: kind.segment,
      ...(tree === "tools" ? { category: "custom" } : {}),
      ...(manifest.title ? { title } : {}),
      ...(tree === "tools" || !pack.entry ? {} : { entry: pack.entry }),
      code: entry ? entry.data.toString("utf8") : "",
      files: pack.files
        .filter((file) => file !== entry)
        .map((file) => ({
          path: file.path,
          content: file.data.toString("base64"),
          encoding: "base64",
        })),
      tree,
    };
    if (tree === "skills") for (const key of ["createdAt", "runs", "failures"]) delete copy[key];
    const result = capabilities.installPack(roots, copy, tree, { source: { type: "duplicate" } });
    return result.ok ? { ok: true, id: result.id, name: title, needsVerification: true } : result;
  } catch (error) {
    return fail(messageOf(error));
  }
}

/** `slug`, or `slug-2`, `slug-3`, … : the first that nothing of that kind uses here or in FRIDAY. */
function freeSlug(roots, segment, slug, tree = "tools") {
  const taken = (name) =>
    [roots.workspaceRoot, roots.appRoot].some(
      (root) => root && fs.existsSync(path.join(root, tree, segment, name)),
    );
  if (!taken(slug)) return slug;
  let n = 2;
  while (taken(`${slug}-${n}`)) n += 1;
  return `${slug}-${n}`;
}

/**
 * Writes a working sample of any kind into a new folder below `dir`, never over a folder that is there. `kind` is a tree;
 * the older "js" and "python" mean a tool in that language.
 */
function writeTemplate(kind, dir, language = "js") {
  const tree = kinds.treeOf(kind) || "tools";
  const type = kind === "python" || language === "python" ? "python" : "js";
  const name =
    tree !== "tools"
      ? `sample-${kinds.KINDS[tree].noun}`
      : type === "python"
        ? "sample-python-tool"
        : "sample-tool";
  if (!dir || !path.isAbsolute(String(dir))) return fail("Choose a folder first.");
  const base = path.join(String(dir), name);
  let target = base;
  for (let n = 2; fs.existsSync(target); n += 1) target = `${base}-${n}`;
  try {
    fs.mkdirSync(target, { recursive: true });
    for (const file of kinds.templateFiles(tree, type))
      fs.writeFileSync(path.join(target, file.path), file.content, "utf8");
    return { ok: true, path: target };
  } catch (error) {
    return fail(messageOf(error));
  }
}

/** The owner read the warnings of an imported item and lets FRIDAY's model use it. A new version is looked at again. */
function clearToolWarnings(id, ctx) {
  const tool = addedTool(ctx, id);
  if (!tool.ok) return tool;
  const written = trust.edit(tool.roots.workspaceRoot, (items) => {
    const row = items[tool.id];
    if (!row) return false;
    items[tool.id] = { ...row, check: { ...(row.check || {}), warningsCleared: true } };
    return true;
  });
  capabilities.invalidate();
  return written.ok ? { ok: true, id: tool.id } : written;
}

/** Stores a check with the item's own manifest too, where its author and the page can read it. It decides nothing. */
function noteCheck(dir, tree, manifest, name) {
  if (kinds.isSkillText(name) || !name) return;
  try {
    safeWrite.writeJsonSafe(path.join(dir, name), manifest, 2, { keepBackup: false });
  } catch {
    /* the record in config is the one that counts */
  }
}

module.exports = {
  noteCheck,
  mayRun,
  setHalted,
  addedDir,
  NO_CODE,
  CHANGED,
  UNPINNED,
  loadPack,
  pinProblem,
  diskState,
  cleanSource,
  runPack,
  stopRuns,
  guardArgs,
  secretBroker,
  runContext,
  toolSettings,
  setToolSettings,
  grantToolSecret,
  forgetTool,
  reliabilityResets,
  resetReliability,
  switchesOf,
  writeSwitches,
  archiveVersion,
  fallbackStamp,
  listVersions,
  reinstateVersion,
  restoreVersion,
  placePack,
  readPack,
  exportPack,
  duplicatePack,
  boundToFriday,
  freeSlug,
  writeTemplate,
  clearToolWarnings,
  diffPacks: toolPack.diffPacks,
};
