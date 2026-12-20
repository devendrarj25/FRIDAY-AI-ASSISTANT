/**
 * Runner manager: the one registry and lifecycle of every local model runner (Ollama, LM Studio, llama.cpp and FRIDAY Core,
 * vLLM, the Hugging Face runner, whisper.cpp, and the libraries inside the kernel: ONNX Runtime and CTranslate2).
 *
 * What it answers, per request and per PC:
 *   - WHICH runner serves this task and this model: `chooseRunner` reads `config/runner-matrix.json` (model format x task x PC
 *     class -> ordered runners with a reason) at run time, drops what is not installed, not suited, failed (circuit breaker)
 *     or hidden by the billing rule, and returns the order, the reason and launch hints (device, offload, residency). The
 *     hints only name the intent; the launch arguments stay with electron/llama-runtime.cjs, engine-fit.cjs, ollama-env.cjs.
 *   - WHEN it runs: a runner is an `engine` item of the capability host (electron/capability-host.cjs): cold -> warming ->
 *     ready <-> idle -> stopping -> cold, `failed` after repeated failures, idle stop by class and PC tier from
 *     `config/capability-ttl.json`, started as a job in the governor's `app` lane with a start deadline, crash backoff 1 s,
 *     2 s, 4 s. An engine the owner started is never stopped by FRIDAY: its lease is dropped, nothing more.
 *   - HOW a model loads: one load or unload at a time per heavy resource (the GPU, or RAM on a CPU-only PC), each with a
 *     time limit and a cancel, shared when two callers want the same model, reported as live phase events.
 *   - WHAT happens when it goes wrong: `run` walks the order, a failure counts toward the runner's breaker (open after
 *     `threshold` failures in a row, one trial call after the cooldown, longer each time), and a runner that is cold and slow
 *     is hidden behind a resident one that can answer (`progressive`).
 *
 * Safety: every runner is local, so the privacy firewall holds whatever a row says (a cloud model is refused here, a
 * SENSITIVE request can only ever be served by a runner on this PC); a runner marked paid is hidden until paid access is on;
 * `halt` is the kill switch (every start and load in flight is cancelled, every runner FRIDAY started is stopped, nothing
 * starts until `resume`). Pure apart from what is injected: `adapters` (per runner: probe, canStart, start, stop, loadModel,
 * unloadModel, loaded), `host` or `drivers` of the capability host, `governor`, `clock`, `log`, `emit`. It owns no timer.
 */
"use strict";

const GIB = 1024 ** 3;
const RUNNER_ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const ID_PREFIX = "engine:";
const TTL_CLASS_OF_IDLE = {
  resident: "engine-resident",
  heavy: "engine-heavy",
  light: "engine-light",
  kernel: "engine-kernel",
};
const FAMILIES = new Set(["server", "process", "kernel"]);
const DEFAULTS = Object.freeze({
  coldPolicy: { slowColdMs: 4000, residentColdRatio: 3 },
  breaker: { threshold: 3, cooldownMs: [15_000, 60_000, 300_000] },
  timeoutMs: { start: 60_000, health: 3000, load: 600_000, unload: 15_000 },
  maxAttempts: 3,
});

function coded(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  return Object.assign(error, extra);
}

const text = (v, limit = 200) => (typeof v === "string" ? v.trim().slice(0, limit) : "");
const num = (v, fallback) =>
  Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : fallback;

// ------------------------------------------------------------------------------------------------ the matrix file

/** The parsed matrix, or null when the file cannot be read. */
const PLACEMENTS = new Set(["gpu", "cpu", "hybrid"]);
/** The placement fields an adapter reported for a resident model, checked; fields it did not report stay out. */
function placementFields(item = {}) {
  const out = {};
  const whole = (v) =>
    Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : null;
  if (item.gpuMb !== null && item.gpuMb !== undefined && whole(item.gpuMb) !== null)
    out.gpuMb = whole(item.gpuMb);
  if (PLACEMENTS.has(item.placement)) out.placement = item.placement;
  const layers = item.gpuLayers == null ? null : whole(item.gpuLayers);
  const total = item.totalLayers == null ? null : whole(item.totalLayers);
  if (layers !== null && total !== null && total > 0 && layers <= total) {
    out.gpuLayers = layers;
    out.totalLayers = total;
  }
  return out;
}

