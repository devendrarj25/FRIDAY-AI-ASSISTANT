/**
 * One download allowlist and one transfer state machine.
 * Remote bytes are HTTPS on an allowlisted host. Loopback HTTP stays for the
 * local daemon and for tests. A redirect off the list aborts.
 */
const fs = require("node:fs");
const path = require("node:path");
const resourcePaths = require("./resource-paths.cjs");
const { AsyncLocalStorage } = require("node:async_hooks");
const { boundedInit, fetchCompat } = require("./net-fetch.cjs");

// Fail closed when the allowlist file is missing. Loopback stays so the
// local daemon can still be reached. Doctor reports the degraded row.
const FALLBACK_HOSTS = {
  hosts: [],
  loopbackHttp: ["127.0.0.1", "localhost", "::1"],
};

function hostPolicy() {
  return (
    resourcePaths.readConfigJson("download-hosts.json", FALLBACK_HOSTS).value || FALLBACK_HOSTS
  );
}

const TRANSFER_STATUSES = [
  "not-installed",
  "queued",
  "downloading",
  "paused",
  "verifying",
  "installing",
  "installed",
  "active",
  "failed",
  "update-available",
];

function hostnameOf(value) {
  try {
    return new URL(String(value)).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
}

// The opt-in mirror is allowed by the owner's FRIDAY_HF_MIRROR=1, or for one call and everything it awaits (setup's
// single retry through the mirror), so no process-wide switch is flipped while other downloads run in parallel.
const optInScope = new AsyncLocalStorage();

function mirrorEnabled() {
  return optInScope.getStore() === true || String(process.env.FRIDAY_HF_MIRROR || "") === "1";
}

/** Runs `run` with the opt-in mirror host allowed for that call only; returns whatever `run` returns. */
function withOptInMirror(run) {
  return optInScope.run(true, run);
}

function hostMatches(host, rule) {
  const name = String(host || "")
    .toLowerCase()
    .replace(/\.$/, "");
  if (!name || !rule) return false;
  for (const exact of rule.hosts || []) {
    if (name === String(exact).toLowerCase()) return true;
  }
  for (const suffix of rule.suffixes || []) {
    const needle = String(suffix || "")
      .toLowerCase()
      .replace(/^\*\./, "");
    if (!needle) continue;
    if (name === needle || name.endsWith(`.${needle}`)) return true;
  }
  return false;
}

function familyFor(host, extraHosts = []) {
  const name = String(host || "")
    .toLowerCase()
    .replace(/\.$/, "");
  if (!name) return "";
  const policy = hostPolicy();
  if ((policy.loopbackHttp || []).includes(name)) return "loopback";
  if (
    mirrorEnabled() &&
    (policy.optInHosts || []).map((item) => String(item).toLowerCase()).includes(name)
  ) {
    return "opt-in";
  }
  for (const family of policy.families || []) {
    if (hostMatches(name, family)) return String(family.id || "");
  }
  const listed = new Set((policy.hosts || []).map((item) => String(item).toLowerCase()));
  for (const extra of extraHosts) {
    const extraHost = hostnameOf(extra) || String(extra || "").toLowerCase();
    if (extraHost) listed.add(extraHost);
  }
  if (listed.has(name)) return "listed";
  return "";
}

function allowedHostSet(extraHosts = []) {
  const set = new Set((hostPolicy().hosts || []).map((host) => String(host).toLowerCase()));
  for (const extra of extraHosts) {
    const host = hostnameOf(extra) || String(extra || "").toLowerCase();
    if (host) set.add(host);
  }
  return set;
}

/**
 * A host that serves anyone's files (a user-content site) or redirects anywhere (a link shortener) may list
 * `pathPrefixes[host]` in config/download-hosts.json: only those paths are accepted on it. A prefix that ends in "/"
 * covers its folder; any other entry names exactly one path. A host with no entry accepts every path.
 */
function pathAllowed(host, pathname) {
  const table = hostPolicy().pathPrefixes;
  const list = table && typeof table === "object" ? table[String(host).toLowerCase()] : undefined;
  if (list === undefined) return true;
  if (!Array.isArray(list) || !list.length) return false;
  const path = String(pathname || "/");
  return list.some((entry) => {
    const prefix = String(entry || "");
    if (!prefix.startsWith("/")) return false;
    return prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix;
  });
}

function assertAllowedUrl(raw, extraHosts = [], originFamily = "") {
  let parsed;
  try {
    parsed = new URL(String(raw));
  } catch {
    const error = new Error("invalid download url");
    error.code = "BAD_URL";
    throw error;
  }
  if (parsed.username || parsed.password) {
    const error = new Error("invalid download url");
    error.code = "BAD_URL";
    throw error;
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const loopback = (hostPolicy().loopbackHttp || []).includes(host);
  if (parsed.protocol === "http:" && loopback) {
    parsed.fridayFamily = "loopback";
    return parsed;
  }
  if (parsed.protocol !== "https:") {
    const error = new Error("only https downloads are allowed");
    error.code = "UNSAFE_URL";
    throw error;
  }
  const family = familyFor(host, extraHosts);
  if (!family) {
    const error = new Error(`host is not allowlisted: ${host}`);
    error.code = "OFF_ALLOWLIST";
    throw error;
  }
  if (!pathAllowed(host, parsed.pathname)) {
    const error = new Error(`path is not allowed on ${host}: ${parsed.pathname.slice(0, 80)}`);
    error.code = "OFF_ALLOWLIST";
    throw error;
  }
  if (originFamily && family !== originFamily) {
    const error = new Error(`redirect left the ${originFamily} source family for ${host}`);
    error.code = "OFF_ALLOWLIST";
    throw error;
  }
  parsed.fridayFamily = family;
  return parsed;
}

/**
 * A download that carries a SHA-256 may be redirected by its vendor to the
 * vendor's CDN (a different host family). The bytes are still refused unless
 * they match the digest, and every hop must be https. The token is set by the
 * downloader only when a digest was supplied; it is not an allowlist entry.
 */
const VERIFIED_REDIRECTS = "*verified-redirects";

// The Hugging Face token goes to huggingface.co and hf.co hosts only (model-download.cjs sends it to no other host).
const HF_HOSTS = /^(?:[\w-]+\.)*(?:huggingface\.co|hf\.co)$/i;
// Headers that carry a credential. They are sent to the host of the first request (and, for Hugging Face, to its own
// CDN hosts) and to no other host a redirect leads to; the manual redirect loop below would otherwise forward them.
const CREDENTIAL_HEADER =
  /^(?:authorization|proxy-authorization|cookie|x-api-key|x-auth-token|x-hf-.*|x-huggingface-.*)$/i;

// A CDN address that carries its own signature (S3/CloudFront/GCS style). It is its own authority: a second credential
// makes such a CDN refuse the request, and the token has no business there (huggingface_hub drops it the same way).
const SIGNED_URL =
  /[?&](?:x-amz-signature|x-amz-credential|x-goog-signature|signature|key-pair-id)=/i;

/** `init.headers` (an object, a Headers or a list of pairs) as a plain object copy; nothing of the caller's is changed. */
function headerEntries(headers) {
  if (!headers) return [];
  if (typeof headers.forEach === "function" && !Array.isArray(headers)) {
    const out = [];
    headers.forEach((value, key) => out.push([key, value]));
    return out;
  }
  return Array.isArray(headers) ? headers.map(([k, v]) => [k, v]) : Object.entries(headers);
}

/** The options without their credential headers (a copy); the same object when there are none. */
function withoutCredentials(options) {
  const entries = headerEntries(options.headers);
  if (!entries.some(([key]) => CREDENTIAL_HEADER.test(String(key)))) return options;
  return {
    ...options,
    headers: Object.fromEntries(entries.filter(([key]) => !CREDENTIAL_HEADER.test(String(key)))),
  };
}

async function fetchAllowlisted(raw, options = {}, extraHosts = []) {
  let current = String(raw);
  let originFamily = "";
  let originHost = "";
  let sendOptions = options;
  const anyRedirect = extraHosts.includes(VERIFIED_REDIRECTS);
  for (let hop = 0; hop < 5; hop += 1) {
    if (hop > 0 && anyRedirect) {
      const next = new URL(current);
      if (next.protocol !== "https:" || next.username || next.password) {
        const error = new Error("only https downloads are allowed");
        error.code = "UNSAFE_URL";
        throw error;
      }
    } else {
      const checked = assertAllowedUrl(current, extraHosts, originFamily);
      if (!originFamily) originFamily = checked.fridayFamily || "";
    }
    // The wait for the answer is bounded; the body that follows is streamed by the caller, which owns its own stall check.
    const hopHost = new URL(current).hostname.toLowerCase().replace(/\.$/, "");
    if (hop === 0) originHost = hopHost;
    else if (
      hopHost !== originHost &&
      (!(HF_HOSTS.test(originHost) && HF_HOSTS.test(hopHost)) || SIGNED_URL.test(current))
    ) {
      // Once dropped, a credential is not given back, even when a later hop returns to the first host.
      sendOptions = withoutCredentials(sendOptions);
      originHost = "";
    }
    const bounded = boundedInit({ ...sendOptions, redirect: "manual" }, 30_000);
    let res;
    try {
      res = await fetchCompat(current, bounded.init);
    } finally {
      bounded.clear();
    }
    const status = res.status;
    if (status >= 300 && status < 400) {
      const location = res.headers.get("location");
      // 304 Not Modified, 300 without a choice and the like are answers, not redirects: the caller sees the status.
      if (!location && ![301, 302, 303, 307, 308].includes(status)) return { res, url: current };
      if (!location) {
        const error = new Error(`redirect (HTTP ${status}) without a Location`);
        error.code = "BAD_REDIRECT";
        throw error;
      }
      current = new URL(location, current).href;
      continue;
    }
    return { res, url: current };
  }
  const error = new Error("too many redirects");
  error.code = "OFF_ALLOWLIST";
  throw error;
}

function blankTransfer(input = {}) {
  return {
    id: String(input.id || ""),
    modelId: String(input.modelId || ""),
    sourceUrl: input.sourceUrl ? String(input.sourceUrl) : "",
    dest: input.dest ? String(input.dest) : "",
    status: "queued",
    bytes: Number(input.bytes) || 0,
    done: 0,
    error: "",
    sha256: input.sha256 ? String(input.sha256) : "",
  };
}

const NEXT = {
  "not-installed": ["queued"],
  queued: ["downloading", "failed"],
  downloading: ["paused", "verifying", "failed", "not-installed"],
  paused: ["downloading", "not-installed", "failed"],
  verifying: ["installing", "failed"],
  installing: ["installed", "failed"],
  installed: ["active", "update-available", "not-installed"],
  active: ["installed"],
  failed: ["queued", "not-installed"],
  "update-available": ["queued", "installed"],
};

function transition(job, event) {
  const current = job && TRANSFER_STATUSES.includes(job.status) ? job.status : "not-installed";
  const to = String(event || "");
  if (!TRANSFER_STATUSES.includes(to) || !(NEXT[current] || []).includes(to)) {
    const error = new Error(`cannot move ${current} to ${to || "empty"}`);
    error.code = "BAD_STATUS";
    throw error;
  }
  return { ...job, status: to };
}

function loadTransfers(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const jobs = Array.isArray(parsed?.jobs) ? parsed.jobs : [];
    return jobs
      .filter((job) => job && typeof job === "object")
      .map((job) => {
        const row = blankTransfer(job);
        if (TRANSFER_STATUSES.includes(job.status)) row.status = job.status;
        row.done = Number(job.done) || 0;
        row.error = String(job.error || "").slice(0, 240);
        return row;
      });
  } catch {
    return [];
  }
}

function saveTransfers(file, jobs) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const safe = (jobs || []).map((job) => {
    const copy = blankTransfer(job);
    copy.status = TRANSFER_STATUSES.includes(job.status) ? job.status : "queued";
    copy.done = Number(job.done) || 0;
    copy.error = String(job.error || "").slice(0, 240);
    return copy;
  });
  fs.writeFileSync(file, JSON.stringify({ jobs: safe }, null, 2));
  return safe;
}

