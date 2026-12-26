/**
 * FRIDAY · the process a plugin runs in (the source of it, as text).
 *
 * One script serves both ways a plugin is run: a warm worker that stays up and answers messages, and one throwaway run
 * of the sandbox that opens a plugin, does one thing, writes result.json and ends. The shipped plugins share a single
 * worker, so a hundred of them that hear one event are a hundred messages in one process and not a hundred processes.
 *
 * What a plugin gets is `ctx`: its own data folder, the FRIDAY folder to read when it has "fs.read", what it registers,
 * and `ctx.friday`, whose every call goes to the main process as a message and is decided there (plugin-broker.cjs). What
 * it does not get is closed here and by Node's own limits (`guardArgs`): no program, no thread, no raw file access, no
 * network it did not ask for, and none of FRIDAY's environment.
 *
 * A plugin written for api 2 gets one call per batch (`payload.batch`, `payload.count`, `payload.lost`). An older one is
 * called once for every event of the batch, so what it counts is right without knowing about batches.
 */
"use strict";

/** Built-in modules by what a plugin must have asked for to load them. */
const NEEDS_PROGRAMS = [
  "child_process",
  "cluster",
  "worker_threads",
  "inspector",
  "inspector/promises",
  "repl",
  "wasi",
  "module",
  "vm",
  "v8",
  "sqlite",
  "fs",
  "fs/promises",
];
const NEEDS_NETWORK = ["net", "tls", "http", "https", "http2", "dgram", "dns", "dns/promises"];

/** Folders of the FRIDAY folder a walk from its top leaves out: caches, FRIDAY's own records and other plugins' data. */
const WALK_SKIP = [
  "node_modules",
  ".git",
  "dist",
  ".output",
  "coverage",
  "__pycache__",
  ".venv",
  ".friday-dev",
  "htmlcov",
  "release",
  ".cursor",
];
const WALK_SKIP_TOP = ["plugins/data", "logs", "backup", "temporary"];

