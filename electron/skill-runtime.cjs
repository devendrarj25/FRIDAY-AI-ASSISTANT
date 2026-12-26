// FRIDAY · what a skill IS on disk and how one runs.
//
// Three forms, one manifest shape:
//   code          skill.json + skill.mjs: run(input) in the sandbox, never in the main process;
//   instructions  SKILL.md, the open standard: a method the model follows. The name and description choose it, the body is
//                 opened when it is used, a reference when it is asked for, and a script only through the sandbox and the
//                 owner's gate. What it lists under allowed-tools is a wish; no permission ever follows from it;
//   native        a listing of something FRIDAY does herself (electron/skills.cjs).
//
// Install, versions, trust and switches are capability-kinds.cjs, tool-lifecycle.cjs and capability-trust.cjs. This module
// answers what they ask about a skill: its manifest, its tier, and whether it works (checkPack).
const fs = require("node:fs");
const path = require("node:path");

const { lazyModule } = require("./lazy-module.cjs");
const standard = require("./skill-standard.cjs");
const toolPack = require("./tool-pack.cjs");

const lifecycle = lazyModule(() => require("./tool-lifecycle.cjs"));

const KINDS = new Set(["code", "instructions"]);
/** The skills FRIDAY does herself (electron/skills.cjs BUILTIN). Only these may call themselves native. */
const NATIVE_IDS = new Set([
  "web.search",
  "web.read",
  "web.download",
  "project.summarise",
  "file.organise",
  "system.report",
  "sandbox.run",
  "docs.extract",
  "tender.read",
]);
const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const messageOf = (error) => String(error?.message || error);
const texts = (value, max, size) =>
  (Array.isArray(value) ? value : [])
    .filter((item) => typeof item === "string" && item.trim())
    .map((item) => item.trim().slice(0, size))
    .slice(0, max);

/* -------------------------------------------------------------------- manifest */

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** "weekly-report" as a title: the standard has no display name. */
const titleOf = (name) =>
  String(name || "")
    .replace(/[-_]+/g, " ")
    .trim()
    .replace(/^\p{L}/u, (letter) => letter.toUpperCase());

/** The manifest FRIDAY keeps for a SKILL.md: what chooses it, never its body. */
function manifestOfSkillMd(parsed) {
  return {
    id: parsed.name,
    kind: "instructions",
    name: titleOf(parsed.metadata.title || parsed.name),
    summary: standard.clip(parsed.description, 60).replace(/\n…$/, "…"),
    description: parsed.description,
    category: String(parsed.metadata.category || "custom")
      .toLowerCase()
      .slice(0, 40),
    version: parsed.metadata.version || 1,
    author: parsed.metadata.author || "imported",
    capabilities: [],
    permissions: [],
    inputs: [],
    risk: "safe",
    ...(parsed.license ? { license: parsed.license } : {}),
    ...(parsed.compatibility ? { compatibility: parsed.compatibility } : {}),
    ...(parsed.allowedTools.length ? { allowedTools: parsed.allowedTools } : {}),
    ...(Object.keys(parsed.metadata).length ? { metadata: parsed.metadata } : {}),
  };
}

/** The form of a skill, from its manifest and the names of its files. */
function kindOf(manifest, names = []) {
  if (manifest?.native === true && NATIVE_IDS.has(manifest.id)) return "native";
  if (KINDS.has(manifest?.kind)) return manifest.kind;
  const has = (re) => names.some((name) => re.test(name));
  return !has(/^skill\.m?js$/i) && !manifest?.entry && has(/^SKILL\.md$/) ? "instructions" : "code";
}

/** The manifest of a skill folder: skill.json, or what its SKILL.md says when that is all there is; null when neither. */
function readSkillManifest(dir) {
  const raw = readText(path.join(dir, "skill.json"));
  let written = null;
  try {
    const value = raw === null ? null : JSON.parse(raw.replace(/^\uFEFF/, ""));
    written = isPlain(value) ? value : null;
  } catch {
    return null;
  }
  if (written) return written;
  const text = readText(path.join(dir, "SKILL.md"));
  if (text === null) return null;
  const parsed = standard.parseSkillMd(text, { fallbackName: path.basename(dir) });
  return parsed.name ? { ...manifestOfSkillMd(parsed), id: path.basename(dir) } : null;
}

