/**
 * Shared install and download decisions for the voice stack.
 * Install Manager, the speech installer, and the model downloader call this.
 * A pip package is never labelled Manual just because Python was missing.
 */

const fs = require("node:fs");
const path = require("node:path");
const netCause = require("./net-cause.cjs");
const { clipWords } = require("./vendor-sources.cjs");

const CAUSES = {
  "no-python":
    "No supported Python interpreter was found, and the managed {series} runtime could not be created.",
  "no-pip": "Python is present but pip is missing in that interpreter.",
  network: "The download did not resolve a host. Check DNS, then retry.",
  tls: "The TLS check failed. Retry uses the system certificate store.",
  proxy: "A proxy refused the connection. Set the system proxy, then retry.",
  disk: "The disk does not have room for this step.",
  permission: "The interpreter cannot write its site-packages. Check the folder, then retry.",
  antivirus: "A security tool blocked the installer. Allow this Python, then retry.",
  wheel:
    "No compatible wheel is published for this Python. Retry uses the managed {series} runtime.",
  timeout: "The step timed out. Retry when the network is idle.",
  "import-failed": "The package step finished but the import check failed.",
  "vendor-manual": "This step stays with the vendor.",
  unknown: "The step failed.",
  ok: "Ready.",
};

/** The Python series FRIDAY takes now (toolchain-pack `pythonSeries`), or the plain word when the pack cannot be read. */
function seriesText() {
  try {
    const pack = require("./toolchain-pack.cjs");
    return `Python ${pack.pythonSeries()}`;
  } catch {
    return "Python";
  }
}

/** The floor of an interpreter: config/toolchain-versions.json `pythonMinimum`, else the shared last resort of toolchain-pack. */
function pythonFloor() {
  const pack = require("./toolchain-pack.cjs");
  try {
    const value = require("./resource-paths.cjs").readConfigJson(
      "toolchain-versions.json",
      {},
    ).value;
    const floor = value && typeof value === "object" ? String(value.pythonMinimum || "") : "";
    if (/^\d+\.\d+(\.\d+)?$/.test(floor)) return floor;
  } catch {
    /* the shared last resort below */
  }
  return pack.lastResort().pythonMinimum;
}

