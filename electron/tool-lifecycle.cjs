// FRIDAY · the life of an added (workspace) tool after it is installed.
//
// capabilities.installPack stays the one writer and capabilities.markVerified the one judge. This module
// holds what they and tools.cjs share, and what the Tools page asks for:
//
//   run        one sandbox layout for the check and for every run (runPack): the whole pack is copied beside
//              the harness, so a helper or data file that passed the check is there when the tool runs.
//   pin        the hash of what the check really tested, compared with the bytes about to run (diskState).
//   versions   the version a change replaces is kept (newest five) and can be put back.
//   read, export, duplicate, sample tool.
//   settings   a tool's own plain settings, and keys: one key for one https host, used only by the broker
//              here in the main process. The sandboxed code asks for a request and never sees the key.
//
// `ctx` is `{ appRoot, workspaceRoot, keyRoot? }`, or a workspace path. Nothing here throws at a caller.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const { lazyModule } = require("./lazy-module.cjs");
const toolPack = require("./tool-pack.cjs");
const safeWrite = require("./safe-write.cjs");
const archiveSafe = require("./archive-safe.cjs");

const capabilities = lazyModule(() => require("./capabilities.cjs"));
const sandbox = lazyModule(() => require("./sandbox.cjs"));

const KEEP_VERSIONS = 5;
const TEXT_LIMIT = 256 * 1024;
const TOOL_ID = /^tools\/[a-z0-9-]+\/[a-z0-9._-]+$/;
const NO_CODE = "This tool has no code yet. Open Edit and add its run().";
const CHANGED = "This tool changed since it was checked. Test it again before it can run.";
const UNPINNED =
  "This tool was checked by an earlier FRIDAY. Test it once more, so FRIDAY can notice when its files change.";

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

function manifestIn(dir) {
  for (const name of ["tool.json", "manifest.json"]) {
    const manifest = readJson(path.join(dir, name));
    if (manifest) return manifest;
  }
  return null;
}

/** The workspace folder of an added tool, or null. */
function toolDir(roots, id) {
  if (!roots.workspaceRoot || !TOOL_ID.test(id)) return null;
  const dir = capabilities.packPath(roots.workspaceRoot, id);
  return dir && fs.existsSync(dir) ? dir : null;
}

/* ------------------------------------------------------------------- pin */

/** Everything a run or a check needs, read once: `{ ok, manifest, files, entry, language, sha256, derived, draft }`. */
function loadPack(dir) {
  const manifest = manifestIn(dir);
  if (!manifest) return fail("This tool has no readable tool.json.");
  const read = toolPack.readPackFiles(dir);
  if (!read.ok) return read;
  const names = new Set(read.files.map((file) => file.path));
  const entry =
    [manifest.entry, "index.cjs", "index.js", "index.mjs", "tool.cjs", "main.py"]
      .filter(Boolean)
      .map((name) => String(name).replace(/\\/g, "/").replace(/^\.\//, ""))
      .find((name) => names.has(name) && /\.(?:[cm]?js|pyw?)$/i.test(name)) || "";
  return {
    ok: true,
    manifest,
    files: read.files,
    entry,
    language: /\.pyw?$/i.test(entry || String(manifest.entry || "")) ? "python" : "js",
    sha256: toolPack.packHash(manifest, read.files),
    derived: toolPack.derivePackRisk(read.files, manifest.permissions),
    draft: manifest.draft === true,
  };
}

/** Why a checked tool may not run as it is, or "": its files changed, or its check predates the pin. */
function pinProblem(manifest, sha256) {
  const check = isPlain(manifest?.verification) ? manifest.verification : null;
  if (!check || check.status !== "verified") return "";
  if (!check.sha256) return UNPINNED;
  return check.sha256 === sha256 ? "" : CHANGED;
}

const stateCache = new Map();
/** A cheap stamp of every file below a tool folder; a change of any of them reads the tool again. */
function stampOf(dir) {
  const parts = [];
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && parts.length < 2000) {
        const stat = fs.statSync(full);
        parts.push(`${full}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`);
      }
    }
  };
  walk(dir);
  return parts.join("|");
}

