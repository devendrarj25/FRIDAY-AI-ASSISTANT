#!/usr/bin/env node
/**
 * Doctor probes: the small, injectable checks that `check-environment.cjs` and `voice-stack.cjs` share.
 *
 *   - sources     every download source of an item (a model, runtime, package or tool) as an ordered list of host names
 *   - reachability one cheap HEAD request per distinct host, in parallel, short timeout, cached for the run; "not checked"
 *                 when the PC is offline (never a failure: a missing item is already its own row)
 *   - tesseract   the languages `tesseract --list-langs` reports (English is required, Hindi is a language pack)
 *   - onnxruntime the installed flavour (cpu, gpu, directml) against what this PC's plan recommends
 *   - python      which importable modules exist in the FRIDAY venv (importlib.util.find_spec, nothing is imported)
 *   - this PC     the VC++ runtime against its floor, the llama.cpp build against the plan, and whether the PC changed since
 *                 setup (all three are warnings, never a failure)
 *   - order       `orderSources` moves a source whose host is down behind the others (it never drops one)
 *   - labels      MODEL_LABELS: one Doctor row name for every installable model id (a parity test keeps it complete)
 *   - weights     size against the pin (read-only), the llama-server `--version` health
 *   - lists       the exact `ollama list` match and the staged wheelhouse against its lock
 *
 *   node scripts/doctor-probes.cjs --probe host [host ...]   prints one JSON line (used by reachSync)
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { PREFIX } = require("./console-table.cjs");

const HUGGING_FACE = "huggingface.co";
const PYPI_HOSTS = Object.freeze(["pypi.org", "files.pythonhosted.org"]);
/** winget's package index; the installer itself comes from the vendor (the tool's own host follows it). */
const WINGET_HOST = "cdn.winget.microsoft.com";
// DNS, the TLS handshake and a cold first byte are slow on some lines: the first try gets 5 s, the second (made only when the
// first failed) 12 s. A host is "down" only after both failed, and a lone timeout is never remembered as down.
const PROBE_TIMEOUT_MS = 5000;
const PROBE_RETRY_MS = 12000;
const CACHE_TTL_MS = 5 * 60 * 1000;

/* ------------------------------------------------------------------------------------------------ sources */

function hostOfUrl(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  try {
    return new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`,
    ).host.toLowerCase();
  } catch {
    return "";
  }
}

/** The host a download source is fetched from: its url, a mirror endpoint or host, or Hugging Face for a repo. */
function sourceHost(source) {
  if (!source || typeof source !== "object") return "";
  for (const key of ["url", "endpoint", "mirror", "host"]) {
    const host = hostOfUrl(source[key]);
    if (host) return host;
  }
  if (source.kind === "hf-repo" || source.kind === "hf-gguf" || source.repo) return HUGGING_FACE;
  return "";
}

/** Distinct hosts of a list of sources, in the order the downloader tries them. */
function sourceHosts(sources) {
  const hosts = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    const host = sourceHost(source);
    if (host && !hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

/** A setup job (`{ job: { sources } }`) or a bare `{ sources }` object. */
function jobHosts(job) {
  return sourceHosts(job?.job?.sources ?? job?.sources);
}

/** A tool of electron/toolchain.cjs: winget's index first, then the vendor's installer host. */
function toolHosts(tool) {
  const hosts = [];
  const add = (host) => {
    if (host && !hosts.includes(host)) hosts.push(host);
  };
  if (tool?.winget) add(WINGET_HOST);
  add(hostOfUrl(tool?.installerUrl));
  if (!hosts.length) add(hostOfUrl(tool?.url));
  return hosts;
}

/* ---------------------------------------------------------------------------------------------- reachability */

/**
 * A switch that is on: the text is `1` after the whitespace is cut. CMD's `set FRIDAY_OFFLINE=1 && npm run setup` stores
 * "1 " (the space before `&&` belongs to the value), so a plain `=== "1"` never saw it. Pure.
 */
function envFlag(value) {
  return String(value ?? "").trim() === "1";
}

/** Probing is off when the PC is offline on purpose, when the owner turned it off, and under the test runner. */
function reachEnabled(env = process.env) {
  if (envFlag(env.FRIDAY_OFFLINE)) return false;
  if (String(env.FRIDAY_REACH_PROBE ?? "") === "0") return false;
  if (env.VITEST) return false;
  return true;
}

/**
 * The name of the proxy variable that is set (never its value: it can carry a password), or "". The probe uses Node's
 * own fetch, which does not follow these variables, so behind a proxy a host would read "down" while it answers.
 */
function proxyVar(env = process.env) {
  for (const key of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) {
    if (String(env[key] || "").trim()) return key;
  }
  return "";
}

function unchecked(env) {
  if (envFlag(env.FRIDAY_OFFLINE)) return "offline";
  if (!reachEnabled(env)) return "probe off";
  const proxy = proxyVar(env);
  return proxy ? `a proxy is set (${proxy}), so hosts are not probed directly` : "probe off";
}

/**
 * One host: any answer below 500 means the host is up (a 403 or 405 to HEAD included: the host answered). A network error,
 * a timeout or a 5xx is asked once more with a longer limit; only a second failure means down. The request goes through the
 * app's own network stack (the Windows or environment proxy and the system certificate store), the stack the real
 * downloads use. `timedOut` marks a down that was only silence, which is not remembered.
 */
async function probeHost(
  host,
  { fetchImpl = null, timeoutMs = PROBE_TIMEOUT_MS, retryMs = 0, now = Date.now } = {},
) {
  const ask =
    fetchImpl ||
    ((url, init) => require("./electron-module.cjs").load("net-fetch.cjs").fetchCompat(url, init));
  const started = now();
  const limits = [
    timeoutMs,
    retryMs > 0 ? retryMs : Math.max(timeoutMs, Math.round(timeoutMs * 2.4)),
  ];
  let last = null;
  for (const limit of limits) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), limit);
    try {
      const res = await ask(`https://${host}/`, {
        method: "HEAD",
        redirect: "manual",
        signal: controller.signal,
        headers: { "user-agent": "FRIDAY-Doctor" },
      });
      try {
        await res.body?.cancel?.();
      } catch {
        /* a HEAD answer has no body to drop */
      }
      const status = Number(res.status) || 0;
      if (status > 0 && status < 500) return { state: "up", ms: now() - started, status };
      last = { status, error: `HTTP ${status}` };
    } catch (error) {
      const text = String((error && error.message) || error);
      last = {
        error: text.slice(0, 80),
        timedOut: controller.signal.aborted || /timed out|timeout|ETIMEDOUT/i.test(text),
      };
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    state: "down",
    ms: now() - started,
    ...(last && last.status ? { status: last.status } : {}),
    error: String(last?.error || "no answer").slice(0, 80),
    ...(last?.timedOut ? { timedOut: true } : {}),
  };
}

/** Every distinct host at once. Returns `{ host: { state, ms } }`. */
async function probeHosts(hosts, deps = {}) {
  const unique = [...new Set((hosts || []).filter(Boolean))];
  const answers = await Promise.all(unique.map((host) => probeHost(host, deps)));
  return Object.fromEntries(unique.map((host, index) => [host, answers[index]]));
}

const MEMO = new Map();

function readCache(file, now) {
  if (!file) return {};
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const fresh = {};
    for (const [host, entry] of Object.entries(data || {})) {
      if (entry && typeof entry.at === "number" && now - entry.at < CACHE_TTL_MS)
        fresh[host] = entry;
    }
    return fresh;
  } catch {
    return {};
  }
}

/**
 * Reachability of every host, synchronously (the check scripts build their rows in one pass): one child process probes
 * all the hosts that are not cached yet, in parallel. The cache lives in memory and, when `FRIDAY_REACH_CACHE` names a
 * file (Doctor sets it for the run), in that file, so the steps of one Doctor run probe each host once.
 * Returns `{ host: { state: "up" | "down" | "unchecked", ms, reason? } }`.
 */
function reachSync(
  hosts,
  { env = process.env, run = spawnSync, now = Date.now, memo = MEMO } = {},
) {
  const unique = [...new Set((hosts || []).filter(Boolean))];
  const out = {};
  if (!reachEnabled(env)) {
    for (const host of unique) out[host] = { state: "unchecked", reason: unchecked(env) };
    return out;
  }
  const file = String(env.FRIDAY_REACH_CACHE || "");
  const shared = readCache(file, now());
  const todo = [];
  for (const host of unique) {
    const hit =
      memo.get(host) && now() - memo.get(host).at < CACHE_TTL_MS ? memo.get(host) : shared[host];
    if (hit) out[host] = { state: hit.state, ms: hit.ms };
    else todo.push(host);
  }
  if (!todo.length) return out;
  let probed = null;
  try {
    const result = run(process.execPath, [__filename, "--probe", ...todo], {
      encoding: "utf8",
      timeout: PROBE_TIMEOUT_MS + PROBE_RETRY_MS + 6000,
      windowsHide: true,
      shell: false,
      env,
    });
    if (result && !result.error && result.status === 0) {
      const line = String(result.stdout || "")
        .split(/\r?\n/)
        .reverse()
        .find((text) => text.startsWith("{"));
      probed = line ? JSON.parse(line) : null;
    }
  } catch {
    probed = null;
  }
  const stamp = now();
  const keep = { ...shared };
  for (const host of todo) {
    const answer = probed && probed[host];
    if (!answer || (answer.state !== "up" && answer.state !== "down")) {
      out[host] = { state: "unchecked", reason: "the probe did not run" };
      continue;
    }
    out[host] = {
      state: answer.state,
      ms: answer.ms,
      ...(answer.timedOut
        ? { timedOut: true, seconds: Math.round((PROBE_TIMEOUT_MS + PROBE_RETRY_MS) / 1000) }
        : {}),
    };
    // A host that only stayed silent is asked again by the next step, not remembered as down for five minutes.
    if (answer.timedOut) continue;
    memo.set(host, { state: answer.state, ms: answer.ms, at: stamp });
    keep[host] = { state: answer.state, ms: answer.ms, at: stamp };
  }
  if (file) {
    try {
      fs.writeFileSync(file, JSON.stringify(keep));
    } catch {
      /* the cache is an optimisation only */
    }
  }
  return out;
}

/**
 * The detail text of a row: every source host in order with what answers now. For a missing item whose first source is
 * down while another is up it says so. Returns "" when the item has no host.
 */
function sourcesLine(hosts, reach = {}, { missing = false } = {}) {
  if (!hosts || !hosts.length) return "";
  const stateOf = (host) => reach[host]?.state || "unchecked";
  const checked = hosts.some((host) => stateOf(host) !== "unchecked");
  const body = hosts
    .map((host) => (stateOf(host) === "unchecked" ? host : `${host} (${stateOf(host)})`))
    .join(" > ");
  if (!checked) {
    const why = reach[hosts[0]]?.reason;
    return `sources: ${body} (not checked${why ? `: ${why}` : ""})`;
  }
  const first = hosts[0];
  const up = hosts.slice(1).find((host) => stateOf(host) === "up");
  const parts = [`sources: ${body}`];
  if (stateOf(first) === "down" && up) {
    parts.push(
      missing
        ? `the first source ${first} is down now; ${up} answers, so setup falls back to it`
        : `the first source ${first} is down now; ${up} answers as the fallback`,
    );
  } else if (missing && hosts.every((host) => stateOf(host) === "down")) {
    const silent = hosts.every((host) => reach[host]?.timedOut);
    parts.push(
      silent
        ? `no source answered within ${reach[hosts[0]]?.seconds || 17} s (offline, blocked or a slow line), so it cannot be fetched until one does`
        : "no source answers now (offline or blocked), so it cannot be fetched until one does",
    );
  }
  return parts.join("; ");
}