function recoverTransfers(file) {
  const jobs = loadTransfers(file);
  let changed = false;
  const next = jobs.map((job) => {
    if (job.status !== "downloading") return job;
    changed = true;
    return { ...job, status: "paused", error: job.error || "stopped before it finished" };
  });
  if (changed) saveTransfers(file, next);
  return next;
}

function cleanupPart(file) {
  if (!file) return false;
  const part = String(file).endsWith(".part") ? String(file) : `${file}.part`;
  if (!fs.existsSync(part)) return false;
  fs.rmSync(part, { force: true });
  return true;
}

function admitJobs(jobs, concurrency = 1) {
  const limit = Math.max(1, Number(concurrency) || 1);
  const active = (jobs || []).filter((job) => job.status === "downloading");
  const room = Math.max(0, limit - active.length);
  const next = (jobs || []).filter((job) => job.status === "queued").slice(0, room);
  return { running: active.length, starting: next.map((job) => job.id) };
}

/** The common name of a certificate subject (`CN=Name, O=...`, quoted values allowed), or "". */
function subjectCommonName(subject) {
  const m = /(?:^|,\s*)CN=(?:"((?:[^"]|"")*)"|([^,]*))/i.exec(String(subject || ""));
  return m ? String(m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2]).trim() : "";
}

