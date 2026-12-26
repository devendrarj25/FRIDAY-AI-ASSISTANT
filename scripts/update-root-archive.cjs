"use strict";
/**
 * FRIDAY - the archive route of `npm run update:root` (scripts/update-root.cjs) for a folder WITHOUT .git: a downloaded
 * copy of FRIDAY. It needs no Git. The newest sources come from a source archive of the repository branch, either
 *   - GitHub: github.com/<repo>/archive/refs/heads/<branch>.zip (a public repository needs nothing; a private one asks for a
 *     read-only token, typed hidden, used in memory only), or
 *   - Local: a zip the owner already downloaded (the path is pasted or passed with --zip).
 * and are laid over the folder by the one engine the app uses for "Apply source" (electron/source-update.cjs runStaged:
 * journal, importer backup, automatic rollback), through the extraction guards of electron/archive-safe.cjs.
 *
 * What it never does: delete or replace the owner's data and installations (the single list is PROTECTED_AREAS in
 * update-root.cjs; `isOwnerPath` is the write guard), delete a file (a source file gone upstream is MOVED into the
 * snapshot's removed/ folder), read GITHUB_TOKEN, a gh login or a git credential, take the token as an argument, or write
 * it anywhere (not a file, not a log, not the record, not a URL). The token goes only to https://api.github.com and is
 * dropped by the download engine on any redirect to another host.
 *
 * The baseline `system/update-archive.json` ({ commit, branch, at, files: { path: sha256 } }) is what the last archive
 * laid down, so the next run can tell a file you edited from a file that is just old. Without it (the first run) nothing
 * is told apart: every replaced file is saved first, only what FRIDAY shipped once and no longer ships is taken away
 * (scripts/retired-files.json, by name and content), every other file stays, and the baseline is written for next time.
 *
 * Exported for tests; the prompts, the clock, the network and the folder are injectable.
 */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const readline = require("node:readline");

const identity = require("./identity.cjs");
const table = require("./console-table.cjs");
const retired = require("./retired-files.cjs");

/** The engine, loaded when first used (it loads this file the same way). */
const engine = () => require("./update-root.cjs");

const BASELINE_FILE = "system/update-archive.json";
const BASELINE_BACKUP = "system/update-archive.json.bak";
const USER_AGENT = "FRIDAY-update-root";
const SHA = /^[0-9a-f]{40}$/i;
const ZIP_NAME = /\.(zip|tgz|tar|tar\.gz)$/i;
/** Files that make a source tree FRIDAY's own; a zip of another project is refused before anything is touched. */
const MARKERS = Object.freeze([
  "package.json",
  "config/friday-version.json",
  "electron/main.cjs",
  "scripts/update-root.cjs",
]);
const TOKEN_TRIES = 3;
const SHA_TIMEOUT_MS = 15_000;

const posix = (p) => String(p).split(path.sep).join("/").replace(/\\/g, "/");
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** `owner/name` from "owner/name", a github.com URL or a .git URL; "" when it is none of these. */
function repoName(text) {
  const value = String(text || "")
    .trim()
    .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  return /^[\w.-]+\/[\w.-]+$/.test(value) ? value : "";
}

/** A path pasted into the console: quotes trimmed, %VAR% expanded, made absolute. "" for nothing. */
function cleanPath(text, env = process.env) {
  let value = String(text || "").trim();
  while (value.length > 1 && /^["'].*["']$/.test(value)) value = value.slice(1, -1).trim();
  value = value.replace(/%([^%]+)%/g, (all, name) => env[name] ?? all);
  return value ? path.resolve(value) : "";
}

/* ----------------------------------------------------------------------------------- prompts -- */

const consoleCanAsk = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);

/** One visible line. Resolves `eof` ("" unless the caller says otherwise) when the input ends without a line. */
function askLine(question, { input = process.stdin, output = process.stdout, eof = "" } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, output, terminal: false });
    let answered = false;
    rl.on("close", () => {
      if (!answered) resolve(eof);
    });
    output.write(`${question} `);
    rl.once("line", (line) => {
      answered = true;
      rl.close();
      resolve(String(line).trim());
    });
  });
}

/**
 * One hidden line (a token): raw mode, nothing is echoed, a paste arrives as one chunk, Backspace works, Enter ends, Ctrl+C
 * (raw mode turns it into a character) resolves null. The mode is always put back. Needs a console; the caller checks.
 */
function askHidden(question, { input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve) => {
    let value = "";
    const wasRaw = Boolean(input.isRaw);
    output.write(`${question} `);
    const finish = (result) => {
      input.removeListener("data", onData);
      try {
        input.setRawMode(wasRaw);
      } catch {
        /* the console is gone; nothing more to restore */
      }
      try {
        input.pause();
      } catch {
        /* already closed */
      }
      output.write("\n");
      resolve(result);
    };
    const onData = (chunk) => {
      for (const ch of String(chunk)) {
        if (ch === "\u0003" || ch === "\u0004") return finish(null);
        if (ch === "\r" || ch === "\n") return finish(value.trim());
        if (ch === "\b" || ch === "\u007f") value = value.slice(0, -1);
        else if (ch >= " ") value += ch;
      }
    };
    try {
      input.setRawMode(true);
      input.setEncoding?.("utf8");
      input.resume();
      input.on("data", onData);
    } catch {
      finish(null);
    }
  });
}

/* ------------------------------------------------------------------------------ GitHub reads -- */

const gitHeaders = (token) => ({
  "user-agent": USER_AGENT,
  "x-github-api-version": "2022-11-28",
  ...(token ? { authorization: `Bearer ${token}` } : {}),
});

async function timedFetch(fetchImpl, url, init = {}, ms = SHA_TIMEOUT_MS) {
  return fetchImpl(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(ms) });
}

/**
 * The newest commit of the branch: the API (one call, sha media type), and at once the github.com web twin (the branch's
 * commit feed) when the API is limited or refuses. Never throws; { sha: "" } when neither answers. Anonymous reads only.
 */
async function resolveHead({ repo, branch, hosts = {}, fetchImpl = globalThis.fetch, token = "" }) {
  const api = hosts.api || "https://api.github.com";
  const web = hosts.web || "https://github.com";
  const ref = branch.split("/").map(encodeURIComponent).join("/");
  // signedIn: the limit then belongs to the token (5,000 an hour), not to this network address (60 an hour).
  const out = { sha: "", via: "", limited: false, signedIn: Boolean(token) };
  try {
    const res = await timedFetch(fetchImpl, `${api}/repos/${repo}/commits/heads/${ref}`, {
      headers: { ...gitHeaders(token), accept: "application/vnd.github.sha" },
    });
    if (res.status === 200) {
      const sha = String(await res.text()).trim();
      if (SHA.test(sha)) return { ...out, sha: sha.toLowerCase(), via: "api" };
    }
    const limit = await rateLimitOf(res);
    if (limit.limited) {
      out.limited = true;
      out.waitSeconds = limit.waitSeconds;
      if (limit.resetMs) out.resetMs = limit.resetMs;
    }
    out.status = res.status;
  } catch {
    /* the web twin answers next */
  }
  try {
    const res = await timedFetch(fetchImpl, `${web}/${repo}/commits/${ref}.atom`, {
      headers: { "user-agent": USER_AGENT },
    });
    if (res.status === 200) {
      const hit = /Commit\/([0-9a-f]{40})/i.exec(String(await res.text()));
      if (hit) return { ...out, sha: hit[1].toLowerCase(), via: "web" };
    }
    out.webStatus = res.status;
  } catch {
    /* offline: the download itself says so */
  }
  return out;
}

/**
 * What this folder looks like against the archive it was last updated to (the baseline): source files that are gone, and
 * source files that were edited. Read-only. The owner's data folders, protected files and the lockfiles setup rewrites on
 * this PC are not compared. The hashing yields now and then so the spinner and the update lock keep ticking.
 */
async function folderDrift({ root, baseline, ui, ctl, sourceUpdate }) {
  const missing = [];
  const edited = [];
  let seen = 0;
  for (const [rel, expected] of Object.entries(baseline?.files || {})) {
    if (ui && ++seen % 400 === 0) {
      ctl.lock?.touch();
      await new Promise((resolve) => setImmediate(resolve));
    }
    if (sourceUpdate.isProtectedLocal(rel) || isMachineLock(rel) || isOwnerPath(rel)) continue;
    const file = path.join(root, ...rel.split("/"));
    let now = "";
    try {
      now = sha256(file);
    } catch {
      if (!fs.existsSync(file)) missing.push(rel);
      continue;
    }
    if (now !== expected) edited.push(rel);
  }
  return { missing, edited };
}

/** The seconds GitHub asks to wait (Retry-After, at most an hour), or 0. */
function waitSeconds(res) {
  const raw = Number(res?.headers?.get?.("retry-after"));
  return Number.isFinite(raw) && raw > 0 ? Math.min(Math.ceil(raw), 3600) : 0;
}

/**
 * Whether an answer is GitHub's rate limit, by GitHub's own signals (docs.github.com, rate limits for the REST API): a 429;
 * or a 403 with x-ratelimit-remaining 0 (the hourly limit), a retry-after header or a body that names a rate limit (the
 * secondary limit). Any other 403 is a refusal of this read (a private repository, SSO, a token without access), never
 * a limit, so the token question still comes. { limited, waitSeconds, resetMs }.
 */
async function rateLimitOf(res) {
  const status = Number(res?.status);
  if (status !== 403 && status !== 429) return { limited: false, waitSeconds: 0, resetMs: 0 };
  const wait = waitSeconds(res);
  const remaining = res?.headers?.get?.("x-ratelimit-remaining");
  const reset = Number(res?.headers?.get?.("x-ratelimit-reset"));
  const resetMs = remaining === "0" && Number.isFinite(reset) && reset > 0 ? reset * 1000 : 0;
  let limited = status === 429 || wait > 0 || remaining === "0";
  if (!limited) {
    try {
      limited = /rate limit/i.test(String(await res.text()).slice(0, 2000));
    } catch {
      /* no body: an ordinary refusal */
    }
  }
  return { limited, waitSeconds: wait, resetMs };
}