/**
 * The sources in the order to try them now: a host reported down goes last, everything else keeps its order. Nothing is
 * removed (a host that is down now can answer a minute later), and an unchecked host counts as up. `sources` may be
 * source objects (a url, a mirror endpoint, a Hugging Face repository) or plain host names; a new array is returned.
 */
function orderSources(sources, reach = {}) {
  const list = Array.isArray(sources) ? sources : [];
  const hostOf = (source) => (typeof source === "string" ? hostOfUrl(source) : sourceHost(source));
  const down = (source) => reach?.[hostOf(source)]?.state === "down";
  return [...list.filter((source) => !down(source)), ...list.filter(down)];
}

/** True when Hugging Face answered "down" in this reach map (the cue to try the opt-in mirror). */
function huggingFaceDown(reach = {}) {
  return reach?.[HUGGING_FACE]?.state === "down";
}

/* ---------------------------------------------------------------------------------------------------------- tiers */

/** The notice kind of each group of the environment check (scripts/setup-notices.cjs KINDS). */
const NOTICE_KIND = {
  "local-models": "model",
  toolchain: "tool",
  "agent-toolkit": "tool",
  "python-packages": "package",
};
const noticeSlug = (text) =>
  String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/**
 * The one notice id of a check row, `<kind>:<id>`, the same id the step that downloads the item records (a tool as
 * `tool:<tool id>` from scripts/prefetch-toolkit.cjs, a model or voice file as `<kind>:<job id>` from
 * scripts/prefetch-models.cjs), so a later check clears exactly what setup recorded and no second line stays behind.
 * `modelNoticeId(jobId)` is the model step's own id for a job; without it a model row is `model:<job id>`. A row with no
 * job or tool id is `<kind>:<slug of its name>`. Pure.
 */
function noticeIdOf(check, { modelNoticeId } = {}) {
  const kind = check.noticeKind || NOTICE_KIND[check.group] || "other";
  if (check.noticeId) {
    if (check.group === "local-models" && typeof modelNoticeId === "function")
      return modelNoticeId(check.noticeId);
    return `${kind}:${check.noticeId}`;
  }
  return `${kind}:${noticeSlug(check.name)}`;
}

/** The bare ids an older run recorded for the same row (no kind in front); a passing row clears them as well. */
function legacyNoticeIds(check) {
  return [...new Set([check.noticeId, noticeSlug(check.name)].filter(Boolean))];
}

/** True for a row that is not fine on purpose (FRIDAY Core is off by default, the plan chose another size). */
function isIntentional(row) {
  return Boolean(row) && row.intentional === true;
}

/**
 * The three kinds of non-passing row of the environment check. A BLOCKER is a required row the build cannot run
 * without (`blocker: true`); a NOTICE is any other required row (a tool, a model, a voice package: printed, recorded for
 * FRIDAY > Install Manager / Models, exit 0); a warned row is one that does not apply on this run or only differs from
 * the plan.
 */
function classifyChecks(checks) {
  // A planned skip (`intentional`: Core off by default, the plan chose another size) is in no bucket: it is not a problem.
  const list = (Array.isArray(checks) ? checks : []).filter((c) => c && !c.ok && !isIntentional(c));
  return {
    blockers: list.filter((c) => c.required && c.blocker === true),
    notices: list.filter((c) => c.required && c.blocker !== true),
    warned: list.filter((c) => !c.required),
  };
}

/**
 * The exit code of the environment check: 1 only for a blocker, or for a notice when FRIDAY_SETUP_STRICT=1
 * (`noticesFail`), or for a warned row under `--strict`. Everything else is 0.
 */
function environmentExitCode(checks, { strict = false, noticesFail = false } = {}) {
  const { blockers, notices, warned } = classifyChecks(checks);
  if (blockers.length) return 1;
  if (noticesFail && notices.length) return 1;
  if (strict && warned.length) return 1;
  return 0;
}

/* -------------------------------------------------------------------------------------------------- tesseract */

/** The language codes `tesseract --list-langs` prints (a header line, then one code per line). */
function parseTesseractLangs(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const header = lines.findIndex((line) => /list of available languages/i.test(line));
  const codes = (header >= 0 ? lines.slice(header + 1) : lines).filter((line) =>
    /^[A-Za-z][A-Za-z0-9_]*$/.test(line),
  );
  return [...new Set(codes)];
}

/** English is required; Hindi is a language pack (setup installs it, a missing one is a note, never a failure). */
function tesseractLanguages(text) {
  const langs = parseTesseractLangs(text);
  return {
    langs,
    listed: langs.length > 0,
    eng: langs.includes("eng"),
    hin: langs.includes("hin"),
  };
}

/**
 * The folders a Tesseract language may live in besides the engine's own: the TESSDATA_PREFIX of this process, the one of
 * the user's own Windows environment (setup writes it there, and a console opened before that never sees it) and the
 * FRIDAY tessdata folder setup builds (`%LOCALAPPDATA%\\FRIDAY\\tools\\tessdata`). Pure.
 */
function tessdataFolders({ env = {}, userPrefix = "", localAppData = "" } = {}) {
  const own = localAppData ? path.win32.join(localAppData, "FRIDAY", "tools", "tessdata") : "";
  return [
    ...new Set([env.TESSDATA_PREFIX, userPrefix, own].map((v) => String(v || "").trim())),
  ].filter(Boolean);
}

/**
 * Whether `hin.traineddata` is on this PC: listed by `tesseract --list-langs`, or a file in one of the folders above
 * (`exists` is injected). `{ present, folder, listed }`; `folder` is where the file was found when it was not listed.
 */
function tesseractHindi({ langs, folders = [], exists = fs.existsSync } = {}) {
  if (langs?.hin) return { present: true, listed: true, folder: "" };
  for (const folder of folders) {
    const join = /^[A-Za-z]:|\\/.test(folder) ? path.win32.join : path.join;
    try {
      if (exists(join(folder, "hin.traineddata"))) return { present: true, listed: false, folder };
    } catch {
      /* an unreadable folder is not a hit */
    }
  }
  return { present: false, listed: false, folder: "" };
}

/** The user's own (registry) value of an environment variable on Windows; "" elsewhere or when unset. */
function userEnvValue(name, { run = spawnSync, platform = process.platform } = {}) {
  if (platform !== "win32") return "";
  try {
    const out = run("reg", ["query", "HKCU\\Environment", "/v", String(name)], {
      encoding: "utf8",
      timeout: 4000,
      windowsHide: true,
    });
    const hit = String(out?.stdout || "").match(/REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m);
    return hit ? hit[1].trim() : "";
  } catch {
    return "";
  }
}

/**
 * What Setup recorded when its Python repair could not finish (`HKCU\\Software\\FRIDAY` > PythonSetupPending); "" off Windows,
 * when nothing is pending, or when the registry cannot be read. The app clears the value once the AI service is up.
 */
function setupPendingValue({ run = spawnSync, platform = process.platform, test = false } = {}) {
  if (platform !== "win32") return "";
  try {
    const out = run(
      "reg",
      [
        "query",
        test ? "HKCU\\Software\\FRIDAY Test" : "HKCU\\Software\\FRIDAY",
        "/v",
        "PythonSetupPending",
      ],
      { encoding: "utf8", timeout: 4000, windowsHide: true },
    );
    const hit = String(out?.stdout || "").match(/PythonSetupPending\s+REG_SZ\s+(.+?)\s*$/im);
    return hit ? hit[1].trim() : "";
  } catch {
    return "";
  }
}

/**
 * The Doctor row for a Python repair Setup could not finish: one true line with the reason and the install log that holds
 * the details. Nothing pending, no row (null), so a healthy PC prints nothing.
 */
function setupPendingRow({ reason, root } = {}) {
  const why = String(reason || "").trim();
  if (!why) return null;
  const log = root
    ? path.win32.join(String(root), "logs", "setup.log")
    : "<FRIDAY folder>\\logs\\setup.log";
  return {
    ok: false,
    found: `Setup could not finish the Python runtime (${why}); details are in ${log}`,
    want: "the Python runtime set up by Setup or by npm run setup",
  };
}

/**
 * `text` cut to at most `max` characters at the last word boundary, with `…` at the end: never in the middle of a word.
 * A single word longer than `max` is cut (nothing else can be done). Text that fits is returned as it is. Pure.
 */
function clipWords(text, max) {
  const value = String(text);
  if (value.length <= max) return value;
  const room = Math.max(1, max - 1);
  const cut = value.slice(0, room + 1);
  const space = cut.lastIndexOf(" ");
  const head = space > 0 ? cut.slice(0, space) : value.slice(0, room);
  return `${head.trimEnd()}…`;
}

/* ------------------------------------------------------------------------------------------------ onnxruntime */

const ORT_PROBE = [
  "import importlib.metadata as m, json",
  "out = {}",
  "for n in ('onnxruntime', 'onnxruntime-gpu', 'onnxruntime-directml'):",
  "    try:",
  "        out[n] = m.version(n)",
  "    except Exception:",
  "        pass",
  "try:",
  "    import onnxruntime as o",
  "    out['providers'] = list(o.get_available_providers())",
  "except Exception as e:",
  "    out['error'] = str(e)[:100]",
  "print('ORT_JSON ' + json.dumps(out))",
].join("\n");

/** `{ flavour: "cpu" | "gpu" | "directml" | "none", version, providers, wheels, error }` from the probe's output. */
function parseOrtProbe(stdout) {
  const line = String(stdout || "")
    .split(/\r?\n/)
    .reverse()
    .find((text) => text.startsWith("ORT_JSON "));
  if (!line) return null;
  let data;
  try {
    data = JSON.parse(line.slice("ORT_JSON ".length));
  } catch {
    return null;
  }
  const wheels = ["onnxruntime-gpu", "onnxruntime-directml", "onnxruntime"].filter(
    (name) => data[name],
  );
  const first = wheels[0];
  const flavour =
    first === "onnxruntime-gpu"
      ? "gpu"
      : first === "onnxruntime-directml"
        ? "directml"
        : first
          ? "cpu"
          : "none";
  return {
    flavour,
    version: first ? String(data[first]) : "",
    providers: Array.isArray(data.providers) ? data.providers.map(String) : [],
    wheels,
    error: data.error ? String(data.error) : "",
  };
}

function probeOrt(python, { run = spawnSync } = {}) {
  if (!python) return null;
  try {
    const result = run(python, ["-c", ORT_PROBE], {
      encoding: "utf8",
      timeout: 60000,
      windowsHide: true,
      shell: false,
    });
    return result && !result.error && result.status === 0 ? parseOrtProbe(result.stdout) : null;
  } catch {
    return null;
  }
}

