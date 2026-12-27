/**
 * FRIDAY · llama.cpp as her main runner: she starts it, loads and swaps models in it, watches it and stops it.
 *
 * One llama-server in router mode holds no model itself; every model runs in a child process of its own, so a model that
 * crashes takes nothing with it. Which file a tag is comes from electron/chat-files.cjs, how it is launched from
 * electron/llama-runtime.cjs (`launchTuning`, `presetValues`), and both land in `<root>/runtime/llama/presets.ini`, which
 * the server reads again without a restart. Port and key are made for this app run; the key is held in memory and in the
 * environment of the server, never in a file, an argument or a log line.
 *
 * A model keeps its tag; `ensure(tag)` answers whether this runner serves it now. When it cannot, the caller goes on with
 * the next runner of config/model-runners.json (Ollama), so nothing here ever ends a turn:
 *   - a file this build cannot read is remembered in `<root>/runtime/llama/verdicts.json` until the build, the backend or
 *     the file changes, or the owner tries it again;
 *   - too little memory, a time-out or a crash is not a verdict: three in a row pause that model for a while.
 *
 * Facts proved against the program itself on 2026-12-27 (build 13636): a model name with ":" is changed by the server, a
 * failed load ends within a second with `status.failed`, `/models/unload?wait=1` returns when the memory is free, and no
 * child outlives a killed server.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const chatFiles = require("./chat-files.cjs");

const START_LIMIT_MS = 30_000;
const LOAD_LIMIT_MS = 120_000;
const UNLOAD_LIMIT_MS = 15_000;
const PROBE_LIMIT_MS = 120_000;
const POLL_MS = 150;
const FILES_MEMO_MS = 60_000;
const BIN_MEMO_MS = 30_000;
/** Failures in a row that pause a model, or the server itself, and for how long. */
const TRIP_AFTER = 3;
const PAUSE_MS = 5 * 60_000;
/** After it failed inside a turn a model stays with the runner that answered, so it is not loaded in both. */
const AWAY_MS = 2 * 60_000;
const NOTE_LINES = 30;
const GB = 1024 ** 3;
const PAUSED = "llama.cpp stopped several times; FRIDAY tries again in a few minutes";
const OLD_BUILD = "this llama.cpp build cannot serve several models: update it";

const EMBEDS = /(^|[-_/.:])(embed|embedding|embeddinggemma|bge|minilm|e5|nomic-embed|rerank)/i;
const NO_ROOM =
  /out of memory|OutOfDeviceMemory|failed to (allocate|fit)|unable to allocate|not enough memory|insufficient memory|bad_alloc|failed to mmap/i;
const CANNOT_READ = [
  /unknown (model architecture|(pre-)?tokenizer|projector)/i,
  /only supports up to version|failed to read (header|magic)|(invalid|bad) magic/i,
  /missing tensor|tensor '[^']*' (not found|has wrong)|wrong (number of|shape|array length)/i,
  /key not found in model|unsupported (model|file|projector)|failed to load (clip|mmproj|multimodal)/i,
  // Any other cause the loader gives; "failed to load model from <file>" repeats a cause that stands above it.
  /error loading (model|hyperparameters|vocabulary|architecture)[^:]*: (?!llama_model_loader: failed to load|error loading).{4}/i,
];

/** Room for prompts read before, kept in RAM so a side job does not cost the next answer its head start. */
function cacheRamMb(ramGb) {
  const ram = Number(ramGb) || 0;
  if (ram < 12) return 256;
  if (ram < 24) return 512;
  return ram < 48 ? 1024 : 2048;
}

const SAMPLING_KEYS = {
  temperature: "temp",
  top_k: "top-k",
  top_p: "top-p",
  min_p: "min-p",
  presence_penalty: "presence-penalty",
  frequency_penalty: "frequency-penalty",
  repeat_penalty: "repeat-penalty",
};

/** In the preset file ";" and "#" begin a comment, and nothing takes that meaning away. */
const COMMENT = /[;#]/;

/** One section of the preset file. A value on several lines could add a key of its own, so it never gets in. */
function sectionText(name, values) {
  const lines = Object.entries(values)
    .filter(([, value]) => value !== null && value !== undefined && !/[\r\n]/.test(String(value)))
    .map(([key, value]) => `${key} = ${value}`);
  return `[${name}]\n${lines.join("\n")}\n`;
}

/** What went wrong with a load, from the lines its process wrote: `{ kind: "format" | "memory" | "other", reason }`. */
function readFailure(lines, exitCode = null) {
  const said = (Array.isArray(lines) ? lines : []).map((line) => line.trim()).filter(Boolean);
  const room = said.find((line) => NO_ROOM.test(line));
  if (room) return { kind: "memory", reason: "there was not enough free memory for it" };
  const cause = said.find((line) => CANNOT_READ.some((words) => words.test(line)));
  if (cause) return { kind: "format", reason: cleanLine(cause) };
  const last = said.filter((line) => /error|failed/i.test(line)).at(-1);
  return {
    kind: "other",
    reason: last
      ? cleanLine(last)
      : exitCode === null
        ? "it did not load"
        : `its process ended while loading (${exitCode})`,
  };
}

/** A log line without its clock and source columns, and without the folders of the owner's PC. */
function cleanLine(line) {
  return String(line)
    .replace(/^\[\d+\]\s*/, "")
    .replace(/^[\d.]+\s+[IWED]\s+/, "")
    .replace(/^\S+\s+[\w():]+:\s+/, "")
    .replace(/^(\w+:\s+)+/, "")
    .replace(/^error loading model:\s+/i, "")
    .replace(/'?(?:[A-Za-z]:\\|\/)[^'"\n]*[\\/]([^\\/'"\n]+)'?/g, "$1")
    .trim()
    .slice(0, 200);
}

