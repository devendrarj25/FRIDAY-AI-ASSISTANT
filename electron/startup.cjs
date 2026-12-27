/**
 * FRIDAY · startup orchestration (real verification, no simulated PASS).
 *
 * One canonical implementation of the documented start-up flow:
 *
 *   detect root → scan registered + installed capabilities → load persistent
 *   state → detect missing/unhealthy → auto-start required services → verify
 *   the real process/endpoint → retry / repair / fallback → re-verify →
 *   restore approved active resources → synchronize → final readiness check
 *
 * Every stage result comes from a live call (a real probe, a real file read, a
 * real engine start). A stage can only report `ok` when the thing it checks
 * actually answered; anything else is `warn` (degraded, FRIDAY still usable) or
 * `missing` (blocks readiness).
 *
 * Everything is injected through `ctx`, so the flow is testable without
 * Electron and there is exactly one code path for dev, packaged and installed
 * builds.
 */
const fs = require("node:fs");
const path = require("node:path");

/** Local engines FRIDAY may start on its own when they are installed.
 * Only engines with a documented zero-argument CLI belong here. llama.cpp and
 * vLLM need a model path; they join auto-start only when `engineStatus().canStart`
 * is true (exactly one matching weight on disk). An explicit services.json wins. */
const AUTOSTART_DEFAULT = ["ollama", "lmstudio", "localai"];
const SERVICE_FILE = "config/services.json";
const MAX_ATTEMPTS = 2;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Which services this machine wants started automatically.
 * `<workspace>/config/services.json` → `{ "autoStart": ["ollama", "lmstudio", "localai"] }`.
 * Missing file = the documented default; an explicit empty array disables
 * auto-start entirely (the owner's choice is always respected).
 */
function readServiceConfig(workspaceRoot) {
  const fallback = { autoStart: [...AUTOSTART_DEFAULT], source: "default" };
  if (!workspaceRoot) return fallback;
  const parsed = readJson(path.join(workspaceRoot, SERVICE_FILE));
  if (!parsed || !Array.isArray(parsed.autoStart)) return fallback;
  return { autoStart: parsed.autoStart.map(String), source: SERVICE_FILE };
}

/**
 * Bring one service up for real.
 *
 * running → nothing to do. Not running → start, then re-probe. A start that
 * did not make the endpoint answer is retried once (repair pass) before the
 * service is reported unavailable with the real reason.
 */
async function ensureService(id, ctx) {
  const { engines, startEngine, log } = ctx;
  const known = engines.find((e) => e.id === id);
  if (!known) {
    return { id, name: id, state: "unknown", detail: `no engine named "${id}"`, attempts: 0 };
  }
  if (known.running) {
    return { id, name: known.name, state: "running", detail: "already answering", attempts: 0 };
  }
  if (!known.canStart) {
    return {
      id,
      name: known.name,
      state: "unavailable",
      detail: known.hint || "this engine must be started manually",
      attempts: 0,
    };
  }

  let last = "";
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let result;
    try {
      result = await startEngine(id);
    } catch (error) {
      result = { ok: false, error: String(error?.message || error) };
    }
    if (result?.ok) {
      return {
        id,
        name: known.name,
        state: attempt === 1 ? "started" : "repaired",
        detail: result.detail || "endpoint verified",
        attempts: attempt,
      };
    }
    last = result?.error || "start failed";
    log?.(`startup: ${id} start attempt ${attempt} failed — ${last}`);
  }
  return { id, name: known.name, state: "unavailable", detail: last, attempts: MAX_ATTEMPTS };
}

/**
 * Final readiness. FRIDAY is READY when everything *required* to use her is
 * real: a workspace on disk and a responding kernel. A missing local engine or
 * a machine with no model configured is `degraded` — usable, honestly flagged —
 * never a silent green light.
 */
function evaluateReadiness(report) {
  const blockers = [];
  const warnings = [];
  if (!report.workspaceRoot) blockers.push("no FRIDAY folder selected");
  else if (!report.workspaceExists)
    blockers.push(`workspace missing on disk: ${report.workspaceRoot}`);
  if (!report.kernelAlive) blockers.push("kernel is not responding");

  for (const service of report.services || []) {
    if (service.state === "unavailable" || service.state === "unknown") {
      warnings.push(`${service.name}: ${service.detail}`);
    }
  }
  if (!report.modelsAvailable) warnings.push("no model is routable yet — add one in Models");
  if (!report.capabilityCount) warnings.push("no capabilities discovered in this workspace");

  return {
    ready: blockers.length === 0,
    state: blockers.length ? "blocked" : warnings.length ? "degraded" : "ready",
    blockers,
    warnings,
  };
}