/**
 * Whether the signing certificate is the publisher a row names: `signer` is a subject common name (exact, any case)
 * or a 40-hex SHA-1 thumbprint. An empty `signer` accepts any publisher whose signature is valid.
 */
function signerMatches(signer, { subject = "", thumbprint = "" } = {}) {
  const want = String(signer || "").trim();
  if (!want) return true;
  if (/^[a-f0-9]{40}$/i.test(want))
    return String(thumbprint || "").toLowerCase() === want.toLowerCase();
  const cn = subjectCommonName(subject);
  return Boolean(cn) && cn.toLowerCase() === want.toLowerCase();
}

/** `Status|Subject|Thumbprint` as the PowerShell line prints it. */
function parseSignatureLine(out) {
  const [status = "", subject = "", thumbprint = ""] = String(out || "")
    .trim()
    .split("|");
  return { status: status.trim(), subject: subject.trim(), thumbprint: thumbprint.trim() };
}

/**
 * Windows Authenticode must read Valid before a downloaded installer runs, and, when `signer` is given, the
 * certificate must be that publisher's: a valid signature from anybody else is refused.
 * `exec` is the one place PowerShell is started (replaceable in tests).
 */
async function authenticodeStatus(file, { signer = "", exec } = {}) {
  // Asynchronous on purpose: Get-AuthenticodeSignature checks the certificate chain and revocation over the network
  // and can take up to a minute offline or behind a proxy. A synchronous call here froze the whole window for that long.
  const run =
    exec ||
    ((script) =>
      new Promise((resolve, reject) => {
        require("node:child_process").execFile(
          "powershell",
          ["-NoProfile", "-NonInteractive", "-Command", script],
          { encoding: "utf8", timeout: 60_000, windowsHide: true },
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        );
      }));
  try {
    const sig = parseSignatureLine(
      await run(
        `$s = Get-AuthenticodeSignature -LiteralPath '${String(file).replace(/'/g, "''")}'; ` +
          `"$($s.Status)|$($s.SignerCertificate.Subject)|$($s.SignerCertificate.Thumbprint)"`,
      ),
    );
    if (sig.status !== "Valid") return { ok: false, reason: sig.status };
    if (!signerMatches(signer, sig))
      return {
        ok: false,
        reason: `WrongSigner: signed by ${subjectCommonName(sig.subject) || "another publisher"}, expected ${signer}`,
        subject: sig.subject,
      };
    return { ok: true, reason: "Valid", subject: sig.subject, thumbprint: sig.thumbprint };
  } catch (err) {
    return { ok: false, reason: String((err && err.message) || err) };
  }
}