/* ---------------------------------------------------------------------- inputs */

/**
 * The input form of a skill as one strict schema: its own `params`, or one made of the names under `inputs`, where only
 * the name is known and nothing is required.
 */
function paramsOf(manifest) {
  if (isPlain(manifest?.params) && isPlain(manifest.params.properties)) return manifest.params;
  const names = texts(manifest?.inputs, 40, 60).filter(
    (name) => /^[a-z]\w*$/i.test(name) && name !== "prompt",
  );
  return {
    type: "object",
    additionalProperties: true,
    required: [],
    properties: Object.fromEntries(names.map((name) => [name, {}])),
  };
}

/** The runs a skill is tested with: `examples` [{input, expect?}], `example`, or `selfTest.input`. */
function examplesOf(manifest) {
  const list = Array.isArray(manifest?.examples) ? manifest.examples : [];
  const rows = list
    .filter((item) => isPlain(item) || typeof item === "string")
    .map((item) =>
      typeof item === "string"
        ? { input: { prompt: item } }
        : isPlain(item.input)
          ? { input: item.input, ...(item.expect === undefined ? {} : { expect: item.expect }) }
          : typeof item.prompt === "string"
            ? {
                input: { prompt: item.prompt },
                ...(item.expect === undefined ? {} : { expect: item.expect }),
              }
            : { input: item },
    );
  if (isPlain(manifest?.example)) rows.push({ input: manifest.example });
  const test = manifest?.selfTest || manifest?.self_test;
  if (!rows.length && isPlain(test)) rows.push({ input: isPlain(test.input) ? test.input : {} });
  return rows.slice(0, 12);
}

/** Is everything `expect` names in the answer? Objects are matched key by key, numbers to a rounding error. */
function holds(expect, value) {
  if (isPlain(expect))
    return isPlain(value) && Object.entries(expect).every(([key, item]) => holds(item, value[key]));
  if (Array.isArray(expect))
    return (
      Array.isArray(value) &&
      value.length === expect.length &&
      expect.every((item, index) => holds(item, value[index]))
    );
  if (typeof expect === "number" && typeof value === "number")
    return Math.abs(expect - value) <= Math.max(1e-9, Math.abs(expect) * 1e-6);
  return expect === value;
}

/* ------------------------------------------------------------------------ risk */

const SCRIPT = /\.(?:[cm]?js|pyw?|ps1|sh|bash|bat|cmd|rb|pl|php)$/i;
const RUNNABLE = /\.(?:[cm]?js|pyw?)$/i;
const RANK = { safe: 0, write: 1, exec: 2 };

/** The tier the files of a skill call for. An instruction skill is text; its scripts are weighed when one is run. */
function derivedRisk(manifest, files) {
  const kind = kindOf(
    manifest,
    files.map((file) => file.path),
  );
  if (kind === "instructions") return "safe";
  return toolPack.derivePackRisk(files, [
    ...(Array.isArray(manifest?.permissions) ? manifest.permissions : []),
    ...(Array.isArray(manifest?.capabilities) ? manifest.capabilities : []),
  ]);
}

/** The scripts of an instruction skill with the tier each one calls for. */
function scriptsOf(files) {
  return files
    .filter((file) => SCRIPT.test(file.path))
    .map((file) => ({
      path: file.path,
      language: /\.pyw?$/i.test(file.path) ? "python" : /js$/i.test(file.path) ? "js" : "shell",
      runnable: RUNNABLE.test(file.path),
      risk: scriptRisk(files, file.path),
    }));
}

/** One script may load any other file of its skill, so its tier is the highest of the scripts of its language. */
function scriptRisk(files, name) {
  if (!/\.[cm]?js$/i.test(name)) return "exec";
  return toolPack.derivePackRisk(
    files.filter((file) => /\.(?:[cm]?js|json)$/i.test(file.path)),
    [],
  );
}

/* ------------------------------------------------------------------- pack forms */

const asBuffer = (file) =>
  Buffer.isBuffer(file.data)
    ? file.data
    : Buffer.from(
        String(file.content ?? file.data ?? ""),
        file.encoding === "base64" ? "base64" : "utf8",
      );

/**
 * A SKILL.md and the files beside it as an installable pack, or the reason it is none. The words of the file are kept as
 * they are, so an export gives the same folder back.
 */
