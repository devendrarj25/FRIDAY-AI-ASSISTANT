// FRIDAY · what an agent's manifest says (main process, pure).
//
// Manifest v2 describes an agent by its goal: what it is for, which tools, skills, modules, workflows and other agents
// it may use, the fixed steps it can take without a model, how a finished run is recognised, and how much it may spend.
// Everything is read once here into one shape; the runtime, the page and the check read only that shape. An older
// manifest (code with plan/run, or a list of skills) reads as `kind` "code" or "skills" and keeps working.
const path = require("node:path");

const TREES = new Set(["tools", "skills", "modules", "workflows", "agents"]);
const PART = /^[a-z0-9][a-z0-9._-]{0,95}$/i;
const ACTION = /^[a-z][a-z0-9_-]{0,63}$/i;
const STEP_ID = /^[a-z][a-z0-9_-]{0,31}$/i;
const LIMITS = {
  steps: { value: 8, max: 24 },
  minutes: { value: 5, max: 60 },
  modelCalls: { value: 6, max: 20 },
};
const FOLDERS = new Set(["Documents", "Downloads", "Desktop", "Pictures", "Videos", "Music"]);
const MAX_USES = 60;

const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const list = (value) => (Array.isArray(value) ? value : []);
const texts = (value, max, count) =>
  [...new Set(list(value).map((item) => text(item, max)))].filter(Boolean).slice(0, count);