/**
 * @param {object} deps
 * @param {() => string} deps.root                 the FRIDAY folder
 * @param {() => boolean} [deps.enabled]           the owner's switch "Use llama.cpp first"
 * @param {() => boolean} [deps.halted]            Stop everything is on: nothing starts
 * @param {() => object|null} [deps.facts]         hardware facts (cpu, gpus, ramGb)
 * @param {() => object|null} [deps.plan]          the chat plan of this PC ({ tag, runtime })
 * @param {(tag: string) => number|null} [deps.ctxOf]  the context window a tag is served with
 * @param {(tag: string) => {draft_num_predict?: number}} [deps.draftOf]  the measured draft setting of a tag
 * @param {(tag: string) => string} [deps.pickOf]  the runner the owner chose for a model, "" for FRIDAY's own order
 * @param {() => number} [deps.maxModels]          how many chat models may be in memory at once
 * @param {(tag: string) => boolean} [deps.isPinned]   held for a live talk or by the owner
 * @param {(tag: string) => boolean} [deps.isBusy]     a turn is using it now
 * The rest (runtime, spawn, fetch, clock, files, track, priority, stopChild) are the real ones unless a test hands in its own.
 */
function createLlamaService(deps = {}) {
  const runtime = deps.runtime || require("./llama-runtime.cjs");
  // A call names its own limit; one that names none ends after a minute.
  const request =
    deps.fetch || ((url, init) => fetch(url, { signal: AbortSignal.timeout(60_000), ...init }));
  const now = deps.now || Date.now;
  const log = deps.log || (() => {});
  const nap = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const root = () => String(deps.root?.() || "");
  const enabled = () => deps.enabled?.() !== false;
  const halted = () => deps.halted?.() === true;
  const folder = () => path.join(root(), "runtime", "llama");
  /**
   * Where the server stands: a neutral folder, so it never keeps the FRIDAY folder from being moved. Only when the
   * FRIDAY folder has a ";" or "#" in its name does it stand in there, and the files are named from there.
   */
  const standsIn = () => (COMMENT.test(root()) ? root() : require("node:os").tmpdir());
  /** A file as the preset file may name it, or "" when its path cannot be written there. */
  const writtenPath = (file) => {
    if (!COMMENT.test(file)) return file;
    const near = path.relative(standsIn(), file);
    return COMMENT.test(near) ? "" : near;
  };
  const keyOf = chatFiles.tagKey;

  /** The server FRIDAY runs, or null: `{ child, base, bin, tag, backend }`. */
  let server = null;
  let starting = null;
  let stopTicket = 0;
  /** Kept for the whole app run: a restart answers on the same address with the same key. */
  let port = 0;
  let key = "";
  let reason = "";
  let crash = { at: [], pausedUntil: 0 };
  let restartTimer = null;

  let files = { at: 0, key: "", rows: new Map(), job: null };
  let binMemo = { at: 0, key: "", value: null };
  let written = { text: "", sections: new Map() };
  let reloadWanted = false;

  /** What the server last said about each model name: "loaded", "loading", "unloaded" ... */
  let remote = new Map();
  /** Per model name: the child's port, its last log lines and the layers it put on the card. */
  const children = new Map();
  const nameOfPort = new Map();
  const usedAt = new Map();
  const loading = new Map();
  /** Loads that were called off (a voice load needed the place, the owner pressed Unload): no fault of the model. */
  const calledOff = new Set();
  const trouble = new Map();
  let verdictMemo = { root: "", rows: null };
  let last = null;
  const listeners = new Set();

  /* ---------------------------------------------------------------- telling the others */

  /** Everyone who must know where the models are now. Awaited, so a turn never starts on an old address. */
  async function changed() {
    await Promise.all(
      [...listeners].map((fn) =>
        Promise.resolve()
          .then(() => fn(state()))
          .catch(() => undefined),
      ),
    );
  }

  const noteFallback = (tag, to, why, from = "llamacpp") => {
    last = { tag: String(tag), from, to, reason: String(why || "").slice(0, 200), at: now() };
    log(`llama.cpp: ${tag} goes to ${to}: ${last.reason}`);
    void changed();
  };

  /** The kernel had no answer from this model and asks the next runner: it stays there for a while. */
  const away = new Map();
  function failedInTurn(tag, why, to = "ollama") {
    noteTrouble(tag);
    // Nobody else on this PC has it: it stays here and is loaded again, or the talk would have no brain at all.
    if (!to) return;
    away.set(keyOf(tag), now() + AWAY_MS);
    const back = setTimeout(() => {
      away.delete(keyOf(tag));
      void changed();
    }, AWAY_MS);
    back.unref?.();
    noteFallback(tag, to, why);
  }

  /* ---------------------------------------------------------------- verdicts and pauses */

  const verdictFile = () => path.join(folder(), "verdicts.json");
  function verdicts() {
    if (verdictMemo.root === root() && verdictMemo.rows) return verdictMemo.rows;
    let rows = {};
    try {
      const found = JSON.parse(fs.readFileSync(verdictFile(), "utf8"));
      if (found?.schema === 1 && found.models && typeof found.models === "object")
        rows = found.models;
    } catch {
      /* none yet */
    }
    verdictMemo = { root: root(), rows };
    return rows;
  }
  function saveVerdicts(rows) {
    verdictMemo = { root: root(), rows };
    writeWhole(verdictFile(), `${JSON.stringify({ schema: 1, models: rows }, null, 2)}\n`);
  }
  /** Which file, with which build: a verdict says nothing about another one. */
  const printOf = (row) => {
    const engine = server || engineNow();
    return [row.bytes, Math.round(row.mtimeMs || 0), engine?.tag || "", engine?.backend || ""].join(
      "|",
    );
  };
  function verdictOf(row) {
    const found = verdicts()[keyOf(row.tag)];
    return found && found.print === printOf(row) ? found : null;
  }

  function noteTrouble(tag) {
    const id = keyOf(tag);
    const count = (trouble.get(id)?.count || 0) + 1;
    trouble.set(id, { count, until: count >= TRIP_AFTER ? now() + PAUSE_MS : 0 });
  }
  const pausedUntil = (tag) => {
    const row = trouble.get(keyOf(tag));
    if (!row?.until) return 0;
    if (row.until > now()) return row.until;
    trouble.delete(keyOf(tag));
    return 0;
  };

  /* ---------------------------------------------------------------- the program */

  /** The installed llama.cpp build in use, read at most twice a minute: `{ bin, tag, backend }`, or null. */
  function engineNow({ fresh = false } = {}) {
    if (!fresh && binMemo.key === root() && now() - binMemo.at < BIN_MEMO_MS) return binMemo.value;
    let value = null;
    try {
      const pick = root() ? runtime.chooseEngine(root(), { prefer: "official" }) : null;
      const bin = pick?.bin || (root() ? runtime.findServer(root()) : null);
      if (bin)
        value = {
          bin,
          tag: String(pick?.entry?.tag || ""),
          backend: pick?.entry?.backend || null,
        };
    } catch {
      value = null;
    }
    binMemo = { at: now(), key: root(), value };
    return value;
  }

  /* ---------------------------------------------------------------- the files */

  /** Read again which models this PC holds (in the disk worker). `force` after a download, an import or a delete. */
  async function refreshFiles({ force = false } = {}) {
    if (files.job) {
      await files.job;
      if (!force) return files.rows;
    }
    if (!force && files.key === root() && files.at && now() - files.at < FILES_MEMO_MS)
      return files.rows;
    const at = root();
    const read =
      deps.listFiles ||
      ((where) =>
        require("./disk-worker.cjs").diskWorker.run({ job: "chat-files", root: where }, () =>
          chatFiles.list({ root: where, env: process.env }),
        ));
    files.job = Promise.resolve()
      .then(() => read(at))
      .catch(() => null)
      .then((rows) => {
        // A walk that failed says nothing about the files: what was known stands.
        if (Array.isArray(rows)) files.rows = new Map(rows.map((row) => [keyOf(row.tag), row]));
        files.at = now();
        files.key = at;
        files.job = null;
        return files.rows;
      });
    return files.job;
  }

  const rowOf = (tag) => files.rows.get(keyOf(tag)) || null;
  const chatRows = () => [...files.rows.values()].filter((row) => !isEmbedding(row));
  const isEmbedding = (row) =>
    row.kind ? row.kind === "embedding" || row.kind === "rerank" : EMBEDS.test(row.tag);

  /**
   * Why this runner does not take a model, or "" when it does. Read from what is known; it starts nothing.
   */
  function refusal(tag) {
    if (!enabled()) return "llama.cpp is switched off";
    if (halted()) return "everything is stopped";
    if (deps.pickOf?.(tag) === "ollama") return "you chose Ollama for it";
    if (!engineNow()) return "llama.cpp is not installed";
    if (!server && crash.pausedUntil > now()) return reason || PAUSED;
    if (tooOld()) return OLD_BUILD;
    const row = rowOf(tag);
    if (!row) return "its file is not in a form llama.cpp can open here";
    if (isEmbedding(row)) return "it is a memory model, not a chat model";
    if ([row.model, row.mmproj, row.draft].some((file) => file && !writtenPath(file)))
      return 'the name of its folder or file holds a ";" or "#", which llama.cpp cannot read';
    const verdict = verdictOf(row);
    if (verdict) return verdict.reason;
    if (away.get(keyOf(tag)) > now())
      return "it stopped in the last answer; it is tried again soon";
    return pausedUntil(tag)
      ? "it failed to start several times; FRIDAY tries again in a few minutes"
      : "";
  }
  /** The build that proved unable to serve several models, by its file: another build is asked again. */
  let oldBin = "";
  const tooOld = () => Boolean(oldBin) && oldBin === engineNow()?.bin;
  const serves = (tag) => refusal(tag) === "";

  /* ---------------------------------------------------------------- the preset file */

  function valuesOf(row) {
    const facts = deps.facts?.() || null;
    const plan = deps.plan?.() || null;
    const live = plan?.runtime || {};
    const engine = server || engineNow() || {};
    const gpu = runtime.isGpuBackend(engine.backend);
    // Never more than the model was trained for.
    const ctx = Math.min(Number(deps.ctxOf?.(row.tag)) || 8192, row.contextLength || Infinity);
    const planned = keyOf(plan?.tag) === keyOf(row.tag);
    const tuning = runtime.launchTuning(
      // On battery a launch uses fewer threads. A model stays loaded over a pulled plug, so this file does not follow it.
      facts ? { ...facts, power: null } : null,
      {
        backend: engine.backend,
        cpus: require("node:os").cpus().length,
        ctx,
        modelGb: row.bytes / GB,
        moe: row.experts > 0,
        nCpuMoe: planned ? live.nCpuMoe : undefined,
        fitTargetMb: live.fitTargetMb,
        physicalCores: live.physicalCores,
        performanceCores: live.performanceCores,
        efficiencyCores: live.efficiencyCores,
        device: engine.device,
      },
    );
    const draft = Number(
      drafting.get(keyOf(row.tag)) ?? deps.draftOf?.(row.tag)?.draft_num_predict,
    );
    return {
      model: writtenPath(row.model),
      ...(row.mmproj ? { mmproj: writtenPath(row.mmproj) } : {}),
      ...runtime.presetValues({
        ctx,
        tuning,
        gpu,
        mmprojOffload: !(planned && live.mmprojOffload === false),
      }),
      // Thinking is off unless a turn asks for it (chat_template_kwargs), as on the other runner.
      reasoning: "off",
      ...Object.fromEntries(
        Object.entries(chatFiles.samplingOf(row)).map(([name, value]) => [
          SAMPLING_KEYS[name],
          value,
        ]),
      ),
      ...(draft > 0
        ? {
            "spec-type": "draft-mtp",
            "spec-draft-n-max": Math.min(16, draft),
            ...(row.draft ? { "spec-draft-model": writtenPath(row.draft) } : {}),
          }
        : {}),
    };
  }

  /** The keys that make a loaded model wrong when they differ; the rest waits until it is loaded again anyway. */
  const MUST = ["model", "mmproj", "ctx-size", "spec-type", "spec-draft-n-max", "spec-draft-model"];
  const sameWhereItCounts = (a, b) =>
    MUST.every((name) => String(a[name] ?? "") === String(b[name] ?? ""));

  function writeWhole(file, text) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, text, "utf8");
    fs.renameSync(tmp, file);
  }

  /**
   * Bring the preset file up to date and let the server read it again. The server unloads a model whose section changed,
   * so a change to one that is answering, or is held for a talk, waits; `for` is the tag about to load, which never waits.
   */
  async function syncPresets({ for: wanted = null } = {}) {
    const sections = new Map();
    let held = false;
    for (const row of chatRows()) {
      if (!writtenPath(row.model)) continue;
      const fresh = valuesOf(row);
      const before = written.sections.get(row.name);
      const inUse = isLoaded(row.name) || loading.has(keyOf(row.tag));
      if (before && inUse) {
        const same = sameWhereItCounts(before, fresh);
        const mayChange =
          keyOf(row.tag) === keyOf(wanted) ||
          !(loading.has(keyOf(row.tag)) || deps.isBusy?.(row.tag) || deps.isPinned?.(row.tag));
        if (!same && !mayChange) held = true;
        sections.set(row.name, same || !mayChange ? before : fresh);
      } else sections.set(row.name, fresh);
    }
    // A file that went while its model answers keeps its section until the model is unloaded.
    for (const [name, values] of written.sections) {
      const tag = tagOfName(name);
      if (!sections.has(name) && isLoaded(name) && tag && deps.isBusy?.(tag)) {
        sections.set(name, values);
        held = true;
      }
    }
    const text = `version = 1\n\n${sectionText("*", {
      jinja: true,
      "cache-ram": cacheRamMb(deps.facts?.()?.ramGb ?? require("node:os").totalmem() / GB),
    })}\n${[...sections].map(([name, values]) => sectionText(name, values)).join("\n")}`;
    reloadWanted = held;
    if (text === written.text) return false;
    writeWhole(path.join(folder(), "presets.ini"), text);
    written = { text, sections };
    if (server) await ask("/models?reload=1").catch(() => null);
    return true;
  }

  const tagOfName = (name) => {
    for (const row of files.rows.values()) if (row.name === name) return row.tag;
    return null;
  };

  /* ---------------------------------------------------------------- talking to the server */

  async function ask(where, { body, timeout = 5000, keyed = true, signal } = {}) {
    const at = server?.base || `http://127.0.0.1:${port}`;
    const limit = AbortSignal.timeout(timeout);
    const res = await request(`${at}${where}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(keyed ? { authorization: `Bearer ${key}` } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    const answer = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body: answer };
  }
  const saidWrong = (res) =>
    String(res?.body?.error?.message || res?.body?.error || `HTTP ${res?.status ?? 0}`).slice(
      0,
      200,
    );

  /** Ask what is loaded. Null when the server does not answer. */
  async function readRemote() {
    if (!server) return null;
    const res = await ask("/models", { timeout: 4000 }).catch(() => null);
    if (!res?.ok || !Array.isArray(res.body?.data)) return null;
    remote = new Map(res.body.data.map((row) => [String(row.id), row.status || {}]));
    return remote;
  }
  const isLoaded = (name) => ["loaded", "sleeping"].includes(remote.get(name)?.value);

  /* ---------------------------------------------------------------- what the processes write */

  function childOf(name) {
    if (!children.has(name)) children.set(name, { lines: [], offload: null });
    return children.get(name);
  }
  function readLine(line) {
    const spawned = /spawning server instance with name=(\S+) on port (\d+)/.exec(line);
    if (spawned) {
      for (const [port, name] of nameOfPort) if (name === spawned[1]) nameOfPort.delete(port);
      nameOfPort.set(spawned[2], spawned[1]);
      children.set(spawned[1], { lines: [], offload: null });
      return;
    }
    const own = /^\[(\d+)\]\s?(.*)$/.exec(line);
    if (own) {
      const name = nameOfPort.get(own[1]);
      if (!name) return;
      const child = childOf(name);
      const offload = runtime.parseOffload(own[2]);
      if (offload) child.offload = offload;
      if (/\sE\s|error|fail/i.test(own[2])) {
        // The first lines name the cause, the later ones repeat that it failed.
        if (child.lines.length < NOTE_LINES) child.lines.push(own[2]);
      }
      return;
    }
    // A build made without child processes can never hold a model for us.
    if (/subprocess is not enabled/i.test(line)) {
      oldBin = server?.bin || engineNow()?.bin || "";
      reason = OLD_BUILD;
    }
  }
  function watch(stream) {
    let rest = "";
    stream?.on?.("data", (chunk) => {
      const lines = (rest + String(chunk)).split(/\r?\n/);
      // A line without an end is never kept for long.
      rest = (lines.pop() || "").slice(-4096);
      lines.forEach(readLine);
    });
    stream?.on?.("error", () => undefined);
  }

  /* ---------------------------------------------------------------- start and stop */

  const kill = (child) => {
    try {
      (deps.stopChild || require("./app-lifecycle.cjs").stopChild)(child, "SIGTERM");
    } catch {
      /* already gone */
    }
  };

  /** Start the server (once, however many ask) and prove that it is ours. `{ ok, reason }`. It loads no model. */
  function start() {
    if (server) return Promise.resolve({ ok: true });
    if (starting) return starting;
    const ticket = stopTicket;
    starting = startNow(ticket)
      .catch((error) => ({ ok: false, reason: String(error?.message || error) }))
      .then(async (result) => {
        starting = null;
        // A start that was not wanted (Stop, switched off) is no fault, so nothing is said about it afterwards.
        if (result.ok) reason = "";
        else if (!result.quiet) reason = result.reason;
        if (!result.ok && !result.quiet) {
          log(`llama.cpp did not start: ${result.reason}`);
          // A program that never comes up costs every turn its whole waiting time: it is left alone for a while too.
          if (result.launched) noteCrash();
        }
        await changed();
        return result;
      });
    return starting;
  }

  async function startNow(ticket) {
    const refuse = (why, more = {}) => ({ ok: false, reason: why, ...more });
    if (!root()) return refuse("no FRIDAY folder is chosen", { quiet: true });
    if (!enabled()) return refuse("llama.cpp is switched off", { quiet: true });
    if (halted()) return refuse("everything is stopped", { quiet: true });
    if (crash.pausedUntil > now()) return refuse(PAUSED, { quiet: true });
    const engine = engineNow({ fresh: true });
    if (!engine) return refuse("llama.cpp is not installed");
    const help = await runtime.serverHelp(engine.bin, deps.helpDeps || {});
    if (!help) return refuse("the installed llama.cpp did not run");
    if (!runtime.routerCapable(help)) {
      oldBin = engine.bin;
      return refuse(OLD_BUILD);
    }
    await refreshFiles();
    const facts = deps.facts?.() || null;
    if (runtime.isGpuBackend(engine.backend) && (facts?.gpus?.length ?? 0) >= 2) {
      const devices = await (deps.probeDevices || require("./llama-devices.cjs").probeDevices)(
        engine.bin,
      );
      engine.device = runtime.chooseDevice(devices, facts, { backend: engine.backend })?.id;
    }
    key ||= runtime.newLaunchKey();
    for (let round = 0; round < 2; round += 1) {
      if (!port || round) port = await runtime.freeLoopbackPort();
      if (ticket !== stopTicket) return refuse("it was stopped", { quiet: true });
      remote = new Map();
      written = { text: "", sections: new Map() };
      await syncPresets();
      const up = await launch(engine, ticket);
      if (up.ok || !up.again) return { ...up, launched: true };
    }
    return refuse("llama.cpp could not open a port on this PC", { launched: true });
  }

  async function launch(engine, ticket) {
    const args = runtime.routerArgs({
      port,
      preset: path.join(folder(), "presets.ini"),
      modelsMax: Math.max(1, Number(deps.maxModels?.()) || 1),
    });
    let gone = null;
    const child = (deps.spawn || require("node:child_process").spawn)(engine.bin, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      cwd: standsIn(),
      // Its own empty cache folder: the server would otherwise list every model of the owner's download caches too.
      env: {
        ...runtime.coreEnv(key, deps.env || process.env),
        LLAMA_CACHE: path.join(folder(), "cache"),
      },
    });
    const tail = [];
    const keep = (chunk) => {
      tail.push(String(chunk).slice(-400));
      if (tail.length > 5) tail.shift();
    };
    child.stderr?.on?.("data", keep);
    child.stdout?.on?.("data", keep);
    watch(child.stdout);
    watch(child.stderr);
    child.once("error", (error) => (gone ??= String(error?.message || error)));
    child.once("exit", (code) => {
      gone ??= String(code ?? "ended");
      if (server?.child === child) void crashed(gone);
    });
    (deps.track || require("./app-lifecycle.cjs").trackOwned)("runner", child, engine.bin);
    try {
      // The window comes first: the server and the model processes it starts run below normal.
      (deps.priority || require("./process-priority.cjs").createPriorityManager({})).lowerChild?.(
        child.pid,
        "language model server",
      );
    } catch {
      /* a refused priority change never stops the server */
    }
    const fail = (why, more = {}) => {
      kill(child);
      return { ok: false, reason: why, ...more };
    };
    const until = now() + (deps.startLimitMs ?? START_LIMIT_MS);
    for (;;) {
      if (ticket !== stopTicket) return fail("it was stopped", { quiet: true });
      if (gone !== null) {
        const taken = /couldn't bind|address already in use|failed to bind/i.test(tail.join(""));
        return fail(`llama.cpp ended while starting (${gone})`, { again: taken });
      }
      const health = await ask("/health", { keyed: false, timeout: 1500 }).catch(() => null);
      if (health?.ok) break;
      if (now() > until) return fail("llama.cpp started but did not answer");
      await nap(POLL_MS);
    }
    // The address is ours only when it refuses a caller without this run's key and takes the key.
    const bare = await ask("/models", { keyed: false }).catch(() => null);
    const keyed = await ask("/models").catch(() => null);
    if (bare?.status !== 401 || !keyed?.ok)
      return fail("another program answered on llama.cpp's port", { again: true });
    if (gone !== null || ticket !== stopTicket) return fail("it was stopped", { quiet: true });
    server = { child, base: `http://127.0.0.1:${port}`, startedAt: now(), ...engine };
    log(
      `llama.cpp ${engine.tag || "server"} (${engine.backend || "own build"}) serves the local models`,
    );
    return { ok: true };
  }

  function noteCrash() {
    crash.at = [...crash.at.filter((at) => now() - at < PAUSE_MS), now()];
    if (crash.at.length >= TRIP_AFTER) crash = { at: [], pausedUntil: now() + PAUSE_MS };
  }

  /** The server ended by itself. Turns go to the next runner at once; it comes back, and so does a model held for a talk. */
  async function crashed(code) {
    const held = [...remote]
      .filter(([, status]) => status.value === "loaded")
      .map(([name]) => tagOfName(name))
      .filter((tag) => tag && deps.isPinned?.(tag));
    server = null;
    remote = new Map();
    reason = `llama.cpp stopped by itself (${code})`;
    log(reason);
    noteCrash();
    await changed();
    if (crash.pausedUntil > now() || !enabled() || halted()) return;
    clearTimeout(restartTimer);
    restartTimer = setTimeout(async () => {
      const up = await start();
      if (up.ok)
        for (const tag of held) await Promise.resolve(deps.rewarm?.(tag)).catch(() => null);
    }, deps.restartMs ?? 1000);
    restartTimer.unref?.();
  }

  /** Stop the server and every model in it. */
  async function stop(why = "") {
    stopTicket += 1;
    clearTimeout(restartTimer);
    const child = server?.child;
    server = null;
    remote = new Map();
    reason = why;
    if (child) {
      const ended = new Promise((resolve) => child.once("exit", () => resolve(true)));
      kill(child);
      // It waits for its model processes; one that is deep in a prompt must not hold up a stop. They end with it.
      if (!(await Promise.race([ended, nap(deps.stopLimitMs ?? 3000)]))) child.kill?.("SIGKILL");
    }
    if (starting) await starting.catch(() => null);
    await changed();
    return true;
  }

  /* ---------------------------------------------------------------- models in and out */

  /** Is this model reading or writing now? Its own process says so, whoever asked; an unload would cut the answer. */
  async function answering(name) {
    const res = await ask(`/slots?autoload=false&model=${encodeURIComponent(name)}`).catch(
      () => null,
    );
    return Array.isArray(res?.body) && res.body.some((slot) => slot?.is_processing === true);
  }

  /** Make room before a load: the model used longest ago goes, never one a turn is using or a talk holds. */
  async function makeRoom(name) {
    const max = Math.max(1, Number(deps.maxModels?.()) || 1);
    const others = [...remote.keys()].filter((id) => id !== name && isLoaded(id));
    const free = others
      .map((id) => ({ id, tag: tagOfName(id) || id }))
      .filter(({ tag }) => !deps.isBusy?.(tag) && !deps.isPinned?.(tag))
      .sort((a, b) => (usedAt.get(a.id) || 0) - (usedAt.get(b.id) || 0));
    for (let count = others.length; count >= max && free.length; count -= 1) {
      const next = free.shift();
      if (await answering(next.id)) {
        count += 1;
        continue;
      }
      log(`llama.cpp: ${next.tag} makes room for ${tagOfName(name) || name}`);
      await unloadName(next.id);
    }
  }

  async function unloadName(name) {
    const tag = tagOfName(name);
    if (tag && loading.has(keyOf(tag))) calledOff.add(keyOf(tag));
    const res = await ask("/models/unload?wait=1", {
      body: { model: name },
      timeout: UNLOAD_LIMIT_MS,
    }).catch((error) => ({
      ok: false,
      status: 0,
      body: { error: String(error?.message || error) },
    }));
    remote.set(name, { value: res.ok ? "unloaded" : remote.get(name)?.value });
    if (!res.ok) await readRemote();
    if (reloadWanted) await syncPresets().catch(() => null);
    return isLoaded(name) ? { ok: false, error: saidWrong(res) } : { ok: true };
  }

  /**
   * Have this runner hold a model, ready to answer: `{ ok, runner: "llamacpp", cold, reason }`. One load per model
   * however many ask. `ok: false` always carries the reason, and the caller goes on with the next runner, but not when it
   * says `stopped`: the load was called off, so nobody waits for the model any more.
   */
  function ensure(tag, options = {}) {
    const id = keyOf(tag);
    // A load that was called off answers "stopped" to whoever asked for it, not to one who asks now.
    if (loading.has(id))
      return calledOff.has(id) ? loading.get(id).then(() => ensure(tag, options)) : loading.get(id);
    const job = ensureNow(tag, options)
      .catch((error) => ({ ok: false, reason: String(error?.message || error) }))
      .then((result) => ({ runner: "llamacpp", cold: false, reason: "", ...result }))
      .finally(() => {
        loading.delete(id);
        calledOff.delete(id);
      });
    loading.set(id, job);
    return job;
  }

  async function ensureNow(tag, { signal } = {}) {
    const ticket = stopTicket;
    const offCall = () => ({ ok: false, stopped: true, reason: reason || "it was stopped" });
    if (halted()) return { ok: false, stopped: true, reason: "everything is stopped" };
    await refreshFiles();
    if (!rowOf(tag)) await refreshFiles({ force: files.at < now() - 2000 });
    let why = refusal(tag);
    if (why) return { ok: false, reason: why };
    const up = await start();
    if (ticket !== stopTicket) return offCall();
    if (!up.ok) return { ok: false, reason: up.reason };
    const row = rowOf(tag);
    const { name } = row;
    await syncPresets({ for: tag });
    if (!(await readRemote())) return { ok: false, reason: "llama.cpp did not answer" };
    usedAt.set(name, now());
    if (isLoaded(name)) {
      trouble.delete(keyOf(tag));
      return { ok: true };
    }
    await makeRoom(name);
    if (ticket !== stopTicket || calledOff.has(keyOf(tag))) return offCall();
    children.delete(name);
    const asked = await ask("/models/load", {
      body: { model: name },
      timeout: 20_000,
      signal,
    }).catch(() => null);
    if (!asked) return failed(row, { kind: "other", reason: "llama.cpp did not take the load" });
    if (!asked.ok && /limit reached/i.test(saidWrong(asked)))
      // The model in memory is in the middle of an answer. A turn waits for it in the server's own queue.
      return { ok: false, busy: true, reason: "another model is answering now" };
    if (!asked.ok && !/already|running|loading/i.test(saidWrong(asked)))
      return failed(row, { kind: "other", reason: saidWrong(asked) });
    const until = now() + (deps.loadLimitMs ?? LOAD_LIMIT_MS);
    for (;;) {
      if (signal?.aborted) {
        await unloadName(name).catch(() => null);
        return { ok: false, stopped: true, reason: "it was stopped" };
      }
      if (ticket !== stopTicket) return offCall();
      if (!server) return { ok: false, reason: reason || "llama.cpp stopped" };
      await readRemote();
      if (calledOff.has(keyOf(tag)) && !isLoaded(name)) return offCall();
      const status = remote.get(name);
      if (isLoaded(name)) break;
      if (status?.failed || (status?.value === "unloaded" && now() - usedAt.get(name) > 1500))
        // The last lines of a process that ended arrive a moment after the state.
        return nap(50).then(() =>
          failed(row, readFailure(children.get(name)?.lines, status.exit_code ?? null)),
        );
      if (now() > until) {
        await unloadName(name).catch(() => null);
        return failed(row, { kind: "other", reason: "it took too long to load" });
      }
      await nap(POLL_MS);
    }
    usedAt.set(name, now());
    trouble.delete(keyOf(tag));
    await changed();
    return { ok: true, cold: true };
  }

  async function failed(row, failure) {
    if (!row.model || !fs.existsSync(row.model)) {
      await refreshFiles({ force: true });
      await changed();
      return { ok: false, reason: "its file is gone from this PC" };
    }
    if (failure.kind === "format")
      saveVerdicts({
        ...verdicts(),
        [keyOf(row.tag)]: {
          print: printOf(row),
          reason: `this llama.cpp build cannot run it (${failure.reason})`,
          at: now(),
        },
      });
    else noteTrouble(row.tag);
    log(`llama.cpp could not load ${row.tag}: ${failure.reason}`);
    await changed();
    return { ok: false, tried: true, kind: failure.kind, reason: failure.reason };
  }

  /** Take a model out of memory. One that is answering stays: whoever asked is told so and may ask again. */
  async function unload(tag) {
    if (loading.has(keyOf(tag))) calledOff.add(keyOf(tag));
    const row = rowOf(tag);
    if (!server || !row) return { ok: true, held: false };
    await readRemote();
    if (!isLoaded(row.name) && remote.get(row.name)?.value !== "loading")
      return { ok: true, held: false };
    if (await answering(row.name))
      return { ok: false, held: true, error: "a turn is using it right now" };
    const done = await unloadName(row.name);
    await takeNewBuild();
    await changed();
    return { ...done, held: true };
  }

  /** The models in memory now, in the shape of the other runner's list. An empty list when the server is down. */
  async function running() {
    if (!server) return [];
    await readRemote();
    return residents();
  }
  function residents() {
    const out = [];
    for (const row of chatRows()) {
      if (remote.get(row.name)?.value !== "loaded") continue;
      const share = shareOf(row.name);
      const sizeGb = Number((row.bytes / GB).toFixed(2));
      out.push({
        id: row.tag,
        sizeGb,
        vramGb: share === null ? null : Number((sizeGb * share).toFixed(2)),
        expiresAt: null,
        runner: "llamacpp",
      });
    }
    return out;
  }
  /** How much of a loaded model is on the card, 0 to 1, from its own process; null when it did not say. */
  function shareOf(name) {
    if (!runtime.isGpuBackend(server?.backend)) return 0;
    const seen = children.get(name)?.offload;
    return seen ? seen.gpuLayers / seen.totalLayers : null;
  }

  /* ---------------------------------------------------------------- one question */

  async function complete(
    tag,
    { messages, maxTokens, temperature, timeout = PROBE_LIMIT_MS, signal },
  ) {
    const row = rowOf(tag);
    const res = await ask("/v1/chat/completions", {
      body: {
        model: row.name,
        messages,
        stream: false,
        max_tokens: maxTokens,
        ...(temperature === undefined ? {} : { temperature }),
      },
      timeout,
      signal,
    });
    usedAt.set(row.name, now());
    return res;
  }

  /** One short real answer, in the shape of the other runner's test. */
  async function test(tag, prompt = "Reply with the single word: ready.") {
    const started = now();
    const ready = await ensure(tag);
    if (!ready.ok) return { ok: false, error: ready.reason, runner: "llamacpp" };
    const res = await complete(tag, {
      messages: [{ role: "user", content: prompt }],
      maxTokens: 24,
    }).catch((error) => ({ ok: false, body: { error: String(error?.message || error) } }));
    if (!res.ok) {
      noteTrouble(tag);
      return { ok: false, error: saidWrong(res), runner: "llamacpp" };
    }
    const seen = res.body?.timings || {};
    const whole = (value) => (Number(value) > 0 ? Math.round(Number(value)) : null);
    return {
      ok: true,
      runner: "llamacpp",
      latencyMs: now() - started,
      firstTokenMs: whole(seen.prompt_ms),
      tokensPerSec:
        Number(seen.predicted_per_second) > 0 ? Number(seen.predicted_per_second.toFixed(1)) : null,
      promptTokensPerSec: whole(seen.prompt_per_second),
      totalMs: now() - started,
      response: String(res.body?.choices?.[0]?.message?.content || "")
        .trim()
        .slice(0, 200),
    };
  }

  /** While a draft setting is tried, the depth every launch of that model uses instead of the stored one. */
  const drafting = new Map();
  /** Tokens a second of one model with this draft depth (0: without), for the once-only measurement; null when unread. */
  async function speedWithDraft(tag, depth, prompt) {
    const id = keyOf(tag);
    drafting.set(id, depth);
    try {
      if (!(await ensure(tag)).ok) return null;
      const res = await complete(tag, {
        messages: [{ role: "user", content: prompt }],
        maxTokens: 96,
        temperature: 0,
        timeout: 180_000,
      });
      const { predicted_n: count, predicted_per_second: speed } = res.body?.timings || {};
      return res.ok && count >= 16 && speed > 0 ? speed : null;
    } catch {
      return null;
    } finally {
      drafting.delete(id);
    }
  }

  /** Forget what stood against a model and try it again now. */
  async function retry(tag) {
    const id = keyOf(tag);
    trouble.delete(id);
    away.delete(id);
    crash = { at: [], pausedUntil: 0 };
    if (verdicts()[id]) {
      const { [id]: _gone, ...rest } = verdicts();
      saveVerdicts(rest);
    }
    await refreshFiles({ force: true });
    return test(tag);
  }

  /** A newer build was installed beside the running one: it takes over at the first moment when no model is in memory. */
  async function takeNewBuild() {
    if (!server || loading.size || [...remote.keys()].some(isLoaded)) return false;
    const engine = engineNow();
    if (!engine || engine.bin === server.bin) return false;
    await stop();
    return (await start()).ok;
  }

  /** The files on this PC changed (a download, an import, a delete, a newly installed build). */
  async function filesChanged() {
    binMemo.at = 0;
    await refreshFiles({ force: true });
    await readRemote();
    await takeNewBuild();
    if (server) await syncPresets().catch(() => null);
    await changed();
  }

  /** The switch, the plan or Stop everything changed. */
  async function settle() {
    if ((!enabled() || halted()) && (server || starting)) return stop();
    // Stop everything has ended: the server is only stopped now, and starts with the next turn.
    if (/^everything is stopped/.test(reason)) reason = "";
    if (server) await syncPresets().catch(() => null);
    await changed();
    return true;
  }

  /* ---------------------------------------------------------------- the read-out */

  /** Where the kernel sends a turn of this model, `{ base, key, name, ctx, vision }`, or null: the next runner takes it. */
  function route(tag) {
    if (!server || !serves(tag)) return null;
    const row = rowOf(tag);
    const values = written.sections.get(row.name);
    if (!values) return null;
    return {
      base: `${server.base}/v1`,
      key,
      name: row.name,
      ctx: Number(values["ctx-size"]) || 0,
      vision: Boolean(values.mmproj),
    };
  }

  /** Everything `runner.sync` tells the kernel. An empty base means that this runner serves nothing now. */
  function kernelTable() {
    const models = {};
    for (const row of chatRows()) {
      const at = route(row.tag);
      if (at) models[keyOf(row.tag)] = { name: at.name, ctx: at.ctx, vision: at.vision };
    }
    return { base: server ? `${server.base}/v1` : "", key: server ? key : "", models };
  }

  /** What the page shows. The key and the address never leave this process. */
  function state() {
    const engine = server || engineNow();
    const models = [...files.rows.values()].map((row) => {
      // A memory model has a server of its own (electron/embed-server.cjs): only the program itself has to be there.
      const memory = isEmbedding(row);
      const why = memory
        ? !enabled()
          ? "llama.cpp is switched off"
          : engine
            ? ""
            : "llama.cpp is not installed"
        : refusal(row.tag);
      const status = remote.get(row.name)?.value;
      const share = status === "loaded" ? shareOf(row.name) : null;
      return {
        tag: row.tag,
        name: row.name,
        state: loading.has(keyOf(row.tag))
          ? "loading"
          : status === "loaded"
            ? "loaded"
            : why && (verdictOf(row) || pausedUntil(row.tag))
              ? "failed"
              : "ready",
        runner: why ? "ollama" : "llamacpp",
        placement: share === null ? null : share >= 1 ? "gpu" : share <= 0 ? "cpu" : "hybrid",
        sizeGb: Number((row.bytes / GB).toFixed(2)),
        reason: why,
        choices: memory ? ["llamacpp"] : ["llamacpp", "ollama"],
        pick: deps.pickOf?.(row.tag) || null,
        source: row.source,
        path: row.model,
        vision: Boolean(row.mmproj),
      };
    });
    return {
      enabled: enabled(),
      installed: Boolean(engine),
      tag: engine?.tag || "",
      backend: engine?.backend || "",
      running: Boolean(server),
      starting: Boolean(starting),
      needsUpdate: tooOld(),
      reason: engine ? reason : "llama.cpp is not installed",
      models,
      last,
    };
  }

  return {
    start,
    stop,
    settle,
    ensure,
    unload,
    running,
    residents,
    test,
    retry,
    speedWithDraft,
    serves,
    refusal,
    route,
    kernelTable,
    state,
    refreshFiles,
    filesChanged,
    fileOf: rowOf,
    rows: () => [...files.rows.values()],
    isEmbedding,
    noteFallback,
    failedInTurn,
    isRunning: () => Boolean(server),
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

module.exports = { createLlamaService, readFailure, cleanLine, cacheRamMb, sectionText, EMBEDS };