function loadMatrix(read) {
  try {
    const reader =
      read || (() => require("./resource-paths.cjs").readConfigJson("runner-matrix.json", null));
    const row = reader();
    const value = row && Object.prototype.hasOwnProperty.call(row, "value") ? row.value : row;
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

/** Problems in a matrix, as plain lines (empty = fine). The contract test and a bad owner edit both read this. */
function validateMatrix(matrix, { engineIds = [], ttlTable = null } = {}) {
  const problems = [];
  const m = matrix && typeof matrix === "object" ? matrix : {};
  const runners = m.runners && typeof m.runners === "object" ? m.runners : {};
  const pcs = new Set(m.pcClasses || []);
  const tasks = new Set(m.tasks || []);
  const formats = new Set(m.formats || []);
  if (!pcs.size || !tasks.size || !formats.size)
    problems.push("pcClasses, tasks and formats are required");
  for (const [id, row] of Object.entries(runners)) {
    if (!RUNNER_ID.test(id)) problems.push(`runner id "${id}" is not a valid id`);
    if (!FAMILIES.has(row.family))
      problems.push(`runners.${id}.family is not server, process or kernel`);
    if (row.local === false)
      problems.push(`runners.${id} is not local: a cloud model is never a runner`);
    if (!Object.prototype.hasOwnProperty.call(TTL_CLASS_OF_IDLE, row.idle))
      problems.push(`runners.${id}.idle is not resident, heavy, light or kernel`);
    for (const f of row.formats || [])
      if (!formats.has(f)) problems.push(`runners.${id} names format ${f}`);
    for (const t of row.tasks || [])
      if (!tasks.has(t)) problems.push(`runners.${id} names task ${t}`);
    for (const p of row.pcClasses || [])
      if (!pcs.has(p)) problems.push(`runners.${id} names PC class ${p}`);
    if (!(row.formats || []).length || !(row.tasks || []).length || !(row.pcClasses || []).length)
      problems.push(`runners.${id} needs formats, tasks and pcClasses`);
  }
  for (const [i, row] of (m.matrix || []).entries()) {
    const at = `matrix[${i}]`;
    if (row.format !== "*" && !formats.has(row.format))
      problems.push(`${at}.format ${row.format} is unknown`);
    if (row.task !== "*" && !tasks.has(row.task))
      problems.push(`${at}.task ${row.task} is unknown`);
    if (row.pc !== "*" && !pcs.has(row.pc)) problems.push(`${at}.pc ${row.pc} is unknown`);
    if (!Array.isArray(row.prefer) || !row.prefer.length) problems.push(`${at}.prefer is empty`);
    if (!text(row.reason)) problems.push(`${at}.reason is missing`);
    for (const id of row.prefer || [])
      if (!runners[id]) problems.push(`${at}.prefer names ${id}, which is not a runner`);
  }
  // Every format x task a runner claims must be reachable through some row, or the runner could never be chosen.
  for (const [id, row] of Object.entries(runners)) {
    const reachable = (m.matrix || []).some(
      (r) =>
        (r.prefer || []).includes(id) &&
        (r.format === "*" || (row.formats || []).includes(r.format)),
    );
    if (!reachable) problems.push(`runners.${id} is named by no matrix row`);
  }
  for (const id of engineIds) {
    if (!runners[id]) problems.push(`engine ${id} of kernel/local_engines.json has no runner row`);
  }
  if (ttlTable) {
    const secs = ttlTable.ttlSeconds || {};
    for (const cls of Object.values(TTL_CLASS_OF_IDLE))
      if (!Object.prototype.hasOwnProperty.call(secs, cls))
        problems.push(`ttlSeconds.${cls} is missing`);
    if (!ttlTable.kinds?.engine) problems.push("kinds.engine is missing in capability-ttl.json");
  }
  return problems;
}

// ------------------------------------------------------------------------------------- the PC and the model

/** The model format from an id or a path: the extension or the layout names it. Null when it cannot be told. */
function inferFormat(model = {}) {
  if (typeof model.format === "string" && model.format) return model.format.toLowerCase();
  const name = `${model.path || ""} ${model.file || ""} ${model.id || ""}`.toLowerCase();
  if (/\.gguf\b/.test(name)) return "gguf";
  if (/\.onnx\b|onnx/.test(name)) return "onnx";
  if (/ggml-[\w.-]*\.bin\b|whisper[\w.-]*\.bin\b/.test(name)) return "ggml";
  if (/ct2|ctranslate2|faster-whisper/.test(name)) return "ct2";
  if (/\bmlx\b|-mlx\b/.test(name)) return "mlx";
  if (/safetensors|pytorch_model|\.pt\b|\.pth\b/.test(name)) return "safetensors";
  // An Ollama tag (name:size) and a registry id of a local engine are GGUF underneath.
  if (/^[\w.-]+(\/[\w.-]+)?:[\w.-]+$/.test(String(model.id || ""))) return "gguf";
  return null;
}

/**
 * The PC class this model sees: cpu-only (no usable card), cuda, vulkan, directml (ONNX on a Windows card), metal, or
 * hybrid (a card that holds only part of the model, so layers are split between the card and the CPU). `facts` is the shape
 * of hardwareFacts: vramGb, ramGb, gpuVendor, cudaReady, hybrid, plus optional vulkan, directml, platform, pcClass.
 */
function classifyPc(facts = {}, model = {}, format = null) {
  const forced = text(facts.pcClass, 20);
  if (forced) return forced;
  const platform = facts.platform || process.platform;
  const vendor = String(facts.gpuVendor || "").toLowerCase();
  const vram = num(facts.vramGb, 0);
  const ram = num(facts.ramGb, 0);
  const sizeGb = num(model.sizeBytes, 0) / GIB;
  if (vendor === "apple" || (platform === "darwin" && vendor !== "nvidia")) return "metal";
  // A card with 1.5 GB or less (an integrated part borrowing RAM) never holds a model: the CPU path serves it.
  const usableCard = vendor && vendor !== "none" && vram >= 1.5;
  if (!usableCard) {
    return format === "onnx" && facts.directml === true && vendor ? "directml" : "cpu-only";
  }
  if (format === "onnx" && !(facts.cudaReady === true || vendor === "nvidia")) return "directml";
  if (sizeGb > 0 && sizeGb * 1.1 > vram && ram > 0) return "hybrid";
  if (facts.cudaReady === true || vendor === "nvidia") return "cuda";
  if (facts.vulkan === true || vendor === "amd" || vendor === "intel") return "vulkan";
  return "cpu-only";
}

const DEVICE_OF_PC = {
  "cpu-only": "cpu",
  cuda: "cuda",
  vulkan: "vulkan",
  directml: "directml",
  metal: "metal",
  hybrid: "cuda-or-vulkan-split",
};

/** The heavy resource a load of this PC class contends for: the card, or RAM when there is no card. */
const resourceKeyOf = (pc) => (pc === "cpu-only" ? "ram" : "gpu");

// ------------------------------------------------------------------------------------------- choosing a runner

/**
 * Pick the runners for one request. Pure.
 * @param matrix  the parsed config/runner-matrix.json
 * @param request `{ task, model: { id, format?, path?, sizeBytes?, local? }, sensitive?, paidAccess?, avoid?, voice?, platform? }`
 * @param facts   the PC facts (see classifyPc)
 * @param state   `{ info(id) -> { installed, running, canStart, adapter }, breaker(id) -> { state }, coldMs(id), resident(id) -> bool }`
 */
function chooseRunner(matrix, request = {}, facts = {}, state = {}) {
  const m = matrix || {};
  const runners = m.runners || {};
  const model = request.model || {};
  const task = text(request.task, 30) || "chat";
  if (model.local === false || model.cloud === true) {
    return {
      ok: false,
      code: "NOT_LOCAL",
      reason: "a cloud model is not served by a runner on this PC",
      order: [],
      skipped: [],
    };
  }
  const format = inferFormat(model);
  if (!format) {
    return {
      ok: false,
      code: "NO_FORMAT",
      reason: `the format of ${text(model.id) || "this model"} is not known`,
      order: [],
      skipped: [],
    };
  }
  const pcClass = classifyPc(facts, model, format);
  const platform = request.platform || facts.platform || process.platform;
  const rows = (Array.isArray(m.matrix) ? m.matrix : [])
    .map((row, index) => ({ row, index }))
    .filter(
      ({ row }) =>
        (row.format === "*" || row.format === format) &&
        (row.task === "*" || row.task === task) &&
        (row.pc === "*" || row.pc === pcClass),
    )
    .map(({ row, index }) => ({
      row,
      index,
      score: ["format", "task", "pc"].filter((k) => row[k] !== "*").length,
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index);

  const wanted = [];
  const reasonOf = new Map();
  for (const { row } of rows) {
    for (const id of row.prefer) {
      if (!wanted.includes(id)) {
        wanted.push(id);
        reasonOf.set(id, row.reason);
      }
    }
  }
  const avoid = new Set(Array.isArray(request.avoid) ? request.avoid : []);
  const skipped = [];
  const usable = [];
  /** The first reason this runner cannot serve the request, or null. */
  const refusal = (id) => {
    const r = runners[id];
    if (!r) return "not in the runner table";
    if (r.local === false) return "not local";
    if (!r.formats.includes(format)) return `does not serve ${format}`;
    if (!r.tasks.includes(task)) return `does not serve ${task}`;
    if (Array.isArray(r.platforms) && r.platforms.length && !r.platforms.includes(platform))
      return `not available on ${platform}`;
    if (!r.pcClasses.includes(pcClass)) return `not suited to a ${pcClass} PC`;
    if (r.paid === true && request.paidAccess !== true)
      return "paid: hidden until paid access is on";
    if (avoid.has(id)) return "tried already";
    const info =
      typeof state.info === "function" ? state.info(id) : { adapter: true, installed: true };
    if (!info || !info.adapter) return "no adapter on this build";
    if (!info.installed && !info.running) return "not installed";
    if (!info.running && info.canStart === false && r.startable !== true)
      return "not running and FRIDAY cannot start it";
    const brk = typeof state.breaker === "function" ? state.breaker(id) : null;
    if (brk && brk.state === "open")
      return `failed ${brk.failures} times in a row, skipped for ${Math.ceil((brk.retryInMs || 0) / 1000)} s`;
    return null;
  };
  for (const id of wanted) {
    const why = refusal(id);
    if (why) skipped.push({ id, reason: why });
    else usable.push(id);
  }

  const cold = m.coldPolicy || DEFAULTS.coldPolicy;
  const ready = (id) => typeof state.resident === "function" && state.resident(id) === true;
  const coldMsOf = (id) =>
    (typeof state.coldMs === "function" ? state.coldMs(id) : null) ?? num(runners[id]?.coldMs, 0);
  // Cold and slow: a resident runner that can serve the same request answers first while the cold one is warmed.
  let order = [...usable];
  let progressive = null;
  if (order.length > 1 && !ready(order[0])) {
    const first = order[0];
    const slow = coldMsOf(first) >= num(cold.slowColdMs, DEFAULTS.coldPolicy.slowColdMs);
    const residentId = order.slice(1).find(ready);
    if (residentId && (slow || request.voice === true)) {
      progressive = { answerWith: residentId, warm: first, coldMs: coldMsOf(first) };
      order = [residentId, ...order.filter((id) => id !== residentId)];
    }
  }
  const primary = order[0] || null;
  const hints = primary
    ? {
        pcClass,
        device: DEVICE_OF_PC[pcClass] || "cpu",
        offload: pcClass === "cpu-only" ? "none" : pcClass === "hybrid" ? "partial" : "full",
        resource: resourceKeyOf(pcClass),
        idle: runners[primary].idle,
        coldMs: coldMsOf(primary),
      }
    : null;
  if (!primary) {
    const why = skipped.length
      ? skipped.map((s) => `${runners[s.id]?.name || s.id}: ${s.reason}`).join("; ")
      : `no runner row serves ${format} for ${task} on a ${pcClass} PC`;
    return { ok: false, code: "NO_RUNNER", reason: why, format, task, pcClass, order: [], skipped };
  }
  return {
    ok: true,
    runner: primary,
    order,
    skipped,
    format,
    task,
    pcClass,
    hints,
    progressive,
    reason: progressive
      ? `${runners[progressive.answerWith].name} answers while ${runners[progressive.warm].name} loads: ${reasonOf.get(progressive.warm)}`
      : reasonOf.get(primary),
  };
}

// ----------------------------------------------------------------------------------------------- the manager

function withTimeout(promise, ms, code, label) {
  if (!Number.isFinite(ms) || ms <= 0) return promise;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(coded(code, `${label} took longer than ${Math.round(ms / 1000)} s`)),
      ms,
    );
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function createRunnerManager({
  matrix = loadMatrix(),
  adapters = {},
  host = null,
  governor = null,
  leases = null,
  table = null,
  facts = () => ({}),
  tier = () => "T1",
  battery = () => false,
  clock = Date.now,
  log = () => undefined,
  emit = () => undefined,
  coldStore = null,
  createHost = (options) => require("./capability-host.cjs").createCapabilityHost(options),
} = {}) {
  if (!matrix || typeof matrix.runners !== "object")
    throw new TypeError("a runner matrix is required");
  const runners = matrix.runners;
  const cold = { ...DEFAULTS.coldPolicy, ...(matrix.coldPolicy || {}) };
  const breakerCfg = { ...DEFAULTS.breaker, ...(matrix.breaker || {}) };
  const timeouts = { ...DEFAULTS.timeoutMs, ...(matrix.timeoutMs || {}) };
  const maxAttempts = num(matrix.maxAttempts, DEFAULTS.maxAttempts);
  const now = () => Number(clock());
  const note = (event, detail) => {
    try {
      log(`runner ${event}: ${detail}`);
    } catch {
      /* a log never stops a runner */
    }
  };
  const send = (event) => {
    try {
      emit({ at: now(), ...event });
    } catch {
      /* a listener never stops a runner */
    }
  };

  const disabled = new Set();
  const probes = new Map(); // id -> { running, installed, at, error }
  const breakers = new Map(); // id -> { state, failures, opens, openedAt, cooldownMs }
  const resident = new Map(); // id -> Map(modelId -> { state, loadedAt, lastUsedAt, sizeMb })
  const loading = new Map(); // `${id}\0${model}` -> promise
  const queues = new Map(); // resource key -> { tail, waiting }
  const controllers = new Set();
  const lastError = new Map();
  let halted = false;
  let lastRoute = null;

  const coldStats = (() => {
    try {
      return require("./model-prewarm.cjs").createColdLoadStats({
        read: coldStore?.read || (() => ({})),
        write: coldStore?.write || (() => undefined),
      });
    } catch {
      return { record: () => null, median: () => null };
    }
  })();

  // ---- the capability host: every runner is an `engine` item
  const registry = {
    get(id) {
      const text_ = String(id || "");
      if (!text_.startsWith(ID_PREFIX)) return null;
      const runnerId = text_.slice(ID_PREFIX.length);
      const row = runners[runnerId];
      if (!row) return null;
      return {
        id: text_,
        kind: "engine",
        runnerId,
        role: runnerId,
        name: row.name,
        ttlClass: TTL_CLASS_OF_IDLE[row.idle],
        enabled: !disabled.has(runnerId) && Boolean(adapters[runnerId]),
        runnable: Boolean(adapters[runnerId]),
        pinned: false,
        startupTimeoutMs: Number.isFinite(row.startMs) ? row.startMs : timeouts.start,
      };
    },
  };

  const adapterOf = (runnerId) => adapters[runnerId] || null;

  /** The `engine` driver of the capability host. An engine the owner already started is only leased, never stopped. */
  const hostDriver = {
    async start(rec, ctx = {}) {
      const adapter = adapterOf(rec.runnerId);
      if (!adapter) throw coded("NO_ADAPTER", `${rec.name} has no adapter on this build`);
      const running = await withTimeout(
        Promise.resolve(adapter.probe?.()).catch(() => false),
        timeouts.health,
        "HEALTH_TIMEOUT",
        `${rec.name} health check`,
      ).catch(() => false);
      if (running) {
        probes.set(rec.runnerId, { running: true, installed: true, at: now() });
        return { external: true, startedAt: now() };
      }
      if (typeof adapter.canStart === "function" && !(await adapter.canStart())) {
        throw coded("NOT_INSTALLED", `${rec.name} is not installed`);
      }
      const done = await adapter.start?.({
        signal: ctx.signal,
        reason: ctx.reason,
        priority: ctx.priority,
        hints: ctx.hints,
      });
      if (!done || done.ok === false) {
        throw coded(
          "START_FAILED",
          String(done?.error || `${rec.name} did not start`).slice(0, 300),
        );
      }
      probes.set(rec.runnerId, { running: true, installed: true, at: now() });
      return { external: done.external === true, startedAt: now() };
    },
    async stop(rec, handle, why) {
      resident.delete(rec.runnerId);
      probes.set(rec.runnerId, { ...(probes.get(rec.runnerId) || {}), running: false, at: now() });
      if (handle && handle.external) return;
      await adapterOf(rec.runnerId)?.stop?.({ why });
    },
    async abort(rec) {
      await adapterOf(rec.runnerId)?.abort?.();
    },
  };

  const ownHost = !host;
  const capHost =
    host ||
    createHost({
      registry,
      drivers: { engine: hostDriver },
      governor,
      leases,
      table: table || undefined,
      tier,
      battery,
      clock,
      log: (event, detail) => note(event, detail),
      onState: (change) => {
        if (change.kind !== "engine") return;
        const runnerId = String(change.id).slice(ID_PREFIX.length);
        if (change.to === "cold") resident.delete(runnerId);
        send({ type: "runner-state", id: runnerId, from: change.from, state: change.to });
      },
    });

  // ---- the breaker
  const breakerOf = (id) => {
    let b = breakers.get(id);
    if (!b) {
      b = { state: "closed", failures: 0, opens: 0, openedAt: 0, cooldownMs: 0, trial: false };
      breakers.set(id, b);
    }
    return b;
  };
  /** The breaker as the chooser sees it: an open one whose cooldown is over becomes half-open (one trial call). */
  function breakerView(id) {
    const b = breakerOf(id);
    if (b.state === "open") {
      const left = b.openedAt + b.cooldownMs - now();
      if (left <= 0) {
        b.state = "half-open";
        b.trial = false;
      } else return { state: "open", failures: b.failures, retryInMs: left };
    }
    if (b.state === "half-open" && b.trial) {
      return { state: "open", failures: b.failures, retryInMs: breakerCfg.cooldownMs[0] };
    }
    return { state: b.state, failures: b.failures, retryInMs: 0 };
  }
  function reportSuccess(id) {
    const b = breakerOf(id);
    b.state = "closed";
    b.failures = 0;
    b.opens = 0;
    b.trial = false;
    lastError.delete(id);
  }
  function reportFailure(id, error) {
    const b = breakerOf(id);
    lastError.set(id, String(error?.message || error || "failed").slice(0, 300));
    b.failures += 1;
    b.trial = false;
    if (b.state === "half-open" || b.failures >= breakerCfg.threshold) {
      const steps = breakerCfg.cooldownMs;
      b.cooldownMs = steps[Math.min(b.opens, steps.length - 1)];
      b.opens += 1;
      b.openedAt = now();
      b.state = "open";
      note("breaker-open", `${id} for ${Math.round(b.cooldownMs / 1000)} s: ${lastError.get(id)}`);
      send({ type: "runner-breaker", id, state: "open", retryInMs: b.cooldownMs });
    }
  }

  // ---- state the chooser reads
  const hostRows = () => {
    try {
      return new Map((capHost.status?.().live || []).map((row) => [row.id, row]));
    } catch {
      return new Map();
    }
  };
  const isResident = (id) => {
    const row = hostRows().get(ID_PREFIX + id);
    return Boolean(row && (row.state === "ready" || row.state === "idle"));
  };
  function infoOf(id) {
    const adapter = adapterOf(id);
    const probe = probes.get(id) || {};
    return {
      adapter: Boolean(adapter) && !disabled.has(id),
      // Until a probe has run, an engine with an adapter is assumed installed: the start decides, and a failure counts.
      installed: probe.installed !== false,
      running: probe.running === true || isResident(id),
      canStart: probe.canStart,
    };
  }
  const chooserState = () => ({
    info: infoOf,
    breaker: breakerView,
    resident: isResident,
    coldMs: (id) => coldStats.median(`${id}`) ?? null,
  });

  /** Ask every adapter, with a time limit each and in parallel, what is installed and running. Never throws. */
  async function refresh() {
    await Promise.all(
      Object.keys(runners).map(async (id) => {
        const adapter = adapterOf(id);
        if (!adapter) return;
        const guard = (p) =>
          withTimeout(Promise.resolve(p), timeouts.health, "HEALTH_TIMEOUT", `${id} probe`).catch(
            () => null,
          );
        const running = Boolean(await guard(adapter.probe?.()));
        let installed = running;
        let canStart = null;
        if (!running) {
          if (typeof adapter.canStart === "function") {
            canStart = Boolean(await guard(adapter.canStart()));
            installed = canStart;
          } else installed = adapter.installed === false ? false : true;
        }
        let models = null;
        if (running && typeof adapter.loaded === "function") {
          const list = await guard(adapter.loaded());
          if (Array.isArray(list)) models = list;
        }
        probes.set(id, { running, installed, canStart, at: now() });
        if (models) {
          const map = resident.get(id) || new Map();
          const keep = new Set(models.map((x) => String(x.id)));
          for (const key of [...map.keys()])
            if (!keep.has(key) && map.get(key).state === "ready") map.delete(key);
          for (const item of models) {
            const prev = map.get(String(item.id));
            map.set(String(item.id), {
              state: "ready",
              loadedAt: prev?.loadedAt || now(),
              lastUsedAt: prev?.lastUsedAt || 0,
              sizeMb: Number.isFinite(item.sizeMb) ? item.sizeMb : (prev?.sizeMb ?? null),
              ...placementFields(item),
            });
          }
          if (map.size) resident.set(id, map);
          else resident.delete(id);
        }
      }),
    );
    return probes;
  }

  // ---- one load or unload at a time per heavy resource
  function queueFor(key) {
    let q = queues.get(key);
    if (!q) {
      q = { tail: Promise.resolve(), waiting: 0, active: null };
      queues.set(key, q);
    }
    return q;
  }
  function withResource(key, label, job, { signal, timeoutMs, onTimeout } = {}) {
    const q = queueFor(key);
    q.waiting += 1;
    const run = q.tail.then(async () => {
      q.waiting -= 1;
      if (halted) throw coded("HALTED", "Stop everything is on");
      if (signal?.aborted) throw coded("CANCELLED", `${label} cancelled before it started`);
      q.active = label;
      let onAbort = null;
      try {
        // A cancel (Stop everything, the caller's signal) ends the wait at once and tells the adapter to drop the load.
        const cancelled = new Promise((_, reject) => {
          if (!signal) return;
          onAbort = () => {
            reject(coded("CANCELLED", `${label} cancelled`));
            if (typeof onTimeout === "function")
              void Promise.resolve()
                .then(onTimeout)
                .catch(() => undefined);
          };
          signal.addEventListener("abort", onAbort, { once: true });
        });
        cancelled.catch(() => undefined);
        return await Promise.race([
          withTimeout(Promise.resolve().then(job), timeoutMs, "TIMEOUT", label).catch((error) => {
            if (error?.code === "TIMEOUT" && typeof onTimeout === "function") {
              void Promise.resolve()
                .then(onTimeout)
                .catch(() => undefined);
            }
            throw error;
          }),
          cancelled,
        ]);
      } finally {
        if (onAbort && signal) signal.removeEventListener("abort", onAbort);
        q.active = null;
      }
    });
    q.tail = run.catch(() => undefined);
    return run;
  }

  function touchResident(id, modelId) {
    const entry = resident.get(id)?.get(modelId);
    if (entry) entry.lastUsedAt = now();
  }

  /**
   * Make `model` ready on runner `id`: nothing to do when it is resident, one shared load when two callers want it, and the
   * load itself waits its turn on the heavy resource (the card, or RAM). Emits `runner-load` phases. Resolves `{ ok, ms }`.
   */
  async function loadModel(id, model, { signal, hints = {}, role = "chat" } = {}) {
    const adapter = adapterOf(id);
    const modelId = text(model?.id, 300);
    if (!adapter || !modelId) return { ok: false, error: "no adapter or model" };
    if (halted) throw coded("HALTED", "Stop everything is on");
    const map = resident.get(id) || new Map();
    resident.set(id, map);
    const have = map.get(modelId);
    if (have && have.state === "ready") {
      have.lastUsedAt = now();
      return { ok: true, cached: true, ms: 0 };
    }
    if (typeof adapter.loadModel !== "function") {
      // A runner that loads on the first request (llama.cpp with one -m model, the kernel's libraries) has nothing to do.
      map.set(modelId, { state: "ready", loadedAt: now(), lastUsedAt: now(), sizeMb: null });
      return { ok: true, implicit: true, ms: 0 };
    }
    const key = `${id}\0${modelId}`;
    if (loading.has(key)) return loading.get(key);
    const resource = hints.resource || resourceKeyOf(hints.pcClass || "cuda");
    const started = now();
    map.set(modelId, { state: "loading", loadedAt: 0, lastUsedAt: now(), sizeMb: null });
    send({
      type: "runner-load",
      id,
      model: modelId,
      phase: "queued",
      etaMs: coldStats.median(`${id}:${modelId}`),
    });
    const job = withResource(
      resource,
      `${runners[id].name} loading ${modelId}`,
      async () => {
        send({
          type: "runner-load",
          id,
          model: modelId,
          phase: "loading",
          etaMs: coldStats.median(`${id}:${modelId}`),
        });
        const result = await adapter.loadModel({ model, hints, role, signal });
        if (result && result.ok === false)
          throw coded("LOAD_FAILED", String(result.error || "the model did not load"));
        return result || { ok: true };
      },
      { signal, timeoutMs: timeouts.load, onTimeout: () => adapter.abortLoad?.({ model }) },
    )
      .then((result) => {
        const ms = now() - started;
        map.set(modelId, {
          state: "ready",
          loadedAt: now(),
          lastUsedAt: now(),
          sizeMb: Number.isFinite(result?.sizeMb) ? result.sizeMb : null,
        });
        coldStats.record(`${id}:${modelId}`, ms);
        coldStats.record(`${id}`, ms);
        send({ type: "runner-load", id, model: modelId, phase: "ready", ms });
        return { ok: true, ms };
      })
      .catch((error) => {
        map.delete(modelId);
        send({
          type: "runner-load",
          id,
          model: modelId,
          phase: "failed",
          error: String(error?.message || error).slice(0, 200),
        });
        throw error;
      })
      .finally(() => loading.delete(key));
    loading.set(key, job);
    job.catch(() => undefined);
    return job;
  }

  /** Unload one model (serialised on the same resource as a load). Never throws; `{ ok }`. */
  async function unloadModel(id, model, { hints = {} } = {}) {
    const adapter = adapterOf(id);
    const modelId = text(typeof model === "string" ? model : model?.id, 300);
    if (!adapter || !modelId) return { ok: false };
    // A runner with no per-model unload (LM Studio, llama.cpp: one model a process) cannot free just this model; saying
    // ok here would let the governor believe the memory is free. The caller stops the engine instead, when it may.
    if (typeof adapter.unloadModel !== "function")
      return {
        ok: false,
        unsupported: true,
        error: `${runners[id]?.name || id} has no per-model unload`,
      };
    const map = resident.get(id);
    const entry = map?.get(modelId);
    if (entry) entry.state = "unloading";
    try {
      send({ type: "runner-load", id, model: modelId, phase: "unloading" });
      await withResource(
        hints.resource || "gpu",
        `${runners[id].name} unloading ${modelId}`,
        async () => {
          const r = await adapter.unloadModel({ model: { id: modelId } });
          if (r && r.ok === false) throw new Error(r.error || `${modelId} did not unload`);
        },
        { timeoutMs: timeouts.unload },
      );
      map?.delete(modelId);
      send({ type: "runner-load", id, model: modelId, phase: "unloaded" });
      return { ok: true };
    } catch (error) {
      if (entry) entry.state = "ready";
      return { ok: false, error: String(error?.message || error) };
    }
  }

  // ---- choosing and running
  const factsNow = () => {
    try {
      return facts() || {};
    } catch {
      return {};
    }
  };

  function choose(request = {}) {
    if (halted)
      return { ok: false, code: "HALTED", reason: "Stop everything is on", order: [], skipped: [] };
    const choice = chooseRunner(matrix, request, factsNow(), chooserState());
    lastRoute = {
      at: now(),
      task: text(request.task, 30) || "chat",
      model: text(request.model?.id, 200) || null,
      runner: choice.ok ? choice.runner : null,
      order: choice.order,
      reason: choice.reason,
      pcClass: choice.pcClass || null,
      ok: choice.ok,
      progressive: choice.progressive || null,
    };
    return choice;
  }

  /** The runner's lease from the capability host: starts it when cold, shares one start, counts the use. */
  async function ensureRunner(
    id,
    { reason = "use", priority = "chat", signal = null, hints } = {},
  ) {
    if (halted) throw coded("HALTED", "Stop everything is on");
    if (!runners[id]) throw coded("NOT_FOUND", `no runner named ${id}`);
    const view = breakerView(id);
    if (view.state === "open")
      throw coded(
        "BREAKER_OPEN",
        `${runners[id].name} failed lately, try again in ${Math.ceil(view.retryInMs / 1000)} s`,
        {
          retryInMs: view.retryInMs,
        },
      );
    const b = breakerOf(id);
    if (b.state === "half-open") b.trial = true;
    send({ type: "runner-state", id, state: "starting", reason });
    return capHost.ensure(ID_PREFIX + id, { reason, priority, signal });
  }

  /** Start the slow runner behind a progressive answer, at the lowest priority, so the next turn finds it resident. */
  function warmInBackground(id, request, hints) {
    void ensureRunner(id, { reason: "warm", priority: "prefetch" })
      .then(async (lease) => {
        try {
          await loadModel(id, request.model, { hints });
        } finally {
          lease.release();
        }
      })
      .catch(() => undefined);
  }

  /**
   * Run `fn({ runner, lease, hints, model })` on the best runner, walking the order on a failure (at most `maxAttempts`):
   * the runner is started when cold, the model is loaded (one at a time per heavy resource), the call runs, a failure counts
   * toward the breaker and the next runner is tried. A cancel, the kill switch, and a refusal of the firewalls end the walk
   * (they are not the runner's fault). Resolves `{ ok, runner, result, attempts, tried }`, or `{ ok: false, ... }`.
   */
  async function run(request, fn, { signal = null, priority = "chat" } = {}) {
    const controller = new AbortController();
    controllers.add(controller);
    const onAbort = () => controller.abort(signal.reason);
    if (signal)
      signal.aborted
        ? controller.abort(signal.reason)
        : signal.addEventListener("abort", onAbort, { once: true });
    const tried = [];
    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const choice = choose({ ...request, avoid: tried.map((t) => t.id) });
        if (!choice.ok) {
          return {
            ok: false,
            code: choice.code,
            error: choice.reason,
            tried,
            attempts: attempt - 1,
          };
        }
        const id = choice.runner;
        let lease = null;
        try {
          if (choice.progressive?.warm)
            warmInBackground(choice.progressive.warm, request, choice.hints);
          lease = await ensureRunner(id, {
            reason: request.task || "use",
            priority,
            signal: controller.signal,
            hints: choice.hints,
          });
          await loadModel(id, request.model, {
            signal: controller.signal,
            hints: choice.hints,
            role: request.role,
          });
          touchResident(id, text(request.model?.id, 300));
          capHost.touch?.(ID_PREFIX + id);
          const result = await fn({
            runner: id,
            name: runners[id].name,
            hints: choice.hints,
            model: request.model,
            adapter: adapterOf(id),
            progressive: choice.progressive,
            signal: controller.signal,
          });
          reportSuccess(id);
          return {
            ok: true,
            runner: id,
            result,
            attempts: attempt,
            tried,
            reason: choice.reason,
            progressive: choice.progressive,
          };
        } catch (error) {
          const code = error?.code;
          if (code === "HALTED" || code === "CANCELLED" || controller.signal.aborted) {
            return {
              ok: false,
              code: code || "CANCELLED",
              error: String(error?.message || error),
              tried,
              attempts: attempt,
            };
          }
          // A runner that is merely waiting its backoff or at its cap is skipped without counting a failure against it.
          if (
            code !== "BACKOFF" &&
            code !== "CAP_REACHED" &&
            code !== "DEFERRED" &&
            code !== "BREAKER_OPEN"
          )
            reportFailure(id, error);
          tried.push({
            id,
            error: String(error?.message || error).slice(0, 200),
            code: code || null,
          });
          note("fallback", `${id} failed (${code || "error"}), trying the next runner`);
        } finally {
          try {
            lease?.release();
          } catch {
            /* a release never throws into the caller */
          }
        }
      }
      return {
        ok: false,
        code: "ALL_FAILED",
        error: "every suitable runner failed",
        tried,
        attempts: maxAttempts,
      };
    } finally {
      controllers.delete(controller);
      if (signal) signal.removeEventListener("abort", onAbort);
    }
  }

  // ---- the kill switch
  async function halt(why = "stop-everything") {
    halted = true;
    for (const c of controllers) {
      try {
        c.abort(coded("CANCELLED", `stopped: ${why}`));
      } catch {
        /* already aborted */
      }
    }
    loading.clear();
    let stopped = 0;
    try {
      stopped = await capHost.stopAll?.(why);
    } catch (error) {
      note("halt-error", String(error?.message || error));
    }
    resident.clear();
    note("halt", why);
    send({ type: "runner-halt", why });
    return { ok: true, stopped };
  }
  function resume() {
    halted = false;
    send({ type: "runner-resume" });
  }

  // ---- status and Doctor
  function stateOf(id) {
    const row = hostRows().get(ID_PREFIX + id);
    if (row) return row.state === "warming" ? "warming" : row.state;
    const probe = probes.get(id);
    if (probe?.running) return "idle";
    return "cold";
  }

  /** One row per runner for governor:status and the Models page: state, residents, last error, breaker, why it was chosen. */
  function status() {
    const live = hostRows();
    const rows = Object.entries(runners).map(([id, def]) => {
      const row = live.get(ID_PREFIX + id);
      const probe = probes.get(id) || {};
      const view = breakerView(id);
      const models = [...(resident.get(id) || new Map()).entries()].map(([modelId, m]) => ({
        id: modelId,
        state: m.state,
        sizeMb: m.sizeMb,
        lastUsedAt: m.lastUsedAt || null,
        // Where the weights sit, only as the runner reported it (Ollama /api/ps, llama-server's offload line).
        gpuMb: m.gpuMb ?? null,
        placement: m.placement ?? null,
        gpuLayers: m.gpuLayers ?? null,
        totalLayers: m.totalLayers ?? null,
      }));
      return {
        id,
        name: def.name,
        family: def.family,
        state: stateOf(id),
        enabled: !disabled.has(id) && Boolean(adapterOf(id)),
        installed: Boolean(adapterOf(id)) && probe.installed !== false,
        running:
          probe.running === true || Boolean(row && (row.state === "ready" || row.state === "idle")),
        refs: row?.refs || 0,
        idleClass: def.idle,
        expiresInMs: row?.expiresInMs ?? null,
        breaker: view.state,
        failures: Math.max(view.failures, row?.failures || 0),
        retryInMs: view.retryInMs || 0,
        lastError: lastError.get(id) || row?.lastError || null,
        resident: models,
        // Its resident list comes from the runner itself (the adapter lists loaded models) as well as FRIDAY's loads.
        reportsLoaded: typeof adapterOf(id)?.loaded === "function",
        formats: def.formats,
        tasks: def.tasks,
        coldMs: coldStats.median(`${id}`),
        lastProbeAt: probe.at || null,
      };
    });
    return {
      ok: true,
      at: now(),
      halted,
      runners: rows,
      resident: rows.flatMap((r) => r.resident.map((m) => ({ runner: r.id, ...m }))),
      loading: [...loading.keys()].map((k) => {
        const [runner, model] = k.split("\0");
        return { runner, model };
      }),
      queue: Object.fromEntries(
        [...queues.entries()].map(([k, q]) => [k, { waiting: q.waiting, active: q.active }]),
      ),
      route: lastRoute,
    };
  }

  /** The Doctor rows: one per runner that is installed, running or failed, and one summary naming those not installed. */
  async function doctorRows({ probe = true } = {}) {
    if (probe) await refresh();
    const snap = status();
    const rows = [];
    const absent = [];
    for (const r of snap.runners) {
      const def = runners[r.id];
      if (!r.enabled) {
        continue;
      }
      if (!r.installed && !r.running) {
        absent.push(r.name);
        continue;
      }
      const failing = r.state === "failed" || r.breaker === "open";
      const loaded = r.resident.filter((m) => m.state === "ready").map((m) => m.id);
      rows.push({
        id: `runner-${r.id}`,
        label: `Runner: ${r.name}`,
        group: "Models",
        status: failing ? "Warning" : r.running ? "Running" : "Ready",
        detail: failing
          ? `${r.name} failed ${r.failures} times in a row${r.lastError ? `: ${r.lastError}` : ""}${r.retryInMs ? `; next try in ${Math.ceil(r.retryInMs / 1000)} s` : ""}`
          : `${r.running ? "up" : "installed, starts when a task needs it"}; serves ${def.formats.join(", ")} for ${def.tasks.join(", ")}${loaded.length ? `; loaded: ${loaded.slice(0, 3).join(", ")}${loaded.length > 3 ? ` and ${loaded.length - 3} more` : ""}` : ""}`,
        cause: failing
          ? "The runner did not start or answer; FRIDAY uses the next suitable runner meanwhile."
          : null,
        fix: failing ? "Retry from the Models page, or restart the runner." : null,
        fixable: false,
        optional: true,
        required: false,
        ok: !failing,
      });
    }
    rows.push({
      id: "runner-summary",
      label: "Model runners",
      group: "Models",
      status: "Ready",
      detail: absent.length
        ? `Not installed (optional, added from the Install Manager when a model needs them): ${absent.join(", ")}`
        : "Every runner FRIDAY can use is installed",
      cause: null,
      fix: null,
      fixable: false,
      optional: true,
      required: false,
      ok: true,
    });
    return rows;
  }

  return {
    choose,
    run,
    ensureRunner,
    loadModel,
    unloadModel,
    refresh,
    sweep: (...args) => capHost.sweep?.(...args) ?? Promise.resolve([]),
    halt,
    resume,
    isHalted: () => halted,
    status,
    doctorRows,
    reportSuccess,
    reportFailure,
    retry: (id) => {
      const b = breakerOf(id);
      b.state = "closed";
      b.failures = 0;
      b.opens = 0;
      b.trial = false;
      lastError.delete(id);
      return capHost.retry?.(ID_PREFIX + id) ?? true;
    },
    setEnabled: (id, on) => {
      if (!runners[id]) return false;
      if (on) disabled.delete(id);
      else {
        disabled.add(id);
        void capHost.forget?.(ID_PREFIX + id, "disabled");
      }
      return true;
    },
    pin: (id, on = true) => capHost.pin?.(ID_PREFIX + id, on),
    host: capHost,
    ownsHost: ownHost,
    registry,
    hostDriver,
    matrix,
    classifyPc: (model, format) => classifyPc(factsNow(), model, format),
  };
}

module.exports = {
  createRunnerManager,
  chooseRunner,
  classifyPc,
  inferFormat,
  loadMatrix,
  validateMatrix,
  ID_PREFIX,
  TTL_CLASS_OF_IDLE,
  DEFAULTS,
};