/** Why an entry or helper path is refused, or "". It is a plain relative path inside the pack, and nothing else. */
function entryProblem(entry) {
  const value = String(entry ?? "");
  if (!value) return "";
  if (value.length > 200 || /[\0:*?"<>|]/.test(value))
    return `"${value.slice(0, 80)}" is no file name`;
  if (path.posix.isAbsolute(value) || path.win32.isAbsolute(value))
    return `"${value.slice(0, 80)}" is not inside the agent's folder`;
  if (value.split(/[\\/]/).some((part) => part === ".." || part === ""))
    return `"${value.slice(0, 80)}" is not inside the agent's folder`;
  return "";
}

/** "tools/x/kit#action", "skills/core/x" or a bare skill id as `{ use, tree, id, action }`, or null. */
function readUse(raw, bareTree = "skills") {
  const value = text(raw, 240);
  if (!value) return null;
  // The shelves a role desk owns: every enabled skill, or one category of them.
  if (value === "*" || /^category:[a-z0-9 _-]{1,40}$/i.test(value))
    return { use: value, tree: "skills", id: value, action: "" };
  const [id = "", action = "", ...rest] = value.split("#");
  if (rest.length || (action && !ACTION.test(action))) return null;
  const parts = id.split("/");
  if (parts.length === 1)
    return PART.test(id) && !action ? { use: id, tree: bareTree, id, action: "" } : null;
  if (parts.length !== 3 || !TREES.has(parts[0]) || !parts.every((part) => PART.test(part)))
    return null;
  return { use: value, tree: parts[0], id, action };
}

function readPlan(raw, errors) {
  const steps = [];
  const seen = new Set();
  for (const [index, row] of list(raw).entries()) {
    const name = `step ${index + 1}`;
    if (!isPlain(row)) {
      errors.push(`${name} of the plan is not a step`);
      continue;
    }
    const id = row.id === undefined ? `s${index + 1}` : text(row.id, 40);
    const use = readUse(row.use);
    if (!STEP_ID.test(id) || seen.has(id)) errors.push(`${name} needs an id of its own`);
    else if (!use) errors.push(`${name} (${id}) does not say what to use`);
    else {
      const after = texts(row.after, 32, 24);
      const unknown = after.find((other) => !seen.has(other));
      if (unknown) errors.push(`${name} (${id}) waits for "${unknown}", which is no earlier step`);
      steps.push({
        id,
        use: use.use,
        title: text(row.title, 120),
        args: isPlain(row.args) ? row.args : {},
        after,
        ...(isPlain(row.if) ? { if: row.if } : {}),
        when: texts(row.when, 60, 60),
        unless: texts(row.unless, 60, 60),
        ...(row.optional === true ? { optional: true } : {}),
      });
      seen.add(id);
    }
  }
  return steps;
}

function readDone(raw, errors, steps) {
  const ids = new Set(steps.map((step) => step.id));
  const out = [];
  for (const row of list(raw)) {
    const type = text(row?.type, 20);
    const step = text(row?.step, 40);
    if (type === "says" && text(row.text, 200)) out.push({ type, text: text(row.text, 200) });
    else if (["ok", "has", "max"].includes(type) && step) {
      // A model writes its own plan, so only an agent with fixed steps can name one of them.
      if (steps.length && !ids.has(step))
        errors.push(`a done check names "${step}", which is no step`);
      const at = text(row.path, 120);
      if (type === "max" && !Number.isFinite(row.max)) errors.push("a max check needs a number");
      else
        out.push({
          type,
          step,
          ...(at ? { path: at } : {}),
          ...(type === "has" ? { min: Number.isFinite(row.min) ? row.min : 1 } : {}),
          ...(type === "max" ? { max: row.max } : {}),
        });
    } else errors.push("a done check is not one FRIDAY knows (ok, has, max, says)");
  }
  return out.slice(0, 20);
}

function readEvals(raw, errors) {
  const out = [];
  for (const [index, row] of list(raw).entries()) {
    const prompt = text(row?.prompt, 1000);
    if (!isPlain(row) || !prompt || !isPlain(row.expect)) {
      errors.push(`example ${index + 1} needs a prompt and what is expected`);
      continue;
    }
    out.push({
      name: text(row.name, 120) || prompt.slice(0, 60),
      prompt,
      answers: isPlain(row.answers) ? row.answers : {},
      expect: {
        ...(text(row.expect.status, 20) ? { status: text(row.expect.status, 20) } : {}),
        uses: texts(row.expect.uses, 240, 24),
        never: texts(row.expect.never, 240, 24),
        says: texts(row.expect.says, 200, 24),
      },
    });
  }
  return out.slice(0, 40);
}

function readBudget(raw) {
  const budget = {};
  for (const [key, { value, max }] of Object.entries(LIMITS)) {
    const wanted = Number(raw?.[key]);
    const least = key === "modelCalls" ? 0 : 1;
    budget[key] =
      raw?.[key] !== undefined && Number.isFinite(wanted)
        ? Math.min(max, Math.max(least, Math.floor(wanted)))
        : value;
  }
  return budget;
}

/**
 * A manifest as the runtime reads it: `{ ok, spec, errors }`. `hasCode` says whether the pack holds something to run
 * (the manifest alone cannot tell). The spec is complete whatever is wrong, so a page can show it beside the errors.
 */
function readSpec(manifest, { hasCode = false } = {}) {
  const m = isPlain(manifest)
    ? { ...(isPlain(manifest.manifest) ? manifest.manifest : {}), ...manifest }
    : {};
  const errors = [];
  const uses = [];
  const add = (values, tree) => {
    for (const raw of list(values)) {
      const use = readUse(raw, tree);
      if (!use) errors.push(`"${String(raw).slice(0, 80)}" is not something an agent can use`);
      else if (!uses.some((row) => row.use === use.use)) uses.push(use);
    }
  };
  add(m.tools, "skills");
  add(m.skills, "skills");
  add(m.modules, "modules");
  add(m.workflows, "workflows");
  // Sub-agents are named by id; an older manifest may hold whole descriptions there, which nothing runs.
  add(
    list(m.agents).filter((item) => typeof item === "string"),
    "agents",
  );
  if (uses.length > MAX_USES) errors.push(`an agent may use at most ${MAX_USES} things`);
  const entry = entryProblem(m.entry);
  if (entry) errors.push(`the entry ${entry}`);
  const v2 = Number(m.schema) === 2;
  const plan = v2 ? readPlan(m.plan, errors) : [];
  for (const step of plan)
    if (!allows(uses, step.use))
      errors.push(`${step.id} uses ${step.use}, which is not in the agent's tools`);
  const goal = text(m.goal, 400);
  const instructions = text(m.instructions, 12_000) || text(m.persona, 12_000);
  const kind = v2 && !hasCode ? "goal" : hasCode ? "code" : "skills";
  if (kind === "goal") {
    if (!goal) errors.push("it does not say what its goal is");
    if (!uses.length) errors.push("it names no tool, skill, module or workflow to work with");
    if (!plan.length && !instructions) errors.push("it needs instructions or a fixed plan");
  }
  const folder = isPlain(m.folders) ? m.folders : {};
  const known = text(folder.default, 20);
  if (known && !FOLDERS.has(known)) errors.push(`"${known}" is none of the owner's known folders`);
  const memory = isPlain(m.memory) ? m.memory : null;
  const done = v2 ? readDone(m.done, errors, plan) : [];
  const evals = v2 ? readEvals(m.evals, errors) : [];
  return {
    ok: errors.length === 0,
    errors: errors.slice(0, 20),
    spec: {
      kind,
      goal,
      instructions,
      uses: uses.slice(0, MAX_USES),
      plan: plan.slice(0, LIMITS.steps.max),
      done,
      budget: readBudget(m.budget),
      memory: memory
        ? {
            namespace: PART.test(String(memory.namespace)) ? String(memory.namespace) : "",
            keep: Math.min(200, Math.max(1, Math.floor(Number(memory.keep)) || 20)),
          }
        : null,
      folder: { default: FOLDERS.has(known) ? known : "", ask: folder.ask === true },
      schedule: text(m.schedule, 120),
      check: m.check === "rules" ? "rules" : "model",
      phrases: texts(m.phrases, 160, 40),
      aliases: texts(m.aliases, 200, 200),
      evals,
    },
  };
}

/** Whether `use` is inside an allow-list: the very action, or its whole toolkit. Nothing else is. */
function allows(uses, use) {
  const wanted = readUse(use);
  if (!wanted) return false;
  return uses.some(
    (row) =>
      row.use === wanted.use ||
      (row.tree === wanted.tree && row.id === wanted.id && !row.action) ||
      // One skill named by its short id and by its full one.
      (row.tree === "skills" &&
        wanted.tree === "skills" &&
        row.id.split("/").pop() === wanted.id.split("/").pop()),
  );
}

/** The installed item a use means, and its action: `{ item, action, problem }`. `items` are capability index rows. */
function findUse(items, raw) {
  const use = typeof raw === "string" ? readUse(raw) : raw;
  if (!use) return { item: null, action: null, problem: "is not something an agent can use" };
  if (use.id === "*" || use.id.startsWith("category:")) {
    const some = items.some(
      (row) =>
        row.tree === "skills" &&
        (use.id === "*" || String(row.category) === use.id.slice("category:".length)),
    );
    return { item: null, action: null, shelf: true, problem: some ? "" : "holds no skill" };
  }
  const same = items.filter((row) => row.tree === use.tree);
  const alias = (row) =>
    Array.isArray(row.aliases)
      ? row.aliases.includes(use.id)
      : isPlain(row.aliases) && Object.hasOwn(row.aliases, use.id);
  const item =
    same.find((row) => row.id === use.id) ||
    same.find((row) => String(row.id).endsWith(`/${use.id}`)) ||
    same.find(alias) ||
    null;
  if (!item) return { item: null, action: null, problem: "is not installed" };
  const actions = list(item.actions);
  const action = use.action ? actions.find((row) => row.name === use.action) || null : null;
  if (use.action && !action)
    return { item, action: null, problem: `has no action "${use.action}"` };
  return { item, action, problem: "" };
}

const isTemplate = (value) =>
  typeof value === "string"
    ? /\{\{[^{}]+\}\}/.test(value)
    : value && typeof value === "object" && Object.values(value).some(isTemplate);

/** What is wrong with a spec on this PC: a part that is not installed, an argument a tool does not take. */
function checkSpec(spec, items) {
  const problems = [];
  for (const use of spec.uses) {
    const { problem } = findUse(items, use);
    if (problem) problems.push(`${use.use} ${problem}`);
  }
  for (const step of spec.plan) {
    const { action, item, problem } = findUse(items, step.use);
    if (problem || !item || item.tree !== "tools") continue;
    const target = action || (list(item.actions).length === 1 ? item.actions[0] : null);
    if (!target) {
      problems.push(`${step.id} must name one action of ${item.name}`);
      continue;
    }
    const params = isPlain(target.params) ? target.params : {};
    const properties = isPlain(params.properties) ? params.properties : {};
    for (const [key, value] of Object.entries(step.args)) {
      const schema = properties[key];
      if (!schema) problems.push(`${step.id}: ${item.name} ${target.name} takes no "${key}"`);
      else if (!isTemplate(value) && Array.isArray(schema.enum) && !schema.enum.includes(value))
        problems.push(`${step.id}: "${key}" must be one of ${schema.enum.join(", ")}`);
    }
    for (const key of list(params.required))
      if (!(key in step.args))
        problems.push(`${step.id}: ${item.name} ${target.name} needs "${key}"`);
  }
  return problems;
}

module.exports = { LIMITS, FOLDERS, entryProblem, readUse, readSpec, allows, findUse, checkSpec };
