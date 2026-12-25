// FRIDAY · agent runtime (main process).
//
// Discovery is capabilities.list() (tree === agents); agent-spec.cjs reads what each manifest says. Three kinds:
//   "goal"    a goal, an allow-list of tools and a plan or instructions. The run itself (plan, act, check, report)
//             lives on the page's task graph (src/lib/friday/self/agent-task.ts); each of its steps comes back here
//             through the one tool gate.
//   "code"    plan(input) looks and lists, run(input) acts.
//   "skills"  a role desk: a list of skills.
//
// Code of an agent: plan() and a dry run only look. For an added agent that is not left to its author: both run in the
// sandbox without the right to write a file or start a program. A run that changes something goes through apply(): look,
// show the owner the exact list, ask, look again, act on that list only, and check the result on the disk.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const capabilities = require("./capabilities.cjs");
const agentFiles = require("./agent-files.cjs");
const agentSpec = require("./agent-spec.cjs");
const { lazyModule } = require("./lazy-module.cjs");

// Loaded by the first added agent that runs, not when this file is read.
const lifecycle = lazyModule(() => require("./tool-lifecycle.cjs"));

const PLAN_MS = 60_000;
const RUN_MS = 15 * 60_000;
const NO_CODE = "This agent has no code of its own to run.";
const HALTED = "Stop everything is on, so no agent runs. Resume FRIDAY to run it.";

const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const messageOf = (error) => String((error && error.message) || error);
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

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

/* --------------------------------------------------------------- the list */

/** The file an agent's code starts in, or null. A declared entry outside the pack counts as none. */
function entryFile(item) {
  if (!item || !item.path) return null;
  const names = ["index.cjs", "index.js", "index.mjs", "agent.cjs", "main.py"];
  if (item.entry && agentSpec.entryProblem(item.entry)) return null;
  for (const name of item.entry ? [item.entry, ...names] : names) {
    const file = path.join(item.path, name);
    if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
  }
  return null;
}