/**
 * The info row for the installed onnxruntime flavour against the plan (`required` row `onnxruntime`:
 * `variant` is what setup installs now, `recommended` the build this PC's hardware suits).
 */
function ortRow(probe, planRow) {
  const installNow = planRow?.variant || "";
  const recommended = planRow?.recommended || installNow;
  const want = planRow
    ? `setup installs the ${installNow || "cpu"} build; this PC's plan recommends ${recommended || "cpu"}`
    : "this PC's plan could not be read, so no flavour is recommended";
  if (!probe) return { found: "could not be checked (no Python runtime)", want, note: "" };
  if (probe.flavour === "none")
    return {
      found: probe.error ? `not importable (${probe.error})` : "not installed",
      want,
      note: "",
    };
  const found = `${probe.flavour} ${probe.version}${probe.providers.length ? ` (${probe.providers.join(", ")})` : ""}`;
  let note = "";
  if (probe.wheels.length > 1)
    note = `${probe.wheels.length} onnxruntime wheels are installed together (${probe.wheels.join(", ")}); keep only one`;
  else if (planRow && recommended && probe.flavour !== recommended)
    note = `the ${recommended} build is recommended for this PC; it is offered in the Install Manager (a swap with a hash check and a rollback)`;
  else if (planRow) note = "matches this PC's recommendation";
  return { found, want, note };
}

/* ------------------------------------------------------------------------------------------ this PC against the plan */

const numberParts = (text) =>
  String(text || "")
    .split(".")
    .map((part) => Number(part) || 0);

function atLeast(found, minimum) {
  const a = numberParts(found);
  const b = numberParts(minimum);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

/**
 * The recorded destination of every plan row (electron/plan-platform.cjs `destinationOf`): a FRIDAY item is looked for under
 * `<FRIDAY_ROOT>` at the folder the row records, a PC item has its own check elsewhere (registry, PATH, the Ollama store).
 * `rows` are the plan rows (`required`, `platform`, `toolkit`), `exists` answers for an absolute path. Returns
 * `{ ok, checked, missing, found, want }`; a row without a folder to look at is not counted. Read-only.
 */
function destinationRow(rows, { root, exists } = {}) {
  const platform = require("./electron-module.cjs").load("plan-platform.cjs");
  const seen = new Set();
  const there = [];
  const missing = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const target = platform.destinationPath(row?.destination, root);
    if (!target || seen.has(target)) continue;
    seen.add(target);
    (exists(target) ? there : missing).push({ id: row.id, where: row.destination.where });
  }
  const checked = there.length + missing.length;
  return {
    ok: missing.length === 0,
    checked,
    missing,
    found: missing.length
      ? `${missing.length} of ${checked} not at the recorded place: ${missing.map((m) => `${m.id} (${m.where})`).join(", ")}`
      : `${checked} of ${checked} at the recorded place under the FRIDAY folder`,
    want: "every FRIDAY item sits at the folder the plan recorded for it (docs/FRIDAY_STORAGE_CONTRACT.md)",
  };
}

/**
 * Items the install inventory (scripts/setup-ledger.cjs) records at a place that does not fit their recorded home: a
 * FRIDAY item outside <FRIDAY_ROOT>, a PC item inside the FRIDAY runtime folder. Each is named with its recorded and its
 * actual place. Warn-only; no wrong-place item, no row (null). Read-only: a stat of each recorded path.
 */
function wrongPlaceRow({ root, pc, ledger } = {}) {
  const book = ledger || require("./setup-ledger.cjs");
  const entries = book.readInventory({ root, pc }).entries || {};
  const wrong = Object.keys(entries)
    .filter((id) => book.inventoryStatus(id, { root, pc }) === "wrong-place")
    .map((id) => ({
      id,
      home: entries[id].home,
      recorded: book.expectedPlace(entries[id].home, root),
      actual: entries[id].path,
    }));
  if (!wrong.length) return null;
  return {
    ok: false,
    wrong,
    found: wrong
      .map(
        (w) =>
          `${w.id} is at ${w.actual}, its recorded home is ${w.home} (${w.recorded || "its own place"})`,
      )
      .join("; "),
    want: "every installed item sits at the home recorded for it: FRIDAY items under the FRIDAY folder, PC items at their system place",
  };
}

/**
 * The Visual C++ runtime version against the floor in config/toolchain-versions.json (`vcRedistMinimum`). No floor,
 * no row (null); a version that could not be read is fine, because the presence row already says whether the DLL exists.
 */
function vcRedistRow(version, minimum) {
  const floor = String(minimum || "").trim();
  if (!floor) return null;
  const have = String(version || "").trim();
  if (!have) return { ok: true, found: "version not read", want: `Visual C++ runtime >=${floor}` };
  return {
    ok: atLeast(have, floor),
    found: `v${have}`,
    want: `Visual C++ runtime >=${floor} (native Python wheels and model runtimes need a current one)`,
  };
}

/**
 * The Visual C++ 14.x runtime version, one reading for Doctor, the environment check and the environment registry:
 * the registry Version value of this PC's architecture first (the value electron/hardware.cjs parses), and the file
 * version of vcruntime140.dll only when the key has none. `capture(cmd, args)` returns the output text or "".
 * Returns { version, arch, source } or null.
 */
function vcRuntimeVersion(capture, { arch = process.arch, dll = "" } = {}) {
  const archs = arch === "arm64" ? ["arm64", "x64"] : ["x64"];
  for (const a of archs) {
    const key = `HKLM\\SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\${a}`;
    const out = capture("reg", ["query", key, "/v", "Version"]);
    const raw = out ? /Version\s+REG_SZ\s+(\S+)/i.exec(out)?.[1] : null;
    const version = raw
      ? require("./electron-module.cjs").load("hardware.cjs").parseVcVersion({ version: raw })
      : null;
    if (version) return { version, arch: a, source: "registry" };
  }
  if (!dll) return null;
  const out = capture("powershell", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `(Get-Item -LiteralPath '${dll}').VersionInfo.ProductVersion`,
  ]);
  const m = out ? /\d+\.\d+(?:\.\d+)?/.exec(out) : null;
  return m ? { version: m[0], arch, source: "file" } : null;
}

/** The onnxruntime flavour setup installs against the one installed: "" when they agree or cannot be compared. */
function ortMismatch(probe, planRow) {
  const planned = String(planRow?.variant || "").trim();
  if (!probe || !planned) return "";
  if (probe.flavour === "none") return `planned ${planned}, not installed`;
  return probe.flavour === planned ? "" : `planned ${planned}, installed ${probe.flavour}`;
}

/** The engine row's wording: honest while FRIDAY Core is off, and the repair that unpacks the pinned build (setup's own step). */
const ENGINE_WANT =
  "the local engine FRIDAY Core runs on once Core is turned on (off by default); unpacked under the FRIDAY folder by npm run setup";
const ENGINE_REPAIR = "node scripts/prefetch-models.cjs";

/**
 * The llama.cpp build the plan chose against the one installed (`installed` is electron/llama-runtime.cjs readBackend).
 * Null when the plan has no engine row. A different build is a warning: the installer falls back a step when the first
 * build fails its health check, so that is normal, but the owner should see it.
 */
function llamaBackendRow(planRow, installed) {
  if (!planRow) return null;
  const planned = String(planRow.backend || "cpu");
  const want =
    "the build this PC's plan chose; a slower build stays in use when the first failed its health check";
  // Not installed is a missing item with a real repair (the setup step that unpacks the pinned build), never a pass.
  // FRIDAY Core is the only thing that runs on it, and Core stays off until its A/B result says otherwise.
  if (!installed)
    return {
      ok: false,
      missing: true,
      found: `planned ${planned}, not installed yet`,
      want: ENGINE_WANT,
      fix: ENGINE_REPAIR,
    };
  const have = installed.backend ? String(installed.backend) : "";
  if (!have) return { ok: true, found: `planned ${planned}, installed (build not recorded)`, want };
  return { ok: have === planned, found: `planned ${planned}, installed ${have}`, want };
}

/** The one place the llama.cpp engine comes from (its row's source link). */
const LLAMA_CPP_URL = "https://github.com/ggml-org/llama.cpp";

/** The source link of a setup job's row: the engine's own project page, Hugging Face for every weight. */
function jobSourceUrl(jobId) {
  return jobId === "llamacpp-runtime" ? LLAMA_CPP_URL : `https://${HUGGING_FACE}`;
}

// The first start loads the GPU libraries (CUDA 13.x DLLs) and can take longer than a warm one.
const LLAMA_HEALTH_TIMEOUT_MS = 15000;

/** The default way to start the binary: synchronous, hidden window, killed after the timeout. */
function runBinary(file, args, { timeout }) {
  const r = spawnSync(file, args, { timeout, windowsHide: true, encoding: "utf8" });
  return {
    status: typeof r.status === "number" ? r.status : null,
    output: `${r.stdout || ""}${r.stderr || ""}`.trim(),
    killed: Boolean(r.error && r.error.code === "ETIMEDOUT"),
    error: r.error ? String(r.error.message || r.error) : "",
  };
}

/**
 * Whether the installed llama-server runs: `llama-server --version` must exit 0 and print a version line. That is the
 * only judge; the size of the file says nothing (llama-server.exe is a 10 KB launcher, the code lives in its DLLs).
 * "" when healthy, else one short reason. `exec(file, args, { timeout })` answers `{ status, output, killed, error }`
 * and is injected by tests.
 */
function llamaServerProblem(server, { stat = statOrNull, exec = runBinary } = {}) {
  if (!stat(server)) return "llama-server is missing";
  let r;
  try {
    r = exec(server, ["--version"], { timeout: LLAMA_HEALTH_TIMEOUT_MS }) || {};
    // One retry after a timeout: the second start finds the GPU libraries already loaded.
    if (r.killed) r = exec(server, ["--version"], { timeout: LLAMA_HEALTH_TIMEOUT_MS }) || {};
  } catch (error) {
    return `llama-server does not start (${String((error && error.message) || error).slice(0, 80)})`;
  }
  if (r.killed)
    return `llama-server did not answer within ${LLAMA_HEALTH_TIMEOUT_MS / 1000} s (the first start loads the GPU libraries); run it again`;
  if (Number(r.status) !== 0) {
    const code = Number(r.status);
    const why =
      Number.isFinite(code) && (code < 0 || code >= 0xc0000000)
        ? `exit status 0x${(code >>> 0).toString(16)}`
        : r.error
          ? String(r.error).slice(0, 80)
          : `exit status ${r.status}`;
    return `llama-server does not start (${why})`;
  }
  return /\d/.test(String(r.output || "")) ? "" : "llama-server printed no version line";
}

/**
 * Whether this PC differs from the one setup planned for. `record` is <root>/runtime/setup-plan.json
 * (`{ schema, at, fingerprint, pc }`), `fresh` the fingerprint of the plan made now. Null when either is missing.
 */