/** "until 03:59 UTC" (with the date when it is not today), or "for now" when GitHub gave no reset time. */
function limitUntilText(resetMs, now = Date.now()) {
  if (!resetMs) return "for now";
  const at = new Date(resetMs).toISOString();
  const sameDay = at.slice(0, 10) === new Date(now).toISOString().slice(0, 10);
  return `until ${sameDay ? at.slice(11, 16) : `${at.slice(0, 10)} ${at.slice(11, 16)}`} UTC`;
}

/** One honest sentence for a limited API read: what is used up, until when, and that the github.com pages answer instead. */
function limitText(head, now = Date.now()) {
  if (head.waitSeconds)
    return `GitHub asks to wait ${head.waitSeconds} seconds before the next API read (its short-term limit)`;
  const which = head.signedIn
    ? "API reads with this token"
    : "anonymous API reads (60 an hour per network address)";
  return `GitHub's hourly limit for ${which} is used up ${limitUntilText(head.resetMs, now)}`;
}

/** Can this token read the repository? { ok:true } or { ok:false, message } in plain words (never echoes the token). */
async function probeToken({ repo, token, hosts = {}, fetchImpl = globalThis.fetch }) {
  const api = hosts.api || "https://api.github.com";
  try {
    const res = await timedFetch(fetchImpl, `${api}/repos/${repo}`, {
      headers: { ...gitHeaders(token), accept: "application/vnd.github+json" },
    });
    if (res.status === 200) return { ok: true };
    if (res.status === 401) {
      return { ok: false, message: "GitHub did not accept this token (wrong, or expired)." };
    }
    if (res.status === 404) {
      return {
        ok: false,
        message: `This token cannot see ${repo}. A fine-grained token must select this repository with Contents: Read-only (github.com/settings/personal-access-tokens/new), a classic token needs the repo scope; for an organization, authorize the token for SSO. Check the name ${repo} too.`,
      };
    }
    if (res.status === 403 || res.status === 429) {
      const wait = waitSeconds(res);
      if (wait) {
        // The secondary limit: not a verdict on the token. Waiting is the only fix; asking again at once makes it worse.
        return {
          ok: false,
          limited: true,
          message: `GitHub asks to wait ${wait} seconds before the next request (its rate limit), which says nothing about this token. Wait, then run this again.`,
        };
      }
      const remaining = res.headers?.get?.("x-ratelimit-remaining");
      const reset = Number(res.headers?.get?.("x-ratelimit-reset"));
      if (remaining === "0") {
        return {
          ok: false,
          limited: true,
          message: `GitHub's limit is used up${reset ? ` until ${new Date(reset * 1000).toISOString().replace("T", " ").slice(0, 16)} UTC` : " for now"}. Try again then.`,
        };
      }
      return {
        ok: false,
        message:
          "GitHub refused this token for the repository (403): for an organization that uses SSO, authorize the token for the organization; a fine-grained token needs Contents: Read-only, a classic token needs the repo scope. GitHub's per-minute limit gives the same answer: wait a minute and try again.",
      };
    }
    return { ok: false, message: `GitHub answered ${res.status} to the token check.` };
  } catch (error) {
    return {
      ok: false,
      message: `GitHub could not be reached to check the token (${String(error?.message || error).slice(0, 120)}).`,
    };
  }
}

/* ----------------------------------------------------------------------------------- baseline -- */

/** A FRIDAY source tree: package.json and the version identity file. The data folder of an installed app has neither. */
function isSourceFolder(root) {
  try {
    return (
      fs.existsSync(path.join(root, "package.json")) &&
      fs.existsSync(path.join(root, "config", "friday-version.json"))
    );
  } catch {
    return false;
  }
}

function readBaseline(root) {
  const file = path.join(root, ...BASELINE_FILE.split("/"));
  const parsed = readJson(file) || readJson(`${file}.bak`);
  if (!parsed || typeof parsed !== "object" || typeof parsed.files !== "object") return null;
  const files = {};
  for (const [name, hash] of Object.entries(parsed.files || {})) {
    if (typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash)) files[name] = hash;
  }
  return {
    commit: typeof parsed.commit === "string" ? parsed.commit : "",
    branch: typeof parsed.branch === "string" ? parsed.branch : "",
    zipBytes: Number(parsed.zipBytes) || 0,
    files,
  };
}

function writeBaseline(root, { commit, branch, files, zipBytes = 0, at }) {
  const file = path.join(root, ...BASELINE_FILE.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // The atomic writer of the setup records (temp file, fsync, rename; the last good copy stays as .bak).
  require("./atomic-json.cjs").atomicWriteJson(file, {
    schemaVersion: 1,
    commit,
    branch,
    at,
    zipBytes,
    files,
  });
}

/* --------------------------------------------------------------------------------- the checks -- */

/** "" when `dir` is a FRIDAY source tree, else the plain reason it is not. */
function foreignProblem(dir, repo = "") {
  const missing = MARKERS.filter((rel) => !fs.existsSync(path.join(dir, ...rel.split("/"))));
  if (missing.length) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      names = [];
    }
    // A built release carries an EXE or an app.asar and no package.json; a tree with package.json is a (foreign) source.
    const built =
      names.some((n) => /\.exe$/i.test(n) || n === "app.asar") ||
      fs.existsSync(path.join(dir, "resources", "app.asar"));
    if (built && !names.includes("package.json")) {
      const from = repo || repoName(identity.REPOSITORY);
      return `This looks like a built release (an installer, a portable app or an app folder), not the source. Download the source: Code, Download ZIP on github.com/${from} (branch main), or run npm run update:root -- --github.`;
    }
    return `This is not a FRIDAY source archive (${missing.slice(0, 2).join(", ")} ${missing.length > 2 ? "and more " : ""}not found in it).`;
  }
  const pkg = readJson(path.join(dir, "package.json"));
  if (!pkg || pkg.name !== "friday") {
    return "This is not a FRIDAY source archive (package.json is another project's).";
  }
  return "";
}

/** The version the archive holds, for one plain line. */
function archiveVersion(dir) {
  const named = engine().versionOf(readJson(path.join(dir, "config", "friday-version.json")));
  if (named) return named;
  return String(readJson(path.join(dir, "package.json"))?.version || "");
}

/** Numeric parts of "1.2.5.8" (a three-part version is padded with 0). */
const versionParts = (text) =>
  String(text || "")
    .split(".")
    .slice(0, 4)
    .map((n) => (Number.parseInt(n, 10) > 0 ? Number.parseInt(n, 10) : 0));

/** -1 when `a` is older than `b`, 0 when equal, 1 when newer; null when either has no version to compare. */
function compareVersions(a, b) {
  if (!/\d/.test(String(a || "")) || !/\d/.test(String(b || ""))) return null;
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < 4; i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The list of FRIDAY*.zip files in the Downloads folder, newest first (what Enter lists at the Local prompt). */
function downloadedZips(dir = path.join(os.homedir(), "Downloads"), limit = 6) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && ZIP_NAME.test(e.name) && /friday/i.test(e.name))
      .map((e) => {
        const full = path.join(dir, e.name);
        return { full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, limit)
      .map((e) => e.full);
  } catch {
    return [];
  }
}

/** True when `target` is `root` itself or lies inside its updates/, backup/ or backups/ folder (case-blind on Windows). */
function insideOwnFolder(target, root, platform = process.platform) {
  if (!root) return false;
  const P = platform === "win32" ? path.win32 : path;
  const fold = (p) => (platform === "win32" ? p.toLowerCase() : p);
  const rel = P.relative(fold(P.resolve(root)), fold(P.resolve(target)));
  if (rel === "") return true;
  if (rel.startsWith("..") || P.isAbsolute(rel)) return false;
  const top = rel.split(/[\\/]/)[0];
  return top === "updates" || top === "backup" || top === "backups";
}

/** { ok, path, folder } for a pasted path; { ok:false, message } when it is not an archive (or folder) that can be used. */
function inspectLocal(text, root = "") {
  const target = cleanPath(text);
  if (!target) return { ok: false, message: "No path was given." };
  if (insideOwnFolder(target, root)) {
    return {
      ok: false,
      message:
        "That is this FRIDAY folder itself; choose the downloaded zip or the folder you extracted it to.",
    };
  }
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    return { ok: false, message: `${target} was not found.` };
  }
  if (stat.isDirectory()) {
    return fs.existsSync(path.join(target, "package.json"))
      ? { ok: true, path: target, folder: true }
      : {
          ok: false,
          message: `${target} is a folder without package.json, not a FRIDAY source folder.`,
        };
  }
  if (!ZIP_NAME.test(target)) {
    return { ok: false, message: `${target} is not a .zip (or .tgz, .tar.gz) archive.` };
  }
  if (stat.size < 1024)
    return { ok: false, message: `${target} is empty or too small to be an archive.` };
  return { ok: true, path: target, folder: false };
}

/* ------------------------------------------------------------------------------------- the run -- */

/**
 * The owner's paths: PROTECTED_AREAS (the one list) except the settings area, whose config/ files are source that an
 * update replaces after a copy. No archive file is ever placed here: not over a file that exists and not as a new file
 * (the in-app source update reads the same definition through isNeverPlaced).
 */
function isOwnerPath(rel) {
  const E = engine();
  const name = posix(rel).replace(/^\/+/, "").toLowerCase();
  // One definition: OWNERSHIP.data and DATA_SUBPATHS of the folder contract, plus the areas of PROTECTED_AREAS.
  if (E.electronModule("friday-contract.cjs").isNeverPlaced(name)) return true;
  return E.PROTECTED_AREAS.some(
    (area) =>
      area.name !== "settings" &&
      area.paths.some((p) => {
        const q = p.toLowerCase();
        return name === q || name.startsWith(`${q}/`);
      }),
  );
}

/**
 * Lockfiles setup and the build rewrite on this PC (the Git route's isMachineLock): when the archive moves the package
 * files, the incoming one is taken and the newest-packages step refreshes it again; never an edit of yours.
 */