function explain(cause, detail) {
  const base = (CAUSES[cause] || CAUSES.unknown).replace("{series}", seriesText());
  const extra = String(detail || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(-180);
  if (!extra || cause === "vendor-manual" || cause === "ok") return base;
  return `${base} ${extra}`;
}

function classifyInstallLog(text) {
  const s = String(text || "");
  if (!s.trim()) return "unknown";
  if (/certificate verify failed|CERT_|SSL|TLS|unable to get local issuer/i.test(s)) return "tls";
  if (/proxy|407 Proxy|tunnel connection failed/i.test(s)) return "proxy";
  if (/timed out|timeout|ETIMEDOUT/i.test(s)) return "timeout";
  if (/No space left|ENOSPC|disk full/i.test(s)) return "disk";
  if (/antivirus|WinError 225|virus/i.test(s)) return "antivirus";
  if (/Access is denied|Permission denied|EPERM|EACCES|WinError 5/i.test(s)) return "permission";
  if (/No matching distribution|not a supported wheel|Could not find a version/i.test(s))
    return "wheel";
  if (
    /getaddrinfo|ENOTFOUND|Name or service not known|Temporary failure in name|EAI_AGAIN/i.test(s)
  )
    return "network";
  if (/No module named pip|pip is not installed/i.test(s)) return "no-pip";
  if (/No supported Python|Python was not found|not recognized as an internal/i.test(s))
    return "no-python";
  return "unknown";
}

function parts(value) {
  return String(value || "")
    .split(".")
    .map((piece) => Number(piece) || 0);
}

function versionAtLeast(version, floor) {
  const left = parts(version);
  const right = parts(floor);
  for (let i = 0; i < Math.max(left.length, right.length, 3); i += 1) {
    if ((left[i] || 0) !== (right[i] || 0)) return (left[i] || 0) > (right[i] || 0);
  }
  return true;
}

function pathUnsafe(file) {
  const value = String(file || "");
  if (!value) return true;
  if (value.length > 240) return true;
  return /[\u0000-\u001f]/.test(value);
}

function proveInterpreter(probe) {
  const version = String(probe?.version || "");
  const floor = String(probe?.floor || pythonFloor());
  if (!version) return { ok: false, cause: "no-python", reason: explain("no-python") };
  if (!versionAtLeast(version, floor)) {
    return {
      ok: false,
      cause: "no-python",
      reason: `Python ${version} is below the floor ${floor}.`,
    };
  }
  if (!probe?.hasPip) return { ok: false, cause: "no-pip", reason: explain("no-pip") };
  if (probe?.writable === false)
    return { ok: false, cause: "permission", reason: explain("permission") };
  if (pathUnsafe(probe?.exe)) {
    return {
      ok: false,
      cause: "permission",
      reason: "The interpreter path is too long or contains a broken character.",
    };
  }
  return { ok: true, cause: "ok", reason: `Python ${version} with pip can write site-packages.` };
}

/**
 * Manual is only a vendor step that has no pip package.
 * A missing interpreter is a failure with the real cause.
 */
function installOutcome(input) {
  if (input?.importOk) return { ok: true, phase: "Done", manual: false, cause: "ok", error: "" };
  if (input?.vendorOnly) {
    const error = String(input.vendorStep || explain("vendor-manual"));
    return { ok: false, phase: "Manual", manual: true, cause: "vendor-manual", error };
  }
  const cause =
    input?.cause || (!input?.pythonFound ? "no-python" : classifyInstallLog(input?.log));
  return {
    ok: false,
    phase: "Failed",
    manual: false,
    cause,
    error: explain(cause, input?.log),
  };
}

function blockedPip(manual) {
  return /does not install/i.test(String(manual || ""));
}

const MODEL_ORDER = ["large-v3", "large-v3-turbo", "medium", "small", "base", "tiny"];

function smallerModel(name) {
  const index = MODEL_ORDER.indexOf(name);
  if (index < 0) return "base";
  return MODEL_ORDER[Math.min(MODEL_ORDER.length - 1, index + 1)];
}

/**
 * The size this PC and this listening language can carry on Auto, or null when small (today's default) is right.
 * Memory is not a band here (every supported PC, 8 GB and up, listens with small, whose 0.8 GB fits the speech budget of an 8 GB PC, so there is no tiny or base tier by RAM); it never
 * steps UP past small: a larger size is slower, and only the owner's lock opens it. Plain English (en-US) is
 * heard as well by base on clean speech and about 2.4 times faster; Indian English, Hindi, Hinglish and auto keep small.
 */
function hardwareSize(input) {
  if (/^en-us\b/i.test(String(input?.language || "").replace(/_/g, "-"))) {
    return {
      model: "base",
      upgrade: null,
      reason: "English (US) is heard as well by base, and sooner",
    };
  }
  return null;
}

function bootModel(input) {
  const known = new Set(MODEL_ORDER);
  const requested = String(input?.requested || "auto");
  const locked = known.has(requested) ? requested : "";
  const elapsed = Number(input?.elapsedMs || 0);
  const budget = Number(input?.budgetMs || 0);
  const slow = Boolean(input?.failed) || (budget > 0 && elapsed > budget);
  if (locked) {
    if (slow) {
      return {
        model: smallerModel(locked),
        upgrade: null,
        reason: "load failed or ran past the budget, so a smaller model is used",
      };
    }
    return { model: locked, upgrade: null, reason: "the owner locked this size" };
  }
  if (slow) {
    return {
      model: input?.baseCached ? "base" : "tiny",
      upgrade: null,
      reason: "the first load was slow, so listening starts on a smaller model",
    };
  }
  // The plan of this PC (voice-weights budgetFor: large-v3-turbo on a verified CUDA card, small on the CPU, base on a weak one)
  // decides the size: the largest installed size that does not pass the plan, never a download of its own while one is
  // installed, and the planned size itself the moment it is on disk.
  const planned = String(input?.planned || "");
  if (known.has(planned) && Array.isArray(input?.installed)) {
    const order = MODEL_ORDER.slice().reverse(); // smallest to largest
    const at = order.indexOf(planned);
    const fits = order.filter(
      (size) => order.indexOf(size) <= at && input.installed.includes(size),
    );
    if (fits.length) {
      const best = fits[fits.length - 1];
      return {
        model: best,
        upgrade: best === planned ? null : planned,
        reason:
          best === planned
            ? `${planned} is the size this PC is planned for, and it is on disk`
            : `${best} is on disk and fits this PC; ${planned} is its planned size`,
      };
    }
    // Only a size above the plan is on disk: the nearest one listens now (a size on disk is never fetched again as a
    // smaller download), and the planned size stays the one to fetch when the owner asks.
    const above = order.filter(
      (size) => order.indexOf(size) > at && input.installed.includes(size),
    );
    if (above.length) {
      return {
        model: above[0],
        upgrade: planned,
        reason: `${above[0]} is on disk, so it listens now instead of downloading ${planned}`,
      };
    }
    // Nothing is on disk: listening starts on the quick size and the planned one follows.
    return {
      model: at > order.indexOf("base") ? "base" : planned,
      upgrade: at > order.indexOf("base") ? planned : null,
      reason: `${planned} is the planned size and is not on disk yet, so listening starts on a quick size`,
    };
  }
  const pick = withoutPlan(input);
  // No plan yet, but sizes on disk: the pick when it is installed, else the nearest installed size (at or below it
  // first, then the nearest larger one). Auto never downloads while a speech model is on disk.
  const installed = Array.isArray(input?.installed)
    ? MODEL_ORDER.filter((size) => input.installed.includes(size))
    : [];
  if (installed.length && !installed.includes(pick.model)) {
    const order = MODEL_ORDER.slice().reverse();
    const at = order.indexOf(pick.model);
    const have = order.filter((size) => installed.includes(size));
    const below = have.filter((size) => order.indexOf(size) < at);
    const stand = below.length ? below[below.length - 1] : have[0];
    return {
      model: stand,
      upgrade: pick.model,
      reason: `${stand} is on disk, so it listens now instead of downloading ${pick.model}`,
    };
  }
  return pick;
}

/** The Auto pick before any plan of this PC is known (memory, language and the two quick sizes on disk). */
function withoutPlan(input) {
  const hardware = hardwareSize(input);
  if (hardware) return hardware;
  if (input?.baseCached && !input?.smallCached) {
    return {
      model: "base",
      upgrade: "small",
      reason: "base is on disk, so listening starts now and small loads after",
    };
  }
  if (!input?.baseCached && !input?.smallCached) {
    return {
      model: "base",
      upgrade: "small",
      reason: "base loads first so listening starts sooner, then small",
    };
  }
  return { model: "small", upgrade: null, reason: "small is ready" };
}

/**
 * The speech model the setup load probe opens: the size the plan chose (the Auto size setup fetched), or the nearest
 * size that is on disk when that one is not. `weights` is voice-weights.cjs (injected so a test needs no Python);
 * `dir` is "" when no size is on disk, so the probe fails and setup writes its "not cached" notice for the planned size.
 */
function setupProbeModel({ planned, root, weights, exists = fs.existsSync }) {
  const wanted = Object.prototype.hasOwnProperty.call(weights.STT_CATALOG, String(planned))
    ? String(planned)
    : "small";
  const onDisk = weights.installedSizes(root, exists);
  const size = weights.nearestInstalled(wanted, onDisk) || wanted;
  return {
    size,
    dir: onDisk.includes(size) ? path.join(root, "cache", "stt", size) : "",
    catalogId: weights.STT_CATALOG[size],
  };
}

function loadBudgetMs(model) {
  if (model === "tiny" || model === "base") return 45000;
  if (model === "small") return 120000;
  return 180000;
}

/** The last `max` characters of `text` on one line, started at a whole word and marked with an ellipsis when cut. */
function tailWords(text, max) {
  const line = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (line.length <= max) return line;
  const tail = line.slice(-max);
  const space = tail.indexOf(" ");
  // Cut at a word start only when the first word was itself cut (the character before the tail is not a space).
  const whole = line[line.length - max - 1] === " ";
  return `...${whole || space < 0 ? tail : tail.slice(space + 1)}`;
}

function classifyDownloadError(text) {
  const s = String(text || "");
  if (/cancel/i.test(s)) {
    return { cause: "cancel", line: "The download was cancelled. The partial file can resume." };
  }
  // A refused redirect is permanent for this FRIDAY: the host moved the repository and only a newer FRIDAY knows the name.
  if (
    /sent the request on to another project|which is not an allowed host|non-https address/i.test(s)
  ) {
    return {
      cause: "redirect",
      line: "the model host sent the request on to another repository; FRIDAY does not follow it (a newer FRIDAY knows the new name)",
    };
  }
  const cause = netCause.classifyNetworkError(s);
  if (
    cause.kind === "unauthorized" ||
    cause.kind === "forbidden" ||
    /\bunauthorized\b|gated repo|HF auth/i.test(s)
  ) {
    return {
      cause: "hf-auth",
      line: "The model host refused the download. A gated file needs a token already on this PC.",
    };
  }
  if (/not allowlisted|source family/i.test(s)) {
    const host = (s.match(/(?:allowlisted:\s*|for\s+)([a-z0-9.-]+)/i) || [])[1] || "host";
    return { cause: "blocked", line: `blocked: ${host}` };
  }
  if (/checksum mismatch/i.test(s)) {
    return { cause: "checksum", line: "checksum mismatch" };
  }
  if (/not enough disk space/i.test(s)) {
    // The preflight in the downloader names the bytes it needs and the bytes that are free.
    return {
      cause: "disk",
      line: s
        .replace(/^.*?(not enough disk space)/i, "$1")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200),
    };
  }
  if (/ENOSPC|disk full|No space/i.test(s)) {
    return { cause: "disk", line: "disk full" };
  }
  if (cause.kind === "cert") {
    return {
      cause: "tls",
      line: "The certificate was not trusted by Node. Set NODE_USE_SYSTEM_CA=1 to use the Windows certificate store, then retry.",
    };
  }
  if (cause.kind === "tls")
    return { cause: "tls", line: "The TLS handshake failed. Retry the download." };
  if (cause.kind === "rate") {
    return { cause: "rate", line: "The model host is rate limiting this IP (429). Retry later." };
  }
  if (cause.kind === "notfound") {
    return { cause: "notfound", line: "The model host has no such file (404)." };
  }
  if (cause.kind === "proxy" || /\bproxy\b/i.test(s)) {
    return { cause: "proxy", line: "A proxy blocked the download." };
  }
  if (cause.kind === "dns") return { cause: "dns", line: "DNS did not resolve the model host." };
  if (cause.kind === "timeout") {
    return { cause: "timeout", line: "The download timed out. Resume keeps the partial file." };
  }
  if (cause.kind === "reset") {
    return { cause: "network", line: "The connection was reset. Resume keeps the partial file." };
  }
  if (cause.kind === "network") {
    return {
      cause: "network",
      line: `The connection failed (${tailWords(s, 120)}). Check the proxy, DNS and firewall; a PC is offline only when every host fails.`,
    };
  }
  if (cause.kind === "refused" || cause.kind === "ipv6") {
    return {
      cause: "offline",
      line: `${cause.label}; the host is unreachable from this PC (offline or blocked).`,
    };
  }
  if (/EPERM|EACCES|permission denied/i.test(s)) {
    return { cause: "path", line: "The cache path could not be written." };
  }
  return {
    cause: "network",
    line: clipWords(s, 240) || "The download failed.",
  };
}