function skillMdPack({ text, files = [], folderName = "" }) {
  const parsed = standard.parseSkillMd(text, { fallbackName: folderName });
  if (!parsed.ok) return fail(parsed.errors.join(" "), { warnings: parsed.warnings });
  return {
    ok: true,
    warnings: parsed.warnings,
    pack: {
      tree: "skills",
      manifestName: "skill",
      ...manifestOfSkillMd(parsed),
      enabled: false,
      files: [
        { path: "SKILL.md", content: String(text).replace(/^\uFEFF/, "") },
        ...files.filter((file) => !/^(?:SKILL\.md|skill\.json)$/i.test(String(file.path || ""))),
      ],
    },
  };
}

/* ----------------------------------------------------------------------- check */

/** Where a pack came from when the owner did not write it himself (capabilities.cjs provenance). */
const OUTSIDE = new Set(["import", "marketplace"]);
const EMPTY_ANSWER = "It answered nothing.";
const HEALED = /healed skill stub|Healed stub/;

/** The body of a loaded instruction skill, or the reason there is none. */
function bodyOf(pack) {
  const file = pack.files.find((entry) => entry.path === "SKILL.md");
  if (!file) return fail("Its SKILL.md is missing.");
  return standard.parseSkillMd(asBuffer(file).toString("utf8"), {
    fallbackName: String(pack.manifest?.id || ""),
  });
}

function checkInstructions(pack) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  const parsed = bodyOf(pack);
  const problems = parsed.errors || (parsed.ok ? [] : [parsed.error]);
  add(
    "SKILL.md",
    parsed.ok,
    parsed.ok ? `${parsed.name}: about ${parsed.tokens} tokens of method` : problems.join(" "),
  );
  if (parsed.ok) {
    const names = new Set(pack.files.map((file) => file.path.toLowerCase()));
    const gone = standard.linkedFiles(parsed.body).filter((name) => !names.has(name.toLowerCase()));
    // A method that names a file it does not bring still works; the owner should know which part it misses.
    add(
      "Files it points at",
      true,
      gone.length ? `Not in the skill: ${gone.slice(0, 5).join(", ")}` : "all there",
    );
    const scripts = scriptsOf(pack.files);
    if (scripts.length)
      add(
        "Scripts",
        true,
        `${scripts.length} listed; each one runs only when asked, in the sandbox${
          scripts.some((one) => one.risk !== "safe") ? ", after your yes" : ""
        }`,
      );
    if (parsed.allowedTools.length)
      add(
        "Asks for",
        true,
        `${parsed.allowedTools.slice(0, 8).join(", ")} (a wish: your own switches decide)`,
      );
  }
  const manifest = pack.manifest || {};
  const outside = OUTSIDE.has(manifest.provenance);
  if (parsed.ok && outside) add("Who wrote it", true, "not you: read it, then turn it on yourself");
  return {
    ok: parsed.ok === true,
    mode: "instructions",
    checks,
    warnings: parsed.warnings || [],
    // Somebody else's words for FRIDAY's model: they wait for the owner's own switch, like anything that changes something.
    ...(parsed.ok && outside ? { risk: "write" } : {}),
    ...(parsed.ok ? {} : { error: problems.join(" ") }),
  };
}

/** The arithmetic of a method answers each of its examples as they say it must. */
async function checkCompute(pack, read, deps) {
  const { manifest } = pack;
  const checks = [...read.checks];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  if (scriptRisk(pack.files, manifest.compute) !== "safe")
    add("Arithmetic", false, `${manifest.compute} does more than calculate`);
  else
    for (const [index, example] of examplesOf(manifest).entries()) {
      const done = await compute(pack, manifest.compute, example.input, deps);
      const fits = done.ok && (example.expect === undefined || holds(example.expect, done.result));
      add(
        `Example ${index + 1}`,
        fits,
        fits
          ? "answered"
          : done.ok
            ? `expected ${JSON.stringify(example.expect).slice(0, 160)}, got ${JSON.stringify(done.result).slice(0, 160)}`
            : done.needs,
      );
    }
  const bad = checks.find((check) => !check.ok);
  return { ...read, ok: !bad, checks, ...(bad ? { error: `${bad.name}: ${bad.detail}` } : {}) };
}