const MACHINE_LOCKS = Object.freeze(["package-lock.json", "config/wheelhouse.lock.json"]);
const isMachineLock = (rel) => MACHINE_LOCKS.includes(posix(rel));

/* The .gitignore / .gitattributes readers have one home, electron/importer.cjs (a folder source uses them too). */
const globRegex = (pattern) => engine().electronModule("importer.cjs").globRegex(pattern);
const patternLines = (file) => engine().electronModule("importer.cjs").patternLines(file);

const CRLF_FALLBACK = Object.freeze(["*.cmd", "*.bat", "*.ps1", "*.nsh"]);
/** The Windows scripts step 8 re-reads: each must end its lines with CRLF on disk. */
const CRLF_REQUIRED = Object.freeze([
  "scripts/setup-windows.ps1",
  "setup-windows.cmd",
  "scripts/build-windows.cmd",
  "scripts/setup-windows.cmd",
  "scripts/update-node.cmd",
  "scripts/update-root.cmd",
]);

/** "crlf" | "lf" | "binary" | "" for `rel` from the archive's own .gitattributes (the last matching line wins). */
function eolRules(contentRoot) {
  const rules = [];
  for (const line of patternLines(path.join(contentRoot, ".gitattributes"))) {
    const [pattern, ...attrs] = line.split(/\s+/);
    let kind = "";
    if (attrs.includes("binary") || attrs.includes("-text")) kind = "binary";
    else if (attrs.includes("eol=crlf")) kind = "crlf";
    else if (attrs.includes("eol=lf")) kind = "lf";
    if (kind && pattern) rules.push({ re: globRegex(pattern), kind });
  }
  if (!rules.some((r) => r.kind === "crlf")) {
    for (const p of CRLF_FALLBACK) rules.push({ re: globRegex(p), kind: "crlf" });
  }
  return (rel) => {
    let kind = "";
    for (const rule of rules) if (rule.re.test(rel)) kind = rule.kind;
    return kind;
  };
}

/**
 * GitHub's archive keeps the bytes the repository stores, so a script committed with LF arrives with LF and cmd.exe
 * misreads it. In the STAGING copy only, every file the archive's .gitattributes marks eol=crlf (else *.cmd, *.bat, *.ps1,
 * *.nsh) gets CRLF for each lone LF (an existing CRLF stays, a binary-marked or NUL-holding file is never touched).
 * Returns { restored: [rel], nonAscii: [rel of .ps1 with a byte above 0x7F, not rewritten for that] }.
 */
function restoreScriptEndings(contentRoot, rels) {
  const eolOf = eolRules(contentRoot);
  const restored = [];
  const nonAscii = [];
  for (const rel of rels) {
    if (eolOf(rel) !== "crlf") continue;
    const file = path.join(contentRoot, ...rel.split("/"));
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch {
      continue;
    }
    if (buf.includes(0)) continue;
    if (/\.ps1$/i.test(rel) && buf.some((b) => b > 0x7f)) nonAscii.push(rel);
    const text = buf.toString("latin1");
    const fixed = text.replace(/\r?\n/g, "\r\n");
    if (fixed === text) continue;
    try {
      fs.writeFileSync(file, Buffer.from(fixed, "latin1"));
      restored.push(rel);
    } catch {
      /* the verify step names a script that still has LF */
    }
  }
  return { restored, nonAscii };
}

/** The scripts of CRLF_REQUIRED that exist in `root` with a lone LF. */
function scriptsWithoutCrlf(root) {
  return CRLF_REQUIRED.filter((rel) => {
    try {
      return /(^|[^\r])\n/.test(fs.readFileSync(path.join(root, ...rel.split("/")), "latin1"));
    } catch {
      return false;
    }
  });
}

/** A matcher for the archive's own .gitignore (root file only; `!` re-includes; a trailing `/` matches a folder). */
const gitignoreMatcher = (contentRoot) =>
  engine().electronModule("importer.cjs").gitignoreMatcher(contentRoot);

/** Folders a first run never looks into: installs, builds, environments, caches, and hidden folders. */
const EXTRA_SKIP = new Set([
  "node_modules",
  "release",
  "dist",
  ".venv",
  "venv",
  "__pycache__",
  ".cache",
]);
/** Files the update engine writes for itself (its record, baseline, working area, backups): never an extra. */
const ENGINE_FILE =
  /^(?:system\/update[-.][^/]*|updates\/.*|backups?\/.*|temporary\/.*|runtime\/readiness\.json)$/i;

/**
 * Without a baseline a file the archive does not carry cannot be told from yours by its history. The files FRIDAY shipped
 * once are known by content (retired-files.cjs); this lists the others in the source folders of the archive (its top
 * folders, and loose files at the top) that are not data, protected, ignored by the archive's .gitignore, engine-owned or
 * inside a folder left out above. They are yours as far as anybody can tell: they stay and are named.
 */
function firstRunExtras({ root, contentRoot, incoming, isProtected, tick = () => {} }) {
  const ignored = gitignoreMatcher(contentRoot);
  const tops = new Set(
    [...incoming].filter((rel) => rel.includes("/")).map((rel) => rel.split("/")[0]),
  );
  const extras = [];
  const consider = (rel) => {
    // Every protected area counts here, the settings area (config/) included: a first run never moves a file of it.
    const lower = rel.toLowerCase();
    const inArea = engine().PROTECTED_AREAS.some((area) =>
      area.paths.some((p) => lower === p.toLowerCase() || lower.startsWith(`${p.toLowerCase()}/`)),
    );
    if (inArea || incoming.has(rel) || isOwnerPath(rel) || isProtected(rel)) return;
    if (ENGINE_FILE.test(rel) || ignored(rel)) return;
    extras.push(rel);
  };
  const walkDir = (dir, rel) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    tick();
    for (const entry of entries) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (EXTRA_SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
        if (!rel && !tops.has(entry.name)) continue;
        if (isOwnerPath(child) || ignored(child)) continue;
        walkDir(path.join(dir, entry.name), child);
      } else if (entry.isFile() && !(!rel && entry.name.startsWith("."))) {
        consider(child);
      }
    }
  };
  walkDir(root, "");
  return extras.sort();
}

/**
 * Files FRIDAY shipped once, does not ship any more and nobody changed: in the folder still, whatever the reason (no
 * baseline, a rollback by an older FRIDAY that put whole folders back). `list` comes with the archive.
 */
function retiredHere({ root, list, incoming, isProtected }) {
  return Object.keys(list).filter(
    (rel) =>
      !incoming.has(rel) &&
      !isOwnerPath(rel) &&
      !isProtected(rel) &&
      retired.isRetired(list, rel, path.join(root, ...rel.split("/"))),
  );
}

/**
 * Moves files of the FRIDAY folder into `group` of the snapshot (never deletes one) and takes the folders this emptied
 * away, but no folder setup makes. Returns the moved names; a file another program holds stays.
 */
function moveIntoSnapshot({
  root,
  snapshot,
  group,
  names,
  contract = engine().electronModule("friday-contract.cjs"),
}) {
  const E = engine();
  const { renameWithRetry } = E.electronModule("safe-write.cjs");
  const { classOf } = contract;
  const moved = [];
  for (const rel of names) {
    try {
      const dest = path.join(snapshot, group, ...rel.split("/"));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      renameWithRetry(path.join(root, ...rel.split("/")), dest);
      moved.push(rel);
    } catch {
      /* a locked file stays where it is */
    }
  }
  for (const rel of moved) {
    for (let dir = path.posix.dirname(rel); dir !== "."; dir = path.posix.dirname(dir)) {
      const row = classOf(dir);
      if (row.make && row.path.toLowerCase() === `${dir}/`.toLowerCase()) break;
      try {
        fs.rmdirSync(path.join(root, ...dir.split("/"))); // only an empty folder goes
      } catch {
        break;
      }
    }
  }
  return moved;
}

/**
 * The updater of 1.3.5.7 moved every file it did not know out of a folder without a record (its first run), files of the
 * owner's among them. What FRIDAY never shipped (`list`, by name and content) goes back to its place, as a copy, once, when
 * nothing lies there. Returns the names.
 */
function returnHis({ root, list, isProtected }) {
  const E = engine();
  const back = [];
  for (const { name, route, undone, finished } of E.snapshotsModule().listSnapshots(root)) {
    if (route !== "archive" || undone || !finished) continue;
    const dir = path.join(root, "backup", name);
    const file = path.join(dir, "manifest.json");
    const manifest = readJson(file);
    if (!manifest?.firstRun || manifest.knowsRetired || manifest.returned) continue;
    const mine = [];
    for (const { path: rel, full } of E.electronModule("importer.cjs").walk(
      path.join(dir, "removed"),
    ))
      try {
        const dest = path.join(root, ...rel.split("/"));
        if (fs.existsSync(dest) || isProtected(rel) || retired.isRetired(list, rel, full)) continue;
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(full, dest, fs.constants.COPYFILE_EXCL);
        mine.push(rel);
      } catch {
        /* it stays in the snapshot */
      }
    back.push(...mine);
    try {
      require("./atomic-json.cjs").atomicWriteJson(file, { ...manifest, returned: mine });
    } catch {
      /* asked again next time; what lies there is passed by */
    }
  }
  return back;
}