function manifestOf(item) {
  try {
    return JSON.parse(fs.readFileSync(item.manifestFile, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return {};
  }
}

function describe(item) {
  const hasCode = Boolean(entryFile(item));
  const { spec, errors } = agentSpec.readSpec(manifestOf(item), { hasCode });
  return {
    ...item,
    kind: spec.kind,
    spec,
    ...(errors.length ? { specErrors: errors } : {}),
    // It can do something: code to run, or named things to work with.
    runnable: hasCode || (spec.uses.length > 0 && errors.length === 0),
  };
}

/**
 * The decorated items of this tree, built once per index generation (capabilities.derived) and
 * shared: the runnable check and the id lookup are no longer repeated for every call.
 */
function decorated(roots) {
  return capabilities.derived(roots, "agents:runnable", (report) =>
    (report.items || []).filter((item) => item.tree === "agents").map(describe),
  );
}

function list(rootOrRoots) {
  const agents = decorated(normalizeRoots(rootOrRoots));
  return { ok: true, agents };
}

function find(rootOrRoots, id) {
  const wanted = String(id || "");
  if (!wanted) return null;
  const agents = decorated(normalizeRoots(rootOrRoots));
  return (
    capabilities.findIn(agents, wanted) ||
    agents.find((agent) => agent.spec.aliases.includes(wanted)) ||
    null
  );
}

/* --------------------------------------------------------------- one call */

let requiresMapped = false;
/**
 * An agent of the app loads `electron/<name>.cjs` by its path in the checkout. In the installed app agents/ lies beside
 * app.asar, where that path does not exist: the same file is this module's own sibling. Only that is mapped.
 */
function mapAgentRequires() {
  if (requiresMapped) return;
  requiresMapped = true;
  const Module = require("module");
  const original = Module._resolveFilename;
  Module._resolveFilename = function resolveAgentElectron(request, parent, ...rest) {
    try {
      return original.call(this, request, parent, ...rest);
    } catch (error) {
      const from = parent && parent.filename;
      const name = /^(?:\.\.[\\/]){3}electron[\\/](agent-files\.cjs)$/.exec(String(request));
      if (!name || !from || !/[\\/]agents[\\/]/.test(from)) throw error;
      return original.call(this, path.join(__dirname, name[1]), parent, ...rest);
    }
  };
}

/** What runs now: Stop everything ends all of it. */
const active = new Set();

function stopAll() {
  const count = active.size;
  for (const controller of active) controller.abort(new Error("halted"));
  return count;
}

/** Ends the wait when the signal aborts or the time is up; the code between two files looks at the signal itself. */
function bounded(work, controller, ms) {
  let timer;
  let onAbort;
  const ended = new Promise((resolve) => {
    onAbort = () => resolve(fail("The agent was stopped.", { cancelled: true }));
    controller.signal.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => {
      resolve(
        fail(`The agent took longer than ${Math.round(ms / 1000)} s and was stopped.`, {
          timedOut: true,
        }),
      );
      controller.abort(new Error("timeout"));
    }, ms);
    timer.unref?.();
  });
  return Promise.race([work, ended]).finally(() => {
    clearTimeout(timer);
    controller.signal.removeEventListener("abort", onAbort);
  });
}

async function callShipped(item, method, input, ctx) {
  const file = entryFile(item);
  if (!file) return fail(NO_CODE);
  mapAgentRequires();
  const mod = require(file);
  if (typeof mod?.[method] !== "function") return fail(`This agent does not export ${method}().`);
  return answerOf(await mod[method](input, ctx));
}

/** An added agent, held in the sandbox to what this call may do: a look gets no right to write or to start a program. */
async function callAdded(roots, item, method, input, ctx) {
  const may = lifecycle.mayRun(roots, item.id, { allowDisabled: ctx.allowDisabled === true });
  if (!may.ok) return may;
  if (!may.pack.entry) return fail(NO_CODE);
  const looks = input.dryRun !== false;
  if (looks && !lifecycle.guardArgs("safe", false).length && may.pack.derived !== "safe")
    return fail(
      "This Node cannot hold an agent to looking only, and its code can change things, so it was not run.",
    );
  const result = await lifecycle.runPack({
    root: roots.workspaceRoot,
    pack: may.pack,
    method,
    calls: [{ name: method, input, ctx: { agentId: item.id } }],
    mode: "run",
    ...(looks ? { tier: "safe" } : {}),
    timeoutMs: looks ? PLAN_MS : RUN_MS,
  });
  if (result.ok && result.result?.ok) return answerOf(result.result.value);
  return fail(
    String(result.output || result.error || "The agent failed.")
      .trim()
      .slice(-1200),
    {
      ...(result.halted ? { cancelled: true } : {}),
      ...(result.timedOut ? { timedOut: true } : {}),
    },
  );
}

function answerOf(value) {
  if (isPlain(value) && value.ok === false)
    return fail(String(value.error || "The agent failed."), { value });
  return { ok: true, value };
}

async function call(roots, item, method, input, ctx) {
  const controller = new AbortController();
  const outer = ctx.signal;
  const onOuter = () => controller.abort(outer.reason);
  if (outer?.aborted) return fail("The agent was stopped.", { cancelled: true });
  outer?.addEventListener("abort", onOuter, { once: true });
  active.add(controller);
  try {
    const work =
      item.origin === "workspace"
        ? callAdded(roots, item, method, input, ctx)
        : callShipped(item, method, input, {
            signal: controller.signal,
            workspaceRoot: roots.workspaceRoot,
            agentId: item.id,
            ...(ctx.trashItem ? { trashItem: ctx.trashItem } : {}),
          });
    return await bounded(work, controller, input.dryRun === false ? RUN_MS : PLAN_MS);
  } finally {
    active.delete(controller);
    outer?.removeEventListener("abort", onOuter);
  }
}

/** The item, or why it may not be called now. */
function ready(roots, id, ctx) {
  const item = find(roots, id);
  if (!item) return { error: fail("Agent not found.") };
  if (ctx.halted?.() === true) return { error: fail(HALTED, { halted: true }) };
  if (!item.enabled && !ctx.allowDisabled)
    return { error: fail("Agent is disabled.", { disabled: true }) };
  return { item };
}

/**
 * The input an agent's code gets. FRIDAY's own words (`approved`, `only`) are never taken from a caller, and a folder the
 * owner named the short way is its full path.
 */
function cleanInput(raw) {
  const { approved: _approved, only: _only, ...input } = isPlain(raw) ? raw : {};
  if (typeof input.folder === "string")
    input.folder = agentFiles.namedFolder(input.folder) || input.folder.trim();
  if (!input.folder) delete input.folder;
  return input;
}

/** A folder that was named must be there: an agent that quietly looks at nothing would call it a result. */
function folderProblem(input) {
  if (typeof input.folder !== "string") return "";
  if (
    path.isAbsolute(input.folder) &&
    fs.statSync(input.folder, { throwIfNoEntry: false })?.isDirectory()
  )
    return "";
  return `There is no folder ${input.folder}.`;
}

async function invoke(rootOrRoots, id, method, raw = {}, ctx = {}) {
  const started = Date.now();
  const roots = normalizeRoots(rootOrRoots);
  const done = (result) => ({ ...result, id, ms: Date.now() - started });
  const { item, error } = ready(roots, id, ctx);
  if (error) return done(error);
  const input = cleanInput(raw);
  if (method !== "plan" && input.dryRun === undefined) input.dryRun = true;
  if (method !== "plan" && input.dryRun === false) {
    if (typeof ctx.approve !== "function")
      return done(
        fail("A change needs your yes for the exact list first.", { needsApproval: true }),
      );
    return done(await apply(roots, item, input, ctx));
  }
  const missing = folderProblem(input);
  if (missing) return done(fail(missing, { invalid: true }));
  try {
    const result = await call(roots, item, method === "plan" ? "plan" : "run", input, ctx);
    return done(result.ok ? { ...result, planHash: planHash(result.value) } : result);
  } catch (reason) {
    return done(fail(messageOf(reason)));
  }
}

/* ------------------------------------------------------- a run that changes */

/** What a plan would touch, one row per item: `{ path, dest, name, size, reason }`. */
function targetsOf(value) {
  return (isPlain(value) && Array.isArray(value.candidates) ? value.candidates : [])
    .filter(isPlain)
    .map((row) => ({
      path: String(row.path || row.name || ""),
      dest: row.dest ? String(row.dest) : "",
      name: String(row.name || path.basename(String(row.path || ""))),
      size: row.size === undefined ? "" : String(row.size),
      bytes: Number(row.bytes) || 0,
      reason: row.reason ? String(row.reason) : "",
    }))
    .filter((row) => row.path);
}

/** What the owner sees and says yes to, as one hash: every item, where it goes and how large it is. */
function planHash(value) {
  const rows = targetsOf(value)
    .map((row) => [row.path, row.dest, row.bytes])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return crypto
    .createHash("sha256")
    .update(JSON.stringify([isPlain(value) ? String(value.folder || "") : "", rows]))
    .digest("hex");
}

/** What a finished run claims, looked up on the disk: "" when it is so. */
function claimProblem(value) {
  if (!isPlain(value)) return "";
  const still = (Array.isArray(value.removed) ? value.removed : []).filter((file) =>
    fs.existsSync(String(file)),
  );
  if (still.length) return `${still.length} item(s) it says it removed are still there.`;
  const lost = (Array.isArray(value.moved) ? value.moved : []).filter(
    (row) => isPlain(row) && row.dest && !fs.existsSync(String(row.dest)),
  );
  return lost.length ? `${lost.length} item(s) it says it moved are not where it says.` : "";
}

/**
 * Looks, asks for exactly what was found, looks again and acts on that list. `ctx.planHash` is what the owner was shown
 * before, `ctx.only` the files of it he ticked; `ctx.approve({ item, plan, targets, risk })` answers `{ allowed, ... }` (main passes the one gate).
 */
async function apply(roots, item, input, ctx) {
  const look = async () => {
    const missing = folderProblem(input);
    if (missing) return fail(missing, { invalid: true });
    return call(roots, item, "plan", { ...input, dryRun: true }, ctx);
  };
  try {
    const seen = await look();
    if (!seen.ok) return seen;
    let targets = targetsOf(seen.value);
    if (ctx.planHash && ctx.planHash !== planHash(seen.value))
      return fail(
        "Something changed since the list was shown, so nothing was done. Look again first.",
        {
          changed: true,
          value: seen.value,
        },
      );
    if (seen.value?.actionable === false || (!targets.length && seen.value?.actionable !== true))
      return { ok: true, nothing: true, value: { ...seen.value, dryRun: false } };
    if (Array.isArray(ctx.only)) {
      // An added agent decides by itself what it does with its list, so a part of it cannot be promised.
      if (item.origin === "workspace")
        return fail("This agent works through its whole list. Allow all of it or none.", {
          invalid: true,
        });
      const ticked = new Set(ctx.only.map(String));
      targets = targets.filter((row) => ticked.has(row.path));
      if (!targets.length)
        return fail("None of those files is on the list any more.", { changed: true });
    }
    const verdict = await ctx.approve({ item, plan: seen.value, targets, risk: strictest(item) });
    if (!verdict?.allowed)
      return fail(verdict?.reason || "You did not allow it, so nothing was changed.", {
        denied: true,
        ...(verdict?.halted ? { halted: true } : {}),
        ...(verdict?.timedOut ? { timedOut: true } : {}),
      });
    if (ctx.halted?.() === true) return fail(HALTED, { halted: true });
    // The question may have been open for minutes. An agent of the app works through the approved list only; an added
    // one decides by itself what it does, so with anything new in sight it does not start.
    const now = await look();
    if (!now.ok) return now;
    const allowed = new Set(targets.map((row) => row.path));
    const extra = targetsOf(now.value).filter((row) => !allowed.has(row.path));
    if (extra.length && item.origin === "workspace")
      return fail(
        `${extra.length} new item(s) appeared since you looked (${extra[0].name}), so nothing was changed. Look again.`,
        { changed: true },
      );
    const result = await call(
      roots,
      item,
      "run",
      {
        ...input,
        dryRun: false,
        approved: true,
        ...(targets.length ? { only: [...allowed] } : {}),
      },
      ctx,
    );
    const wrong = result.ok ? claimProblem(result.value) : "";
    if (wrong) return fail(wrong, { value: result.value });
    const failed = Array.isArray(result.value?.failed) ? result.value.failed : [];
    if (result.ok && failed.length)
      return {
        ...result,
        partial: true,
        error: `${failed.length} of ${targets.length} could not be done: ${failed[0]?.name || "one"}, ${failed[0]?.error || "failed"}.`,
      };
    return result;
  } catch (reason) {
    return fail(messageOf(reason));
  }
}

/** The tier a changing run is asked at: never "safe", whatever the manifest says. */
const strictest = (item) => (item.risk === "exec" ? "exec" : "write");

function plan(rootOrRoots, id, input = {}, ctx = {}) {
  return invoke(rootOrRoots, id, "plan", input, ctx);
}

function run(rootOrRoots, id, input = {}, ctx = {}) {
  return invoke(rootOrRoots, id, "run", input, ctx);
}

/* ------------------------------------------------------------------- check */

/**
 * The check of an agent pack before it is switched on: the manifest reads, everything it names is installed and takes
 * the arguments its plan gives, and its code really runs plan() while held to looking only. `pack` is what
 * tool-lifecycle.loadPack answers (or `{ manifest, files, entry }`), `deps` is `{ root, roots, catalog, runPack }`.
 */
async function checkPack(pack, deps = {}) {
  const checks = [];
  const add = (name, ok, detail) => {
    checks.push({ name, ok, detail: String(detail).slice(0, 600) });
    return ok;
  };
  const manifest = isPlain(pack?.manifest) ? pack.manifest : {};
  const { ok, spec, errors } = agentSpec.readSpec(manifest, { hasCode: Boolean(pack?.entry) });
  const finish = (extra = {}) => {
    const bad = checks.find((check) => !check.ok);
    return {
      ok: !bad,
      checks,
      spec,
      ...(bad ? { error: `${bad.name}: ${bad.detail}` } : {}),
      ...extra,
    };
  };
  if (!add("Manifest", ok, ok ? "it reads" : errors.join("; "))) return finish();
  if (manifest.entry && !pack.entry)
    return (add("Code", false, `the entry file ${manifest.entry} is not in the pack`), finish());

  const items =
    deps.catalog || (deps.roots ? capabilities.list(normalizeRoots(deps.roots)).items : null) || [];
  if (spec.uses.length) {
    const problems = agentSpec.checkSpec(spec, items);
    add(
      "What it uses",
      !problems.length,
      problems.length ? problems.join("; ") : `${spec.uses.length} found on this PC`,
    );
  }
  if (spec.kind === "code") {
    const runPack = deps.runPack || lifecycle.runPack;
    const input = manifest.example || manifest.selfTest?.input || {};
    const result = await runPack({
      root: deps.root,
      pack,
      method: "plan",
      tier: "safe",
      mode: "run",
      calls: [{ name: "plan", input: isPlain(input) ? input : {}, ctx: {} }],
      timeoutMs: deps.timeoutMs || PLAN_MS,
    });
    const value = result.result?.value;
    const ran = Boolean(result.ok && result.result?.ok);
    const answered = ran && isPlain(value) && value.ok !== false;
    add(
      "It looks and lists",
      answered,
      answered
        ? `plan() answered${targetsOf(value).length ? ` with ${targetsOf(value).length} item(s)` : ""}`
        : ran
          ? String(value?.error || "plan() did not answer with a result")
          : String(result.output || result.error || "plan() did not run")
              .trim()
              .slice(-500),
    );
    return finish({ output: result.output || "", ...(answered ? { value } : {}) });
  }
  if (!spec.uses.length)
    add("Work", false, "there is nothing to run: no code, no tool and no skill");
  return finish();
}

module.exports = {
  list,
  find,
  plan,
  run,
  invoke,
  stopAll,
  checkPack,
  planHash,
  targetsOf,
  HALTED,
};