/**
 * Does this skill work? A code skill answers every example it carries, in the same sandbox as a real run: an answer of
 * `{ok:false}` or one that misses what the example expects fails. Without an example its code must load, define run() and
 * answer an empty request without breaking. An instruction skill must read as one. Nothing is written or switched here.
 */
async function checkPack(pack, deps = {}) {
  const manifest = pack?.manifest || {};
  const kind = kindOf(
    manifest,
    (pack?.files || []).map((file) => file.path),
  );
  if (kind === "native")
    return {
      ok: true,
      mode: "native",
      checks: [{ name: "Built in", ok: true, detail: "part of FRIDAY" }],
    };
  if (kind === "instructions") {
    const read = checkInstructions(pack);
    return read.ok && manifest.compute ? checkCompute(pack, read, deps) : read;
  }
  const entry = (pack.files || []).find((file) => file.path === pack.entry);
  if (pack.draft || !entry || HEALED.test(asBuffer(entry).toString("utf8")))
    return {
      ok: false,
      status: "draft",
      mode: "draft",
      checks: [{ name: "Code", ok: false, detail: "no code yet" }],
      error: "This skill has no code yet. Open Edit and add its run(), or let FRIDAY write it.",
    };
  const examples = examplesOf(manifest);
  const calls = examples.length ? examples : [{ input: { prompt: "" }, probe: true }];
  const runPack = deps.runPack || lifecycle.runPack;
  const result = await runPack({
    root: deps.root,
    pack: withStarter(pack, "js", EACH_STARTER(pack.entry)),
    mode: "run",
    calls: [
      { name: "run", input: { calls: calls.map((call) => call.input) }, ctx: { action: "run" } },
    ],
    timeoutMs: deps.timeoutMs || 45_000,
  });
  const ran = Boolean(result.ok && result.result?.ok);
  const answers = ran && Array.isArray(result.result.value) ? result.result.value : [];
  if (!ran)
    return {
      ok: false,
      mode: "load",
      checks: [{ name: "Code", ok: false, detail: lastLines(result.output) }],
      output: result.output || "",
      error: lastLines(result.output) || "The skill did not answer in the sandbox.",
    };
  const checks = [{ name: "Code", ok: true, detail: "it loads and defines run()" }];
  calls.forEach((call, index) => {
    const answer = answers[index] || { threw: EMPTY_ANSWER };
    const value = answer.value;
    const name = call.probe ? "An empty request" : `Example ${index + 1}`;
    if (answer.threw) checks.push({ name, ok: false, detail: answer.threw.slice(0, 300) });
    else if (call.probe) checks.push({ name, ok: true, detail: "answered without breaking" });
    else if (value === null || value === undefined)
      checks.push({ name, ok: false, detail: EMPTY_ANSWER });
    else if (isPlain(value) && value.ok === false)
      checks.push({ name, ok: false, detail: String(value.error || "it refused its own example") });
    else if (call.expect !== undefined && !holds(call.expect, value))
      checks.push({
        name,
        ok: false,
        detail: `expected ${JSON.stringify(call.expect).slice(0, 160)}, got ${JSON.stringify(value).slice(0, 160)}`,
      });
    else checks.push({ name, ok: true, detail: "answered" });
  });
  const bad = checks.find((check) => !check.ok);
  return {
    ok: !bad,
    mode: examples.length ? "examples" : "load",
    checks,
    output: result.output || "",
    value: answers[0]?.value ?? null,
    ...(bad ? { error: `${bad.name}: ${bad.detail}` } : {}),
  };
}

const lastLines = (output) =>
  String(output || "")
    .trim()
    .split(/\r?\n/)
    .filter((line) => !/^\s+at |^Node\.js v/.test(line))
    .slice(-6)
    .join("\n")
    .slice(-600);

/**
 * The same pack with one more file as its entry: a starter FRIDAY wrote, which loads the skill's own file. The tier stays
 * the one the skill's files were read as, so the run is held to that and not to what the starter may do.
 */
function withStarter(pack, language, source) {
  const entry = language === "python" ? "friday_start.py" : "friday-start.mjs";
  return {
    ...pack,
    language,
    entry,
    files: [
      ...pack.files.filter((file) => file.path !== entry),
      { path: entry, data: Buffer.from(source, "utf8") },
    ],
  };
}

