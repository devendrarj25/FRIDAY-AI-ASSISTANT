// FRIDAY · tools/data/regex-lab · Regex Lab
//
// Test, match, replace and split with a regular expression; explain a pattern step by step; escape text; and a
// vetted pattern library. Every evaluation runs in a worker thread with a hard 1.5 s limit, so a pattern that
// backtracks for ever (for example (a+)+$ on a long input) is stopped and never blocks FRIDAY.

const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { explain } = require("./lib/explain.cjs");
const { LIBRARY } = require("./lib/pattern-library.cjs");

const TITLE = "Regex Lab";
const LIMIT_MS = 1500;
const MAX_TEXT = 200000;
const WORKER = path.join(__dirname, "lib", "regex-worker.cjs");

function checkFlags(flags) {
  const text = String(flags ?? "");
  if (!/^[dgimsuyv]*$/.test(text) || new Set(text).size !== text.length)
    return "flags may hold each of d, g, i, m, s, u, v and y once.";
  if (text.includes("u") && text.includes("v")) return "flags u and v cannot be used together.";
  return null;
}

function compileError(pattern, flags) {
  try {
    new RegExp(String(pattern ?? ""), String(flags ?? "").replace(/[gy]/g, ""));
    return null;
  } catch (error) {
    return `The pattern does not compile: ${String(error.message || error)}`;
  }
}

/** One evaluation in a worker that is terminated after `limitMs`. */
function evaluate(job, limitMs = LIMIT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    const worker = new Worker(WORKER, {
      workerData: job,
      resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 },
    });
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate().catch(() => {});
      resolve(value);
    };
    const timer = setTimeout(
      () =>
        done({
          ok: false,
          timedOut: true,
          error: `The pattern took longer than ${limitMs / 1000} s and was stopped (catastrophic backtracking is likely). Avoid nested quantifiers such as (a+)+; a+ matches the same text.`,
        }),
      limitMs,
    );
    worker.once("message", done);
    worker.once("error", (error) => done({ ok: false, error: String(error.message || error) }));
    worker.once("exit", (code) => {
      if (!settled) done({ ok: false, error: `The regex worker stopped (${code}).` });
    });
  });
}

function guard({ pattern, flags, text }) {
  const flagProblem = checkFlags(flags);
  if (flagProblem) return { ok: false, error: flagProblem };
  if (String(pattern ?? "") === "") return { ok: false, error: "A pattern is required." };
  const bad = compileError(pattern, flags);
  if (bad) return { ok: false, error: bad };
  if (String(text ?? "").length > MAX_TEXT)
    return { ok: false, error: `The text is capped at ${MAX_TEXT} characters.` };
  return null;
}

const viaWorker = (op) => async (input) =>
  guard(input) ||
  evaluate({
    op,
    pattern: String(input.pattern),
    flags: String(input.flags ?? ""),
    text: String(input.text ?? ""),
    replacement: input.replacement,
    limit: input.limit,
  });

const ACTIONS = {
  test: viaWorker("test"),
  match_all: viaWorker("match_all"),
  replace: viaWorker("replace"),
  split: viaWorker("split"),
  explain: async ({ pattern }) => {
    if (String(pattern ?? "") === "") return { ok: false, error: "A pattern is required." };
    const result = explain(String(pattern));
    return {
      ok: true,
      ...result,
      answer: result.steps
        .map((step) => `${"  ".repeat(step.depth)}${step.token} - ${step.text}`)
        .join("\n"),
    };
  },
  escape: async ({ text }) => {
    const escaped = String(text ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return { ok: true, escaped, answer: escaped };
  },
  build: async ({ kind }) => {
    const entry = Object.prototype.hasOwnProperty.call(LIBRARY, String(kind))
      ? LIBRARY[kind]
      : null;
    if (!entry)
      return { ok: false, error: `kind must be one of: ${Object.keys(LIBRARY).join(", ")}.` };
    return {
      ok: true,
      kind,
      pattern: entry.pattern,
      flags: entry.flags,
      description: entry.description,
      examples: { match: entry.match, noMatch: entry.noMatch },
      answer: `/${entry.pattern}/${entry.flags} - ${entry.description}`,
    };
  },
};

/** run({ action, ...params }) — one toolkit, many actions. */
async function run(input = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  try {
    return await ACTIONS[name](params);
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS), evaluate, LIMIT_MS };