function downloadSelfCheck(input) {
  if (!input?.writable)
    return { ok: false, cause: "path", line: "The cache folder is not writable." };
  const free = Number(input?.freeBytes);
  const need = Number(input?.needBytes || 0);
  if (Number.isFinite(free) && need > free) {
    return { ok: false, cause: "disk", line: "Not enough free disk for a test download." };
  }
  return { ok: true, cause: "ok", line: "A test download can start." };
}

function hfHostList(env) {
  const source = env || {};
  const custom = String(source.HF_ENDPOINT || source.HF_HUB_ENDPOINT || "").replace(/\/$/, "");
  const hosts = ["https://huggingface.co"];
  if (String(source.FRIDAY_HF_MIRROR || "") === "1") hosts.push("https://hf-mirror.com");
  if (/^https:\/\//i.test(custom)) hosts.unshift(custom);
  return hosts;
}

const INSTALL_PROBES = [
  ["no-interpreter", "no-python"],
  ["venv-missing", "no-python"],
  ["pip-failure", "no-pip"],
  ["proxy-block", "proxy"],
  ["tls-block", "tls"],
  ["package-without-model", "import-failed"],
  ["interrupted-download", "cancel"],
  ["model-timeout", "timeout"],
  ["worker-crash", "unknown"],
  ["permission-denied", "permission"],
  ["disk-full", "disk"],
  ["wheel-missing", "wheel"],
  ["antivirus-block", "antivirus"],
  ["tts-ok-stt-dead", "import-failed"],
];

function probeInstall(id) {
  const row = INSTALL_PROBES.find((item) => item[0] === id);
  const cause = row ? row[1] : "unknown";
  const downloadish = cause === "cancel" || cause === "timeout";
  const reason = downloadish ? classifyDownloadError(cause).line : explain(cause);
  return { id, cause, reason, manual: false };
}

module.exports = {
  explain,
  classifyInstallLog,
  proveInterpreter,
  installOutcome,
  blockedPip,
  bootModel,
  versionAtLeast,
  loadBudgetMs,
  setupProbeModel,
  classifyDownloadError,
  downloadSelfCheck,
  hfHostList,
  probeInstall,
  INSTALL_PROBES,
};
