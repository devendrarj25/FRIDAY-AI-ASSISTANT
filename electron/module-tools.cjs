// FRIDAY · what a module may ask of her other parts.
//
// A module works on what FRIDAY already keeps (the books, the backups, the bills) instead of keeping a second copy. Its
// code runs in a closed process and has no hands of its own, so it asks: an action answers
//
//   { ok: true, calls: [{ as: "month", tool: "tools/productivity/money-desk#summary", args: {…}, optional: true }] }
//
// and is started again with what came back in `given` ({ month: <the answer> }), until it answers without `calls`. The
// tools it may name stand in its manifest (`uses` of the action), each call goes through FRIDAY's one gate with the exact
// arguments, and an action can never reach a tool of a higher tier than its own. When a call that is not optional fails,
// the action ends with that call's own words and none of its records are saved.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isPlain, maxRisk } = require("./module-manifest.cjs");

const TOOL = /^(?:tools|plugins)\/[a-z0-9-]+\/[a-z0-9._-]+#[a-z][a-z0-9_]*$/;
const NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,40}$/;
const MAX_ROUNDS = 4;
const MAX_CALLS = 40;
const FACTS = ["needsInstall", "unsupported", "offline", "denied", "halted", "timedOut"];

const usesOf = (manifest, action) => {
  const list = isPlain(manifest?.actions) ? manifest.actions[action]?.uses : null;
  return Array.isArray(list) ? list.map(String).filter((id) => TOOL.test(id)) : [];
};

/**
 * Does this action of a shipped module leave every change to the tools it names? One that names tools does: its own code
 * is held to looking (withTools), so the question is the tool's to ask, with exactly what the tool will do.
 */
function onlyAsksTools(item, action) {
  if (item?.origin !== "app" || action.risk === "safe") return false;
  try {
    return usesOf(JSON.parse(fs.readFileSync(item.manifestFile, "utf8")), action.name).length > 0;
  } catch {
    return false;
  }
}

const RUNTIME = ["prompt", "previous", "root"];
/**
 * A call of a merged module by an id it had before, in the words of the action that does its work now. The manifest says
 * for each old id `{ action, args?, names?, apply? }`: what it always did, its parameters that have another name now, and
 * the action of its write half. Anything else comes back as it was.
 */
function oldInput(item, id, input) {
  const old = String(id || "").split("#")[0];
  if (!item || old === item.id || !isPlain(input) || input.action || isPlain(input.args))
    return input;
  let said = null;
  try {
    said = JSON.parse(fs.readFileSync(item.manifestFile, "utf8")).aliases?.[old];
  } catch {
    return input;
  }
  if (!isPlain(said)) return input;
  const wanted = input.apply === true && said.apply ? said.apply : said.action;
  const action = (item.actions || []).find((one) => one.name === wanted);
  if (!action) return input;
  const out = { action: wanted };
  for (const [name, value] of Object.entries(input)) {
    const now = said.names?.[name] || name;
    if (RUNTIME.includes(name) || Object.hasOwn(action.params.properties, now)) out[now] = value;
  }
  Object.assign(out, isPlain(said.args) ? said.args : {});
  // Every old module took its one place as `path`, or as the whole prompt when that was a path.
  const places = (action.params.required || []).filter((name) =>
    ["folder", "file"].includes(action.params.properties[name]?.format),
  );
  const place = [input.path, input.folder, input.prompt].find(
    (value) => typeof value === "string" && (value.trim() === "." || path.isAbsolute(value.trim())),
  );
  if (places.length === 1 && out[places[0]] === undefined && place) out[places[0]] = place.trim();
  return out;
}

/** One call checked against the manifest and the tier of the action: `null` when it may go on, else the reason. */
function refusal(call, { uses, tier, added, network, describe }) {
  if (!isPlain(call) || !TOOL.test(String(call.tool || "")) || !NAME.test(String(call.as || "")))
    return "The module asked for something that is no tool of FRIDAY.";
  if (!uses.includes(call.tool))
    return `“${call.tool}” is not in what this module says it uses, so it was not run.`;
  const facts = describe(call.tool, isPlain(call.args) ? call.args : {});
  if (!facts) return null;
  // The manifest's own tier. A tool behind the kernel may weigh more there; then the gate asks for that.
  if (maxRisk(tier, facts.declaredRisk || facts.risk) !== tier)
    return `“${call.tool}” does more than this action says it does, so it was not run.`;
  // What only the owner may see never goes to added code that can reach the internet.
  if (added && network && (facts.private || facts.sensitive))
    return `“${call.tool}” reads private things, and this module may go online, so it was not run.`;
  return null;
}