// The shared bulk pacer: main.cjs wires the resource governor's `netPace` here, so every download loop (model files,
// updates, differential segments) yields the line to interactive traffic through one rule. Unset: no wait.
let bulkPacer = null;
function setBulkPacer(fn) {
  bulkPacer = typeof fn === "function" ? fn : null;
}
/** Wait the governor's share rule after `bytes` of bulk traffic arrived. Never throws, never waits long. */
async function paceBulk(bytes) {
  if (!bulkPacer) return;
  let wait = 0;
  try {
    wait = Number(bulkPacer(bytes)) || 0;
  } catch {
    wait = 0;
  }
  if (wait > 0) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, Math.min(wait, 1000));
      timer.unref?.();
    });
  }
}

// The best speed (bytes a second) bulk traffic reached alone on this line, as the resource governor learned it from the
// downloads themselves: no speed test of its own. Unset or unknown: 0.
let lineSpeedReader = null;
function setLineSpeedReader(fn) {
  lineSpeedReader = typeof fn === "function" ? fn : null;
}
/** The learned line speed in bytes a second, or 0 when nothing is known yet. Never throws. */
function learnedLineBps() {
  try {
    const bps = Number(lineSpeedReader ? lineSpeedReader() : 0);
    return Number.isFinite(bps) && bps > 0 ? bps : 0;
  } catch {
    return 0;
  }
}

module.exports = {
  setBulkPacer,
  paceBulk,
  setLineSpeedReader,
  learnedLineBps,
  VERIFIED_REDIRECTS,
  withOptInMirror,
  authenticodeStatus,
  signerMatches,
  subjectCommonName,
  pathAllowed,
  get HOSTS() {
    return hostPolicy();
  },
  hostPolicy,
  familyFor,
  TRANSFER_STATUSES,
  assertAllowedUrl,
  fetchAllowlisted,
  blankTransfer,
  transition,
  loadTransfers,
  saveTransfers,
  recoverTransfers,
  cleanupPart,
  admitJobs,
};