/**
 * What the disk says about an added tool now, for the listing and the gate:
 * `{ derived, problem, draft, language, source, warnings }`. Cached by file stamp.
 */
function diskState(dir) {
  try {
    const stamp = stampOf(dir);
    const hit = stateCache.get(dir);
    if (hit && hit.stamp === stamp) return hit.state;
    const pack = loadPack(dir);
    const manifest = pack.ok ? pack.manifest : manifestIn(dir) || {};
    const check = isPlain(manifest.verification) ? manifest.verification : {};
    const state = {
      derived: pack.ok ? pack.derived : "exec",
      problem: pack.ok ? pinProblem(manifest, pack.sha256) : pack.error,
      draft: manifest.draft === true,
      // A folder that did not come through an import: nobody has run its check.
      untested: !isPlain(manifest.verification),
      language: pack.ok ? pack.language : toolPack.languageOf(manifest),
      source: publicSource(manifest.source),
      installedAt: Number(manifest.installedAt) || 0,
      warnings:
        // Read from the words themselves, so a tool switched on without a test shows its warning too.
        check.warningsCleared === true ? [] : toolPack.scanDescriptions(manifest),
    };
    if (stateCache.size > 500) stateCache.clear();
    stateCache.set(dir, { stamp, state });
    return state;
  } catch (error) {
    return {
      derived: "exec",
      problem: messageOf(error),
      draft: false,
      language: "js",
      source: null,
      installedAt: 0,
      warnings: [],
    };
  }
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
  const run = [mod?.run, kept?.run, kept, mod].find((one) => typeof one === "function") ?? null;
  const environment = {};
  let value = null;
  if (job.mode === "load") {
    if (!mod || (typeof mod !== "object" && typeof mod !== "function") || (isModule && !Object.keys(mod).length)) throw new Error("entry file exported nothing");
  } else if (job.mode === "self-test") {
    const named = mod && typeof mod[job.selfTest.export] === "function" ? mod[job.selfTest.export] : typeof kept?.[job.selfTest.export] === "function" ? kept[job.selfTest.export] : run;
    if (!named) throw new Error("pack declares a self-test but exports no runnable function");
    value = (await named(job.selfTest.input, contextOf(job.calls[0].ctx))) ?? null;
  } else {
    if (!run) throw new Error("tool does not export run(input, ctx)");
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
    if (failed.length) throw new Error("tool actions failed their own example: " + failed.join("; "));
    value = job.mode === "actions" ? answers : answers[job.calls[0].name];
  }
  writeFileSync(join(here, "result.json"), JSON.stringify({ ok: true, value, environment }));
  // The answer is written: a timer or a kept connection the tool left open does not hold the run any longer.
  process.stdout.write(job.mode === "run" ? "tool finished\\n" : "tool actions answered\\n", () => process.exit(0));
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
    run = getattr(mod, "run", None)
    if not callable(run):
        raise RuntimeError("tool does not define run(input)")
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
        raise RuntimeError("tool actions failed their own example: " + "; ".join(failed))
    value = None if job["mode"] == "load" else answers if job["mode"] == "actions" else answers[job["calls"][0]["name"]]
    text = json.dumps({"ok": True, "value": plain(value), "environment": environment}, default=str, allow_nan=False)
    with open(os.path.join(here, "result.json"), "w", encoding="utf-8") as f:
        f.write(text)
    print("tool finished", flush=True)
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

/**
 * Ends every sandbox run of an added tool. `kill()` ends the processes; it is called again until each run has ended,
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
 * Runs a loaded pack in the sandbox: `mode` "run" (one call), "actions" (every example, an {ok:false} fails), "self-test"
 * or "load". The bytes that run are the bytes in `pack.files`, so what was hashed is what runs. `broker(request)` answers a
 * tool that declared a key; without one its request says that keys are not used here.
 */
async function runPack({
  root,
  pack,
  calls = [],
  mode = "run",
  selfTest = null,
  timeoutMs,
  broker,
}) {
  const language = pack.language === "python" ? "python" : "node";
  if (!pack.entry) return { ok: false, output: "This tool has no code to run.", result: null };
  const declares = secretsOf(pack.manifest).length > 0;
  const network = networkAllowed(pack.manifest);
  const mark = `${language === "python" ? "#" : "//"} friday-tool ${crypto.randomBytes(12).toString("hex")}`;
  const running = sandbox.runIsolated({
    root,
    language,
    code: `${mark}\n${language === "python" ? PYTHON_RUNNER : NODE_RUNNER}`,
    input: {
      files: pack.files.map((file) => ({ path: file.path, data: file.data.toString("base64") })),
      entry: pack.entry,
      type: scriptKind(pack),
      mode,
      calls,
      selfTest,
      secrets: declares,
      broker: declares && typeof broker === "function",
      network,
      noNetwork: NO_NETWORK,
      noBroker: {
        ok: false,
        offline: true,
        error: "Keys are not used while FRIDAY tests a tool.",
      },
    },
    timeoutMs,
    allowNetwork: network,
    nodeArgs: guardArgs(pack.derived, network),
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

const NO_NETWORK =
  "This tool did not ask for the internet, so it is not let on it. Open Edit and save it; FRIDAY then adds the network permission.";

/**
 * What Node itself holds a tool to, by the tier its code was read as: a safe tool may write only in its own run folder and
 * a writing one anywhere, and neither can start a program, a worker or native code. So code that hides what it does from
 * the reading still cannot do it. A tool that is exec asks before each run, and no such limit is put on it.
 */
function guardArgs(derived, network) {
  if (derived !== "safe" && derived !== "write") return [];
  const knows = process.allowedNodeEnvironmentFlags;
  if (!knows.has("--permission")) return [];
  return [
    "--permission",
    "--allow-fs-read=*",
    `--allow-fs-write=${derived === "write" ? "*" : "."}`,
    ...(network && knows.has("--allow-net") ? ["--allow-net"] : []),
  ];
}

const networkAllowed = (manifest) =>
  Array.isArray(manifest?.permissions) && manifest.permissions.map(String).includes("network");

/* -------------------------------------------------------- settings, keys */

const SETTINGS_FILE = path.join("config", "tool-settings.json");
const settingsFile = (workspaceRoot) => path.join(workspaceRoot, SETTINGS_FILE);

function readRecord(workspaceRoot) {
  if (!workspaceRoot) return { schema: 1, tools: {} };
  const file = settingsFile(workspaceRoot);
  const raw = readJson(file) || (fs.existsSync(`${file}.bak`) ? readJson(`${file}.bak`) : null);
  return { schema: 1, tools: isPlain(raw?.tools) ? raw.tools : {} };
}

/** One guarded edit of a tool's row in config/tool-settings.json; an empty row is removed. */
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
  const dir = toolDir(roots, toolId);
  const manifest = dir ? manifestIn(dir) : null;
  if (!manifest) return fail("That is not a tool you added.");
  return { ok: true, roots, id: toolId, dir, manifest };
}

/**
 * What the Tools page shows for a tool's own settings:
 * `{ ok, id, fields: [{ key, type, label, … }], values, secrets: [{ id, host, label, granted }] }`. Never a key's value.
 */
function toolSettings(id, ctx) {
  const tool = addedTool(ctx, id);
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
  const tool = addedTool(ctx, id);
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
  if (!key.startsWith("tools/")) return fail("That is not a tool.");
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

/** The owner's switches of one tool in the capability record. */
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

/** Keeps the installed copy of a tool, with its switches, before it is replaced. `{ ok, stamp }`; the newest five stay. */
function archiveVersion(roots, id, reason, now = Date.now()) {
  const dir = toolDir(roots, id);
  if (!dir) return fail("There is no installed copy to keep.");
  const manifest = manifestIn(dir) || {};
  const base = new Date(now).toISOString().replace(/[-:.]/g, "").replace("Z", "");
  let stamp = base;
  const folder = (value) =>
    path.join(versionsDir(roots.workspaceRoot), `${versionPrefix(id)}${value}`);
  for (let n = 2; fs.existsSync(folder(stamp)); n += 1) stamp = `${base}-${n}`;
  const target = folder(stamp);
  try {
    fs.mkdirSync(target, { recursive: true });
    fs.cpSync(dir, path.join(target, "pack"), { recursive: true, errorOnExist: true });
    safeWrite.writeJsonSafe(
      path.join(target, "version.json"),
      {
        id,
        version: String(manifest.version || "1.0.0"),
        at: now,
        reason: String(reason || "Updated").slice(0, 200),
        actions: isPlain(manifest.actions) ? Object.keys(manifest.actions) : ["run"],
        switches: switchesOf(roots.workspaceRoot, id),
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
  const needed = manifest.verification?.previous;
  for (const old of versionFolders(roots.workspaceRoot, id).slice(KEEP_VERSIONS))
    if (old.stamp !== needed) archiveSafe.removeTree(old.dir);
  return { ok: true, stamp };
}

/**
 * Which kept version a failed check of the next one goes back to: the copy in use (`stamp`) when it worked, else the last
 * one that did, else none, because a broken version is not worth going back to.
 */
function fallbackStamp(current, stamp) {
  const status = current?.verification?.status;
  return !status || status === "verified" ? stamp : current.verification.previous || null;
}

/** The kept versions of an added tool, newest first: `{ ok, versions: [{ stamp, version, at, reason, actions }] }`. */
function listVersions(id, ctx) {
  const roots = rootsOf(ctx);
  const toolId = plainId(id);
  if (!roots.workspaceRoot) return fail("No FRIDAY workspace is selected.", { versions: [] });
  if (!TOOL_ID.test(toolId)) return fail("That is not a tool you added.", { versions: [] });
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
 * Puts a folder in place of a tool's folder. It is made ready beside it, the old one is moved away whole and the new one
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
          `A file of this tool is in use, so nothing was changed. Close it and try again. (${messageOf(moved.error)})`,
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

/** Puts a kept version back exactly as it was, switches included. Used when a new version fails its check. */
function reinstateVersion(roots, id, stamp) {
  const row = versionFolders(roots.workspaceRoot, id).find((entry) => entry.stamp === stamp);
  const dir = capabilities.packPath(roots.workspaceRoot, id);
  if (!row || !dir) return fail("The previous version is no longer kept.");
  const placed = placePack(roots.workspaceRoot, dir, (staged) =>
    fs.cpSync(path.join(row.dir, "pack"), staged, { recursive: true }),
  );
  if (!placed.ok) return placed;
  const switched = writeSwitches(roots.workspaceRoot, id, row.meta.switches);
  archiveSafe.removeTree(row.dir);
  return {
    ok: true,
    id,
    version: String(row.meta.version || ""),
    ...(switched.ok ? {} : { warning: switched.error }),
  };
}

/**
 * Rolls an added tool back to a kept version. The version in use is kept first, every switch goes off, and the caller then
 * runs the sandbox check (capabilities:verify): a pass turns on only the safe actions the owner has not switched off, and
 * a failure puts the version in use back.
 */
function restoreVersion(id, stamp, ctx) {
  const roots = rootsOf(ctx);
  const toolId = plainId(id);
  if (!roots.workspaceRoot) return fail("No FRIDAY workspace is selected.");
  const row = TOOL_ID.test(toolId)
    ? versionFolders(roots.workspaceRoot, toolId).find((entry) => entry.stamp === String(stamp))
    : null;
  if (!row) return fail("That version is no longer kept.");
  const dir = capabilities.packPath(roots.workspaceRoot, toolId);
  const manifest = manifestIn(path.join(row.dir, "pack"));
  if (!manifest) return fail("That version has no readable tool.json.");
  const current = toolDir(roots, toolId) ? manifestIn(dir) : null;
  const pending = capabilities.pendingVerification(roots.workspaceRoot, toolId, current, null);
  const files = path.join(row.dir, "pack");
  // Staged before the archive, so the pruning of old versions can never take the one being restored.
  const hold = path.join(
    roots.workspaceRoot,
    "temporary",
    "processing",
    `tool-${crypto.randomBytes(6).toString("hex")}`,
  );
  try {
    fs.cpSync(files, hold, { recursive: true });
    if (current) {
      const kept = archiveVersion(roots, toolId, `Before going back to ${row.meta.version}`);
      if (!kept.ok) return kept;
      const back = fallbackStamp(current, kept.stamp);
      if (back) pending.previous = back;
    }
    const check = isPlain(manifest.verification) ? manifest.verification : {};
    if (Array.isArray(check.warnings))
      Object.assign(pending, {
        warnings: check.warnings,
        ...(check.warningsCleared === true ? { warningsCleared: true } : {}),
      });
    manifest.enabled = false;
    manifest.verification = pending;
    const switches = switchesOf(roots.workspaceRoot, toolId);
    const off = capabilities.switchOff(roots.workspaceRoot, toolId, manifest);
    if (!off.ok) return off;
    const placed = placePack(roots.workspaceRoot, dir, (staged) => {
      fs.cpSync(hold, staged, { recursive: true });
      fs.writeFileSync(path.join(staged, "tool.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    });
    if (!placed.ok) {
      writeSwitches(roots.workspaceRoot, toolId, switches);
      return placed;
    }
    return {
      ok: true,
      id: toolId,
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
  const toolId = plainId(id);
  if (!toolId.startsWith("tools/")) return null;
  return capabilities.getById(roots, toolId) || null;
}

/**
 * One tool as it is on disk, for View code and Edit. An added tool may be edited; a toolkit that ships with FRIDAY is read
 * only. `text` is there for text files up to 256 KB.
 */
function readPack(id, ctx) {
  const roots = rootsOf(ctx);
  try {
    const item = catalogItem(roots, id);
    if (!item || !item.path || !fs.statSync(item.path).isDirectory())
      return fail("Tool not found.");
    const pack = loadPack(item.path);
    if (!pack.ok) return pack;
    const workspace = item.origin === "workspace";
    const check = isPlain(pack.manifest.verification) ? pack.manifest.verification : null;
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
      source: publicSource(pack.manifest.source),
      verification: check,
      ...(workspace && pinProblem(pack.manifest, pack.sha256) ? { changedOnDisk: true } : {}),
      ...(pack.draft ? { draft: true } : {}),
    };
  } catch (error) {
    return fail(messageOf(error));
  }
}

/** A tool's manifest without what belongs to this PC: its switches, its check, where it came from and when. */
function shareableManifest(manifest) {
  const {
    enabled: _enabled,
    verification: _verification,
    installedAt: _installedAt,
    updatedAt: _updatedAt,
    provenance: _provenance,
    source: _source,
    shadowedSwitches: _shadowed,
    riskDerived: _riskDerived,
    ...rest
  } = manifest;
  return rest;
}

/** Writes an added tool as a zip that imports again anywhere. No key, setting value, switch or local path is in it. */
async function exportPack(id, destZip, ctx) {
  const tool = addedTool(ctx, id);
  if (!tool.ok) return fail("Only a tool you added can be exported. Duplicate this one first.");
  const dest = String(destZip || "");
  if (!/\.zip$/i.test(dest)) return fail("Choose a .zip file to save to.");
  const pack = loadPack(tool.dir);
  if (!pack.ok) return pack;
  const work = path.join(
    tool.roots.workspaceRoot,
    "temporary",
    "processing",
    `export-${crypto.randomBytes(6).toString("hex")}`,
  );
  const folder = path.join(work, tool.id.split("/").pop());
  try {
    for (const file of [
      ...pack.files,
      {
        path: "tool.json",
        data: Buffer.from(
          `${JSON.stringify({ id: tool.id.split("/").pop(), ...shareableManifest(pack.manifest) }, null, 2)}\n`,
        ),
      },
    ]) {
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
 * Copies a tool under a new id in tools/custom, off, for the caller to check in the sandbox. A shipped toolkit is copied
 * only when it stands on its own; one that leans on FRIDAY's code or services would not run there, and says so.
 */
function duplicatePack(id, name, ctx) {
  const roots = rootsOf(ctx);
  if (!roots.workspaceRoot) return fail("No FRIDAY workspace is selected.");
  try {
    const item = catalogItem(roots, id);
    if (!item?.path) return fail("Tool not found.");
    const pack = loadPack(item.path);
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
    const slug = toolPack.slugify(title) || `${item.id.split("/").pop()}-copy`;
    const entry = pack.files.find((file) => file.path === pack.entry);
    const manifest = shareableManifest(pack.manifest);
    const copy = {
      ...manifest,
      id: freeSlug(roots, "custom", slug),
      slug: undefined,
      name: title,
      category: "custom",
      segment: "custom",
      code: entry ? entry.data.toString("utf8") : "",
      files: pack.files
        .filter((file) => file !== entry)
        .map((file) => ({
          path: file.path,
          content: file.data.toString("base64"),
          encoding: "base64",
        })),
      tree: "tools",
    };
    const result = capabilities.installPack(roots, copy, "tools", {
      source: { type: "duplicate" },
    });
    return result.ok ? { ok: true, id: result.id, name: title, needsVerification: true } : result;
  } catch (error) {
    return fail(messageOf(error));
  }
}

/** `slug`, or `slug-2`, `slug-3`, … : the first that no tool of that category uses here or in FRIDAY. */
function freeSlug(roots, segment, slug) {
  const taken = (name) =>
    [roots.workspaceRoot, roots.appRoot].some(
      (root) => root && fs.existsSync(path.join(root, "tools", segment, name)),
    );
  if (!taken(slug)) return slug;
  let n = 2;
  while (taken(`${slug}-${n}`)) n += 1;
  return `${slug}-${n}`;
}

/** Writes the sample tool ("js" or "python") into a new folder below `dir`. Never over a folder that is there. */
function writeTemplate(kind, dir) {
  const type = kind === "python" ? "python" : "js";
  const base = path.join(
    String(dir || ""),
    type === "python" ? "sample-python-tool" : "sample-tool",
  );
  if (!dir || !path.isAbsolute(String(dir))) return fail("Choose a folder first.");
  let target = base;
  for (let n = 2; fs.existsSync(target); n += 1) target = `${base}-${n}`;
  try {
    fs.mkdirSync(target, { recursive: true });
    for (const file of toolPack.sampleFiles(type))
      fs.writeFileSync(path.join(target, file.path), file.content, "utf8");
    return { ok: true, path: target };
  } catch (error) {
    return fail(messageOf(error));
  }
}

/** The owner read the warnings of an imported tool and lets FRIDAY's model use it. A new version is looked at again. */
function clearToolWarnings(id, ctx) {
  const tool = addedTool(ctx, id);
  if (!tool.ok) return tool;
  const file = path.join(tool.dir, "tool.json");
  if (!isPlain(tool.manifest.verification) || !fs.existsSync(file))
    return { ok: true, id: tool.id };
  try {
    tool.manifest.verification.warningsCleared = true;
    safeWrite.writeJsonSafe(file, tool.manifest, 2, { keepBackup: false });
    capabilities.invalidate();
    return { ok: true, id: tool.id };
  } catch (error) {
    return fail(messageOf(error));
  }
}

module.exports = {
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