function setupChangedRow(record, fresh, freshPc) {
  const before = String(record?.fingerprint || "");
  const now = String(fresh || "");
  if (!before || !now) return null;
  const when = String(record?.at || "").slice(0, 10);
  const stamp = when ? ` (${when})` : "";
  // A different fingerprint is only a change when a hardware fact that both sides measured really differs: a probe that
  // timed out in one run (null) or a rounding of the memory figure must not report a changed PC in the run that planned it.
  if (before !== now && record?.pc && freshPc) {
    let facts = null;
    try {
      facts = require("./electron-module.cjs")
        .load("setup-plan.cjs")
        .changedFacts(record.pc, freshPc);
    } catch {
      facts = null;
    }
    if (Array.isArray(facts)) {
      return facts.length
        ? { ok: false, found: `this PC changed since setup${stamp}: ${facts.join(", ")}` }
        : { ok: true, found: `same PC as at setup${stamp}` };
    }
  }
  return before === now
    ? { ok: true, found: `same PC as at setup${stamp}` }
    : { ok: false, found: `this PC changed since setup${stamp}` };
}

/* ------------------------------------------------------------------------------------------------ python modules */

const MODULE_PROBE = [
  "import importlib.util as u, json, sys",
  "def has(name):",
  "    try:",
  "        return u.find_spec(name) is not None",
  "    except Exception:",
  "        return False",
  "print('PYMODS ' + json.dumps({name: has(name) for name in sys.argv[1:]}))",
].join("\n");

/** The interpreter FRIDAY uses: FRIDAY_PYTHON when it exists, else the live venv's python when that file is there. */
function venvPython(env = process.env, { exists = fs.existsSync } = {}) {
  const named = require("./explicit-python.cjs").explicitPython(env.FRIDAY_PYTHON);
  if (named) return named;
  try {
    const found = require("./python-runtime.cjs").resolveVenvPython() || "";
    return found && exists(found) ? found : "";
  } catch {
    return "";
  }
}

/**
 * Which modules exist in the FRIDAY venv, without importing any of them. `{ module: true | false }`, or null when no
 * Python runs (a caller then says "not checked", never "missing").
 */
function probeModules(python, modules, { run = spawnSync } = {}) {
  const names = [...new Set((modules || []).filter(Boolean))];
  if (!python || !names.length) return null;
  try {
    const result = run(python, ["-c", MODULE_PROBE, ...names], {
      encoding: "utf8",
      timeout: 60000,
      windowsHide: true,
      shell: false,
    });
    if (!result || result.error || result.status !== 0) return null;
    const line = String(result.stdout || "")
      .split(/\r?\n/)
      .reverse()
      .find((text) => text.startsWith("PYMODS "));
    return line ? JSON.parse(line.slice("PYMODS ".length)) : null;
  } catch {
    return null;
  }
}

/* ----------------------------------------------------------------------------------------------- model labels */

/**
 * The Doctor row name of every installable model id (the setup job id: `stt-<size>`, a pinned helper, the voice, a
 * registry model or the chat file). A model that is missing from this list would be skipped by the check, so
 * core/__tests__/doctor-row-labels.test.ts keeps it equal to what setup and the Install Manager can place.
 */
const MODEL_LABELS = Object.freeze({
  "stt-tiny": "Speech model: tiny (lite fallback)",
  "stt-base": "Speech model: base (fast listening)",
  "stt-small": "Speech model: small (Hindi and Hinglish)",
  "stt-medium": "Speech model: medium (accurate)",
  "stt-large-v3-turbo": "Speech model: large-v3-turbo (big, fast)",
  "stt-large-v3": "Speech model: large-v3 (most accurate)",
  "smart-turn": "Voice model: end-of-turn detector",
  "silero-vad": "Voice model: speech detector",
  "wake-embed": "Voice model: wake-word embedding",
  "supertonic-3": "Voice model: offline voice (Supertonic 3)",
  "hindi-ear": "Voice model: Hindi ear",
  "hindi-punct": "Voice model: Hindi punctuation",
  "hindi-light-tts": "Voice model: light Hindi voice",
  "hinglish-ear": "Voice model: Hinglish ear",
  "hinglish-ear-pro": "Voice model: Hinglish Pro ear",
  "hinglish-ear-trelis": "Voice model: Hinglish large ear (candidate)",
  "hindi-fallback-ear": "Voice model: Hindi fallback ear",
  "hindi-vaani-ear": "Voice model: Hindi large ear (candidate)",
  "stream-ear-nemotron": "Voice model: streaming ear (live words)",
  "parakeet-ear": "Voice model: English ear (Parakeet)",
  "shruti-ear": "Voice model: Swift ear (Shruti)",
  "moonshine-ear": "Voice model: Quick ear (Moonshine)",
  "moonshine-ear-vocab": "Voice model: Quick ear vocabulary",
  "speaker-wespeaker": "Voice model: speaker match (WeSpeaker)",
  "denoise-dpdfnet": "Voice model: noise removal (DPDFNet)",
  "denoise-gtcrn": "Voice model: light noise removal (GTCRN)",
  "qwen3-4b": "Chat model file: Qwen3 4B",
  "llamacpp-runtime": "Local engine: llama.cpp (llama-server)",
});

/* ------------------------------------------------------------------------------------------ size against the pin */

function statOrNull(file) {
  try {
    return fs.statSync(file, { throwIfNoEntry: false }) || null;
  } catch {
    return null;
  }
}

/**
 * "" when `file` has exactly `bytes`; otherwise "missing" or "wrong size: N bytes, pinned M". Read-only. A file with no
 * pinned size (null or absent, like a small config.json) is only checked for existing, never called the wrong size.
 */
function fileSizeProblem(file, bytes, { stat = statOrNull } = {}) {
  const info = stat(file);
  if (!info) return "missing";
  if (!Number.isSafeInteger(bytes)) return "";
  return info.size === bytes ? "" : `wrong size: ${info.size} bytes, pinned ${bytes}`;
}

/**
 * The first file of a voice pin (`{ files: { name: { bytes } } }`) that is missing or the wrong size, "" when all fit.
 * A folder whose `.friday-pin.json` certifies the pin's revision fits (the marker is written only after the size and
 * SHA-256 checks passed), the same rule as `pinFitsSizes` of electron/voice-weights.cjs.
 */
function pinSizeProblem(dir, pin, { stat = statOrNull } = {}) {
  if (!pin || typeof pin.files !== "object" || !pin.files) return "";
  try {
    const marker = require("./electron-module.cjs").load("voice-pins.cjs").readMarker(dir);
    if (marker && marker.revision === (pin.canonicalRevision || pin.revision)) return "";
  } catch {
    /* no marker reader: the sizes below decide */
  }
  for (const [name, row] of Object.entries(pin.files)) {
    const problem = fileSizeProblem(path.join(dir, ...name.split("/")), row.bytes, { stat });
    if (problem) return `${name}: ${problem}`;
  }
  return "";
}

/**
 * Size of an installed setup job against its pin (the check that used to be existence only). `pinFor(job)` gives the voice
 * pin of a speech size, a registry model or the voice; a helper carries its own bytes in its source. "" when it fits or
 * when nothing is pinned for it. Never hashes: the SHA-256 audit is the app's Verify run.
 */
function jobSizeProblem(job, { stat = statOrNull, pinFor = () => null } = {}) {
  if (!job || !job.ready) return "";
  if (job.kind === "pinned") {
    const bytes = job.job?.sources?.[0]?.bytes;
    return Number.isSafeInteger(bytes) ? fileSizeProblem(job.ready, bytes, { stat }) : "";
  }
  if (job.kind === "stt" || job.kind === "voice-model")
    return pinSizeProblem(job.ready, pinFor(job), { stat });
  if (job.kind === "tts") return pinSizeProblem(path.dirname(job.ready), pinFor(job), { stat });
  return "";
}