/** Calls run() once per example and keeps each answer or fault apart, in one sandbox process. */
const EACH_STARTER = (entry) => `import * as mod from ${JSON.stringify(`./${entry}`)};
export async function run(input) {
  const own = [mod.run, mod.default?.run, mod.default].find((one) => typeof one === "function");
  if (!own) throw new Error("the skill does not define run(input)");
  const answers = [];
  for (const one of input.calls) {
    try {
      answers.push({ value: (await own(one)) ?? null });
    } catch (error) {
      answers.push({ threw: String(error?.message || error) });
    }
  }
  return answers;
}
`;

/* ------------------------------------------------------------------------- run */

/** Files a method may open for reading, with their size; never its scripts or its bookkeeping. */
function referencesOf(files) {
  return files
    .filter(
      (file) =>
        !SCRIPT.test(file.path) &&
        !/^(?:SKILL\.md|skill\.json)$/i.test(file.path) &&
        !/^(?:licen[cs]e|readme)(?:\.\w+)?$/i.test(file.path) &&
        !toolPack.isBinary(asBuffer(file)),
    )
    .slice(0, 60)
    .map((file) => {
      const text = asBuffer(file).toString("utf8");
      const title = /^#\s+(.+)$/m.exec(text.slice(0, 2000))?.[1]?.trim();
      return {
        path: file.path,
        ...(title ? { title: title.slice(0, 120) } : {}),
        tokens: standard.tokensOf(text),
      };
    });
}

const plainName = (value) =>
  String(value || "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");

/**
 * One step into an instruction skill, a part at a time: `{prompt}` opens the method, `{section}` one part that was left
 * out, `{reference}` one of its files. `budget` is the most tokens the answer may cost.
 */
function openInstructions(pack, input = {}) {
  const parsed = bodyOf(pack);
  if (!parsed.ok) return fail(parsed.error || parsed.errors.join(" "));
  const budget = Math.max(200, Math.min(12_000, Number(input.budget) || standard.TURN_TOKENS));
  const name = String(pack.manifest?.name || titleOf(parsed.name));
  if (input.reference) {
    const wanted = plainName(input.reference).toLowerCase();
    const row = referencesOf(pack.files).find((one) => one.path.toLowerCase() === wanted);
    if (!row)
      return fail(`${name} has no file "${plainName(input.reference).slice(0, 120)}" to read.`);
    const text = asBuffer(pack.files.find((file) => file.path === row.path)).toString("utf8");
    if (input.section) {
      const part = standard.sectionNamed(text, input.section);
      if (!part) return fail(`${row.path} has no part "${String(input.section).slice(0, 120)}".`);
      return {
        ok: true,
        value: { kind: "reference", name, path: row.path, text: standard.clip(part, budget) },
      };
    }
    const opened = standard.openBody(text, { prompt: input.prompt, budget });
    return {
      ok: true,
      value: { kind: "reference", name, path: row.path, text: opened.text, left: opened.left },
    };
  }
  if (input.section) {
    const part = standard.sectionNamed(parsed.body, input.section);
    if (!part) return fail(`${name} has no part "${String(input.section).slice(0, 120)}".`);
    return {
      ok: true,
      value: {
        kind: "section",
        name,
        section: String(input.section),
        text: standard.clip(part, budget),
      },
    };
  }
  const opened = standard.openBody(parsed.body, { prompt: input.prompt, budget });
  return {
    ok: true,
    value: {
      kind: "instructions",
      name,
      instructions: opened.text,
      left: opened.left,
      references: referencesOf(pack.files),
      scripts: scriptsOf(pack.files),
      ...(parsed.allowedTools.length ? { asksFor: parsed.allowedTools } : {}),
    },
  };
}