const RUNTIME = `import * as nodeModule from "node:module";
import { writeFileSync, readFileSync, mkdirSync, readdirSync, existsSync, statSync, lstatSync, realpathSync, renameSync, unlinkSync, openSync, readSync, closeSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import dgram from "node:dgram";
import dns from "node:dns";
import { AsyncLocalStorage } from "node:async_hooks";
const { createRequire, registerHooks, syncBuiltinESMExports } = nodeModule;
const send = typeof process.send === "function" ? process.send.bind(process) : null;
const onMessage = (fn) => process.on("message", fn);
const allow = new Set(job.allow);
const exitNow = process.exit.bind(process);
const load = createRequire(import.meta.url);

/* what is closed */
if (!allow.has("programs") && typeof registerHooks !== "function") {
  // Without it a plugin could open any file, so it is not run at all (registerHooks is in Node.js since 22.15 and 23.5).
  console.error("Node.js " + process.versions.node + " is too old to keep a plugin inside its limits, so the plugin was not run. FRIDAY needs Node.js 22.15 or newer for this.");
  exitNow(1);
}
if (!allow.has("programs")) {
  const closed = new Map([
    ...job.needsPrograms.map((name) => [name, "programs"]),
    ...(allow.has("network") ? [] : job.needsNetwork.map((name) => [name, "network"])),
  ]);
  const reason = (name) => {
    const why = closed.get(String(name).replace(/^node:/, ""));
    if (why === "network") return "This plugin did not ask for the internet, so it is not let on it. Add the \\"network\\" permission to plugin.json.";
    if (/^(?:node:)?fs(?:\\/|$)/.test(String(name))) return "A plugin does not open files itself. Use ctx.fs, ctx.workspace or ctx.friday.files.";
    return why ? "A plugin may not load \\"" + name + "\\". Ask FRIDAY for a tool with ctx.friday.tool()." : "";
  };
  registerHooks({
    resolve(name, context, next) {
      const why = reason(name);
      if (why) throw Object.assign(new Error(why), { code: "EACCES" });
      return next(name, context);
    },
  });
  const builtin = process.getBuiltinModule;
  process.getBuiltinModule = (name) => {
    const why = reason(name);
    if (why) throw Object.assign(new Error(why), { code: "EACCES" });
    return builtin.call(process, name);
  };
  for (const name of ["binding", "_linkedBinding", "dlopen", "kill"]) {
    try { Object.defineProperty(process, name, { value: undefined, configurable: false, writable: false }); } catch { /* not there */ }
  }
  if (!allow.has("network")) {
    const refuse = () => { throw Object.assign(new Error(reason("net")), { code: "EACCES" }); };
    const shut = (holder, name) => { try { Object.defineProperty(holder, name, { value: refuse, writable: false, configurable: false }); } catch { /* not there */ } };
    shut(net.Socket.prototype, "connect");
    shut(net.Server.prototype, "listen");
    for (const name of ["bind", "connect", "send"]) shut(dgram.Socket.prototype, name);
    for (const holder of [dns, dns.promises]) for (const name of Object.keys(holder)) if (/^(?:lookup|resolve|reverse)/.test(name)) shut(holder, name);
    globalThis.fetch = async () => refuse();
    globalThis.WebSocket = undefined;
    globalThis.EventSource = undefined;
    syncBuiltinESMExports();
  }
}
// The line to FRIDAY is the harness's own.
if (send) { process.send = undefined; process.disconnect = undefined; }

/* the plugins of this process */
const open = new Map();
let asked = 0;
const waiting = new Map();
/** Which request a call to FRIDAY belongs to, through every await. */
const current = new AsyncLocalStorage();
const oneLine = (error) => String((error && error.message) || error || "failed");

async function ask(plugin, method, args) {
  const work = current.getStore();
  if (work && (work.asking += 1) === 1 && work.stepAside) work.timer = setTimeout(work.stepAside, 2000);
  const since = Date.now();
  try {
    return await sendAsk(plugin, method, args);
  } finally {
    if (work) { work.asking -= 1; work.waited += Date.now() - since; if (!work.asking) clearTimeout(work.timer); }
  }
}
function sendAsk(plugin, method, args) {
  if (!send) return Promise.resolve(dryAnswer(plugin, method, args));
  const n = (asked += 1);
  return new Promise((resolve) => {
    waiting.set(n, resolve);
    try {
      send({ type: "call", call: n, plugin: plugin.id, job: current.getStore()?.id || "", method, args: args === undefined ? [] : args });
    } catch (error) {
      waiting.delete(n);
      resolve({ ok: false, error: "That could not be sent to FRIDAY: " + oneLine(error) });
    }
  });
}
/** In a check nothing leaves the sandbox: its own storage works, everything else says honestly that it is a test. */
const dryStore = new Map();
function dryAnswer(plugin, method, args) {
  if (method === "storage.set") { dryStore.set(String(args[0]), args[1]); return { ok: true }; }
  if (method === "storage.get") return { ok: true, value: dryStore.get(String(args[0])) ?? null };
  if (method === "storage.delete") return { ok: true, removed: dryStore.delete(String(args[0])) };
  if (method === "storage.keys") return { ok: true, keys: [...dryStore.keys()] };
  if (method === "memory.add") return { ok: true, dryRun: true, id: "test" };
  if (method === "memory.search" || method === "memory.list" || method === "memory.owner.search") return { ok: true, dryRun: true, items: [] };
  if (method === "schedule.list" || method === "desk.list") return { ok: true, dryRun: true, items: [] };
  if (method === "settings.get") return { ok: true, value: args.length ? plugin.settings[args[0]] ?? null : plugin.settings };
  if (method === "card") {
    mkdirSync(plugin.dataDir, { recursive: true });
    writeFileSync(path.join(plugin.dataDir, "insight.json"), JSON.stringify(args[0] ?? {}));
    return { ok: true, dryRun: true };
  }
  if (method === "tool") return { ok: false, dryRun: true, offline: true, error: job.dryReason };
  return { ok: true, dryRun: true, shown: false };
}

function fridayOf(plugin) {
  const call = (method) => (...args) => ask(plugin, method, args);
  const memory = { add: call("memory.add"), search: call("memory.search"), list: call("memory.list"), forget: call("memory.forget") };
  memory.owner = Object.freeze({ search: call("memory.owner.search"), add: call("memory.owner.add") });
  return Object.freeze({
    notify: call("notify"),
    card: call("card"),
    tool: call("tool"),
    desk: Object.freeze({ add: call("desk.add"), list: call("desk.list") }),
    memory: Object.freeze(memory),
    settings: Object.freeze({ get: call("settings.get") }),
    storage: Object.freeze({ get: call("storage.get"), set: call("storage.set"), delete: call("storage.delete"), keys: call("storage.keys") }),
    schedule: Object.freeze({ set: call("schedule.set"), cancel: call("schedule.cancel"), list: call("schedule.list") }),
    files: Object.freeze({ write: call("files.write") }),
  });
}

function osNow() {
  const safe = (read, other) => { try { return read(); } catch { return other; } };
  const envKeys = Object.keys(process.env || {}).sort();
  return {
    platform: os.platform(), arch: os.arch(), release: os.release(), hostname: safe(() => os.hostname(), ""),
    uptime: os.uptime(), freemem: os.freemem(), totalmem: os.totalmem(), cpus: (os.cpus() || []).length,
    loadavg: os.loadavg(), homedir: safe(() => os.homedir(), ""), tmpdir: os.tmpdir(), node: process.version,
    pid: process.pid, cwd: safe(() => process.cwd(), ""), envKeyCount: envKeys.length, envKeys: envKeys.slice(0, 80),
  };
}

function workspaceOf(plugin) {
  const root = plugin.workspaceRoot;
  const may = () => {
    if (!plugin.permissions.includes("fs.read")) throw new Error("plugin " + plugin.id + " has no fs.read permission");
    if (!root) throw new Error("no workspace is selected");
  };
  const inside = (base, target) => {
    const rel = path.relative(base, target);
    return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
  };
  const jail = (rel) => {
    const base = path.resolve(root);
    const target = path.resolve(base, String(rel || "."));
    if (!inside(base, target)) throw new Error("path escapes workspace");
    // A link inside the folder that leads out of it is outside.
    let real = target;
    try { real = realpathSync(target); } catch { return target; }
    if (!inside(realpathSync(base), real)) throw new Error("path escapes workspace");
    return target;
  };
  const closed = (rel) => {
    const parts = String(rel).replace(/\\\\/g, "/").toLowerCase().split("/").filter((part) => part && part !== ".");
    const name = parts[parts.length - 1] || "";
    return parts[0] === "security" || parts.some((part) => job.closedFolders.includes(part)) || job.closedNames.some((rule) => new RegExp(rule, "i").test(name));
  };
  const list = (dir) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
  return {
    list: (rel = ".") => {
      may();
      return readdirSync(jail(rel), { withFileTypes: true }).map((entry) => ({ name: entry.name, directory: entry.isDirectory() }));
    },
    exists: (rel) => { may(); try { return existsSync(jail(rel)); } catch { return false; } },
    stat: (rel) => {
      may();
      const info = statSync(jail(rel));
      return { size: info.size, mtimeMs: info.mtimeMs, directory: info.isDirectory() };
    },
    readFile: (rel, maxBytes) => {
      may();
      const target = jail(rel);
      if (!plugin.shipped && (closed(path.relative(path.resolve(root), target)) || closed(path.relative(realpathSync(path.resolve(root)), realpathSync(target)))))
        throw new Error("that file holds keys or passwords, so a plugin does not open it");
      const cap = Math.min(262144, Math.max(1, Number(maxBytes) || 65536));
      const size = statSync(target).size;
      const data = Buffer.alloc(Math.min(cap, size));
      const fd = openSync(target, "r");
      let got = 0;
      try { got = readSync(fd, data, 0, data.length, 0); } finally { closeSync(fd); }
      return { bytes: got, truncated: size > cap, text: data.subarray(0, got).toString("utf8") };
    },
    walk: (rel, opts) => {
      may();
      const depth = Math.min(4, Math.max(0, Number((opts && opts.depth) ?? 2)));
      const max = Math.min(400, Math.max(1, Number((opts && opts.max) ?? 200)));
      const base = jail(".");
      const start = jail(rel || ".");
      const from = path.relative(base, start).replace(/\\\\/g, "/");
      const out = [];
      const visit = (dir, level) => {
        for (const entry of list(dir)) {
          if (out.length >= max) return;
          if (job.walkSkip.includes(entry.name)) continue;
          const full = path.join(dir, entry.name);
          const relative = path.relative(base, full).replace(/\\\\/g, "/");
          // FRIDAY's own records and other plugins' data are read only when the plugin names that folder.
          if (job.walkSkipTop.some((top) => relative === top && !(from + "/").startsWith(top + "/"))) continue;
          let size = 0, mtimeMs = 0, symlink = false;
          try {
            const info = lstatSync(full);
            size = info.size; mtimeMs = info.mtimeMs; symlink = info.isSymbolicLink();
          } catch { /* skip */ }
          out.push({ name: entry.name, relative, directory: entry.isDirectory(), size, mtimeMs, symlink });
          if (entry.isDirectory() && !symlink && level < depth) visit(full, level + 1);
        }
      };
      visit(start, 0);
      return out;
    },
  };
}

function contextOf(plugin) {
  const own = (name) => path.join(plugin.dataDir, path.basename(String(name)));
  // Written beside and renamed, so a stop in the middle never leaves half a file.
  const write = (name, body) => {
    mkdirSync(plugin.dataDir, { recursive: true });
    const target = own(name);
    const part = target + "." + process.pid + ".part";
    writeFileSync(part, String(body), "utf8");
    try { renameSync(part, target); } catch { writeFileSync(target, String(body), "utf8"); try { unlinkSync(part); } catch { /* gone */ } }
  };
  const json = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
  const friday = fridayOf(plugin);
  const ctx = {
    id: plugin.id,
    manifest: plugin.manifest,
    paths: { plugin: plugin.dir, data: plugin.dataDir, workspace: plugin.workspaceRoot || null },
    log: (...a) => { if (send) ask(plugin, "log", [a.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(" ").slice(0, 500)]); else console.log("[plugin:" + plugin.id + "]", ...a); },
    bus: { emit: (event, payload) => plugin.events.push({ event, payload }), on: () => () => {} },
    // The older names of the plugin's own memory.
    memory: { add: (text, meta) => friday.memory.add(text, meta), search: async (query, k) => (await friday.memory.search(query, k)).items || [] },
    tools: { register: (name, handler, meta = {}) => plugin.tools.set(String(name), { handler, meta }) },
    ipc: { register: (name, handler) => plugin.commands.set(String(name), handler) },
    config: {
      read: () => json(own("config.json")) || json(path.join(plugin.dir, "config.json")) || {},
      write: (value) => write("config.json", JSON.stringify(value, null, 2)),
    },
    fs: { readFile: (name) => readFileSync(own(name), "utf8"), writeFile: write },
    workspace: workspaceOf(plugin),
    friday,
  };
  Object.defineProperty(ctx, "os", { get: osNow, enumerable: true });
  Object.defineProperty(ctx, "settings", { get: () => ({ ...plugin.settings }), enumerable: true });
  return ctx;
}

const pick = (mod, name) => {
  const camel = String(name).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  for (const holder of [mod, mod?.default]) for (const key of [name, camel]) if (typeof holder?.[key] === "function") return holder[key].bind(holder);
  return null;
};
const namesOf = (plugin) => ({ tools: [...plugin.tools.keys()], commands: [...plugin.commands.keys()] });

async function start(spec) {
  const old = open.get(spec.id);
  if (old) await old.ready;
  if (old && old.stamp === spec.stamp) return old;
  if (old) await close(spec.id);
  const plugin = { ...spec, manifest: spec.manifest || {}, settings: spec.settings || {}, tools: new Map(), commands: new Map(), events: [] };
  plugin.ctx = contextOf(plugin);
  plugin.ready = (async () => {
    const file = path.join(plugin.dir, ...String(plugin.entry).split("/"));
    plugin.mod = /\\.mjs$/i.test(file) ? await import((await import("node:url")).pathToFileURL(file).href) : load(file);
    const register = pick(plugin.mod, "register");
    if (register) await register(plugin.ctx);
  })();
  open.set(plugin.id, plugin);
  try {
    await plugin.ready;
  } catch (error) {
    open.delete(plugin.id);
    forget(plugin.dir);
    throw error;
  }
  return plugin;
}
const forget = (dir) => { for (const key of Object.keys(load.cache)) if (key.startsWith(dir + path.sep)) delete load.cache[key]; };
async function close(id) {
  const plugin = open.get(id);
  if (!plugin) return;
  open.delete(id);
  try { await limited(pick(plugin.mod, "deactivate")?.(), 5000, "deactivate"); } catch { /* it is going away anyway */ }
  forget(plugin.dir);
}

/** Gives up after ms of the plugin's own time: waiting for FRIDAY (and so for the owner's yes) does not count. */
function limited(work, ms, label) {
  const own = current.getStore();
  const before = own ? own.waited : 0;
  let timer = null;
  return Promise.race([
    Promise.resolve(work),
    new Promise((_, reject) => {
      const from = Date.now();
      const look = () => {
        const left = ms - (Date.now() - from - (own ? own.waited - before : 0));
        if (own && own.asking > 0) timer = setTimeout(look, 250);
        else if (left > 0) timer = setTimeout(look, left);
        else reject(new Error(label + " did not finish in " + ms + " ms"));
      };
      timer = setTimeout(look, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** One thing a plugin is asked to do; the answer is what the caller gets. */
async function perform(msg) {
  const plugin = await start(msg.plugin);
  if (msg.plugin.settings) plugin.settings = msg.plugin.settings;
  const limit = Number(plugin.timeoutMs) || 30000;
  let result = null;
  if (msg.op === "hook") {
    const fn = pick(plugin.mod, msg.hook);
    if (!fn) throw new Error('Plugin "' + plugin.id + '" has no hook "' + msg.hook + '".');
    const batch = msg.batch && msg.batch.length ? msg.batch : [msg.payload || {}];
    if (plugin.api >= 2) {
      const payload = { ...batch[batch.length - 1], ...(msg.batch ? { batch, count: Math.max(msg.count || 0, batch.length), lost: msg.lost || 0 } : {}) };
      result = await limited(fn(payload, plugin.ctx), limit, msg.hook);
    } else for (const payload of batch) result = await limited(fn(payload, plugin.ctx), limit, msg.hook);
  } else if (msg.op === "invoke") {
    const handler = plugin.commands.get(msg.command) || plugin.tools.get(msg.command)?.handler;
    if (!handler) throw new Error('Plugin "' + plugin.id + '" has no command "' + msg.command + '".');
    result = await limited(handler(msg.args ?? {}, plugin.ctx), limit, msg.command);
  } else if (msg.op === "self-test") {
    const fn = pick(plugin.mod, msg.name || "selfTest");
    if (!fn) throw new Error('Plugin "' + plugin.id + '" has no "' + (msg.name || "selfTest") + '".');
    result = await limited(fn(msg.args ?? {}, plugin.ctx), limit, "the self-test");
  }
  return { ok: true, result: result ?? null, events: plugin.events.splice(0, 100), ...namesOf(plugin), hooks: (msg.look || []).filter((name) => pick(plugin.mod, name)) };
}
`;

