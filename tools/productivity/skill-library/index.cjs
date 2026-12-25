// FRIDAY · tools/productivity/skill-library · Skill library
//
// The shelf of skills as three small steps, so a skill can be chosen when no word of the request names it: find (a few ids
// with one line each), open (what one skill is, a part at a time), use (one skill that only reads or calculates).
// electron/skills.cjs lists, opens and runs them: the switches, the checks and the sandbox are the ones every skill has.
const path = require("node:path");

const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
/** The folder the shipped skills stand in, beside this toolkit's own. */
const APP_ROOT = path.resolve(__dirname, "..", "..", "..");
const TITLE = "Skill library";

const runtime = () => require(path.join(ELECTRON, "skills.cjs"));
const roots = (ctx) => ({ appRoot: APP_ROOT, workspaceRoot: ctx?.root || null });

const SMALL = new Set(
  "a an the of to in on for at by is are and or with from my me i you it this that can could how what which make do please ka ki ke ko se me mein aur ek hai kya karo kar do का की के को से में और एक है क्या करो".split(
    " ",
  ),
);
/** The words of a text, one and many alike ("steps" is "step"). */
const wordsOf = (text) =>
  (
    String(text || "")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) || []
  )
    .filter((word) => word.length > 2 && !SMALL.has(word))
    .map((word) => (word.length > 4 ? word.replace(/(?:ies|es|s)$/, "") : word));

/** Where a word of the request may stand, and how much it says there. */
const FIELDS = [
  [3, (skill) => `${skill.name} ${skill.parts?.map((part) => part.name).join(" ") || ""}`],
  [3, (skill) => [...(skill.triggers || []), ...(skill.phrases || [])].join(" ")],
  [2, (skill) => skill.summary],
  [1, (skill) => skill.description],
];

const onNow = (ctx) =>
  runtime()
    .list(roots(ctx))
    .skills.filter((skill) => skill.enabled);

function find({ request, limit = 5 }, ctx) {
  const asked = [...new Set(wordsOf(request))];
  if (!asked.length) return { ok: false, error: "Say what the skill should help with." };
  const shelf = onNow(ctx).map((skill) => ({
    skill,
    fields: FIELDS.map(([value, read]) => [value, new Set(wordsOf(read(skill)))]),
  }));
  // A word that many skills use says little about which one is meant.
  const rare = new Map(
    asked.map((word) => {
      const holding = shelf.filter(({ fields }) => fields.some(([, words]) => words.has(word)));
      return [word, holding.length ? Math.log(1 + shelf.length / holding.length) : 0];
    }),
  );
  const found = shelf
    .map(({ skill, fields }) => ({
      skill,
      score: asked.reduce(
        (sum, word) =>
          sum +
          rare.get(word) *
            Math.max(0, ...fields.map(([value, words]) => (words.has(word) ? value : 0))),
        0,
      ),
    }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || (a.skill.id < b.skill.id ? -1 : 1))
    .slice(0, limit)
    .map(({ skill }) => ({
      id: skill.id,
      name: skill.name,
      what: skill.summary,
      kind: skill.kind === "instructions" ? "method" : "answer",
    }));
  return {
    ok: true,
    text: found.length
      ? `${found.length} skill${found.length === 1 ? "" : "s"} may fit: ${found.map((row) => row.name).join(", ")}.`
      : "No skill that is on fits this.",
    skills: found,
  };
}

/** The skill an id or a name means, or the reason there is none to use. */
function pick(wanted, ctx) {
  const said = String(wanted || "").trim();
  const all = runtime().list(roots(ctx)).skills;
  const same = said.toLowerCase();
  const skill =
    runtime().find(roots(ctx), said) ||
    all.find((row) => row.name.toLowerCase() === same) ||
    all.find((row) => row.id === same.replace(/\s+/g, "-"));
  if (!skill) return { error: `There is no skill called “${said.slice(0, 80)}”.` };
  if (!skill.enabled) return { error: `${skill.name} is switched off in Skills.` };
  return { skill };
}

const { recordRun } = require(path.join(ELECTRON, "capability-runs.cjs"));
const call = (skill, input, ctx) =>
  runtime().invoke(roots(ctx), skill.capabilityId, input, {
    trigger: "model",
    onRun: (entry) => recordRun(ctx?.root, entry),
  });

async function open({ skill: wanted, section, file }, ctx) {
  const { skill, error } = pick(wanted, ctx);
  if (error) return { ok: false, error };
  if (skill.kind === "instructions") {
    const result = await call(skill, { section, reference: file }, ctx);
    return result.ok ? { ok: true, ...result.value } : { ok: false, error: result.error };
  }
  if (section || file) return { ok: false, error: `${skill.name} has no parts to open: use it.` };
  return {
    ok: true,
    id: skill.id,
    name: skill.name,
    text: skill.description,
    inputs: Object.entries(skill.params?.properties || {}).map(([name, schema]) => ({
      name,
      ...(schema.type ? { type: schema.type } : {}),
      ...(schema.description ? { about: schema.description } : {}),
      ...(skill.params.required?.includes(name) ? { required: true } : {}),
    })),
    ...(skill.parts?.length ? { parts: skill.parts.map((part) => part.name) } : {}),
    ...(skill.examples?.length ? { example: skill.examples[0].input } : {}),
  };
}

async function use({ skill: wanted, request, inputs = {} }, ctx) {
  const { skill, error } = pick(wanted, ctx);
  if (error) return { ok: false, error };
  if (runtime().riskOf(roots(ctx), skill.capabilityId) !== "safe")
    return {
      ok: false,
      denied: true,
      error: `${skill.name} changes something or runs a program, so only the owner starts it.`,
    };
  // A script of an instruction skill is the owner's to start too: only its method is opened here.
  const { script: _script, args: _args, ...given } = inputs;
  const result = await call(skill, { ...given, prompt: request }, ctx);
  if (!result.ok)
    return {
      ok: false,
      error: result.error,
      ...(result.needsInput ? { needsInput: result.needsInput, invalid: true } : {}),
      ...(result.refused ? { invalid: true } : {}),
      ...(result.offline ? { offline: true } : {}),
    };
  return { ok: true, skill: skill.name, answer: result.value };
}

const ACTIONS = { find, open, use };

/** run({ action, ...params }, ctx): one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.hasOwn(ACTIONS, name))
    return {
      ok: false,
      error: `Unknown action "${name}" for ${TITLE}. Use one of: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  return ACTIONS[name](params, { ...ctx, root: ctx.root || params.root });
}

module.exports = { run, actions: Object.keys(ACTIONS) };