async function run(h) {
  const { options, deps, root, branch, step, rows, finish, info, ctl } = h;
  const E = engine();
  const EXIT = E.EXIT;
  const out = (text) => h.say(E.scrub(text));
  const hosts = deps.hosts || {};
  const fetchImpl = deps.fetch || globalThis.fetch;
  const canAsk = typeof deps.canAsk === "function" ? deps.canAsk() : consoleCanAsk();
  // A question is never drawn over by the live spinner of a real console.
  const ui = deps.ui || null;
  const quiet = (fn) => (ui ? ui.quiet(fn) : fn());
  const ask = (...args) => quiet(() => (deps.ask || askLine)(...args));
  const askSecret = (...args) => quiet(() => (deps.askHidden || askHidden)(...args));
  const tell = (line) => deps.out(E.scrub(line));
  // Every module the apply replaces files of (this script's own folder included) is loaded before it starts.
  const importer = E.electronModule("importer.cjs");
  const sourceUpdate = E.electronModule("source-update.cjs");
  const sync = E.electronModule("github-sync.cjs");
  const resilient = E.electronModule("resilient-download.cjs");
  E.electronModule("windows-path-limit.cjs");
  E.electronModule("safe-write.cjs");
  E.snapshotsModule();
  // The scripts this run reaches for after the apply (the baseline writer, the newest-packages step, the readiness record,
  // the process check) are loaded now too: the run keeps the version it started with, never a newly written one.
  for (const name of [
    "./atomic-json.cjs",
    "./npm-newest.cjs",
    "./setup-readiness.cjs",
    "./build-pipeline.cjs",
    "./update-summary.cjs",
  ]) {
    try {
      require(name);
    } catch {
      /* one that does not load stays loaded on demand, as before */
    }
  }

  const saved = E.readSavedSource(root);
  const repo = options.repo
    ? repoName(options.repo)
    : repoName(options.remote) || saved.repo || repoName(identity.REPOSITORY);
  if (!options.repo && !options.remote && saved.repo) {
    out(`Following ${saved.repo} branch ${branch} as connected in Settings, Updates.`);
  }
  if (!repo) {
    return finish(
      EXIT.REFUSED,
      "--repo needs owner/name (for example devendrarj25/FRIDAY-AI-ASSISTANT). Nothing was changed.",
    );
  }
  if (options.source === "git") {
    return finish(
      EXIT.REFUSED,
      `This folder has no .git, so the Git route cannot run here. Use --source github or --zip <file>, or clone ${identity.REPOSITORY}.git into a new folder. Nothing was changed.`,
    );
  }
  if (!/^[\w][\w./-]*$/.test(branch) || branch.includes("..") || branch.endsWith("/")) {
    return finish(EXIT.REFUSED, `${branch} is not a branch name. Nothing was changed.`);
  }
  const record = E.updateRecord.readRecord(root);
  const baseline = readBaseline(root);

  /* ---- an installed FRIDAY is not a source folder ---- */
  // The data folder of an installed app holds no sources. Unpacking a whole repository into it would bury the owner's data
  // under program files, so the folder route only runs where there is a FRIDAY source tree (or none at all is said).
  if (options.packaged && !isSourceFolder(root)) {
    info.packagedInstall = true;
    return finish(
      EXIT.REFUSED,
      "This is an installed FRIDAY: its program updates from the release installer. Open Install new EXE. The folder update is for a source checkout or a downloaded source folder. Nothing was changed.",
    );
  }

  /* ---- which source ---- */
  let choice = null;
  if (options.zip) choice = { kind: "local", target: options.zip };
  else if (options.source === "local") choice = { kind: "local", target: "" };
  else if (options.source === "github" || options.github) choice = { kind: "github" };
  else if (canAsk) {
    tell("");
    out("This folder has no .git. Where is the newest FRIDAY?");
    tell("         1  GitHub  (download the newest " + branch + " now; Enter picks this)");
    tell("         2  Local   (a zip you already downloaded)");
    for (let tries = 0; tries < 3 && !choice; tries += 1) {
      const said = await ask("Choose 1 or 2:", { eof: null });
      // The input ended (Ctrl+D, Ctrl+Z): that is not an Enter, so no source is chosen for the owner.
      if (said === null) break;
      const answer = String(said).toLowerCase();
      // Enter alone is the first row: GitHub is the usual source, so a plain Enter is never "no source".
      if (["", "1", "g", "github"].includes(answer)) choice = { kind: "github" };
      else if (["2", "l", "local"].includes(answer)) choice = { kind: "local", target: "" };
    }
    if (!choice) return finish(EXIT.REFUSED, "No source was chosen. Nothing was changed.");
  } else if (options.fromApp) {
    info.notCheckout = true;
    info.needsSource = true;
    return finish(
      EXIT.REFUSED,
      "This FRIDAY folder is a downloaded copy (no .git). Choose where the newest FRIDAY comes from: GitHub, or a zip you downloaded. Nothing was changed.",
    );
  } else {
    // No console to ask on (a script, a pipe): the newest branch from GitHub is the default; a private one needs a console.
    choice = { kind: "github" };
  }

  /* ---- local: the path, before anything else ---- */
  let local = null;
  if (choice.kind === "local") {
    let text = choice.target;
    if (!text && !canAsk) {
      return finish(
        EXIT.REFUSED,
        'A local zip needs its path: run npm run update:root -- --zip "C:\\path\\to\\FRIDAY-AI-ASSISTANT-main.zip". Nothing was changed.',
      );
    }
    for (let tries = 0; tries < 3; tries += 1) {
      if (!text) {
        const found = downloadedZips();
        if (found.length) {
          found.forEach((f, at) => tell(`         ${at + 1}  ${f}`));
        }
        text = await ask(
          `Paste the full path of the zip (or drag the file into this window)${found.length ? ", or its number from the list" : ""}:`,
        );
        if (/^\d+$/.test(text) && found[Number(text) - 1]) text = found[Number(text) - 1];
      }
      const seen = inspectLocal(text, root);
      if (seen.ok) {
        local = seen;
        break;
      }
      out(seen.message);
      if (choice.target || !canAsk)
        return finish(EXIT.REFUSED, `${seen.message} Nothing was changed.`);
      text = "";
    }
    if (!local) return finish(EXIT.REFUSED, "No usable zip was given. Nothing was changed.");
  }

  /* ---- --check changes nothing ---- */
  if (options.check) {
    // The same "would update" line the git route shows, so --check tells both kinds of folder what a real run would do.
    const packagesRow = () => {
      if (E.latestPackagesOff(root, {}, process.env)) return;
      rows.push({
        state: "KEPT",
        what: "npm packages",
        detail:
          "would update: package-lock.json would be brought to the newest stable versions inside package.json; nothing was changed",
      });
    };
    if (choice.kind === "github") {
      step(2, `Asking GitHub for the newest ${branch}`);
      // The saved token (the app passes it) goes to api.github.com only: resolveHead never sends it to the web twin.
      if (options.token) E.registerSecret(options.token);
      let head = await resolveHead({ repo, branch, hosts, fetchImpl, token: options.token || "" });
      const have = record.sourceCommit;
      // A private repository answers 404 to an anonymous read: the owner's own token, typed hidden, for this one lookup.
      if (!head.sha && !head.limited && !options.fromApp && (canAsk || options.token)) {
        let token = options.token || "";
        if (token) E.registerSecret(token);
        for (let tries = 0; tries < TOKEN_TRIES && !head.sha; tries += 1) {
          if (!token) {
            if (tries === 0) {
              out(
                `GitHub shows no commit of ${repo} without a sign-in (it is private, or the name is wrong).`,
              );
            }
            const typed = await askSecret(
              "Paste a read-only token for this repository (hidden, used in memory only, never saved) or press Enter to skip the lookup:",
            );
            if (!typed) break;
            E.registerSecret(typed);
            const probe = await probeToken({ repo, token: typed, hosts, fetchImpl });
            if (!probe.ok) {
              out(probe.message);
              continue;
            }
            token = typed;
          }
          head = await resolveHead({ repo, branch, hosts, fetchImpl, token });
          token = "";
        }
      }
      if (!head.sha) {
        info.unknownHead = true;
        const authNeeded = !head.limited && [401, 403, 404].includes(head.status);
        if (authNeeded && !options.token) info.needsToken = true;
        const wait = head.limited ? ` ${limitText(head)}.` : "";
        if (options.fromApp) {
          return finish(
            info.needsToken ? EXIT.REFUSED : EXIT.OK,
            info.needsToken
              ? `GitHub shows no commit of ${repo} without a sign-in (it is private, or the name is wrong). Save a read-only token in Settings, Updates, Repository and token, then press Retry. Nothing was changed.`
              : `The newest commit of ${branch} is unknown: GitHub did not say.${wait}${options.token ? " The saved token was tried." : ""} Nothing was changed.`,
          );
        }
        return finish(
          EXIT.OK,
          `GitHub did not say which commit ${branch} is on${head.limited ? ` (${limitText(head)}, and the github.com page did not answer either)` : ""}; a repository that needs a sign-in cannot be read without a token. Run this without --check to download it. Nothing was changed.`,
        );
      }
      rows.push({
        state: have && have === head.sha ? "KEPT" : "NOTICE",
        what: "newest",
        detail: `${branch} is on ${head.sha.slice(0, 12)}; this folder was last updated to ${have ? have.slice(0, 12) : "an unknown commit"}`,
      });
      info.upstream = head.sha;
      info.newestCommit = head.sha;
      info.currentCommit = have || "";
      info.upToDate = Boolean(have && have === head.sha);
      packagesRow();
      return finish(
        EXIT.OK,
        have && have === head.sha
          ? "This folder already has the newest sources. Nothing was changed."
          : options.fromApp
            ? `A newer commit exists (${head.sha.slice(0, 12)}). Press Update the folder to download it. Nothing was changed.`
            : "A newer commit exists. Run npm run update:root to take it. Nothing was changed.",
      );
    }
    step(2, `Reading ${local.path}`);
    if (!local.folder) {
      const bad = resilient.archiveProblem(local.path);
      if (bad) return finish(EXIT.REFUSED, `${bad} Nothing was changed.`);
      const commit = resilient.archiveCommit(local.path);
      rows.push({
        state: "DONE",
        what: "archive",
        detail: commit ? `holds commit ${commit.slice(0, 12)}` : "no commit is named in it",
      });
    }
    packagesRow();
    return finish(EXIT.OK, "The zip is whole. Nothing was changed.");
  }

  /* ---- one update at a time ---- */
  const lock = E.updateRecord.acquireUpdateLock(root, options.by === "in-app" ? "in-app" : "cmd");
  if (!lock.ok) return finish(EXIT.REFUSED, `${lock.message} Nothing was changed.`);
  ctl.lock = lock;
  // A source apply that stopped mid-swap (power cut, a killed console) is put back from its backup before the compare,
  // so the hashes below see a whole tree. The lock is ours, so no live run owns the journal.
  const recovered = sourceUpdate.recoverSourceApply({ root, importer, alive: () => false });
  if (recovered && recovered.recovered === "rolled-back") {
    rows.push({
      state: "NOTICE",
      what: "earlier update",
      detail: `the half-applied update was put back from ${posix(path.relative(root, recovered.backup || ""))}`,
    });
  } else if (recovered && recovered.recovered === "failed") {
    rows.push({
      state: "FAILED",
      what: "earlier update",
      detail: `the half-applied update could not be put back${recovered.backup ? ` from ${posix(path.relative(root, recovered.backup))}` : ""}: ${E.scrub(String(recovered.error || "no reason given"))}; its files are kept there`,
    });
  }
  // A folder under OneDrive or Program Files: say so first (files get locked or need administrator rights).
  try {
    const advice = require("./folder-advice.cjs").assess(root);
    if (advice && advice.ok === false) {
      rows.push({ state: "NOTICE", what: "folder", detail: `${advice.note}. ${advice.fix}` });
    }
  } catch {
    /* advice only */
  }
  const interrupted = E.unfinishedSnapshots(root);
  h.setSnapshot("", interrupted);
  if (interrupted.length) {
    out(
      `An earlier update did not finish: ${interrupted.join(", ")}. Your data was copied there before anything changed and stays there; nothing in it was deleted.`,
    );
    rows.push({
      state: "NOTICE",
      what: "earlier update",
      detail: `${interrupted.length} unfinished snapshot(s) kept: ${interrupted.slice(0, 3).join(", ")}`,
    });
  }
  // A FRIDAY that runs from this folder is settled before anything changes: one answer, shared with the Git route.
  const runningGate = await E.runningFridayGate({
    root,
    options,
    deps,
    canAsk: canAsk && !options.fromApp && !options.jsonEvents,
    ask,
    say: out,
    rows,
  });
  if (runningGate) return finish(EXIT.REFUSED, runningGate.refuse);

  /* ---- 2: get the archive ---- */
  let source = "";
  let commit = "";
  let zipBytes = 0;
  let upstreamHead = "";
  let sourceLabel = "";
  if (choice.kind === "github") {
    step(2, `Downloading ${branch} from GitHub`);
    const head = await resolveHead({ repo, branch, hosts, fetchImpl });
    upstreamHead = head.sha;
    // The newest commit is asked from GitHub on every run (API, then the web twin). "Up to date" is said only when the commit
    // is the one this folder was updated to AND no source file of that archive is missing on disk: a deleted file is fetched again.
    const sameCommit = Boolean(
      head.sha &&
      head.sha === record.sourceCommit &&
      baseline &&
      baseline.commit === head.sha &&
      !options.force &&
      !options.zip,
    );
    const drift = sameCommit ? await folderDrift({ root, baseline, ui, ctl, sourceUpdate }) : null;
    if (sameCommit && drift.missing.length) {
      rows.push({
        state: "NOTICE",
        what: "sources",
        detail: `${drift.missing.length} source file(s) of ${head.sha.slice(0, 12)} are missing here (${drift.missing.slice(0, 3).join(", ")}${drift.missing.length > 3 ? ", ..." : ""}); they are downloaded again`,
      });
    }
    if (sameCommit && !drift.missing.length) {
      rows.push({
        state: "KEPT",
        what: "sources",
        detail: `already on the newest ${branch} (${head.sha.slice(0, 12)}), checked against GitHub just now`,
      });
      if (drift.edited.length) {
        rows.push({
          state: "NOTICE",
          what: "your edits",
          detail: `${drift.edited.length} file(s) differ from ${branch} and stay as they are: ${drift.edited.slice(0, 3).join(", ")}${drift.edited.length > 3 ? ", ..." : ""}`,
        });
      }
      info.upToDate = true;
      if (options.build) {
        deps.ui?.done?.();
        out("Starting the build (npm run build:win).");
        const tail = [];
        const code = await deps.runNpm(
          ["run", "build:win"],
          root,
          (line) => {
            tail.push(String(line).slice(0, 300));
            if (tail.length > 40) tail.shift();
          },
          { isCancelled: options.isCancelled, inherit: E.buildInCmd(options) },
        );
        info.built = code === 0;
        info.buildCode = code;
        info.buildLogTail = tail.slice(-20);
        return {
          ...finish(
            EXIT.OK,
            code === 0
              ? "Already up to date. The build finished."
              : "Already up to date. The build failed.",
          ),
          code: code === 0 ? EXIT.OK : code,
        };
      }
      return finish(
        EXIT.OK,
        "Already up to date; the next step is: npm run build:win. Nothing was changed.",
      );
    }
    if (head.sha) out(`${branch} is on ${head.sha.slice(0, 12)}.`);
    let token = "";
    let secrets = 0;
    let got = null;
    let lastPercent = -1;
    let dl = null;
    const onProgress = (p) => {
      if (typeof p?.percent !== "number") return;
      h.emit({ type: "fetch", phase: "Downloading", percent: p.percent });
      if (ctl.lock) ctl.lock.touch();
      // A real console shows the coloured bar with percent, size and rate; a log keeps the line every 20 %.
      if (dl) return dl.progress(p);
      const mark = Math.floor(p.percent / 20) * 20;
      if (mark > lastPercent && p.received) {
        lastPercent = mark;
        out(
          `Downloading ${p.percent}%  ${table.formatBytes(p.received)}${p.speedBps ? `  ${table.formatBytes(p.speedBps)}/s` : ""}`,
        );
      }
    };
    // The commit GitHub named is downloaded by its id, so the branch cannot move under the download; the zip comment must
    // name that commit (a mirror that sends another is rejected and the next one is tried). Once every id URL fails, the
    // branch URLs are tried once, and the "branch moved" notice below names the commit that came.
    let bySha = Boolean(upstreamHead && SHA.test(upstreamHead));
    for (;;) {
      const sources = bySha
        ? sync.sourceArchiveSources({ repo, token }, upstreamHead, { hosts })
        : sync.sourceArchiveSources({ repo, token }, branch, { branch: true, hosts });
      lastPercent = -1;
      const archiveName = `github-${repo.replace("/", "-")}-${branch}.zip`;
      dl = ui
        ? ui.download({ id: archiveName, approxBytes: baseline?.zipBytes || 18 * 1024 * 1024 })
        : null;
      got = await importer.downloadArchive({
        root,
        url: sources[0].url,
        alternates: sources.slice(1),
        token: sources[0].token || undefined,
        name: `github-${repo.replace("/", "-")}-${branch}`,
        estimatedBytes: baseline?.zipBytes || 18 * 1024 * 1024,
        onProgress,
        signal: options.signal,
        downloader: deps.downloader,
        ...(bySha ? { expectedCommit: upstreamHead } : {}),
      });
      if (dl) {
        dl.finish({
          ok: Boolean(got.ok),
          bytes: got.bytes || got.size || 0,
          sha: got.verified === true,
          note: got.ok ? "" : String(got.error || got.status || "failed").slice(0, 80),
        });
        dl = null;
      }
      if (got.ok || got.cancelled) break;
      if (bySha) {
        bySha = false;
        continue;
      }
      const private404 = [401, 403, 404].includes(got.status);
      if (!private404) break;
      // Private (GitHub shows no private repository without a sign-in), a wrong name, or a limit: say which, then ask.
      if (token) {
        out(`GitHub did not accept that token for the download of ${repo} (${got.status}).`);
        token = "";
      } else if (secrets === 0) {
        out(
          got.status === 404 || got.status === 401
            ? `GitHub shows no repository ${repo} without a sign-in (it is private, or the name is wrong).`
            : `GitHub refused the anonymous download of ${repo} (its limit may be used up, or the repository is private).`,
        );
      }
      if (options.token && !token && secrets === 0) {
        token = options.token; // the token the owner saved in Settings (the app passes it; the CLI never has one)
        secrets += 1;
        E.registerSecret(token);
        continue;
      }
      if (!canAsk) {
        info.needsToken = true;
        if (options.fromApp) {
          return finish(
            EXIT.REFUSED,
            `GitHub shows no repository ${repo} without a sign-in (it is private, or the name is wrong), and no token worked. Save a read-only token in Settings, Updates, Repository and token, then press Retry. Nothing was changed.`,
          );
        }
        return finish(
          EXIT.REFUSED,
          "A private repository needs a read-only token, typed into this window (it is never taken from an argument or the environment). Run this in a normal console, or make the repository public. Nothing was changed.",
        );
      }
      if (secrets >= TOKEN_TRIES) {
        return finish(EXIT.FAILED, "The token was not accepted three times. Nothing was changed.");
      }
      if (secrets === 0) {
        tell(
          "         Create one at https://github.com/settings/personal-access-tokens/new : this repository only, Contents: Read-only.",
        );
      }
      const typed = await askSecret(
        "Paste a read-only token for this repository (hidden, used in memory only, never saved) or press Enter to stop:",
      );
      secrets += 1;
      if (typed === null) return finish(EXIT.CANCELLED, "Stopped. Nothing was changed.");
      if (!typed) return finish(EXIT.REFUSED, "No token was given. Nothing was changed.");
      E.registerSecret(typed);
      const probe = await probeToken({ repo, token: typed, hosts, fetchImpl });
      if (!probe.ok) {
        out(probe.message);
        token = "";
        // Ask again without downloading: the probe already said no.
        for (;;) {
          if (secrets >= TOKEN_TRIES) {
            return finish(
              EXIT.FAILED,
              "The token was not accepted three times. Nothing was changed.",
            );
          }
          const again = await askSecret("Paste another read-only token, or press Enter to stop:");
          secrets += 1;
          if (again === null) return finish(EXIT.CANCELLED, "Stopped. Nothing was changed.");
          if (!again) return finish(EXIT.REFUSED, "No token was given. Nothing was changed.");
          E.registerSecret(again);
          const second = await probeToken({ repo, token: again, hosts, fetchImpl });
          if (second.ok) {
            token = again;
            break;
          }
          out(second.message);
        }
      } else {
        token = typed;
      }
    }
    token = ""; // memory only: nothing keeps it after the download
    if (!got.ok) {
      if (got.cancelled)
        return finish(EXIT.CANCELLED, "Cancelled before anything changed. Nothing was changed.");
      return finish(
        EXIT.FAILED,
        `The download failed: ${E.scrub(got.error || "no reason given")} If GitHub stays unreachable, download main.zip in a browser and run npm run update:root, choose 2 Local (or npm run update:root -- --zip <path>). Nothing was changed.`,
      );
    }
    source = got.file;
    // The API's zipball is named after the ref (no extension) when GitHub sends no file name: the extractor needs .zip.
    if (!ZIP_NAME.test(source)) {
      try {
        fs.renameSync(source, `${source}.zip`);
        source = `${source}.zip`;
      } catch {
        /* the extractor reports it */
      }
    }
    zipBytes = got.bytes || 0;
    commit = resilient.archiveCommit(source) || "";
    sourceLabel = `GitHub ${repo} ${branch}`;
    out(
      `Downloaded ${table.formatBytes(zipBytes)}${commit ? `, commit ${commit.slice(0, 12)}` : ""}.`,
    );
    if (commit && upstreamHead && commit !== upstreamHead) {
      rows.push({
        state: "NOTICE",
        what: "branch moved",
        detail: `${branch} moved while downloading; the archive's own commit ${commit.slice(0, 12)} is used`,
      });
    }
  } else {
    step(2, `Reading ${local.path}`);
    source = local.path;
    sourceLabel = local.path;
    if (!local.folder) {
      const bad = resilient.archiveProblem(source);
      if (bad) return finish(EXIT.REFUSED, `${bad} Nothing was changed.`);
      commit = resilient.archiveCommit(source) || "";
      try {
        zipBytes = fs.statSync(source).size;
      } catch {
        zipBytes = 0;
      }
    }
  }

  /* ---- 3: extract, and check it is FRIDAY ---- */
  step(3, "Checking the archive");
  let scan;
  try {
    scan = await importer.scanImport({
      root,
      source,
      layout: "repo",
      // A folder source (a used FRIDAY folder, a clone) is staged without its installs, data and gitignored settings.
      sourceOnly: true,
      onProgress: () => ctl.lock?.touch(),
    });
  } catch (error) {
    return finish(
      EXIT.FAILED,
      `The archive could not be read: ${E.scrub(String((error && error.message) || error))}. Nothing was changed.`,
    );
  }
  if (!scan.ok) return finish(EXIT.FAILED, `${scan.error} Nothing was changed.`);
  const cleanStaging = () => {
    try {
      fs.rmSync(scan.staging, { recursive: true, force: true });
    } catch {
      /* the next run prunes it */
    }
  };
  const foreign = foreignProblem(scan.contentRoot, repo);
  if (foreign) {
    cleanStaging();
    return finish(EXIT.REFUSED, `${foreign} Nothing was changed.`);
  }
  const incomingVersion = archiveVersion(scan.contentRoot);
  const folderVersion = E.publicVersion(root);
  // No downgrade by accident: an older archive (an old download, another branch, a fork) replaces newer files only on purpose.
  const order = compareVersions(incomingVersion, folderVersion);
  if (order === -1 && !options.force) {
    cleanStaging();
    return finish(
      EXIT.REFUSED,
      `This archive is FRIDAY ${incomingVersion}, older than this folder (${folderVersion}). Nothing was changed. Use --force to go back on purpose (the snapshot covers rollback).`,
    );
  }
  if (order === -1) {
    rows.push({
      state: "NOTICE",
      what: "older archive",
      detail: `FRIDAY ${incomingVersion} replaces ${folderVersion} because of --force; the snapshot has what is replaced`,
    });
  } else if (order === null) {
    rows.push({
      state: "NOTICE",
      what: "version",
      detail:
        "the archive or this folder names no version to compare, so the age of the archive is not checked",
    });
  } else if (order === 0 && commit && record.sourceCommit && commit !== record.sourceCommit) {
    out(
      `The archive is the same version (${incomingVersion}) as this folder but another commit (${commit.slice(0, 12)}, this folder has ${record.sourceCommit.slice(0, 12)}); it is applied.`,
    );
  }
  if (choice.kind === "local") {
    out(
      `A zip you chose is used as it is, whichever repository or branch it came from: it carries FRIDAY ${incomingVersion || "(no version)"}${commit ? `, commit ${commit.slice(0, 12)}` : ", no commit"}.`,
    );
  }
  // Windows scripts committed with LF get their CRLF back in the staging copy, before anything is hashed or compared.
  const endings = restoreScriptEndings(
    scan.contentRoot,
    importer.walk(scan.contentRoot).map((f) => f.path),
  );
  if (endings.restored.length) {
    rows.push({
      state: "NOTICE",
      what: "line endings",
      detail: `${table.countText(endings.restored.length, "script")} (${endings.restored.slice(0, 3).join(", ")}) came with LF and ${endings.restored.length === 1 ? "was" : "were"} restored to CRLF`,
    });
  }
  if (endings.nonAscii.length) {
    rows.push({
      state: "NOTICE",
      what: "line endings",
      detail: `${endings.nonAscii.slice(0, 3).join(", ")} ${endings.nonAscii.length === 1 ? "holds" : "hold"} a non-ASCII byte; Windows PowerShell may misread it`,
    });
  }
  const items = importer.walk(scan.contentRoot);
  out(
    `${table.countText(items.length, "file")} in the archive${incomingVersion ? `, FRIDAY ${incomingVersion}` : ""}${commit ? `, commit ${commit.slice(0, 12)}` : ""}.`,
  );
  if (!commit) {
    rows.push({
      state: "NOTICE",
      what: "commit",
      detail:
        "the archive names no commit (not a GitHub branch archive), so the build id stays nogit",
    });
  }

  /* ---- 4: compare with this folder ---- */
  step(4, "Comparing with this folder");
  const incomingNames = new Set(items.map((f) => f.path));
  // What the archive's own .gitignore names is never source: a GitHub archive never carries it, and a local zip or folder
  // that does (a used FRIDAY folder: config/friday-settings.json, permissions.json, provider keys...) never lays it here.
  const ignoredByArchive = gitignoreMatcher(scan.contentRoot);
  // A name this folder's own .gitignore names is never moved away as "gone upstream" either (a baseline an older run wrote).
  const ignoredHere = gitignoreMatcher(root);
  const tracked = new Set([...incomingNames, ...Object.keys(baseline?.files || {})]);
  const stagingRel = posix(path.relative(root, scan.staging));
  const before = E.inventory(root, {
    tracked,
    untracked: [],
    exclude: [stagingRel],
    tick: () => ctl.lock?.touch(),
  });
  const beforeCounts = E.countsOf(before);
  const protectedCount = Object.values(beforeCounts).reduce((a, b) => a + b, 0);
  out(
    `${table.countText(protectedCount, "file")} of yours found in ${Object.values(beforeCounts).filter(Boolean).length} places.`,
  );
  const added = [];
  const same = [];
  const changed = [];
  const editedReplaced = [];
  const editedKept = [];
  const ownerKept = [];
  const ownerSkipped = [];
  const unlisted = [];
  const inTheWay = [];
  const yoursOnly = [];
  const machineTaken = [];
  const machineKept = [];
  const keepSet = new Set();
  const incomingHash = new Map();
  const shaOrEmpty = (file) => {
    try {
      return sha256(file);
    } catch {
      return "";
    }
  };
  const incomingPackageJson = shaOrEmpty(path.join(scan.contentRoot, "package.json"));
  // True when the archive changed this lock or package.json since the baseline (else the setup-refreshed lock stays).
  const packagesMoved = (lockRel, lockHash) =>
    baseline?.files[lockRel] !== lockHash ||
    baseline?.files["package.json"] !== incomingPackageJson;
  // Which file may be laid where: the archive's own table and the one here (electron/source-update.cjs placementOf).
  const place = sourceUpdate.placementOf(scan.contentRoot);
  const { isHers } = E.electronModule("friday-contract.cjs");
  let protectedSkipped = 0;
  let hashed = 0;
  for (const f of items) {
    // The hashing is synchronous: now and then the loop lets the spinner tick and the update lock beat.
    if (ui && ++hashed % 400 === 0) {
      ctl.lock?.touch();
      await new Promise((resolve) => setImmediate(resolve));
    }
    const dest = f.path;
    const mine = path.join(root, ...dest.split("/"));
    if (ignoredByArchive(dest)) {
      // Never placed (the apply leaves it through keepSet) and never in the baseline, so no later run moves it away.
      keepSet.add(dest);
      protectedSkipped += 1;
      continue;
    }
    const newHash = sha256(f.full);
    incomingHash.set(dest, newHash);
    if (sourceUpdate.isProtectedLocal(dest)) {
      protectedSkipped += 1;
      continue;
    }
    // The owner's folders get nothing from an archive: a new file there is not written, whatever its name.
    if (isOwnerPath(dest)) {
      keepSet.add(dest);
      if (!fs.existsSync(mine)) {
        ownerSkipped.push(dest);
        continue;
      }
    } else if (!place(dest).ok) {
      // Not in the archive's own table: FRIDAY does not say that she brings it, so it is not hers to lay down.
      keepSet.add(dest);
      unlisted.push(dest);
      continue;
    } else if (!fs.existsSync(mine)) {
      added.push(dest);
      continue;
    }
    let nowHash = "";
    try {
      nowHash = sha256(mine);
    } catch {
      nowHash = "";
    }
    if (nowHash === newHash) {
      same.push(dest);
      continue;
    }
    changed.push(dest);
    const base = baseline?.files[dest];
    if (isOwnerPath(dest)) {
      ownerKept.push(dest);
    } else if (baseline && isMachineLock(dest) && packagesMoved(dest, newHash)) {
      // Setup refreshed this lock here and the archive moves the packages: the incoming one is taken (the old one is
      // saved in replaced/), and the newest-packages step brings it up again. Never an edit of yours, never kept.
      machineTaken.push(dest);
    } else if (base && newHash === base && nowHash !== base) {
      // Upstream did not touch this file since the last archive and it differs here: this version stays, nothing to merge.
      // A lockfile that setup or the build rewrote on this PC is not an edit of yours, and is said so.
      if (isMachineLock(dest)) machineKept.push(dest);
      else yoursOnly.push(dest);
      keepSet.add(dest);
    } else if (base && nowHash !== base) {
      if (options.keepLocal && !options.discardLocal) {
        editedKept.push(dest);
        keepSet.add(dest);
      } else editedReplaced.push(dest);
    } else if (!base && (baseline || !isHers(dest))) {
      // Never laid down here, so this file is yours: it has the name of one FRIDAY brings now. A copy is saved first.
      inTheWay.push(dest);
      if (options.keepLocal && !options.discardLocal) {
        editedKept.push(dest);
        keepSet.add(dest);
      }
    }
  }
  const removedUpstream = [];
  const editedGone = [];
  // A name that differs from an incoming one by its letter case only is that very file on a Windows disk, never a gone one.
  const incomingFolded = new Set([...incomingNames].map((name) => name.toLowerCase()));
  for (const [name, hash] of Object.entries(baseline?.files || {})) {
    if (
      incomingFolded.has(name.toLowerCase()) ||
      isOwnerPath(name) ||
      sourceUpdate.isProtectedLocal(name) ||
      ignoredByArchive(name) ||
      ignoredHere(name)
    )
      continue;
    const mine = path.join(root, ...name.split("/"));
    if (!fs.existsSync(mine)) continue;
    let nowHash = "";
    try {
      nowHash = sha256(mine);
    } catch {
      /* unreadable: it is left where it is */
    }
    if (nowHash && nowHash === hash) removedUpstream.push(name);
    else editedGone.push(name);
  }
  if (!options.keepExtra) {
    const gone = new Set([...removedUpstream, ...editedGone]);
    for (const name of retiredHere({
      root,
      // The list of the new version; the one here for an archive without one (an older or a forked FRIDAY).
      list: { ...retired.readRetired(root), ...retired.readRetired(scan.contentRoot) },
      incoming: { has: (rel) => incomingFolded.has(rel.toLowerCase()) },
      isProtected: (rel) => sourceUpdate.isProtectedLocal(rel),
    }))
      if (!gone.has(name)) removedUpstream.push(name);
  }
  // Files of an older FRIDAY that go now are no data of his, though some lie in his folders (config/ai/.gitkeep): the
  // check after the update must not miss them and put them back.
  for (const area of Object.values(before.areas))
    for (const name of removedUpstream) area.files.delete(name);
  const replacing = changed.filter((d) => !keepSet.has(d));
  // A never-copied area (models, installations, caches, downloads, logs) is verified by size, time or name only, so an
  // update must never write there; isOwnerPath already keeps such a path, and this refusal holds if that ever changes.
  const intoMachine = [...added, ...replacing].filter((d) => E.neverCopiedArea(d));
  if (intoMachine.length) {
    cleanStaging();
    return finish(
      EXIT.COLLISION,
      `The archive would write into a folder this update never replaces: ${intoMachine.slice(0, 6).join(", ")}. Nothing was changed.`,
    );
  }
  out(
    `${added.length} new, ${replacing.length} to replace, ${same.length} already the same${yoursOnly.length + editedKept.length ? `, ${yoursOnly.length + editedKept.length} kept as yours` : ""}${machineKept.length ? `, ${machineKept.length} lockfile${machineKept.length === 1 ? "" : "s"} refreshed on this PC kept` : ""}${ownerKept.length + ownerSkipped.length ? `, ${ownerKept.length + ownerSkipped.length} in your own folders left alone` : ""}${protectedSkipped ? `, ${protectedSkipped} protected` : ""}${removedUpstream.length ? `, ${removedUpstream.length} gone upstream` : ""}.`,
  );
  if (!baseline) {
    out(
      `No earlier archive is recorded for this folder, so a file you edited cannot be told from an old one: every file that is replaced is saved first. Files FRIDAY shipped once and no longer ships ${options.keepExtra ? "stay where they are (--keep-extra)" : "are moved to the snapshot"}; every other file stays where it is.`,
    );
  }
  const heartbeat = () => ctl.lock?.touch();
  // A first run: files in the source folders that neither the archive nor the list of retired files knows. They stay.
  const goneNow = new Set(removedUpstream);
  const strangers = baseline
    ? []
    : firstRunExtras({
        root,
        contentRoot: scan.contentRoot,
        incoming: incomingNames,
        isProtected: (rel) => sourceUpdate.isProtectedLocal(rel),
        tick: heartbeat,
      }).filter((rel) => !goneNow.has(rel));
  // Room for a copy of every file that is replaced plus the incoming files, before the snapshot is written.
  const sizeOf = (file) => {
    try {
      return fs.statSync(file).size;
    } catch {
      return 0;
    }
  };
  const incomingSize = new Map(items.map((f) => [f.path, Number(f.size) || 0]));
  const room = E.electronModule("import-transaction.cjs").freeSpaceProblem({
    root,
    replaceBytes: changed
      .filter((d) => !keepSet.has(d))
      .reduce(
        (sum, d) => sum + sizeOf(path.join(root, ...d.split("/"))),
        // The snapshot copies the small areas of the owner's data too.
        E.bytesToCopy(before),
      ),
    incomingBytes: [...added, ...changed.filter((d) => !keepSet.has(d))].reduce(
      (sum, d) => sum + (incomingSize.get(d) || 0),
      0,
    ),
    ...(typeof deps.statfs === "function" ? { statfs: deps.statfs } : {}),
  });
  if (!room.ok) {
    cleanStaging();
    return finish(EXIT.REFUSED, room.error || "Not enough free disk space. Nothing was changed.");
  }
  const dependencyChanges = sourceUpdate.detectDependencyChanges({
    root,
    contentRoot: scan.contentRoot,
  });
  const pendingSetup = [...new Set(dependencyChanges.map((d) => d.command))];
  if (
    !pendingSetup.includes("npm ci") &&
    fs.existsSync(path.join(scan.contentRoot, "package.json")) &&
    !fs.existsSync(path.join(root, "node_modules"))
  ) {
    pendingSetup.unshift("npm ci");
  }
  // After the archive's own audit a long path would fail the extraction on a plain Windows PC: say so before any change.
  info.upstream = commit;
  // Cancel is honoured until the sources start to change: a download that finished before the owner pressed it still stops here.
  if (typeof options.isCancelled === "function" && options.isCancelled()) {
    cleanStaging();
    return finish(EXIT.CANCELLED, "Cancelled before anything changed. Nothing was changed.");
  }

  /* ---- 5: snapshot ---- */
  step(5, "Saving a snapshot of your data");
  let snapName = `${E.SNAPSHOT_PREFIX}${E.stamp(deps.now())}`;
  for (let at = 2; fs.existsSync(path.join(root, ...snapName.split("/"))); at += 1) {
    snapName = `${E.SNAPSHOT_PREFIX}${E.stamp(deps.now())}-${at}`;
  }
  const snapshot = path.join(root, ...snapName.split("/"));
  const filesDir = path.join(snapshot, "files");
  fs.mkdirSync(filesDir, { recursive: true });
  h.setSnapshot(snapshot, interrupted);
  const manifest = {
    created: deps.now().toISOString(),
    route: "archive",
    branch,
    from: record.sourceCommit || "",
    to: commit,
    finished: false,
    areas: {},
    files: [],
    // A first run (no baseline): pruning keeps this snapshot, the only copy of what the first archive replaced.
    // `knowsRetired`: this script took only files of FRIDAY's away (returnHis).
    ...(baseline ? {} : { firstRun: true, knowsRetired: true }),
  };
  const copiedAreas = E.copyAreas(root, before, filesDir, manifest);
  const failedCopies = Number((copiedAreas && copiedAreas.failed) || 0);
  const copyInto = (group, names, from) => {
    for (const rel of names) {
      try {
        const dest = path.join(snapshot, group, ...rel.split("/"));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(from(rel), dest);
      } catch {
        /* a file that vanished has nothing to save */
      }
    }
  };
  copyInto("replaced", replacing, (rel) => path.join(root, ...rel.split("/")));
  copyInto(
    "local-files",
    [...new Set([...editedReplaced, ...editedKept, ...yoursOnly, ...machineKept, ...inTheWay])],
    (rel) => path.join(root, ...rel.split("/")),
  );
  copyInto("incoming", [...ownerKept, ...editedKept], (rel) =>
    path.join(scan.contentRoot, ...rel.split("/")),
  );
  manifest.replaced = replacing.length;
  manifest.added = added.length;
  // What Undo takes out again: each file this update brought new, with the content it was given.
  manifest.addedFiles = Object.fromEntries(added.map((rel) => [rel, incomingHash.get(rel)]));
  try {
    // What the baseline said before this update: Undo puts it back.
    fs.copyFileSync(
      path.join(root, ...BASELINE_FILE.split("/")),
      path.join(snapshot, "baseline-before.json"),
    );
  } catch {
    /* a first run has none */
  }
  fs.writeFileSync(path.join(snapshot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  rows.push({
    state: "DONE",
    what: "snapshot",
    detail: `${table.countText(copiedAreas.copiedFiles, "data file")} and ${table.countText(replacing.length, "file")} about to be replaced saved in ${posix(path.relative(root, snapshot))}`,
  });
  if (failedCopies > 0) {
    rows.push({
      state: "NOTICE",
      what: "snapshot",
      detail: `${table.countText(failedCopies, "data file")} could not be copied (locked or unreadable); ${failedCopies === 1 ? "it stays" : "they stay"} in place untouched`,
    });
  }
  rows.push(...E.tooBigRows(copiedAreas));
  if (!baseline && replacing.length) {
    rows.push({
      state: "NOTICE",
      what: "first run",
      detail: `${table.countText(replacing.length, "replaced file")} saved in ${posix(path.relative(root, path.join(snapshot, "replaced")))}; any edit of yours among them is there`,
    });
  }

  /* ---- 6: apply ---- */
  step(6, "Applying the sources");
  const result = await sourceUpdate.runStaged({
    root,
    importer,
    scan,
    tag: branch,
    repo,
    keep: (dest) => keepSet.has(posix(dest)),
    onProgress: () => ctl.lock?.touch(),
    writesBaseline: true,
  });
  if (!result.ok) {
    cleanStaging();
    rows.push({
      state: "FAILED",
      what: "sources",
      detail:
        result.recoveryPending && result.backup
          ? `the update was not applied and the old files could not all be put back; the next run puts them back from ${posix(path.relative(root, result.backup))}`
          : "the update was not applied",
    });
    return finish(
      EXIT.FAILED,
      `${E.scrub(result.error || "The update could not be applied.")}${result.rolledBack ? " Everything was put back." : ""} Your data was not touched.`,
    );
  }
  info.phase = "applied";
  const yoursReplaced = keepSet.size ? inTheWay.filter((rel) => !keepSet.has(rel)) : inTheWay;
  if (editedReplaced.length || yoursReplaced.length)
    info.needsYou = [...editedReplaced, ...yoursReplaced].slice(0, 200);
  ctl.localChanged = editedReplaced.slice(0, 200);
  ctl.archive = { commit, branch };
  rows.push({
    state: "UPDATED",
    what: "sources",
    detail: `${table.countText(result.count || 0, "file")} written (${added.length} new, ${replacing.length} replaced)${commit ? `, now ${commit.slice(0, 12)}` : ""}`,
  });
  if (ownerKept.length) {
    rows.push({
      state: "NOTICE",
      what: "kept yours",
      detail: `${table.countText(ownerKept.length, "file")} in your own folders differ from the archive and were kept; the new versions are in ${posix(path.relative(root, path.join(snapshot, "incoming")))}`,
    });
  }
  if (ownerSkipped.length) {
    rows.push({
      state: "KEPT",
      what: "your folders",
      detail: `${table.countText(ownerSkipped.length, "archive file")} aimed at your own data folders (${[...new Set(ownerSkipped.map((n) => n.split("/")[0]))].slice(0, 4).join(", ")}) were not written`,
    });
  }
  if (unlisted.length) {
    rows.push({
      state: "NOTICE",
      what: "not placed",
      detail: `${table.countText(unlisted.length, "file")} in the archive ${unlisted.length === 1 ? "is" : "are"} not in its own list of what FRIDAY brings and ${unlisted.length === 1 ? "was" : "were"} left out: ${unlisted.slice(0, 4).join(", ")}`,
    });
  }
  if (yoursReplaced.length) {
    rows.push({
      state: "NEEDS YOU",
      what: "your files",
      detail: `${table.countText(yoursReplaced.length, "file")} of yours had the name of a file FRIDAY brings now; yours ${yoursReplaced.length === 1 ? "is" : "are"} safe in ${posix(path.relative(root, path.join(snapshot, "local-files")))}: ${yoursReplaced.slice(0, 4).join(", ")}`,
    });
  }
  if (yoursOnly.length) {
    rows.push({
      state: "KEPT",
      what: "your edits",
      detail: `${table.countText(yoursOnly.length, "file")} you edited ${yoursOnly.length === 1 ? "is" : "are"} unchanged upstream and stay yours (copies in ${posix(path.relative(root, path.join(snapshot, "local-files")))})`,
    });
  }
  if (editedReplaced.length) {
    rows.push({
      state: "NEEDS YOU",
      what: "your edits",
      detail: `${table.countText(editedReplaced.length, "file")} you edited ${editedReplaced.length === 1 ? "was" : "were"} replaced; copies are in ${posix(path.relative(root, path.join(snapshot, "local-files")))}: ${editedReplaced.slice(0, 4).join(", ")}`,
    });
  }
  if (editedKept.length) {
    rows.push({
      state: "KEPT",
      what: "your edits",
      detail: `${table.countText(editedKept.length, "edited file")} kept; the new versions are in ${posix(path.relative(root, path.join(snapshot, "incoming")))}`,
    });
  }
  // A source file that is gone upstream is moved aside, never deleted; an edited one stays.
  const movedAway = moveIntoSnapshot({ root, snapshot, group: "removed", names: removedUpstream });
  if (movedAway.length || editedGone.length) {
    rows.push({
      state: editedGone.length ? "NOTICE" : "DONE",
      what: "gone upstream",
      detail: `${movedAway.length} moved to ${posix(path.relative(root, path.join(snapshot, "removed")))}${editedGone.length ? `; ${editedGone.length} you edited stay: ${editedGone.slice(0, 3).join(", ")}` : ""}`,
    });
  }
  const returned = returnHis({
    root,
    list: { ...retired.readRetired(root), ...retired.readRetired(scan.contentRoot) },
    isProtected: (rel) => isOwnerPath(rel) || sourceUpdate.isProtectedLocal(rel),
  });
  if (returned.length) {
    rows.push({
      state: "NOTICE",
      what: "yours again",
      detail: `${table.countText(returned.length, "file")} of yours that an earlier update had moved to its snapshot ${returned.length === 1 ? "is" : "are"} back in place: ${returned.slice(0, 4).join(", ")}${returned.length > 4 ? ", ..." : ""}`,
    });
  }
  for (const rel of machineKept) {
    rows.push({
      state: "KEPT",
      what: rel,
      detail: `${rel} was refreshed on this PC by setup or the build and the new version does not change it; it stays (not an edit of yours)`,
    });
  }
  for (const rel of machineTaken) {
    rows.push({
      state: "DONE",
      what: rel,
      detail: `${rel} taken from the new version; the newest-packages step below brings it up again`,
    });
  }
  if (strangers.length) {
    rows.push({
      state: "KEPT",
      what: "not FRIDAY's",
      detail: `${table.countText(strangers.length, "file")} FRIDAY does not know ${strangers.length === 1 ? "stays" : "stay"} where ${strangers.length === 1 ? "it is" : "they are"}: ${strangers.slice(0, 4).join(", ")}${strangers.length > 4 ? ", ..." : ""}`,
    });
  }
  // The baseline: what this archive laid down, so the next run can tell edits from age.
  const files = {};
  for (const [dest, hash] of incomingHash) {
    if (
      sourceUpdate.isProtectedLocal(dest) ||
      ownerKept.includes(dest) ||
      ownerSkipped.includes(dest) ||
      unlisted.includes(dest)
    )
      continue;
    files[dest] = hash;
  }
  try {
    writeBaseline(root, {
      commit,
      branch,
      files,
      zipBytes,
      at: deps.now().toISOString(),
    });
  } catch (error) {
    rows.push({
      state: "NOTICE",
      what: "baseline",
      detail: `not written (${E.scrub(String(error.message || error))}); the next run cannot tell your edits apart`,
    });
  }
  if (!commit) {
    rows.push({
      state: "NOTICE",
      what: "build id",
      detail: "no commit came with this archive, so builds from this folder are named nogit",
    });
  }
  ctl.pendingSetup = pendingSetup;
  ctl.record();
  // What changed, in plain words: read while the old files (replaced/) are at hand, shown at the end (stepVerify).
  const wasReplaced = new Set(replacing);
  const textAt = (file) => {
    try {
      return fs.readFileSync(file, "utf8");
    } catch {
      return "";
    }
  };
  ctl.changes = {
    route: "archive",
    from: record.sourceCommit || "",
    to: commit,
    version: { from: folderVersion, to: incomingVersion },
    added,
    changed: replacing,
    removed: movedAway,
    readOld: (rel) =>
      wasReplaced.has(rel) ? textAt(path.join(snapshot, "replaced", ...rel.split("/"))) : "",
    readNew: (rel) => textAt(path.join(root, ...rel.split("/"))),
    edited: { kept: [...yoursOnly, ...editedKept, ...editedGone], replaced: editedReplaced },
    his: inTheWay,
  };
  cleanStaging();
  // The Windows scripts must end their lines with CRLF on disk, or cmd.exe and PowerShell misread them.
  const lfScripts = scriptsWithoutCrlf(root);
  if (lfScripts.length) {
    rows.push({ state: "FAILED", what: "line endings", detail: lfScripts.join(", ") });
    return finish(
      EXIT.FAILED,
      `${lfScripts.join(", ")} ${lfScripts.length === 1 ? "has" : "have"} LF line ends after the update; Windows needs CRLF there. Download the zip again and rerun npm run update:root. Your data was not touched.`,
    );
  }

  /* ---- 7 and 8: dependencies, verify, closing (the same code as the Git route) ---- */
  info.source = sourceLabel;
  const onLine = await h.stepDependencies(pendingSetup);
  const newTracked = new Set([...incomingNames, ...Object.keys(files)]);
  return h.stepVerify({
    measure: () =>
      E.inventory(root, {
        tracked: newTracked,
        untracked: [],
        exclude: [stagingRel],
        tick: () => ctl.lock?.touch(),
      }),
    before,
    beforeCounts,
    manifest,
    filesDir,
    protectedCount,
    onLine,
  });
}

module.exports = {
  BASELINE_FILE,
  BASELINE_BACKUP,
  MARKERS,
  repoName,
  cleanPath,
  askLine,
  rateLimitOf,
  limitText,
  askHidden,
  resolveHead,
  probeToken,
  readBaseline,
  isSourceFolder,
  writeBaseline,
  foreignProblem,
  compareVersions,
  waitSeconds,
  inspectLocal,
  downloadedZips,
  isOwnerPath,
  isMachineLock,
  insideOwnFolder,
  restoreScriptEndings,
  scriptsWithoutCrlf,
  gitignoreMatcher,
  firstRunExtras,
  retiredHere,
  returnHis,
  moveIntoSnapshot,
  run,
};
