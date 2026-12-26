/**
 * FRIDAY · is a workflow right before it is switched on, and may one of its steps run (main process).
 *
 * `checkPack` reads a workflow against what is installed on this PC: every step names something that is there, with
 * details it takes, every template names a value that exists by then, every trigger can be read. It runs nothing and
 * changes nothing. The run itself is the one engine in the window (src/lib/friday/brain/workflow-engine.ts), and every
 * call it makes comes back through the gate in main.
 */
"use strict";

const model = require("./workflow-model.cjs");
const { lazyModule } = require("./lazy-module.cjs");

const capabilities = lazyModule(() => require("./capabilities.cjs"));
const connectorCatalog = lazyModule(() => require("./connectors.cjs"));
const tools = lazyModule(() => require("./tools.cjs"));
const when = lazyModule(() => require("./when-text.cjs"));

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);
const RISKS = ["safe", "write", "exec"];
const tierOf = (value) => (RISKS.includes(value) ? value : "exec");
const plainName = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;

/* --------------------------------------------------------------- templates */

const PLACEHOLDER = /\{\{([^{}]{1,300})\}\}/g;
const ROOTS = new Set([
  "input",
  "steps",
  "trigger",
  "item",
  "index",
  "previous",
  "prompt",
  "file",
  "now",
  "result",
  "failed",
  "last",
]);
const NOW_KEYS = new Set([
  "date",
  "time",
  "day",
  "month",
  "year",
  "weekday",
  "yesterday",
  "tomorrow",
  "lastMonth",
]);
const literal = (part) =>
  /^(["']).*\1$/.test(part) || /^-?\d+(?:\.\d+)?$/.test(part) || /^(?:true|false)$/.test(part);

/** `a || "b"` as its parts; a `||` inside quotes is text. */
function alternatives(expression) {
  return expression
    .replace(/(["'])(?:(?!\1).)*\1/g, (text) => text.replace(/\|/g, "\u0001"))
    .split("||")
    .map((part) => part.replace(/\u0001/g, "|").trim())
    .filter(Boolean);
}

/** Every value the templates in `value` name: `{ text, root, name }`. */
function templateRefs(value) {
  if (typeof value === "string")
    return [...value.matchAll(PLACEHOLDER)].flatMap((match) =>
      alternatives(match[1])
        .filter((part) => !literal(part))
        .map((part) => {
          const [root = "", name = ""] = part.split(".");
          return { text: part, root, name };
        }),
    );
  if (Array.isArray(value)) return value.flatMap(templateRefs);
  return isRecord(value) ? Object.values(value).flatMap(templateRefs) : [];
}
const hasTemplate = (value) => templateRefs(value).length > 0;

/* ------------------------------------------------------------ what is there */

/** The tool and action a step means, from the listed items: `{ item, action }`, `{ item, error }` or null. */
function findTool(items, step) {
  const [id, inRef] = String(step.ref || "").split("#");
  const wanted = step.action || inRef || "";
  const all = items.filter((item) => item.tree === "tools");
  let item = all.find((entry) => entry.id === id);
  let name = wanted;
  if (!item) {
    item = all.find((entry) => own(entry.aliases, id));
    if (!item) return null;
    const alias = item.aliases[id];
    name = wanted || (typeof alias === "string" ? alias : String(alias?.action || ""));
  }
  const actions = Array.isArray(item.actions)
    ? item.actions
    : Object.entries(item.actions || {}).map(([key, value]) => ({ name: key, ...value }));
  if (!actions.length) return { item, action: null };
  if (!name && actions.length === 1) name = actions[0].name;
  const action = actions.find((entry) => entry.name === name);
  if (action) return { item, action };
  return {
    item,
    error: name ? `${item.name} has no action "${name}"` : `it names ${item.name} but no action`,
  };
}

function findItem(items, kind, ref) {
  const tree = `${kind}s`;
  const wanted = String(ref || "");
  return (
    items.find((item) => item.tree === tree && item.id === wanted) ||
    items.find((item) => item.tree === tree && String(item.id).endsWith(`/${wanted}`)) ||
    items.find((item) => {
      const aliases = Array.isArray(item.aliases) ? item.aliases : Object.keys(item.aliases || {});
      // An old step may name a bare id ("weekly-review"), as the hosts of every kind still read it.
      return (
        item.tree === tree &&
        aliases.some((alias) => alias === wanted || alias.endsWith(`/${wanted}`))
      );
    }) ||
    null
  );
}

/** A service by its id or name: `{ id, name, actions: { <id>: { label, risk } } }` or null. */
function findConnector(services, ref) {
  const wanted = String(ref || "").toLowerCase();
  const entry = Object.entries(services || {}).find(
    ([id, row]) => id.toLowerCase() === wanted || String(row?.name || "").toLowerCase() === wanted,
  );
  return entry ? { id: entry[0], ...entry[1] } : null;
}

/** `{ risk }` of what a step starts, null when it is not installed, undefined for a step that starts nothing. */
function riskOf(items, step, services) {
  if (step.kind === "tool") {
    const found = findTool(items, step);
    if (!found || found.error) return null;
    return { risk: tierOf(found.action?.effectiveRisk || found.action?.risk || found.item.risk) };
  }
  if (step.kind === "connector") {
    const service = findConnector(services || connectorCatalog.CONNECTORS, step.ref);
    if (!service) return null;
    const action = step.action ? service.actions?.[step.action] : null;
    return action ? { risk: tierOf(action.risk) } : { risk: "safe" };
  }
  if (["skill", "agent", "module", "plugin", "workflow"].includes(step.kind)) {
    const item = findItem(items, step.kind, step.ref);
    return item ? { risk: tierOf(item.risk) } : null;
  }
  return undefined;
}

/** The steps with the tier each one really has, nested ones too. One that names nothing installed is `missing`. */
const deriveSteps = (steps, items, services) =>
  model.mapSteps(steps, (step) => {
    const found = riskOf(items, step, services);
    if (found === undefined) return step;
    if (found === null) return { ...step, missing: true };
    return { ...step, risk: model.higher(tierOf(step.risk), found.risk) };
  });

/* ------------------------------------------------------------------ checks */

const REQUIRED = {
  tool: ["ref"],
  skill: ["ref"],
  agent: ["ref"],
  module: ["ref"],
  plugin: ["ref", "action"],
  connector: ["ref"],
  workflow: ["ref"],
  brain: ["prompt"],
  ask: ["question"],
  branch: ["if"],
  "for-each": ["items"],
  notify: ["title"],
  stop: ["message"],
};
const OPS = new Set([
  "equals",
  "not-equals",
  "contains",
  "not-contains",
  "greater",
  "less",
  "at-least",
  "at-most",
  "empty",
  "not-empty",
  "yes",
  "no",
]);

function conditionProblem(condition, depth = 0) {
  if (!isRecord(condition)) return "the condition is not one FRIDAY can read";
  for (const key of ["all", "any"])
    if (Array.isArray(condition[key]))
      return condition[key].length && depth < 3
        ? condition[key].map((item) => conditionProblem(item, depth + 1)).find(Boolean) || ""
        : "the condition is empty";
  if (!OPS.has(condition.op)) return `"${condition.op}" is not a comparison`;
  return own(condition, "value") ? "" : "the condition compares nothing";
}

/** Steps by themselves: kinds, fields, ids, conditions and templates. */
function stepProblems(steps, inputs, { failed = false } = {}) {
  const problems = [];
  const seen = new Set();
  const everyId = new Set(model.flatten(steps).map((step) => step.id));
  const visit = (list, before, loop) => {
    const known = new Set(before);
    for (const step of list) {
      const say = (text) => problems.push(`${step.label}: ${text}`);
      if (!model.STEP_KINDS.includes(step.kind)) {
        say(`"${step.kind}" is not a kind of step`);
        continue;
      }
      if (seen.has(step.id)) say(`two steps are called "${step.id}"`);
      seen.add(step.id);
      for (const key of REQUIRED[step.kind] || [])
        if (step[key] === undefined || step[key] === "") say(`"${key}" is empty`);
      if (step.kind === "branch" && !(step.then || []).length && !(step.else || []).length)
        say("it has no step on either side");
      if (step.kind === "for-each" && !(step.steps || []).length) say("it has no step inside");
      if (
        step.kind === "wait" &&
        !step.seconds &&
        !step.minutes &&
        !step.until &&
        !(step.check && step.if)
      )
        say("it does not say how long to wait");
      for (const key of ["if", "expect"])
        if (step[key] !== undefined) {
          const why = conditionProblem(step[key]);
          if (why) say(why);
        }
      if (step.retry && step.risk !== "safe")
        say("only a step that changes nothing is tried again");
      const { then: _t, else: _e, steps: _s, check: _c, ...self } = step;
      for (const ref of templateRefs(self)) {
        const { root, name, text } = ref;
        if (!ROOTS.has(root) || /\s/.test(text))
          say(`{{${text}}} is not something FRIDAY can fill`);
        else if (root === "now" && name && !NOW_KEYS.has(name)) say(`{{${text}}} does not exist`);
        else if (root === "input" && !inputs.has(name))
          say(`{{${text}}} is not an input of this workflow`);
        else if (root === "steps" && !known.has(name))
          say(everyId.has(name) ? `"${name}" runs after this step` : `there is no step "${name}"`);
        else if (root === "last" && !everyId.has(name)) say(`there is no step "${name}"`);
        else if ((root === "item" || root === "index") && !loop)
          say(`{{${text}}} only works inside a for each`);
        else if (root === "failed" && !failed)
          say(`{{${text}}} only works in the steps for a run that failed`);
      }
      if (step.check) visit([step.check], known, loop);
      for (const child of [step.then, step.else, step.steps])
        if (Array.isArray(child)) {
          visit(child, known, loop || step.kind === "for-each");
          if (step.kind === "branch") for (const item of model.flatten(child)) known.add(item.id);
        }
      known.add(step.id);
    }
  };
  visit(steps, new Set(), false);
  return problems;
}

/** What each step names, against what is installed. */
function installedProblems(steps, items, services, selfId) {
  const problems = [];
  for (const step of model.flatten(steps)) {
    const say = (text) => problems.push(`${step.label}: ${text}`);
    if (step.kind === "tool") {
      const found = findTool(items, step);
      if (!found) say(`the tool ${step.ref} is not installed`);
      else if (found.error) say(found.error);
      else if (found.action?.params) {
        const schema = found.action.params;
        const fixed = {};
        for (const [name, value] of Object.entries(step.args || {})) {
          if (!own(schema.properties, name)) {
            if (schema.additionalProperties === false)
              say(`${name} is not an argument of ${found.item.name} · ${found.action.name}`);
          } else if (!hasTemplate(value)) fixed[name] = value;
        }
        // An argument that is not given may still come from the owner's words, so only what is written is checked.
        const partial = { ...schema, required: [] };
        for (const why of tools.validateArgs(partial, fixed).errors) say(why);
      }
    } else if (step.kind === "connector") {
      const service = findConnector(services, step.ref);
      if (!service) say(`the service ${step.ref} is not one FRIDAY knows`);
      else if (step.action && !own(service.actions, step.action))
        say(
          `${service.name || step.ref} has no action "${step.action}" (it has ${Object.keys(service.actions || {}).join(", ")})`,
        );
    } else if (["skill", "agent", "module", "plugin", "workflow"].includes(step.kind)) {
      const item = findItem(items, step.kind, step.ref);
      if (!item) say(`the ${step.kind} ${step.ref} is not installed`);
      else if (step.kind === "workflow" && selfId && item.id === selfId) say("it would run itself");
      else if (step.kind === "module" && step.action) {
        const actions = Array.isArray(item.actions)
          ? item.actions.map((action) => action.name)
          : Object.keys(item.actions || {});
        if (actions.length && !actions.includes(step.action))
          say(`${item.name} has no action "${step.action}"`);
      }
    }
  }
  return problems;
}

/** Workflows that start each other in a circle, by following the ones a step names. */
function circleFrom(steps, items, selfId) {
  const visit = (list, trail) => {
    for (const step of model.flatten(list)) {
      if (step.kind !== "workflow") continue;
      const item = findItem(items, "workflow", step.ref);
      if (!item) continue;
      if (trail.includes(item.id)) return [...trail, item.id];
      const found = visit(item.steps || [], [...trail, item.id]);
      if (found) return found;
    }
    return null;
  };
  return visit(steps, selfId ? [selfId] : []);
}

const INTERVAL =
  /\b(?:every|each|har)\s+\d{1,4}\s*(?:m|mins?|minutes?|minat|h|hrs?|hours?|ghante|ghanta|days?|din|weeks?|hafte|hafta)\b/i;
const LONG_REPEAT =
  /\b(?:quarterly|yearly|annually|(?:every|each|har)\s+(?:quarter|timahi|year|saal)|last (?:working |business |week ?)?day of)\b/i;
const BY_HAND = /^(?:on demand|manual(?:ly)?|event|webhook|none|never|by hand|)$/i;

function scheduleReads(text) {
  const line = String(text || "").trim();
  if (INTERVAL.test(line) || LONG_REPEAT.test(line)) return true;
  const rule = when.parseRecurrence(line);
  return Boolean(rule && !rule.unclear);
}

function triggerProblems(manifest, items) {
  const problems = [];
  const schedule = model.packSchedule(manifest);
  if (!BY_HAND.test(schedule) && !scheduleReads(schedule))
    problems.push(`the schedule "${schedule}" cannot be read`);
  const given = Array.isArray(manifest?.triggers) ? manifest.triggers : [];
  for (const trigger of given) {
    const kind = trigger?.kind;
    if (!model.TRIGGER_KINDS.includes(kind)) problems.push(`"${kind}" is not a trigger`);
    else if (kind === "schedule" && !scheduleReads(trigger.when))
      problems.push(`the schedule "${trigger.when || ""}" cannot be read`);
    else if (kind === "file" && !String(trigger.folder || "").trim())
      problems.push("the file trigger names no folder");
    else if (kind === "phrase" && !(Array.isArray(trigger.say) && trigger.say.some(Boolean)))
      problems.push("the phrase trigger has no words");
    else if (kind === "app" && !String(trigger.matching || "").trim())
      problems.push("the app trigger names no window");
    else if (kind === "workflow" && !findItem(items, "workflow", trigger.ref))
      problems.push(`the workflow ${trigger.ref || ""} of a trigger is not installed`);
  }
  return problems;
}

/**
 * `pack` is what tool-lifecycle.loadPack answers, `{ manifest }`, or a manifest. `deps.catalog` are the listed items
 * (else they are read for `deps.roots`), `deps.services` the known services. Answers `{ ok, checks, risk, error? }`.
 */
async function checkPack(pack, deps = {}) {
  const manifest = isRecord(pack?.manifest) ? pack.manifest : isRecord(pack) ? pack : {};
  const checks = [];
  const add = (name, problems, good) => {
    const ok = !problems.length;
    checks.push({
      name,
      ok,
      detail: ok
        ? good
        : `${problems.slice(0, 6).join("; ")}${problems.length > 6 ? ` (and ${problems.length - 6} more)` : ""}`,
    });
    return ok;
  };
  const finish = (risk = "exec") => {
    const bad = checks.find((check) => !check.ok);
    return { ok: !bad, checks, risk, ...(bad ? { error: `${bad.name}: ${bad.detail}` } : {}) };
  };
  const steps = model.packSteps(manifest);
  const rows = Array.isArray(manifest.steps) ? manifest.steps : [];
  if (
    !add(
      "Manifest",
      [
        ...(String(manifest.name || "").trim() ? [] : ["it has no name"]),
        ...(steps.length ? [] : ["it has no steps"]),
        ...(rows.length > 200 ? ["it has more than 200 steps"] : []),
      ],
      `${steps.length} step(s)`,
    )
  )
    return finish();
  const items = deps.catalog || (deps.roots ? capabilities.list(deps.roots).items : null) || [];
  const services = deps.services || connectorCatalog.CONNECTORS || {};
  const specs = model.inputSpecs(manifest);
  add(
    "Inputs",
    specs
      .filter((input) => !plainName.test(input.name))
      .map((input) => `"${input.name}" is not a plain name`),
    specs.length ? specs.map((input) => input.name).join(", ") : "none needed",
  );
  const inputs = new Set(specs.map((input) => input.name));
  const onFail = model.workflowFields(manifest).onFail || [];
  add(
    "Steps",
    [...stepProblems(steps, inputs), ...stepProblems(onFail, inputs, { failed: true })],
    "every step can be read",
  );
  const all = [...steps, ...onFail];
  add(
    "What it uses",
    installedProblems(all, items, services, deps.id || deps.self),
    `${all.filter((step) => model.REF_KINDS.has(step.kind)).length} found on this PC`,
  );
  const circle = circleFrom(all, items, deps.id || deps.self);
  if (circle) add("Order", [`workflows start each other: ${circle.join(" → ")}`], "");
  add("Triggers", triggerProblems(manifest, items), "they can be read");
  return finish(model.stepsRisk(deriveSteps(all, items, services)));
}

/* ------------------------------------------------------------------ consent */

/**
 * Does switching this workflow on cover this call? The owner's yes to a workflow is his yes to its shipped steps that
 * only read: such an agent or module runs for it although its own switch is off. Main reads the workflow itself, so a
 * page can not claim it. Anything that changes something, or was added, needs its own switch.
 */
function coversStep(items, workflowId, kind, ref) {
  if (typeof workflowId !== "string" || !workflowId) return false;
  const pack = (items || []).find((item) => item.tree === "workflows" && item.id === workflowId);
  if (!pack || pack.enabled !== true || pack.changedOnDisk) return false;
  const item = findItem(items, kind, ref);
  if (!item || item.origin !== "app" || tierOf(item.risk) !== "safe") return false;
  return model
    .flatten([...(pack.steps || []), ...(pack.onFail || [])])
    .some((step) => step.kind === kind && findItem(items, kind, step.ref)?.id === item.id);
}

module.exports = {
  checkPack,
  deriveSteps,
  riskOf,
  coversStep,
  templateRefs,
  scheduleReads,
};