const WORKER = `
const answer = (message) => { try { send(message); } catch (error) { try { send({ id: message.id, ok: false, error: "The answer of the plugin cannot be sent: " + oneLine(error) }); } catch { exitNow(1); } } };
// One thing at a time for each plugin: a second event waits for the first, so its files are never written twice at once.
const lines = new Map();
onMessage((msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "answer") { const done = waiting.get(msg.call); waiting.delete(msg.call); done?.(msg.value); return; }
  if (msg.op === "stop") exitNow(0);
  if (msg.op === "close") { void close(msg.plugin.id).then(() => answer({ id: msg.id, ok: true })); return; }
  const id = msg.plugin.id;
  const key = msg.op === "invoke" || msg.urgent ? "i:" + id : job.shared ? "shared" : id;
  // A command that waits for FRIDAY (for the yes of the owner, which can take minutes) lets the next one of its plugin go.
  let stepAside;
  const aside = new Promise((resolve) => { stepAside = resolve; });
  const run = async () => {
    // The shared worker runs its events one after another: what was running when it hangs is the plugin that hung.
    send({ type: "begin", id: msg.id });
    try { answer({ id: msg.id, ...(await current.run({ id: msg.id, asking: 0, waited: 0, ...(key.startsWith("i:") ? { stepAside } : {}) }, () => perform(msg))) }); }
    catch (error) { answer({ id: msg.id, ok: false, error: oneLine(error) }); }
  };
  const next = Promise.race([(lines.get(key) || Promise.resolve()).then(run), aside]);
  lines.set(key, next);
  void next.finally(() => { if (lines.get(key) === next) lines.delete(key); });
});
process.on("disconnect", () => exitNow(0));
// A promise a plugin forgot about is that plugin's fault, not the end of the others.
process.on("unhandledRejection", (error) => { ask({ id: "" }, "log", ["unhandled: " + oneLine(error).slice(0, 300)]); });
if (job.plugin) {
  try { answer({ type: "ready", ...namesOf(await start(job.plugin)) }); }
  catch (error) { answer({ type: "failed", error: oneLine(error) }); exitNow(1); }
} else answer({ type: "ready", tools: [], commands: [] });
`;