/** SHA-256 of a (large) file, read in chunks so a 4.6 GB model never sits in memory. */
function hashFileSync(file) {
  const hash = require("node:crypto").createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(8 * 1024 * 1024);
    for (;;) {
      const n = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (n <= 0) break;
      hash.update(buffer.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/* ------------------------------------------------------------------------------------ Core disk rule (app only) */

/** The Install Manager fetches Core only with 1.3 times its files plus 10 GB free (prefetch-models.cjs prefetchCore reads these two). Doctor has no Core row. */
const CORE_DISK_FACTOR = 1.3;
/** The reserve, in GiB as the Install Manager measures free space. */
const CORE_DISK_RESERVE_BYTES = 10 * 1024 ** 3;

/* -------------------------------------------------------------------------------------------- list matching */

/**
 * Whether `ollama list` output holds a model: the first column of a line equals the tag (a bare name means `:latest`),
 * compared without case. Never a substring, so `qwen3.5:4b` is not found in `qwen3.5:4b-instruct`. A Set or an array of
 * names (the API answer setup reads) is matched the same way.
 */
function ollamaHolds(listText, tag) {
  const wanted = String(tag || "")
    .trim()
    .toLowerCase();
  if (!wanted || !listText) return false;
  const full = wanted.includes(":") ? wanted : `${wanted}:latest`;
  // Setup holds the names of Ollama's API answer (a Set or an array); the Doctor holds `ollama list` text. One matcher.
  if (typeof listText !== "string" && typeof listText[Symbol.iterator] === "function")
    return [...listText].some((name) => {
      const held = String(name).trim().toLowerCase();
      return held === full || held === wanted;
    });
  return String(listText)
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/)[0]?.toLowerCase() || "")
    .some((first, index) => !(index === 0 && first === "name") && first === full);
}

/* ------------------------------------------------------------------------------------------ distribution names */

/**
 * pip distributions that hold the same import module as a requirement name: the GPU and DirectML builds of ONNX Runtime
 * install `onnxruntime-gpu` / `onnxruntime-directml` and no distribution called `onnxruntime`, yet `import onnxruntime`
 * works and every package that needs `onnxruntime` is satisfied by them.
 */
const DIST_ALIASES = Object.freeze({
  onnxruntime: Object.freeze(["onnxruntime-gpu", "onnxruntime-directml"]),
});

/** Every distribution name to ask pip metadata for when a requirement of `name` is checked: the name, then its aliases. */
function distNamesFor(name) {
  return [String(name), ...(DIST_ALIASES[pipName(name)] || [])];
}

/** The version of `name` from `{ <distribution>: version | null }`, taken from the name or from an alias that holds its module. */
function installedVersionOf(name, versions = {}) {
  for (const dist of distNamesFor(name)) {
    const wanted = pipName(dist);
    for (const [key, value] of Object.entries(versions || {})) {
      if (value && pipName(key) === wanted) return String(value);
    }
  }
  return null;
}

/**
 * The requirement lines of a requirements file that the installed set already satisfies (the version of every applying
 * line is inside its range). `{ missing: [line], satisfied: [line], skipped: [line] }`: `skipped` lines carry a marker
 * that does not hold on this PC. Pure: `installed` is `{ <distribution>: version | null }`.
 */
function checkRequirements(lines, installed, { platform = "", pythonVersion = "" } = {}) {
  const out = { missing: [], satisfied: [], skipped: [] };
  for (const line of lines || []) {
    const pin = parseRequirement(line);
    if (!pin) continue;
    if (!markerApplies(pin.marker, { platform, pythonVersion })) {
      out.skipped.push(pin.name);
      continue;
    }
    (requirementSatisfied(installedVersionOf(pin.name, installed), pin.clauses)
      ? out.satisfied
      : out.missing
    ).push(pin.name);
  }
  return out;
}

/* ------------------------------------------------------------------------------------------ wheelhouse versions */

const pipName = (name) =>
  String(name || "")
    .toLowerCase()
    .replace(/[-_.]+/g, "-");

/** `{ <normalised name>: <exact locked version> }` of config/wheelhouse.lock.json (the first entry of a name wins). */
function wheelhouseVersions(lock) {
  const out = {};
  for (const wheel of Array.isArray(lock?.wheels) ? lock.wheels : []) {
    const name = pipName(wheel?.name);
    if (name && wheel.version && !(name in out)) out[name] = String(wheel.version);
  }
  return out;
}

/**
 * True when the offline wheelhouse of the Setup EXE is staged under `root` (resources/toolchain/wheelhouse). Only then is
 * config/wheelhouse.lock.json compared with anything, and only with the staged wheel files: the venv is never judged
 * against the lock (a venv installed from PyPI is held to the ranges of kernel/requirements*.txt, where a newer
 * compatible release is a pass).
 */
function wheelhouseStaged(root) {
  try {
    return fs.existsSync(path.join(root, "resources", "toolchain", "wheelhouse", "pack.bin"));
  } catch {
    return false;
  }
}

/**
 * The names of the files inside the staged wheelhouse pack (resources/toolchain/wheelhouse/pack.bin, a stored zip whose
 * central directory is read, nothing is unpacked), or null when the pack cannot be read. `readIndex` is injected by tests.
 */
function stagedWheelNames(root, { readIndex } = {}) {
  try {
    const index = readIndex || ((file) => require("./wheelhouse.cjs").readZipIndex(file));
    return new Set(
      index(path.join(root, "resources", "toolchain", "wheelhouse", "pack.bin")).map((row) =>
        String(row.name),
      ),
    );
  } catch {
    return null;
  }
}

/**
 * The wheels of the lock that the staged pack does not hold: `[{ name, filename }]`. The lock says what the Setup EXE
 * must carry; `staged` is `stagedWheelNames()`. Nothing about the venv is read here. An unreadable pack (null) answers
 * null: that is a different problem from a wheel that is not in it.
 */
function wheelhouseMissingWheels(lock, staged) {
  if (!staged) return null;
  return (Array.isArray(lock?.wheels) ? lock.wheels : [])
    .filter((wheel) => wheel?.filename && !staged.has(String(wheel.filename)))
    .map((wheel) => ({ name: pipName(wheel.name), filename: String(wheel.filename) }));
}

/**
 * The free space setup plans for: the toolchain, Python, models and EXE. One number in config/setup-thresholds.json
 * (`diskLowGb`), the same file Get-DiskLevel in scripts/setup-windows.ps1 reads.
 */
const DISK_NEED_GB = (() => {
  try {
    const value = Number(require("../config/setup-thresholds.json").diskLowGb);
    return Number.isFinite(value) && value > 0 ? value : 25;
  } catch {
    return 25;
  }
})();

/** Free bytes on the drive of `dir` (the nearest existing parent when it is not made yet); `null` when unreadable. */
function freeBytesSync(dir) {
  try {
    let at = dir;
    while (at && !fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
    const st = fs.statfsSync(at);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

/**
 * The free-disk row of the FRIDAY drive against the plan; the notice id is the one setup records (`runtime:low-disk`).
 * `null` when the free space is not known (nothing to say). Pure.
 */
function diskRow(freeBytes, root) {
  if (typeof freeBytes !== "number" || !Number.isFinite(freeBytes) || freeBytes < 0) return null;
  const freeGb = freeBytes / 1024 ** 3;
  const ok = freeGb >= DISK_NEED_GB;
  return {
    ok,
    found: `${freeGb.toFixed(1)} GB free on the drive of ${root || "the FRIDAY folder"}`,
    want: `at least ${DISK_NEED_GB} GB free (the toolchain, the Python environment, the models and the EXE)`,
  };
}

const versionParts = (v) =>
  String(v || "")
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
/** Numeric dotted-version order (a missing part is 0); no pre-release handling, as the floors elsewhere. */
function compareVersions(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  }
  return 0;
}

/**
 * One line of kernel/requirements*.txt as data: name, extras, every clause of the specifier (`>=`, `==`, `~=`, `<`,
 * `<=`, `>`, `!=`, comma separated) and the marker after `;`. The first lower bound is `operator`/`version`, as the
 * rows always read it. A line with no `>=`, `==` or `~=` clause (a comment, a bare name) is `null`. Pure.
 */
function parseRequirement(line) {
  const text = String(line || "").trim();
  const m = text.match(
    /^([A-Za-z0-9._-]+)(\[[^\]]+\])?\s*([^;#]*?)\s*(?:;\s*([^#]*?))?\s*(?:#.*)?$/,
  );
  if (!m || !m[3]) return null;
  const clauses = [];
  for (const piece of m[3].split(",")) {
    const c = piece.trim().match(/^(~=|==|>=|<=|!=|<|>)\s*([^\s,]+)$/);
    if (!c) return null;
    clauses.push({ op: c[1], version: c[2] });
  }
  const lead = clauses.find((c) => c.op === ">=" || c.op === "==" || c.op === "~=");
  if (!lead) return null;
  // `# import: <module>` at the end of a line: the module the package is imported as, when it is not its name.
  const hint = text.match(/\s#\s*import:\s*([A-Za-z_][\w.]*)\s*$/);
  return {
    ...(hint ? { importName: hint[1] } : {}),
    name: m[1],
    extras: m[2] || "",
    operator: lead.op === "~=" ? ">=" : lead.op,
    version: lead.version,
    clauses,
    marker: m[4] || "",
    spec: text,
    want: `${m[1]}${clauses.map((c) => c.op + c.version).join(",")}`,
  };
}

/** True when `have` satisfies every clause of a parsed requirement (`==1.2.*` is a prefix match). Pure. */
function requirementSatisfied(have, clauses) {
  if (!have) return false;
  return (clauses || []).every(({ op, version }) => {
    if (op === "==") {
      if (!version.endsWith(".*")) return have === version || compareVersions(have, version) === 0;
      return String(have).startsWith(`${version.slice(0, -1)}`);
    }
    if (op === "!=") return compareVersions(have, version) !== 0;
    if (op === "~=") {
      const cut = versionParts(version);
      const prefix = cut.slice(0, Math.max(cut.length - 1, 1));
      return (
        compareVersions(have, version) >= 0 &&
        prefix.every((value, i) => (versionParts(have)[i] || 0) === value)
      );
    }
    const order = compareVersions(have, version);
    return op === ">=" ? order >= 0 : op === ">" ? order > 0 : op === "<=" ? order <= 0 : order < 0;
  });
}

/**
 * Whether a PEP 508 marker (`python_version < "3.14" and sys_platform == "win32"`) holds on this PC. Supports and / or,
 * python_version, python_full_version, sys_platform, platform_system and os_name; a variable it does not know, or a
 * Python version that is not known yet, leaves the line applying (nothing is hidden). Pure.
 */
function markerApplies(marker, { platform = "", pythonVersion = "" } = {}) {
  const text = String(marker || "")
    .replace(/[()]/g, " ")
    .trim();
  if (!text) return true;
  const full = String(pythonVersion || "");
  const minor = full.split(".").slice(0, 2).join(".");
  const system = { win32: "Windows", linux: "Linux", darwin: "Darwin" }[platform] || "";
  const values = {
    sys_platform: platform || null,
    platform_system: system || null,
    os_name: platform ? (platform === "win32" ? "nt" : "posix") : null,
    python_version: minor || null,
    python_full_version: full || null,
  };
  const term = (raw) => {
    const m = raw.trim().match(/^([a-z_]+)\s*(==|!=|<=|>=|<|>)\s*["']([^"']*)["']$/);
    if (!m) return true;
    const value = values[m[1]];
    if (value === undefined || value === null) return true;
    if (m[1].startsWith("python")) {
      const order = compareVersions(value, m[3]);
      return {
        "==": order === 0,
        "!=": order !== 0,
        "<": order < 0,
        "<=": order <= 0,
        ">": order > 0,
        ">=": order >= 0,
      }[m[2]];
    }
    return m[2] === "!=" ? value !== m[3] : value === m[3];
  };
  return text.split(/\s+or\s+/).some((group) => group.split(/\s+and\s+/).every(term));
}

/* ---------------------------------------------------------------------------------------- repair by phase */

/** The phases of scripts/setup-python.cjs --phase, in the order they run. */
const REPAIR_PHASES = Object.freeze([
  "runtimes",
  "gpu-libs",
  "engines",
  "ollama-models",
  "local-models",
  "voice-runtimes",
  "voice-packs",
  "voice-models",
]);

/**
 * Every repair phase of the fix engine (scripts/doctor-fix.cjs), in the order its catalogue runs them: the setup-python
 * phases above plus the phases of the other repair scripts. `owner` is a row only the owner can finish.
 */
const PHASES = Object.freeze([
  "deps",
  "toolchain",
  "electron",
  "runtimes",
  "gpu-libs",
  "engines",
  "service",
  "ollama-models",
  "local-models",
  "voice-runtimes",
  "voice-packs",
  "voice-models",
  "exe-packs",
  "toolkit",
  "runners",
  "init-runtime",
  "registry",
  "stamps",
  "training",
  "owner",
]);

/**
 * The phase a broken row belongs to: its own `phase`, else its id, notice id or name; "" when it cannot be told. The
 * setup-python phases come from the notice id and name as ever; a row with a stable `id` (rowIdOf) also places the rows
 * that never were a setup-python phase (the service, the toolchain, the owner's own). Pure.
 */
function repairPhaseOf(row) {
  if (!row) return "";
  if (PHASES.includes(row.phase)) return row.phase;
  const rid = String(row.id || "").toLowerCase();
  if (rid === "ollama-running") return "service";
  if (/^(disk|port-|winget$|shell-path$|long-paths$|folder-location$)/.test(rid)) return "owner";
  if (/^(node|npm|git|powershell|ffmpeg|tesseract|vc-)/.test(rid)) return "toolchain";
  const id = String(row.noticeId || "").toLowerCase();
  const name = String(row.name || "");
  // The CUDA 12 and 13 libraries and the GPU builds of ONNX Runtime are the gpu-libs phase (setup step 5): the runtimes
  // phase installs none of them, so a repair that ran only `--phase runtimes` would leave the row open.
  if (
    /^CUDA (12|13) libraries/.test(name) ||
    /^(package:)?(cuda(13)?-libs|onnxruntime-(gpu|directml)|gpu-smoke)$/.test(id)
  )
    return "gpu-libs";
  if (/^Chat model in Ollama/.test(name) || /^(ollama-models?|voice-twin)/.test(id))
    return "ollama-models";
  if (/^(llamacpp-runtime|ollama|ollama-setup|ollama-update)$/.test(id)) return "engines";
  if (/^(package:)?voice-runtime/.test(id)) return "voice-runtimes";
  if (/^(vad|smart-turn|turn|wake|denoise|punct|hindi-punct|voice-pack|pack-)/.test(id))
    return "voice-packs";
  // The small voice packs setup lists as `voice:<id>` (the helpers, the denoisers, the Hindi punctuation model, the
  // speaker model and the Lekhani files) are the voice-packs phase, not the ears and voices of voice-models.
  if (
    /^voice:(silero-vad|smart-turn|wake-embed|hindi-punct|denoise-[\w-]+|speaker-[\w-]+|lekhani-[\w-]+)$/.test(
      id,
    )
  )
    return "voice-packs";
  if (/^(stt|tts|moonshine|voice|hindi-ear|hinglish|stream-ear|supertonic)/.test(id))
    return "voice-models";
  if (/^(bge|recall|chroma|qwen3-4b|friday-core|chat-gguf|core)/.test(id)) return "local-models";
  return "";
}

/**
 * What a repair of broken model rows runs: the rows that are not a planned skip, and the `--phase` argument of
 * setup-python.cjs that names only the broken phases (so step 11 no longer re-runs the whole block). No argument (the whole
 * block, as before) when setup-python.cjs does not take --phase yet, or when a row cannot be placed in a phase.
 * `pythonBroken`: a Python package row is broken too, so the runtimes phase runs first. Pure.
 */
function modelRepair(rows, { supportsPhase = false, pythonBroken = false } = {}) {
  const broken = (Array.isArray(rows) ? rows : []).filter((row) => row && !isIntentional(row));
  const phases = new Set(pythonBroken ? ["runtimes"] : []);
  let known = true;
  for (const row of broken) {
    const phase = repairPhaseOf(row);
    // only a setup-python phase can be named in `--phase`; any other place leaves the whole block as before
    if (REPAIR_PHASES.includes(phase)) phases.add(phase);
    else known = false;
  }
  const ordered = REPAIR_PHASES.filter((phase) => phases.has(phase));
  return {
    broken,
    phases: known ? ordered : [],
    args: supportsPhase && known && ordered.length ? ["--phase", ordered.join(",")] : [],
  };
}

/**
 * The one repair call step 11 makes for the Python environment and the local models: `{ count, phases, args }`, or null
 * when nothing is broken, so setup-python.cjs is not started at all. The rows are the broken Python package rows and the
 * broken model rows (a planned skip is never broken; off Windows the model rows are left alone). Pure.
 */
function pythonRepairStep({
  brokenPython = [],
  brokenModels = [],
  win = false,
  supportsPhase = false,
  pipStopOpen = false,
} = {}) {
  // pip stopped at its 30 minute limit in step 4: a repair would spend another half hour on the same slow line.
  if (pipStopOpen) return null;
  const python = Array.isArray(brokenPython) ? brokenPython : [];
  const models = win
    ? modelRepair(brokenModels, { pythonBroken: python.length > 0, supportsPhase })
    : null;
  if (!python.length && !(models && models.broken.length)) return null;
  const repair = models || modelRepair([], { pythonBroken: true, supportsPhase });
  return { count: python.length + repair.broken.length, phases: repair.phases, args: repair.args };
}

/** The line that ends step 4 when pip hit its limit, and that a repair prints instead of starting pip again. Pure. */
function continueLaterLine() {
  return `${PREFIX} continue later: pip stopped after 30 min at step 4; run npm run setup again, it continues at step 4`;
}

/**
 * The one line of a report-only run (step 11 of setup: no --fix) when something is open: nothing was downloaded or
 * installed, and which command finishes the open items (`npm run setup` while pip's stop is open, else `npm run doctor`).
 * Empty when nothing is open or when --fix already ran the repair. Pure.
 */
function reportOnlyLine({ open = 0, fix = false, pipStopOpen = false } = {}) {
  if (fix || !(open > 0)) return "";
  const command = pipStopOpen ? "npm run setup" : "npm run doctor";
  return `${PREFIX} report only, nothing was downloaded or installed here: ${open} open item(s); to finish them run ${command}`;
}

/**
 * The line step 11 prints when there was nothing to repair: how long ago the phases were verified (the oldest stamp of a
 * phase inside `minutes`, default 360), or `checked just now` when no phase left a fresh stamp. `stamps` is
 * verified-stamp.readStamps. Pure.
 */
function repairIdleLine(stamps = {}, { now = Date.now(), minutes = 360 } = {}) {
  const ages = REPAIR_PHASES.map((name) => {
    const at = Date.parse(stamps && stamps[name] ? stamps[name].at : "");
    return Number.isFinite(at) ? Math.floor((now - at) / 60000) : -1;
  }).filter((age) => age >= 0 && age <= minutes);
  const when = ages.length ? `verified ${Math.max(...ages)} min ago` : "checked just now";
  return `${PREFIX} ok  repair  nothing to repair (${when})`;
}

/** True when the source text of setup-python.cjs takes `--phase` (the repair then names the phases it needs). */
function setupPythonSupportsPhase(text) {
  return /["']--phase["']/.test(String(text || ""));
}

/* ------------------------------------------------------------------------------------------ rows as data */

const GROUP_PHASES = Object.freeze({
  "node-deps": "deps",
  "electron-binary": "electron",
  toolchain: "toolchain",
  "python-runtime": "runtimes",
  "python-packages": "runtimes",
  "agent-toolkit": "toolkit",
  "local-models": "local-models",
  training: "training",
});

/** The setup step (`Step N of 11`) that installs what a phase repairs; a phase no step owns has none. */
const STEP_OF_PHASE = Object.freeze({
  deps: 1,
  electron: 1,
  toolchain: 2,
  toolkit: 3,
  runtimes: 4,
  "voice-runtimes": 4,
  "gpu-libs": 5,
  engines: 6,
  service: 6,
  "ollama-models": 7,
  "local-models": 7,
  "voice-packs": 8,
  "voice-models": 8,
  "exe-packs": 9,
  training: 10,
});

/** The stable id of a row whose name is fixed. */
const ROW_IDS = Object.freeze({
  "Node.js": "node",
  npm: "npm",
  "Shell PATH (cmd.exe)": "shell-path",
  "Python .venv (FRIDAY runtime)": "python-runtime",
  Python: "python",
  "pip (in .venv)": "pip",
  "Python core imports": "python-core-imports",
  "SQLite (python sqlite3 module)": "sqlite",
  "Offline wheelhouse in the Setup EXE": "wheelhouse",
  Git: "git",
  PowerShell: "powershell",
  "FRIDAY folder location": "folder-location",
  "Free disk space": "disk",
  "Windows long paths": "long-paths",
  "winget (App Installer)": "winget",
  "Electron package + dependencies": "electron-package",
  "Build tools (vite, electron-builder)": "build-tools",
  "Electron binary": "electron-binary",
  "Electron binary runnable": "electron-runnable",
  "Installer tools (NSIS)": "nsis",
  "Windows SDK signtool": "signtool",
  "Ollama (local models)": "ollama",
  "This PC's setup plan": "setup-plan",
  "This PC since setup": "setup-changed",
  "Speech and chat models": "models-summary",
  "Speech model: English streaming (Moonshine)": "voice:moonshine-en",
  "ONNX Runtime build (cpu, gpu, directml)": "onnx-runtime",
  "llama.cpp backend (cuda, vulkan, cpu)": "llama-backend",
  FFmpeg: "ffmpeg",
  "Tesseract OCR": "tesseract",
  "Tesseract language: English (eng)": "tesseract-eng",
  "Tesseract language pack: Hindi (hin)": "tesseract-hin",
  "Visual C++ 2015-2022 Redistributable": "vc-redist",
  "Visual C++ runtime version": "vc-runtime-version",
  "NVIDIA GPU / CUDA": "gpu-cuda",
  "Vulkan runtime (vulkan-1.dll)": "vulkan",
  "CUDA 12 libraries (cuBLAS, cuDNN)": "cuda-libs",
  "GPU speech proof (speech model on CUDA)": "gpu-speech-proof",
});

const idSlug = (text) =>
  String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9:._+]+/g, "-")
    .replace(/^-+|-+$/g, "");

/**
 * The stable id of a check row (`node`, `electron-binary`, `model:ollama:<tag>`, `voice:<id>`, `pack:<id>`,
 * `python:<package>`, `tool:<id>`, ...): its own `id`, else the one of its name, else one made from the notice id or the
 * name. The engine matches rows by this id and by `phase`. Pure.
 */
function rowIdOf(check) {
  if (!check) return "";
  if (check.id) return String(check.id);
  const name = String(check.name || "");
  if (ROW_IDS[name]) return ROW_IDS[name];
  const chat = /^Chat model in Ollama: (.+)$/.exec(name);
  if (chat) return `model:ollama:${idSlug(chat[1])}`;
  const pkg = /^Python package: ([^( ]+)/.exec(name);
  if (pkg) return `python:${idSlug(pkg[1])}`;
  const key = idSlug(check.noticeId || "");
  if (key) {
    if (check.group === "agent-toolkit") return `tool:${key}`;
    if (check.group === "local-models") {
      const phase = repairPhaseOf({ noticeId: check.noticeId, name });
      if (phase === "voice-models") return `voice:${key}`;
      if (phase === "voice-packs") return `pack:${key}`;
      return `model:${key}`;
    }
    return key;
  }
  return idSlug(name) || "row";
}

/** The phase of a check row: its own, the id and notice id, then its group, else the owner's. */
function envPhaseOf(check) {
  if (!check) return null;
  const withId = { ...check, id: rowIdOf(check) };
  if (PHASES.includes(withId.phase)) return withId.phase;
  const rid = withId.id;
  if (rid === "onnx-runtime" || rid === "cuda-libs") return "gpu-libs";
  if (rid === "wheelhouse") return "exe-packs";
  if (rid === "electron-package") return "deps";
  if (/^(setup-changed|gpu-cuda|vulkan)$/.test(rid)) return "owner";
  const placed = repairPhaseOf(withId);
  if (placed) return placed;
  if (GROUP_PHASES[check.group]) return GROUP_PHASES[check.group];
  return check.owner === true || check.warn === true ? "owner" : null;
}

const WHERE_ELSE = "FRIDAY > Install Manager / Models";
const pyPhase = (phase) => `node scripts/setup-python.cjs --phase ${phase}`;

/** The exact command (or owner action) of a phase: what a row whose own fix is the circular "npm run doctor" gets. */
function phaseCommand(phase, { win = process.platform === "win32" } = {}) {
  switch (phase) {
    case "deps":
      return "npm ci";
    case "toolchain":
      return win
        ? "powershell -NoProfile -ExecutionPolicy Bypass -File scripts\\setup-windows.ps1 -ToolchainOnly"
        : "npm run setup";
    case "electron":
      return "node scripts/ensure-electron.cjs";
    case "runtimes":
    case "gpu-libs":
    case "engines":
    case "ollama-models":
    case "local-models":
    case "voice-runtimes":
    case "voice-packs":
    case "voice-models":
      return pyPhase(phase);
    case "service":
      return "ollama serve";
    case "exe-packs":
      return "node scripts/stage-toolchain.cjs";
    case "toolkit":
      return "node scripts/prefetch-toolkit.cjs --no-update";
    case "runners":
      return "node scripts/runners-status.cjs --update";
    case "init-runtime":
      return "node scripts/init-runtime.cjs";
    case "registry":
      return "node scripts/env-registry.cjs repair";
    case "training":
      return "node scripts/setup-training.cjs";
    default:
      return `finish it in ${WHERE_ELSE}`;
  }
}

/** The row's own repair text, unless that is the circular "npm run doctor": then the exact command of its phase. */
function exactFix(check, phase, options) {
  const own = String((check && check.fix) || "").trim();
  if (own && !/^npm run doctor\b/i.test(own)) return own;
  return phaseCommand(phase, options);
}

/**
 * One check row as the data the fix engine reads (`check-environment --json`): id, name, group, phase, required,
 * blocker, ok, intentional, skipped (why it is not asked of this run, or left out by the plan), found, want, fix (the
 * exact command or owner action), owner (only the owner can finish it) and setupStep. Pure.
 */
function envRow(check, { win = process.platform === "win32", skipReason } = {}) {
  const id = rowIdOf(check);
  const phase = envPhaseOf(check);
  const intentional = check.intentional === true;
  const left = intentional || (check.ok === true && Boolean(check.info || check.skipped));
  const notAsked =
    check.ok !== true && !intentional && check.required !== true && check.warn !== true;
  const skipped = left
    ? String(check.found || "left out by the plan")
    : notAsked
      ? String(
          check.skip ||
            (typeof skipReason === "function" ? skipReason(check) : "not asked of this run"),
        )
      : null;
  const text = (value) => (value === undefined || value === null ? null : String(value));
  const open = check.ok !== true && !intentional;
  return {
    id,
    name: String(check.name || id),
    group: check.group ? String(check.group) : null,
    phase,
    required: check.required === true,
    blocker: check.blocker === true,
    ok: check.ok === true,
    intentional,
    skipped,
    found: text(check.found),
    want:
      text(check.want) && String(check.want).replace(/ \(newer compatible releases pass\)$/, ""),
    fix: open ? exactFix(check, phase, { win }) : null,
    owner: check.owner === true || phase === "owner",
    setupStep: id === "node" || id === "npm" ? 1 : (STEP_OF_PHASE[phase] ?? null),
  };
}

/**
 * The whole `--json` document: `{ schema, at, platform, counts, rows }`. Ids are made unique (a repeat gets `-2`);
 * `counts` read the rows: ok (fine and asked), blockers and notices (open rows), skipped (left out or not asked). Pure.
 */
function envDocument(checks, { at = new Date(), platform = process.platform, ...options } = {}) {
  const seen = new Map();
  const rows = (Array.isArray(checks) ? checks : []).filter(Boolean).map((check) => {
    const row = envRow(check, options);
    const n = (seen.get(row.id) || 0) + 1;
    seen.set(row.id, n);
    return n > 1 ? { ...row, id: `${row.id}-${n}` } : row;
  });
  const open = rows.filter((r) => !r.ok && !r.intentional && !r.skipped);
  return {
    schema: 1,
    at: (at instanceof Date ? at : new Date(at)).toISOString(),
    platform,
    counts: {
      ok: rows.filter((r) => r.ok && !r.skipped && !r.intentional).length,
      blockers: open.filter((r) => r.blocker).length,
      notices: open.filter((r) => !r.blocker).length,
      skipped: rows.filter((r) => r.intentional || r.skipped).length,
    },
    rows,
  };
}

/* ------------------------------------------------------------------------------------------------ window graphics */

/** How old the app's graphics record may be before the CLI says so (the app rewrites it whenever the answer changes). */
const GRAPHICS_STALE_DAYS = 30;
const GRAPHICS_RETRY_HINT =
  "open FRIDAY > Doctor > Window graphics > Try the graphics card again (it forgets the fault and re-tests the card)";

/** The Windows adapter list when the app never wrote a record: `Win32_VideoController` rows, as `{ name, driver, ramGb }`. */
function probeVideoController({ run = spawnSync, platform = process.platform } = {}) {
  if (platform !== "win32") return null;
  try {
    const result = run(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,AdapterRAM,Status | ConvertTo-Json -Compress",
      ],
      { encoding: "utf8", timeout: 8000, windowsHide: true },
    );
    if (!result || result.status !== 0 || !String(result.stdout || "").trim()) return null;
    const data = JSON.parse(String(result.stdout).trim());
    const rows = (Array.isArray(data) ? data : [data]).filter((r) => r && r.Name);
    return rows.map((r) => ({
      name: String(r.Name),
      driver: String(r.DriverVersion || ""),
      ramGb:
        Number(r.AdapterRAM) > 0 ? Math.round((Number(r.AdapterRAM) / 1024 ** 3) * 10) / 10 : null,
      status: String(r.Status || ""),
    }));
  } catch {
    return null;
  }
}

/**
 * The Doctor row "Window graphics" for the CLI. `record` is what the app wrote on its last `gpu-info-update`
 * (electron/gpu-status.cjs `statusRecord`); with none, `adapters` is the `probeVideoController` answer and the row only
 * lists the cards (the CLI cannot see how Chromium draws). A driver fault or a software window is a warning that points
 * at the in-app action. Pure; `nowMs` is injected.
 */
function graphicsRow({ record = null, adapters = null, nowMs = Date.now() } = {}) {
  const base = {
    id: "window-graphics",
    name: "Window graphics",
    required: false,
    warn: true,
    owner: true,
    group: "toolchain",
    want: "the window drawn on the graphics card (software drawing is slower and uses the CPU)",
    fix: GRAPHICS_RETRY_HINT,
  };
  if (record && typeof record === "object") {
    const fb = record.fallback || null;
    const faulted = Boolean(
      record.softwareMode || (fb && (fb.mode === "software" || fb.held || fb.strikes > 0)),
    );
    const software = record.accelerated === false;
    const at = Date.parse(record.at || "");
    const stale = Number.isFinite(at) && nowMs - at > GRAPHICS_STALE_DAYS * 24 * 3600 * 1000;
    const cards =
      Array.isArray(record.adapters) && record.adapters.length
        ? record.adapters.map((a) => `${a.vendor} ${a.device}`.trim()).join(" + ")
        : record.adapter
          ? `${record.adapter.vendor} ${record.adapter.device}`.trim()
          : "";
    const found = [
      record.text || "graphics status recorded",
      cards && !String(record.text || "").includes(cards) ? `cards: ${cards}` : "",
      fb && fb.strikes > 0 ? `${fb.strikes} driver fault(s) remembered` : "",
      stale
        ? `last seen ${record.at} (older than ${GRAPHICS_STALE_DAYS} days; open FRIDAY to refresh)`
        : "",
    ]
      .filter(Boolean)
      .join(" | ");
    return { ...base, ok: !(software || faulted), found };
  }
  if (Array.isArray(adapters) && adapters.length) {
    const list = adapters
      .map((a) => `${a.name}${a.driver ? ` (driver ${a.driver})` : ""}`)
      .join(" + ");
    const bad = adapters.some((a) => a.status && !/^ok$/i.test(a.status));
    return {
      ...base,
      ok: !bad,
      found: `${list}; FRIDAY has not recorded how the window is drawn yet (open FRIDAY once)`,
    };
  }
  return {
    ...base,
    ok: true,
    skipped: true,
    found: "not checked: FRIDAY has not run yet and this PC has no Windows adapter list",
  };
}

/**
 * The row "Ollama is installed but nothing answers on 127.0.0.1:11434". `installed` and `answers` come from the caller
 * (a probe it can replace), so this is pure. null when Ollama is not installed (its own row says so).
 */
function ollamaServiceRow({ installed = false, answers = false, required = true } = {}) {
  if (!installed) return null;
  return {
    id: "ollama-running",
    name: "Ollama service (127.0.0.1:11434)",
    required,
    group: "local-models",
    ok: Boolean(answers),
    found: answers ? "answering" : "not running (nothing answers on 127.0.0.1:11434)",
    want: "the Ollama service answering on 127.0.0.1:11434",
    fix: "ollama serve",
    url: "https://ollama.com/download",
  };
}

/** The row "a port FRIDAY needs is free": held by `holder` (a program name) or by one nobody can name. Pure. */
function portRow({ port, held = false, holder = "", name = "kernel", own = false } = {}) {
  const who = String(holder || "").trim();
  // FRIDAY's own running kernel on its port is the expected state of a PC where the app is open, never a warning.
  if (held && own) {
    return {
      id: `port-${name}`,
      name: `Port ${port} (FRIDAY ${name})`,
      required: false,
      warn: true,
      owner: true,
      group: "toolchain",
      ok: true,
      found: `FRIDAY ${name} running`,
      want: `${port} free for the FRIDAY ${name}`,
      url: "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT",
    };
  }
  return {
    id: `port-${name}`,
    name: `Port ${port} (FRIDAY ${name})`,
    required: false,
    warn: true,
    owner: true,
    group: "toolchain",
    ok: !held,
    found: held ? who || "another program" : "free",
    want: `${port} free for the FRIDAY ${name}`,
    fix: `close ${who || "the program that holds the port"}, then run the check again`,
    url: "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT",
  };
}

/** True when something on this PC answers on host:port (a TCP connect; with `urlPath` an HTTP GET below 500). */
function localAnswersSync(port, { host = "127.0.0.1", urlPath = "", run = spawnSync } = {}) {
  const code = urlPath
    ? 'const r=require("node:http").get({host:process.env.FRIDAY_PROBE_HOST,port:+process.env.FRIDAY_PROBE_PORT,path:process.env.FRIDAY_PROBE_PATH,timeout:1500},(x)=>{x.resume();process.exit(x.statusCode<500?0:1)});r.on("error",()=>process.exit(1));r.on("timeout",()=>process.exit(1))'
    : 'const s=require("node:net").connect({host:process.env.FRIDAY_PROBE_HOST,port:+process.env.FRIDAY_PROBE_PORT});s.setTimeout(1500);s.on("connect",()=>process.exit(0));s.on("error",()=>process.exit(1));s.on("timeout",()=>process.exit(1))';
  try {
    const r = run(process.execPath, ["-e", code], {
      timeout: 4000,
      windowsHide: true,
      env: {
        ...process.env,
        FRIDAY_PROBE_HOST: host,
        FRIDAY_PROBE_PORT: String(port),
        FRIDAY_PROBE_PATH: urlPath,
      },
    });
    return r.status === 0;
  } catch {
    return false;
  }
}

/** True when the program on host:port is FRIDAY's own kernel: its /health answers ok with the data folder and the model list. */
function fridayKernelAnswersSync(port, { host = "127.0.0.1", run = spawnSync } = {}) {
  const code =
    'const r=require("node:http").get({host:process.env.FRIDAY_PROBE_HOST,port:+process.env.FRIDAY_PROBE_PORT,path:"/health",timeout:1500},(x)=>{let b="";x.setEncoding("utf8");x.on("data",(c)=>{if(b.length<65536)b+=c});x.on("end",()=>{try{const j=JSON.parse(b);process.exit(x.statusCode===200&&j.ok===true&&typeof j.data_dir==="string"&&Array.isArray(j.models)?0:1)}catch{process.exit(1)}})});r.on("error",()=>process.exit(1));r.on("timeout",()=>process.exit(1))';
  try {
    const r = run(process.execPath, ["-e", code], {
      timeout: 4000,
      windowsHide: true,
      env: { ...process.env, FRIDAY_PROBE_HOST: host, FRIDAY_PROBE_PORT: String(port) },
    });
    return r.status === 0;
  } catch {
    return false;
  }
}

/** The program that listens on `port` as `name (pid N)`, or "" when it cannot be told (best effort, never throws). */
function portHolderSync(port, { platform = process.platform, run = spawnSync } = {}) {
  const read = (cmd, args) => {
    try {
      const r = run(cmd, args, { encoding: "utf8", timeout: 5000, windowsHide: true });
      return r.status === 0 ? String(r.stdout || "") : "";
    } catch {
      return "";
    }
  };
  if (platform === "win32") {
    const line = read("netstat", ["-ano", "-p", "tcp"])
      .split(/\r?\n/)
      .find((l) => new RegExp(`:${port}\\s+\\S+\\s+LISTENING\\s+\\d+`, "i").test(l));
    const pid = line && /(\d+)\s*$/.exec(line.trim());
    if (!pid) return "";
    const first = /^"([^"]+)"/.exec(
      read("tasklist", ["/FI", `PID eq ${pid[1]}`, "/FO", "CSV", "/NH"]).trim(),
    );
    return first ? `${first[1]} (pid ${pid[1]})` : `pid ${pid[1]}`;
  }
  const user = /\(\("([^"]+)",pid=(\d+)/.exec(read("ss", ["-ltnpH", `sport = :${port}`]));
  return user ? `${user[1]} (pid ${user[2]})` : "";
}

/**
 * `--fix` is the engine's call: runs `engine.runFixes(rows, ctx, deps)` once, prints its closing table when it has rows,
 * then checks again once without `--fix` through `rerun(args)` (the no-loop rule: a repair never repeats itself). Returns
 * the exit code of that check, or 130 when the engine was stopped with Ctrl+C. Never throws.
 */
async function fixThroughEngine({
  engine,
  rows,
  ctx = {},
  deps = {},
  args = [],
  rerun,
  log = console.log,
}) {
  try {
    const ledger = await engine.runFixes(rows, ctx, deps);
    if (ledger && Array.isArray(ledger.rows) && ledger.rows.length && engine.closingTable) {
      log("");
      log(engine.closingTable(ledger, { width: Number(ctx.width) || undefined }));
    }
    log("");
    log(`${PREFIX} repair finished - checking again ...`);
  } catch (error) {
    if (error && error.exitCode === 130) return 130;
    log("");
    log(
      `${PREFIX} repair failed (${String((error && error.message) || error).slice(0, 160)}) - checking again ...`,
    );
  }
  const code = rerun(args.filter((arg) => arg !== "--fix"));
  return Number.isInteger(code) ? code : 1;
}

/* ------------------------------------------------------------------------------------ planned-skip helper */

/** True for an item the setup plan left out on purpose (`state: "skipped-by-plan"`, or `skippedByPlan` / `intentional`). */
const skippedByPlan = (item) =>
  item?.state === "skipped-by-plan" || item?.skippedByPlan === true || item?.intentional === true;

/* --------------------------------------------------------------------------------------- what the plan left out */

/**
 * The ONE answer to "did the setup plan leave this model out on purpose?", as `Map(id -> reason)`. It reads, in this
 * order, the plan setup itself recorded (`record`: <root>/runtime/setup-plan.json, its `Skipped` rows or any row with
 * `state: "skipped-by-plan"`), the live plan (`planData.skipped`, scripts/prefetch-models.cjs --plan --json) and the live
 * voice plan (`voicePlan`: electron/voice-weights.cjs voiceInstallPlan, its `blocked` sizes and skipped items). The first
 * reason for an id wins, so the record setup followed beats a later reading of a PC whose free video memory moved.
 * A model in this map is never "missing": it is INFO "skipped by the plan: <reason>". Pure.
 */
function planSkipMap({ record, planData, voicePlan } = {}) {
  const out = new Map();
  const put = (id, reason) => {
    if (typeof id !== "string" || !id || out.has(id)) return;
    out.set(id, String(reason || "left out by the setup plan"));
  };
  for (const row of Array.isArray(record?.table) ? record.table : []) {
    if (row && (row.item === "Skipped" || row.state === "skipped-by-plan"))
      put(row.choice ?? row.id, row.why ?? row.reason);
  }
  // The plan's `decisions` (what this PC does not get and why) are the data; `skipped` is the older name of the same list.
  for (const row of Array.isArray(record?.decisions) ? record.decisions : [])
    put(row?.id, row?.reason);
  for (const list of [planData?.decisions, planData?.skipped])
    for (const row of Array.isArray(list) ? list : []) put(row?.id, row?.reason);
  for (const row of Array.isArray(voicePlan?.blocked) ? voicePlan.blocked : [])
    put(row?.id, row?.reason);
  for (const list of [voicePlan?.items, voicePlan?.extras, voicePlan?.optionalItems])
    for (const row of Array.isArray(list) ? list : [])
      if (row?.state === "skipped") put(row.id, row.reason);
  if (voicePlan?.streamEar?.state === "skipped")
    put(voicePlan.streamEar.id, voicePlan.streamEar.reason);
  return out;
}

/** The text of a row for a model this PC does not get: the reason alone (the row itself is never printed). */
const planSkippedFound = (reason) => String(reason).slice(0, 160);

/* --------------------------------------------------------------------------- run counts and optional groups */

/**
 * What an environment pass found, as real counts: `ready` rows that pass, `skipped` rows left out (informational, off on
 * this run, or skipped by the plan) and `open` rows that are not fine and not left out on purpose. `leftOut` names them.
 */
function environmentCounts(checks) {
  const list = (Array.isArray(checks) ? checks : []).filter(Boolean);
  const leftOut = list.filter((c) =>
    c.ok ? Boolean(c.info || c.skipped || c.intentional) : isIntentional(c),
  );
  return {
    ready: list.filter((c) => c.ok).length - leftOut.filter((c) => c.ok).length,
    skipped: leftOut.length,
    open: list.filter((c) => !c.ok && !isIntentional(c) && c.required).length,
    leftOut,
  };
}

/** The passing line of the environment check: "N ready" once a row is not part of this PC, else "all N components pass". */
function environmentPassLine(counts, total) {
  return counts && counts.skipped ? `${counts.ready} ready` : `all ${total} components pass`;
}

const OPTIONAL_GROUP_SWITCH = {
  candidates: "FRIDAY_SETUP_CANDIDATES",
  training: "FRIDAY_SETUP_TRAINING",
};
const switchedOn = (env, name) => /^(1|true|yes|on)$/i.test(String((env || {})[name] || ""));
/** Candidates are opt-in; the training kit is a default (Lite kit everywhere), off only with FRIDAY_SETUP_TRAINING=0. */
const groupCounts = (env, group) =>
  group === "training"
    ? !/^(0|false|no|off)$/i.test(String((env || {})[OPTIONAL_GROUP_SWITCH.training] || "").trim())
    : switchedOn(env, OPTIONAL_GROUP_SWITCH[group]);

/**
 * The optional group an open item belongs to: "candidates" (models/candidates, a catalog id of voice-pins CANDIDATES, a
 * "(candidate)" label) or "training" (<root>/training/envs), else "".
 */
function optionalGroupOf(entry) {
  if (!entry) return "";
  const id = String(entry.id || "");
  const text = `${id} ${entry.label || ""} ${entry.installManagerId || ""}`;
  if (/(^|[\s:_-])training([\s:_-]|$)/i.test(text)) return "training";
  let known = [];
  try {
    known = Object.keys(require("./electron-module.cjs").load("voice-pins.cjs").CANDIDATES || {});
  } catch {
    known = [];
  }
  const last = id.slice(id.lastIndexOf(":") + 1);
  if (/candidate/i.test(text) || known.includes(last)) return "candidates";
  return "";
}

/** The items that count in Doctor: a candidate item is dropped while its switch is off, a training-kit item when it is turned off (never a NOTICE). */
function withoutOptionalGroups(entries, env = process.env) {
  return (Array.isArray(entries) ? entries : []).filter((entry) => {
    const group = optionalGroupOf(entry);
    return !group || groupCounts(env, group);
  });
}

module.exports = {
  setupPendingValue,
  setupPendingRow,
  STEP_OF_PHASE,
  environmentCounts,
  environmentPassLine,
  optionalGroupOf,
  withoutOptionalGroups,
  CORE_DISK_FACTOR,
  CORE_DISK_RESERVE_BYTES,
  HUGGING_FACE,
  PYPI_HOSTS,
  WINGET_HOST,
  sourceHost,
  sourceHosts,
  jobHosts,
  toolHosts,
  reachEnabled,
  probeHost,
  probeHosts,
  reachSync,
  sourcesLine,
  parseTesseractLangs,
  tesseractLanguages,
  parseOrtProbe,
  probeOrt,
  ortRow,
  ortMismatch,
  vcRedistRow,
  wrongPlaceRow,
  vcRuntimeVersion,
  destinationRow,
  llamaBackendRow,
  LLAMA_CPP_URL,
  jobSourceUrl,
  llamaServerProblem,
  setupChangedRow,
  orderSources,
  huggingFaceDown,
  noticeIdOf,
  DISK_NEED_GB,
  diskRow,
  freeBytesSync,
  compareVersions,
  parseRequirement,
  requirementSatisfied,
  markerApplies,
  legacyNoticeIds,
  classifyChecks,
  isIntentional,
  REPAIR_PHASES,
  PHASES,
  repairPhaseOf,
  rowIdOf,
  envPhaseOf,
  phaseCommand,
  exactFix,
  envRow,
  envDocument,
  ollamaServiceRow,
  graphicsRow,
  probeVideoController,
  GRAPHICS_RETRY_HINT,
  portRow,
  localAnswersSync,
  fridayKernelAnswersSync,
  portHolderSync,
  fixThroughEngine,
  modelRepair,
  pythonRepairStep,
  repairIdleLine,
  envFlag,
  reportOnlyLine,
  continueLaterLine,
  setupPythonSupportsPhase,
  planSkipMap,
  planSkippedFound,
  environmentExitCode,
  probeModules,
  venvPython,
  proxyVar,
  MODEL_LABELS,
  fileSizeProblem,
  pinSizeProblem,
  jobSizeProblem,
  hashFileSync,
  ENGINE_WANT,
  ENGINE_REPAIR,
  ollamaHolds,
  wheelhouseVersions,
  stagedWheelNames,
  wheelhouseMissingWheels,
  wheelhouseStaged,
  tessdataFolders,
  clipWords,
  tesseractHindi,
  userEnvValue,
  DIST_ALIASES,
  distNamesFor,
  installedVersionOf,
  checkRequirements,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === "--probe") {
    // The same trust and proxy as the real downloads: the Windows store's roots and the Windows proxy.
    require("./net-env.cjs")
      .prepareNetworkEnv()
      .then(() => probeHosts(args.slice(1)))
      .then((answers) => {
        console.log(JSON.stringify(answers));
      });
  } else {
    console.error("usage: node scripts/doctor-probes.cjs --probe host [host ...]");
    process.exitCode = 2;
  }
}