// A script of the open standard is a small program: it reads its arguments and prints. The starters give it both, catch
// what it prints, and take its exit code for the answer instead of letting it end the run.
const NODE_SCRIPT = `import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const home = dirname(fileURLToPath(import.meta.url));
export async function run(input) {
  const file = join(home, ...input.script.split("/"));
  let printed = "";
  let code = 0;
  const keep = (chunk) => { if (printed.length < 200000) printed += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"); return true; };
  const out = process.stdout.write;
  const err = process.stderr.write;
  const exit = process.exit;
  const left = Symbol("exit");
  process.stdout.write = keep;
  process.stderr.write = keep;
  process.argv = [process.argv[0], file, ...input.args];
  process.chdir(home);
  let ended;
  const end = new Promise((resolve) => { ended = resolve; });
  process.exit = (value) => { code = Number(value ?? process.exitCode ?? 0); ended(); throw left; };
  const late = (error) => { if (error !== left) { code ||= 1; keep(String(error?.stack || error)); } ended(); };
  process.on("uncaughtException", late);
  process.on("unhandledRejection", late);
  process.once("beforeExit", ended);
  try {
    if (file.endsWith(".cjs")) createRequire(file)(file); else await import(pathToFileURL(file).href);
    await end;
  } catch (error) { late(error); }
  process.off("uncaughtException", late);
  process.off("unhandledRejection", late);
  process.stdout.write = out;
  process.stderr.write = err;
  process.exit = exit;
  code ||= Number(process.exitCode || 0);
  process.exitCode = 0;
  return { code, printed };
}
`;
const PYTHON_SCRIPT = `import contextlib, io, os, runpy, sys, traceback
HOME = os.path.dirname(os.path.abspath(__file__))

def run(input):
    file = os.path.join(HOME, *input["script"].split("/"))
    out = io.StringIO()
    code = 0
    sys.argv = [file] + [str(a) for a in input["args"]]
    os.chdir(HOME)
    sys.path.insert(0, os.path.dirname(file))
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
        try:
            runpy.run_path(file, run_name="__main__")
        except SystemExit as stop:
            if isinstance(stop.code, str):
                out.write(stop.code)
            code = stop.code if isinstance(stop.code, int) else (0 if stop.code is None else 1)
        except BaseException:
            out.write(traceback.format_exc())
            code = 1
    return {"code": code, "printed": out.getvalue()[:200000]}
`;

/**
 * The arithmetic of a method: its script gets the inputs as one JSON argument and prints one JSON object, or ends with a
 * sentence saying what it lacks. `{ok, result}` or `{ok:false, needs}`; a slip here never hides the method itself.
 */
async function compute(pack, script, input, deps) {
  const done = await runScript(pack, { script, args: [JSON.stringify(input)] }, deps);
  if (!done.ok) return { ok: false, needs: String(done.error || "").slice(0, 600) };
  try {
    return { ok: true, result: JSON.parse(done.value.output) };
  } catch {
    return { ok: false, needs: "Its script did not answer in a form FRIDAY can read." };
  }
}

/** Runs one script of an instruction skill in the sandbox. The caller has asked the gate with this script's own tier. */
async function runScript(pack, input, { root, runPack = lifecycle.runPack, timeoutMs = 60_000 }) {
  const name = plainName(input.script);
  const script = scriptsOf(pack.files).find((one) => one.path === name);
  if (!script) return fail(`This skill has no script "${name.slice(0, 120)}".`);
  if (!script.runnable)
    return fail(
      `${name} is a shell script. FRIDAY runs only the JavaScript and Python scripts of a skill.`,
      { unsupported: true },
    );
  const args = (Array.isArray(input.args) ? input.args : [])
    // A pasted table or transcript is one argument.
    .map((value) => String(value).slice(0, 200_000))
    .slice(0, 40);
  const result = await runPack({
    root,
    pack: {
      ...withStarter(
        pack,
        script.language,
        script.language === "python" ? PYTHON_SCRIPT : NODE_SCRIPT,
      ),
      derived: script.risk,
    },
    mode: "run",
    calls: [{ name: "run", input: { script: name, args }, ctx: { action: "run" } }],
    timeoutMs,
  });
  if (!result.ok || !result.result?.ok)
    return fail(lastLines(result.output) || "The script did not answer.", {
      ...(result.timedOut ? { timedOut: true } : {}),
      ...(result.halted ? { halted: true } : {}),
      ms: result.ms,
    });
  const { code, printed } = result.result.value;
  const value = {
    kind: "script",
    script: name,
    exitCode: code,
    output: String(printed || "").trim(),
  };
  return code === 0
    ? { ok: true, value, ms: result.ms }
    : fail(lastLines(printed) || `${name} ended with code ${code}.`, { value, ms: result.ms });
}

module.exports = {
  NATIVE_IDS,
  readSkillManifest,
  kindOf,
  paramsOf,
  examplesOf,
  derivedRisk,
  scriptsOf,
  scriptRisk,
  skillMdPack,
  checkPack,
  openInstructions,
  runScript,
  compute,
};