/**
 * What the two early stages report about the FRIDAY folder, read from the disk alone (no kernel needed): "Detecting
 * workspace" (the folder is there) and "Loading persistent state" (its config, memory and database folders are there).
 */
function describeWorkspace(workspaceRoot) {
  const exists = Boolean(workspaceRoot && fs.existsSync(workspaceRoot));
  const persisted = {
    settings: exists && fs.existsSync(path.join(workspaceRoot, "config")),
    memory: exists && fs.existsSync(path.join(workspaceRoot, "memory")),
    database: exists && fs.existsSync(path.join(workspaceRoot, "database")),
  };
  const loaded = Object.entries(persisted)
    .filter(([, present]) => present)
    .map(([key]) => key);
  return {
    exists,
    persisted,
    workspace: {
      status: exists ? "ok" : "missing",
      detail: exists ? workspaceRoot : "No workspace configured",
    },
    state: {
      status: loaded.length === 3 ? "ok" : exists ? "warn" : "missing",
      detail: loaded.length ? loaded.join(", ") : "nothing to restore yet",
    },
  };
}

/** Reports the two early stages through `boot` (the host may do it before the kernel starts: `ctx.workspaceReported`). */
function reportWorkspace(boot, described) {
  boot("Detecting workspace", described.workspace.status, described.workspace.detail);
  boot("Loading persistent state", described.state.status, described.state.detail);
}

/**
 * Run the whole flow once, in two parts. The essential part is what FRIDAY needs to be used: the FRIDAY folder, its saved
 * state and a kernel that answers. As soon as it is verified the flow reports "FRIDAY ready" (the boot screen leaves) and
 * hands the report to `ctx.onEssential`. The background part then carries on without holding anything: the capability
 * scan (after `ctx.backgroundGate`, which resolves when the plugins have registered theirs), the local engines and the
 * model check. Its result is the returned report. Never throws: a stage that fails is reported and the flow continues,
 * because a broken probe must not stop FRIDAY from starting.
 */