const failed = (answer, error) => ({
  ok: false,
  error,
  ...Object.fromEntries(FACTS.filter((fact) => answer?.[fact]).map((fact) => [fact, answer[fact]])),
});

/** What a call gave, as the module reads it: the plain value, or `{ ok: false, error }`. */
function valueOf(answer) {
  if (!answer || answer.ok === false)
    return failed(answer, String(answer?.error || "It gave no answer."));
  const value = answer.value === undefined || answer.value === null ? {} : answer.value;
  return isPlain(value) ? { ok: true, ...value } : { ok: true, value };
}

/**
 * `runPack` of the module runner with the asking put in: it runs the pack, makes the calls it asks for and runs it again.
 * @param {object} deps
 * @param {(request) => Promise<object>} deps.runPack        tool-lifecycle.cjs runPack
 * @param {(tool, args) => Promise<object>} deps.call        one tool call through the one gate
 * @param {(tool, args) => object|null} [deps.describe]      `{ risk, declaredRisk, private, sensitive }` of a tool action
 * @param {boolean} [deps.added]                             the module did not ship with FRIDAY
 */
function withTools({ runPack, call, describe = () => null, added = false }) {
  async function ask(calls, limits) {
    const given = {};
    const once = async (one) => {
      const why = refusal(one, limits);
      const answer = why
        ? { ok: false, error: why }
        : valueOf(await call(one.tool, isPlain(one.args) ? one.args : {}));
      if (!why || NAME.test(String(one?.as || ""))) given[one.as] = answer;
      return answer.ok || (one.optional === true && !why) ? null : answer;
    };
    const looks = calls.every((one) => describe(one?.tool, one?.args)?.risk === "safe");
    if (looks) {
      const bad = (await Promise.all(calls.map(once))).find(Boolean);
      return { given, bad };
    }
    // What changes something goes one after the other, and stops at the first that did not work.
    for (const one of calls) {
      const bad = await once(one);
      if (bad) return { given, bad };
    }
    return { given, bad: null };
  }

  return async function run(request) {
    const input = request.calls?.[0]?.input;
    const [first, more] = Array.isArray(input?.jobs) ? input.jobs : [];
    if (!first || more || first.op !== "action") return runPack(request);
    const uses = usesOf(first.manifest, first.action);
    if (!uses.length) return runPack(request);
    const tier = request.pack?.derived || "safe";
    // Code that asks tools to change things changes nothing itself: it is held to looking.
    const pack = { ...request.pack, derived: "safe" };
    const job = { ...first, policy: { ...first.policy, write: [], exec: false } };
    const start = (args) =>
      runPack({
        ...request,
        pack,
        calls: [{ ...request.calls[0], input: { ...input, jobs: [{ ...job, args }] } }],
      });
    let done = await start(job.args);
    const answers = () => done.result?.value?.value;
    const limits = {
      uses,
      tier,
      added,
      network: job.policy?.network === true,
      describe,
    };
    let given = {};
    // What it was given of the owner's own things stays his alone, whatever the module says of its answer.
    let hidden = false;
    for (let round = 0; ; round += 1) {
      if (hidden) done.private = true;
      const list = answers();
      const value = Array.isArray(list) && list[0]?.ok ? list[0].value : null;
      const calls = Array.isArray(value?.calls) ? value.calls : null;
      if (!calls?.length) return done;
      const end = (answer) => {
        list[0] = answer;
        return done;
      };
      if (round >= MAX_ROUNDS || calls.length > MAX_CALLS)
        return end({
          ok: false,
          error: "The module asked for too much at once, so it was stopped.",
        });
      const asked = await ask(calls, limits);
      hidden ||= calls.some((one) => {
        const facts = describe(one?.tool, isPlain(one?.args) ? one.args : {});
        return facts?.private === true || facts?.sensitive === true;
      });
      if (hidden) done.private = true;
      if (asked.bad) return end({ ...asked.bad, value: null });
      given = { ...given, ...asked.given };
      done = await start({ ...job.args, given });
      if (!done.ok) return hidden ? { ...done, private: true } : done;
    }
  };
}

module.exports = { oldInput, onlyAsksTools, withTools };