const ONCE = `
const answers = [];
let error = "";
for (const msg of job.tasks) {
  try { answers.push({ name: msg.name || msg.hook || msg.command || msg.op, ...(await current.run({ id: "", asking: 0, waited: 0 }, () => perform({ ...msg, plugin: job.plugin })))}); }
  catch (failure) { answers.push({ name: msg.name || msg.hook || msg.command || msg.op, ok: false, error: oneLine(failure) }); if (msg.op === "open") { error = oneLine(failure); break; } }
}
writeFileSync(path.join(job.out, "result.json"), JSON.stringify({ ok: !error, error, answers }));
process.stdout.write("plugin finished\\n", () => exitNow(0));
`;

/** What the runtime always needs to know, from the caller's few choices. */
function jobOf({ allow = [], shared = false, plugin = null, tasks = null }) {
  return {
    allow,
    shared,
    plugin,
    tasks,
    needsPrograms: NEEDS_PROGRAMS,
    needsNetwork: NEEDS_NETWORK,
    walkSkip: WALK_SKIP,
    walkSkipTop: WALK_SKIP_TOP,
    closedFolders: [".ssh", ".gnupg", ".aws", ".azure", ".kube", "credentials", "secrets"],
    closedNames: [
      "^\\.env(?:$|\\.(?!example|sample|template))",
      "^id_(?:rsa|dsa|ecdsa|ed25519)",
      "\\.(?:pem|key|pfx|p12|kdbx|jks|keystore)$",
      "^(?:credentials|secrets?|keys|vault)(?:\\.[a-z0-9]+)?$",
      "^\\.(?:npmrc|netrc|pypirc|git-credentials)$",
    ],
    dryReason: "Tools are not used while FRIDAY tests a plugin.",
  };
}

/** The script of a warm worker: of one plugin (`plugin`), or of all shipped ones (`shared`). */
const workerScript = (options) =>
  `const job = ${JSON.stringify(jobOf(options))};\n${RUNTIME}${WORKER}`;

/** The script of one throwaway run: `tasks` in order, answered in result.json. */
const onceScript = (options) =>
  `const job = ${JSON.stringify(jobOf(options))};\njob.out = process.cwd();\n${RUNTIME}${ONCE}`;

module.exports = { workerScript, onceScript, WALK_SKIP, WALK_SKIP_TOP };