async function runStartupFlow(ctx) {
  const boot = ctx.boot || (() => {});
  // Marks a stage as working before it reports, so the boot screen shows it live (absent in older callers and tests).
  const begin = (label) => (typeof boot.begin === "function" ? boot.begin(label) : null);
  const log = ctx.log || (() => {});
  const started = Date.now();
  const workspaceRoot = ctx.workspaceRoot || null;
  const described = describeWorkspace(workspaceRoot);
  const workspaceExists = described.exists;

  // ---- 0. the workspace and 1. persistent state (essential stages: known now, not after a deferred scan) -----------
  // A host that already reported them before the kernel started (`workspaceReported`) is not told twice.
  const persisted = described.persisted;
  if (!ctx.workspaceReported) reportWorkspace(boot, described);

  // ---- 2. verify the kernel really answers --------------------------------
  let kernelAlive = false;
  begin("Verifying kernel");
  try {
    kernelAlive = Boolean(await ctx.kernelAlive());
  } catch {
    kernelAlive = false;
  }
  boot(
    "Verifying kernel",
    kernelAlive ? "ok" : "missing",
    kernelAlive ? "health check passed" : "no /health response",
  );

  // ---- 3. essential readiness: usable now, the rest follows in the background ----
  const essential = {
    at: Date.now(),
    ms: Date.now() - started,
    workspaceRoot,
    workspaceExists,
    persisted,
    capabilityCount: 0,
    capabilityEnabled: 0,
    counts: {},
    services: [],
    kernelAlive,
    modelsAvailable: 0,
  };
  // What is not known yet is not a warning: the notes (no model, no capability) come with the final report.
  const early = evaluateReadiness({ ...essential, modelsAvailable: true, capabilityCount: 1 });
  boot(
    "FRIDAY ready",
    early.ready ? "ok" : "missing",
    early.ready
      ? "essential services verified · finishing in the background"
      : early.blockers.join("; "),
  );
  try {
    ctx.onEssential?.({ ...essential, ...early, phase: "essential", background: true });
  } catch (error) {
    log(`startup: essential report failed — ${error?.message || error}`);
  }

  // ---- background: capabilities, local engines, models ---------------------
  if (ctx.backgroundGate) {
    try {
      await ctx.backgroundGate;
    } catch {
      /* a gate that failed (a plugin that did not load) never holds the rest */
    }
  }
  begin("Scanning capabilities");
  let capabilities = { items: [], counts: {} };
  try {
    capabilities = (await ctx.listCapabilities()) || capabilities;
  } catch (error) {
    log(`startup: capability scan failed — ${error?.message || error}`);
  }
  const enabled = capabilities.items.filter((item) => item.enabled);
  boot(
    "Scanning capabilities",
    capabilities.items.length ? "ok" : "warn",
    `${enabled.length}/${capabilities.items.length} enabled · ${Object.keys(capabilities.counts || {}).length} trees`,
  );

  // ---- detect unhealthy services and start what is required ----------------
  let engines = [];
  try {
    engines = (await ctx.engineStatus()) || [];
  } catch (error) {
    log(`startup: engine status failed — ${error?.message || error}`);
  }
  const config = readServiceConfig(workspaceRoot);
  // With no explicit owner config only the main runner starts at boot (llama.cpp: one cheap server that holds nothing until
  // a model is asked for; Ollama where llama.cpp cannot); every other engine (LM Studio, LocalAI, ...) starts on the first turn that routes to it and
  // stops again after its idle time (electron/model-residency.cjs bootEngines, electron/models.cjs ensureEngine). A
  // small PC (8 GB or CPU only) starts no engine by itself: the first chat starts the one it needs, so the window,
  // the kernel and the owner's first clicks keep the memory and the disk (electron/startup-scheduler.cjs).
  const bootPlan = require("./model-residency.cjs").bootEngines(engines, {
    autoStartEngines: ctx.autoStartEngines !== false,
  });
  const wanted =
    config.source === "default"
      ? bootPlan.boot
      : config.autoStart.filter((id) => engines.some((e) => e.id === id));
  const lazyEngines = config.source === "default" ? bootPlan.lazy : [];

  // The engines are separate processes, so they start together: a slow one (llama.cpp loading its model) does not
  // hold the others, or the model check, behind it. The report keeps the order they were wanted in.
  if (wanted.length) begin("Starting local services");
  const services = await Promise.all(
    wanted.map((id) => ensureService(id, { engines, startEngine: ctx.startEngine, log })),
  );
  const up = services.filter((s) => s.state !== "unavailable" && s.state !== "unknown");
  if (!services.length) {
    // Nothing to start now: say so, with the reason, instead of leaving the stage without an end.
    boot(
      "Starting local services",
      "skipped",
      lazyEngines.length
        ? "on demand: starts with the first chat that needs it"
        : "no local engine is set to start with FRIDAY",
    );
  }
  if (services.length) {
    boot(
      "Starting local services",
      up.length === services.length ? "ok" : up.length ? "warn" : "warn",
      services.map((s) => `${s.name}: ${s.state}`).join(", "),
    );
  }

  // ---- models actually routable right now ------------------------------
  // A service that was started a moment ago usually needs a few
  // seconds before it lists its models. Probing once would report "no models"
  // on every cold boot, so when a service was just brought up the probe is
  // retried a bounded number of times before FRIDAY calls the catalogue empty.
  let modelsAvailable = 0;
  begin("Restoring models");
  const justStarted = services.some((s) => s.state === "started" || s.state === "repaired");
  const attempts = justStarted ? 4 : 1;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      modelsAvailable = (await ctx.routableModels()) || 0;
    } catch (error) {
      log(`startup: model probe failed — ${error?.message || error}`);
    }
    if (modelsAvailable) break;
    if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  boot(
    "Restoring models",
    modelsAvailable ? "ok" : "warn",
    modelsAvailable ? `${modelsAvailable} routable` : "none routable yet",
  );

  // ---- the final report ---------------------------------------------------
  const report = {
    ...essential,
    at: Date.now(),
    ms: Date.now() - started,
    capabilityCount: capabilities.items.length,
    capabilityEnabled: enabled.length,
    counts: capabilities.counts || {},
    services,
    serviceSource: config.source,
    lazyEngines,
    modelsAvailable,
  };
  const readiness = evaluateReadiness({ ...report, modelsAvailable: modelsAvailable > 0 });
  boot(
    "Background start-up",
    readiness.state === "ready" ? "ok" : readiness.ready ? "warn" : "missing",
    readiness.ready
      ? readiness.warnings.length
        ? `done · ${readiness.warnings.length} note(s)`
        : "all required subsystems verified"
      : readiness.blockers.join("; "),
  );

  return { ...report, ...readiness, phase: "complete", background: false };
}

module.exports = {
  AUTOSTART_DEFAULT,
  readServiceConfig,
  ensureService,
  evaluateReadiness,
  describeWorkspace,
  reportWorkspace,
  runStartupFlow,
};
