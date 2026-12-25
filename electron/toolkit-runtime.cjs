// FRIDAY · toolkit runtime: the one set of helpers every shipped toolkit uses.
//
// A shipped toolkit (tools/<category>/<slug>/index.cjs) runs in the main process. What it needs from the PC goes
// through here, so every toolkit detects a program, runs it, reads a folder or fetches a page the same way:
//
//   which / catalogRow / need     is a program there; if not, which Install Manager row brings it (never downloaded here)
//   runBin                        a program with an argument list (shell off, hidden window, tree killed on timeout,
//                                 output capped)
//   runPython                     a fixed .py helper of a toolkit with the kernel's Python, isolated (-I), JSON in and out
//   runPowerShell                 a fixed .ps1 helper of a toolkit with Windows PowerShell; arguments go in as one
//                                 base64 JSON value, never into a command line
//   folders / resolveRead / resolveWrite / outputPath / writeOutput
//                                 the workspace and the folders the owner granted, the same rules as the kernel's file
//                                 tools (no drive root, no home folder, no credential file, read-only folders stay so)
//   fetchText / fetchJson         a public page or API, with an SSRF guard (no loopback, private, link-local or CGNAT
//                                 address unless the caller is explicitly allowed local, never FRIDAY's own ports),
//                                 redirects checked hop by hop, a byte cap, a timeout and a cache that answers "cached"
//   platformGuard                 Windows-only actions say so on another OS
//   healthOf                      what each toolkit still needs (programs, Python modules, platform), cached 5 minutes
//
// `createRuntime(deps)` takes test doubles; the module itself is the runtime built on the real PC.
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const dns = require("node:dns");
const net = require("node:net");
const { AsyncLocalStorage } = require("node:async_hooks");
const { spawn } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");

const WHICH_TTL_MS = 30_000;
const HEALTH_TTL_MS = 5 * 60_000;
const DEFAULT_RUN_TIMEOUT_MS = 60_000;
/** How long a stopped run may take to close its pipes before its answer is given anyway. */
const KILL_GRACE_MS = 5_000;
const DEFAULT_RUN_MAX_BYTES = 4 * 1024 * 1024;
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_FETCH_MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const STDERR_TAIL = 4000;
const USER_AGENT = "FRIDAY-desktop";
/** FRIDAY's own local services: the kernel (installed and portable), the dev page. Never reachable from a toolkit. */
const FRIDAY_PORTS = new Set([8765, 8766, 8080]);

// The kernel's credential rules (kernel/file_tools.py SENSITIVE_FOLDERS / SENSITIVE_NAMES), the same for toolkits.
const SENSITIVE_FOLDERS = new Set([
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".kube",
  "voice-enrollment",
]);
const SENSITIVE_NAMES = [
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  "*.pfx",
  "*.p12",
  "*.kdbx",
  "*.keystore",
  "*.token",
  "id_rsa*",
  "id_ed25519*",
  "id_ecdsa*",
  "id_dsa*",
  "*.ppk",
  ".netrc",
  "_netrc",
  ".npmrc",
  ".pypirc",
  ".pgpass",
  ".git-credentials",
  "credentials",
  "credentials.*",
  "secrets.*",
  "provider-keys*",
  "voiceprint.json",
  "profile.enc",
  "*.private.json",
  "*.private.json.*",
  // FRIDAY's own stores: the chats (the private ones too), the money books, the autonomy dial. They have their own pages.
  "friday.*.v*.json*",
  "friday.sqlite3*",
  "memory.sqlite3*",
];
const globToRegExp = (glob) =>
  new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i");
const SENSITIVE_PATTERNS = SENSITIVE_NAMES.map(globToRegExp);

/** True for a credential folder or file name: a toolkit never reads or writes it. */
function isSensitivePath(file) {
  const parts = String(file || "")
    .split(/[\\/]+/)
    .map((part) => part.toLowerCase());
  // Windows drops the dots and spaces a name ends with, and reads "name:stream" as the file "name".
  const opened = (part) => part.replace(/(.):.*$/, "$1").replace(/(.)[. ]+$/, "$1");
  if (parts.some((part) => SENSITIVE_FOLDERS.has(part) || SENSITIVE_FOLDERS.has(opened(part))))
    return true;
  const name = parts[parts.length - 1] || "";
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(name) || pattern.test(opened(name)));
}

/**
 * The real path of a file, or of its nearest existing parent with the rest appended (so a link cannot escape). A link
 * whose target does not exist yet is followed too: writing to it would make the file where it points.
 */
function realPlace(target, realPath = fs.realpathSync) {
  let current = target;
  let rest = [];
  let links = 0;
  for (;;) {
    try {
      return path.join(realPath(current), ...rest);
    } catch {
      let next = null;
      try {
        next = fs.readlinkSync(current);
      } catch {
        /* not a link: the parent is asked */
      }
      if (next !== null) {
        links += 1;
        // A circle of links leads nowhere; no folder holds this place, so no guard lets it through.
        if (links > 40) return path.parse(target).root;
        current = path.resolve(realPlace(path.dirname(current), realPath), next);
        continue;
      }
      const parent = path.dirname(current);
      if (parent === current) return target;
      rest = [path.basename(current), ...rest];
      current = parent;
    }
  }
}

/* ------------------------------------------------------------- addresses */

function ipv4ToInt(ip) {
  const parts = ip.split(".").map(Number);
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}
const inV4 = (ip, base, bits) => {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) >>> 0 === (ipv4ToInt(base) & mask) >>> 0;
};
const V4_BLOCKED = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // RFC1918
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local (cloud metadata lives here)
  ["172.16.0.0", 12], // RFC1918
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.168.0.0", 16], // RFC1918
  ["198.18.0.0", 15], // benchmarking
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved and broadcast
];

/** Expands an IPv6 text to 8 hextets, or null. */
function ipv6Hextets(ip) {
  let text = String(ip).toLowerCase().split("%")[0];
  let tail = [];
  const v4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    if (!net.isIPv4(v4[1])) return null;
    const n = ipv4ToInt(v4[1]);
    tail = [(n >>> 16).toString(16), (n & 0xffff).toString(16)];
    text = text.slice(0, -v4[1].length).replace(/:$/, "") || ":";
    if (text === ":") text = "::";
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = 8 - head.length - rest.length - tail.length;
  if (halves.length === 1 && fill !== 0) return null;
  if (fill < 0) return null;
  return [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...rest, ...tail].map(
    (part) => parseInt(part || "0", 16),
  );
}

/** Why an address is local or private ("loopback", "private", …), or "" for a public address. */
function addressClass(ip) {
  const text = String(ip || "").replace(/^\[|\]$/g, "");
  if (net.isIPv4(text)) {
    if (inV4(text, "127.0.0.0", 8)) return "loopback";
    for (const [base, bits] of V4_BLOCKED) if (inV4(text, base, bits)) return "private";
    return "";
  }
  if (net.isIPv6(text)) {
    const h = ipv6Hextets(text);
    if (!h) return "private";
    if (h.every((part) => part === 0)) return "private"; // ::
    if (h.slice(0, 7).every((part) => part === 0) && h[7] === 1) return "loopback"; // ::1
    // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible addresses carry an IPv4 address.
    if (h.slice(0, 5).every((part) => part === 0) && (h[5] === 0xffff || h[5] === 0)) {
      const v4 = `${h[6] >> 8}.${h[6] & 255}.${h[7] >> 8}.${h[7] & 255}`;
      return addressClass(v4) || (h[5] === 0 ? "private" : "");
    }
    if ((h[0] & 0xfe00) === 0xfc00) return "private"; // fc00::/7 unique local
    if ((h[0] & 0xffc0) === 0xfe80) return "private"; // fe80::/10 link-local
    if ((h[0] & 0xffc0) === 0xfec0) return "private"; // fec0::/10 site-local (deprecated)
    if ((h[0] & 0xff00) === 0xff00) return "private"; // multicast
    if (h[0] === 0x64 && h[1] === 0xff9b) {
      const v4 = `${h[6] >> 8}.${h[6] & 255}.${h[7] >> 8}.${h[7] & 255}`;
      return addressClass(v4); // NAT64 of an IPv4 address
    }
    if (h[0] === 0x2002) {
      const v4 = `${h[1] >> 8}.${h[1] & 255}.${h[2] >> 8}.${h[2] & 255}`;
      return addressClass(v4); // 6to4 of an IPv4 address
    }
    return "";
  }
  return "private";
}

/* ----------------------------------------------------------------- runtime */

function defaultPythonExe() {
  const named = process.env.FRIDAY_PYTHON;
  if (named && fs.existsSync(named)) return named;
  try {
    const { resolveManagedPython } = require("./python.cjs");
    const paths = require("./friday-paths.cjs");
    if (paths.hasRoot()) {
      const picked = resolveManagedPython(paths.root());
      if (picked.exe) return picked.exe;
    }
    const app = resolveManagedPython(path.join(__dirname, ".."));
    if (app.exe) return app.exe;
  } catch {
    /* no managed Python in this build */
  }
  return null;
}

function defaultPowerShellExe() {
  try {
    return require("./probe-exec.cjs").powershellPath();
  } catch {
    return "powershell.exe";
  }
}

function defaultScriptRoots() {
  const roots = [];
  try {
    const dir = require("./resource-paths.cjs").resolveResourceDir("tools");
    if (dir) roots.push(dir);
  } catch {
    /* resource paths are not available outside the app */
  }
  roots.push(path.join(__dirname, "..", "tools"));
  return [...new Set(roots.map((root) => path.resolve(root)))];
}

function defaultCatalogFile() {
  try {
    const file = require("./resource-paths.cjs").resolveConfigFile("agent-toolkit.json");
    if (file) return file;
  } catch {
    /* fall back to the checkout */
  }
  return path.join(__dirname, "..", "config", "agent-toolkit.json");
}

async function defaultWhich(bin) {
  return require("./toolchain.cjs").which(bin);
}

/**
 * One request. A name can answer with another address between the check and the connection (DNS rebinding), so a direct
 * connection goes through `guarded()`, which looks at the address it really connects to. Behind a proxy the proxy
 * finds the address itself and the check before the request is what there is.
 */
async function defaultFetch(url, init, guarded) {
  const net_ = require("./net-fetch.cjs");
  let dispatcher = null;
  try {
    await net_.primeSystemProxy();
    const undici = net_.loadUndici();
    const viaProxy =
      (await net_.electronProxyFor(String(url))).via === "proxy" ||
      net_.nodeDispatcher() instanceof undici.EnvHttpProxyAgent;
    if (!viaProxy) dispatcher = guarded(undici, net_.trustOptions());
  } catch {
    dispatcher = null; // no undici in this build: net-fetch takes its own way
  }
  return net_.fetchCompat(url, dispatcher ? { ...init, dispatcher } : init);
}

function killTree(child, platform) {
  if (!child || child.exitCode != null) return;
  try {
    if (platform === "win32" && child.pid) {
      // The one whole-tree stop (taskkill /T /F) lives in the lifecycle module.
      require("./app-lifecycle.cjs").killProcessTree(child.pid, { platform });
    } else if (child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  } catch {
    /* already gone */
  }
}

/* ------------------------------------------------------- stop everything */

const STOPPED = "Stop everything ended this. What was already done stays done.";
const actionNow = new AsyncLocalStorage();
/** The toolkit actions that have not answered yet, each with the programs it runs. */
const openActions = new Set();
let wiredToStop = false;

/**
 * Runs one toolkit action so that Stop everything reaches it: its programs end, it starts no new one and gets no new
 * place to write, and `stopped()` tells its own loops. Work it left running as a toolkit job is stopped as that job.
 */
async function runAction(work) {
  if (!wiredToStop) {
    wiredToStop = true;
    require("./toolkit-jobs.cjs").onStopAll(stopActions);
  }
  const action = { stopped: actionNow.getStore()?.stopped === true, programs: new Set() };
  openActions.add(action);
  try {
    return await actionNow.run(action, work);
  } finally {
    openActions.delete(action);
  }
}

function stopActions() {
  for (const action of openActions) {
    action.stopped = true;
    for (const end of action.programs) end();
  }
}

/** True once Stop everything was pressed while this action runs. */
const stopped = () => actionNow.getStore()?.stopped === true;
const stoppedAnswer = () => ({ ok: false, halted: true, error: STOPPED });

const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * The runtime. Every dependency can be replaced for a test:
 * `{ which, platform, spawn, pythonExe, powershellExe, fetch, lookup, now, catalogFile, scriptRoots, home,
 * killGraceMs }`.
 */
function createRuntime(deps = {}) {
  const platform = deps.platform || process.platform;
  const whichImpl = deps.which || defaultWhich;
  const spawnImpl = deps.spawn || spawn;
  const fetchImpl = deps.fetch || defaultFetch;
  const lookup =
    deps.lookup || ((host) => dns.promises.lookup(host, { all: true, verbatim: true }));
  const now = deps.now || (() => Date.now());
  const home = path.resolve(deps.home || os.homedir());
  const pythonExe = deps.pythonExe || defaultPythonExe;
  const powershellExe = deps.powershellExe || defaultPowerShellExe;
  const killGraceMs = Number.isFinite(deps.killGraceMs) ? deps.killGraceMs : KILL_GRACE_MS;
  const scriptRoots = () =>
    (deps.scriptRoots ? deps.scriptRoots : defaultScriptRoots()).map((root) => path.resolve(root));
  const catalogFile = deps.catalogFile || defaultCatalogFile;

  const whichCache = new Map();
  let catalogCache = null;
  let healthCache = null;
  const listeners = new Set();

  /** Drops every cached answer (an install or a scan changed the PC). */
  function clearCaches() {
    whichCache.clear();
    catalogCache = null;
    healthCache = null;
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* a listener never breaks a clear */
      }
    }
  }

  function onCleared(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  /* ------------------------------------------------------- programs */

  /** `{ present, path }` for a program on PATH; answers are kept 30 s. */
  async function which(bin) {
    const name = String(bin || "").trim();
    if (!name || !/^[A-Za-z0-9._+-]{1,64}$/.test(name)) return { present: false, path: null };
    const hit = whichCache.get(name);
    if (hit && now() - hit.at < WHICH_TTL_MS) return hit.value;
    let found = null;
    try {
      found = await whichImpl(name);
    } catch {
      found = null;
    }
    const value = { present: Boolean(found), path: found || null };
    whichCache.set(name, { at: now(), value });
    return value;
  }

  function catalogRows() {
    if (catalogCache) return catalogCache;
    const rows = new Map();
    try {
      const file = typeof catalogFile === "function" ? catalogFile() : catalogFile;
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const group of ["prefetch", "onDemand"]) {
        for (const row of Array.isArray(raw[group]) ? raw[group] : []) {
          if (!row || typeof row.id !== "string") continue;
          rows.set(row.id, {
            id: row.id,
            // The Install Manager row name: `catalog` when it differs from the tool id.
            name: typeof row.catalog === "string" && row.catalog ? row.catalog : row.id,
            pkg: typeof row.catalog === "string" && row.catalog ? row.catalog : row.id,
            group,
            probe: isPlain(row.probe) ? row.probe : null,
          });
        }
      }
    } catch {
      /* an unreadable catalogue names no row */
    }
    catalogCache = rows;
    return rows;
  }

  /** The Install Manager row of a catalogue id (config/agent-toolkit.json), or null. */
  function catalogRow(catalogId) {
    return catalogRows().get(String(catalogId || "")) || null;
  }

  function installHint(bin, catalogId) {
    const row = catalogRow(catalogId);
    const name = row ? row.name : String(catalogId || bin);
    return {
      ok: false,
      needsInstall: { catalogId: row ? row.id : catalogId || null, name, bin: String(bin) },
      error: `Install ${name} from the Install Manager, then try again.`,
    };
  }

  /** null when `bin` is on this PC, otherwise the Install Manager hint (nothing is downloaded). */
  async function need(bin, catalogId) {
    const found = await which(bin);
    return found.present ? null : installHint(bin, catalogId);
  }

  /** null on an allowed OS, otherwise `{ ok:false, unsupported:true }`. */
  function platformGuard(list = ["win32"]) {
    const allowed = Array.isArray(list) ? list : [list];
    if (!allowed.length || allowed.includes(platform)) return null;
    const names = { win32: "Windows", darwin: "macOS", linux: "Linux" };
    const label = allowed.map((entry) => names[entry] || entry).join(" or ");
    return { ok: false, unsupported: true, error: `${label} only.` };
  }

  /**
   * Runs a child with an argument list. `{ cwd, timeoutMs, maxBytes, input, env }`. The shell is never used, the
   * window is hidden, and on timeout the whole process tree is ended. Output past `maxBytes` ends the run too.
   */
  function spawnCapture(exe, args, opts = {}) {
    const timeoutMs = Math.max(100, Number(opts.timeoutMs) || DEFAULT_RUN_TIMEOUT_MS);
    const maxBytes = Math.max(1024, Number(opts.maxBytes) || DEFAULT_RUN_MAX_BYTES);
    const started = now();
    if (stopped())
      return Promise.resolve({ code: null, stdout: "", stderr: "", ...stoppedAnswer() });
    const action = actionNow.getStore();
    return new Promise((resolve) => {
      let child;
      try {
        child = spawnImpl(exe, (args || []).map(String), {
          cwd: opts.cwd || undefined,
          env: opts.env || process.env,
          shell: false,
          windowsHide: true,
          detached: platform !== "win32",
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (error) {
        resolve({
          ok: false,
          code: null,
          stdout: "",
          stderr: "",
          error: String(error.message || error),
        });
        return;
      }
      const out = [];
      let outBytes = 0;
      let errText = "";
      // A letter of two or three bytes may arrive in two pieces.
      const errDecoder = new StringDecoder("utf8");
      let truncated = false;
      let timedOut = false;
      let settled = false;
      let grace = null;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (grace) clearTimeout(grace);
        action?.programs.delete(end);
        resolve({ ms: now() - started, ...result });
      };
      const end = () => {
        killTree(child, platform);
        finish({
          code: null,
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: errText,
          ...stoppedAnswer(),
        });
      };
      action?.programs.add(end);
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child, platform);
        // A process that outlives the kill (or a grandchild that keeps the pipes open) never sends "close": the
        // answer still comes, a few seconds after the time limit.
        grace = setTimeout(
          () =>
            finish({
              ok: false,
              code: null,
              stdout: Buffer.concat(out).toString("utf8"),
              stderr: errText,
              timedOut: true,
              error: `Stopped after ${Math.round(timeoutMs / 1000)} s.`,
            }),
          killGraceMs,
        );
      }, timeoutMs);
      if (timer.unref) timer.unref();
      child.stdout?.on("data", (chunk) => {
        if (truncated) return;
        const room = maxBytes - outBytes;
        if (chunk.length > room) {
          out.push(chunk.subarray(0, Math.max(0, room)));
          outBytes = maxBytes;
          truncated = true;
          killTree(child, platform);
          return;
        }
        out.push(chunk);
        outBytes += chunk.length;
      });
      child.stderr?.on("data", (chunk) => {
        errText = (errText + errDecoder.write(chunk)).slice(-STDERR_TAIL);
      });
      child.on("error", (error) => {
        const missing = error && error.code === "ENOENT";
        finish({
          ok: false,
          code: null,
          stdout: "",
          stderr: errText,
          error: missing ? `${path.basename(exe)} was not found.` : String(error.message || error),
          ...(missing ? { missing: true } : {}),
        });
      });
      child.on("close", (code) => {
        const stdout = Buffer.concat(out).toString("utf8");
        if (timedOut)
          finish({
            ok: false,
            code,
            stdout,
            stderr: errText,
            timedOut: true,
            error: `Stopped after ${Math.round(timeoutMs / 1000)} s.`,
          });
        else
          finish({
            ok: code === 0 && !truncated,
            code,
            stdout,
            stderr: errText,
            ...(truncated
              ? { truncated: true, error: `Output passed ${maxBytes} bytes, so the run was ended.` }
              : code === 0
                ? {}
                : {
                    error:
                      errText.trim().split(/\r?\n/).slice(-3).join(" ") || `Exited with ${code}.`,
                  }),
          });
      });
      // A program that ends before it read all of its input answers with an "error" event (EPIPE), never a crash.
      child.stdin?.on?.("error", () => {});
      try {
        if (opts.input != null) child.stdin?.end(String(opts.input));
        else child.stdin?.end();
      } catch {
        /* the child closed its input */
      }
    });
  }

  /**
   * Runs a program found on PATH. A missing program answers with the Install Manager hint (`opts.catalogId` names the
   * row). A Windows batch file is never run this way: it would need a shell.
   */
  async function runBin(bin, args = [], opts = {}) {
    const found = await which(bin);
    if (!found.present) return installHint(bin, opts.catalogId);
    if (platform === "win32" && /\.(cmd|bat)$/i.test(found.path))
      return {
        ok: false,
        error: `${bin} is a batch file, which FRIDAY does not run without a shell.`,
      };
    const result = await spawnCapture(found.path, args, opts);
    return { bin: String(bin), ...result };
  }

  /** True when `file` is a real file inside one of the toolkit folders (a helper FRIDAY ships). */
  function isShippedScript(file, ext) {
    if (!file || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== ext) return false;
    let real;
    try {
      real = fs.realpathSync(file);
      if (!fs.statSync(real).isFile()) return false;
    } catch {
      return false;
    }
    return scriptRoots().some((root) => {
      let base = root;
      try {
        base = fs.realpathSync(root);
      } catch {
        /* the root is not there */
      }
      return real.startsWith(base + path.sep);
    });
  }

  function lastJson(text) {
    const lines = String(text || "")
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.trim());
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        return { ok: true, value: JSON.parse(lines[i]) };
      } catch {
        /* not the JSON line */
      }
    }
    return { ok: false };
  }

  /**
   * Runs a fixed Python helper of a toolkit with the kernel's Python, isolated (`-I`: no user site, no PYTHONPATH, the
   * script folder not on the path) and in UTF-8 mode (`-X utf8`). `payload` goes in as JSON on stdin; the helper prints
   * one JSON object.
   */
  async function runPython(scriptAbs, payload = {}, opts = {}) {
    if (!isShippedScript(scriptAbs, ".py"))
      return { ok: false, error: "Only a Python helper shipped inside a toolkit can run." };
    const exe = typeof pythonExe === "function" ? pythonExe() : pythonExe;
    if (!exe)
      return {
        ok: false,
        needsPython: true,
        error:
          "FRIDAY's Python is not set up yet. Run Setup or repair it in Doctor, then try again.",
      };
    // `-I` ignores every PYTHON* variable (PYTHONUTF8, PYTHONIOENCODING), so UTF-8 mode is asked on the command line:
    // without it a Windows Python reads stdin in the ANSI code page and "ü" or "न" in the payload arrive garbled.
    const result = await spawnCapture(exe, ["-I", "-X", "utf8", scriptAbs], {
      ...opts,
      input: JSON.stringify(payload ?? {}),
    });
    const parsed = lastJson(result.stdout);
    if (parsed.ok && isPlain(parsed.value)) {
      return result.ok || parsed.value.ok === false
        ? parsed.value
        : { ...parsed.value, ok: false, error: parsed.value.error || result.error };
    }
    if (result.missing)
      return { ok: false, needsPython: true, error: "FRIDAY's Python could not be started." };
    return {
      ok: false,
      error: result.error || "The helper gave no answer.",
      ...(result.timedOut ? { timedOut: true } : {}),
      stderr: String(result.stderr || "").slice(-1200),
    };
  }

  /**
   * Runs a fixed .ps1 helper of a toolkit with Windows PowerShell (-NoProfile, -NonInteractive, -ExecutionPolicy
   * Bypass, -File). `params` reach the script as `-Json <base64 of the JSON>`, never interpolated into a command.
   * The script prints one JSON object.
   */
  async function runPowerShell(scriptAbs, params = {}, opts = {}) {
    const guard = platformGuard(["win32"]);
    if (guard) return guard;
    if (!isShippedScript(scriptAbs, ".ps1"))
      return { ok: false, error: "Only a PowerShell helper shipped inside a toolkit can run." };
    const exe = typeof powershellExe === "function" ? powershellExe() : powershellExe;
    const encoded = Buffer.from(JSON.stringify(params ?? {}), "utf8").toString("base64");
    const result = await spawnCapture(
      exe,
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        scriptAbs,
        "-Json",
        encoded,
      ],
      opts,
    );
    const parsed = lastJson(result.stdout);
    if (parsed.ok && isPlain(parsed.value)) {
      return result.ok || parsed.value.ok === false
        ? parsed.value
        : { ...parsed.value, ok: false, error: parsed.value.error || result.error };
    }
    return {
      ok: false,
      error: result.error || "The helper gave no answer.",
      ...(result.timedOut ? { timedOut: true } : {}),
      stderr: String(result.stderr || "").slice(-1200),
    };
  }

  /* -------------------------------------------------------- folders */

  const clean = (list) =>
    (Array.isArray(list) ? list : [])
      .map((entry) => String(entry || "").trim())
      .filter((entry) => entry && path.isAbsolute(entry))
      .map((entry) => path.resolve(entry));

  /** `{ workspace, read, write, readOnly }` from `ctx.folders` (main passes the kernel's own lists). */
  function folders(ctx = {}) {
    const given = isPlain(ctx.folders) ? ctx.folders : {};
    const workspace =
      given.workspace && path.isAbsolute(String(given.workspace))
        ? path.resolve(String(given.workspace))
        : ctx.root && path.isAbsolute(String(ctx.root))
          ? path.resolve(String(ctx.root))
          : null;
    return {
      workspace,
      read: clean(given.read),
      write: clean(given.write),
      readOnly: clean(given.readOnly),
    };
  }

  const within = (target, root) => {
    if (!root) return false;
    const a = platform === "win32" ? target.toLowerCase() : target;
    const b = platform === "win32" ? root.toLowerCase() : root;
    return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
  };

  /** The path the disk itself gives; on Windows it also spells a short name (SECRET~1.JSO) out in full. */
  const realPath = (target) =>
    platform === "win32" ? fs.realpathSync.native(target) : fs.realpathSync(target);

  const realish = (target) => realPlace(target, realPath);

  const realRoot = (root) => {
    try {
      return realPath(root);
    } catch {
      return root;
    }
  };

  function tooBroad(target) {
    const resolved = path.resolve(target);
    return path.parse(resolved).root === resolved || resolved === home;
  }

  /**
   * What Windows would open under another name than the one written: a file's hidden stream (notes.txt:x) and a folder
   * on another computer. The second is refused before the disk is asked, because only looking at \\\\host\\share
   * already signs in to that computer with the owner's Windows account.
   */
  function windowsPathProblem(f, text) {
    if (platform !== "win32") return null;
    if (/^[\\/]{2}/.test(text)) {
      const asked = `${path.win32.resolve(text).toLowerCase()}\\`;
      const granted = [f.workspace, ...f.read, ...f.write]
        .filter(Boolean)
        .some((root) =>
          asked.startsWith(`${path.win32.resolve(root).toLowerCase().replace(/\\+$/, "")}\\`),
        );
      return granted
        ? null
        : "That is a folder on another computer, outside the folders you allowed FRIDAY to use.";
    }
    return text.replace(/^[a-z]:/i, "").includes(":")
      ? "A file name cannot hold a colon, so that path is not valid."
      : null;
  }

  function ownFolder(f, text) {
    const [first, ...rest] = text.split(/[\\/]+/);
    if (!/^(?:downloads|documents|desktop|pictures|videos|music)$/i.test(first)) return null;
    if (f.workspace && fs.existsSync(path.join(f.workspace, first))) return null;
    const root = [...f.write, ...f.read].find(
      (dir) => path.basename(dir).toLowerCase() === first.toLowerCase(),
    );
    return root ? path.resolve(root, ...rest) : null;
  }

  function resolveIn(ctx, raw, mode) {
    if (mode === "write" && stopped()) return stoppedAnswer();
    const f = folders(ctx);
    const text = String(raw == null ? "" : raw).trim();
    if (!text) return { ok: false, error: "Give a file or folder." };
    if (/\0/.test(text)) return { ok: false, error: "That path is not valid." };
    if (!f.workspace && !path.isAbsolute(text))
      return { ok: false, error: "No FRIDAY workspace is selected." };
    const refused = windowsPathProblem(f, text);
    if (refused) return { ok: false, error: refused };
    const target = path.isAbsolute(text)
      ? path.resolve(text)
      : (ownFolder(f, text) ?? path.resolve(f.workspace, text));
    if (tooBroad(target))
      return {
        ok: false,
        error: "That is a whole drive or your home folder: pick a folder inside it.",
      };
    const real = realish(target);
    // FRIDAY's own security folder (the encrypted secrets, the credentials) is never a toolkit's to open.
    const guarded = f.workspace
      ? ["security", "Security"].map((name) => path.join(realRoot(f.workspace), name))
      : [];
    if (
      isSensitivePath(real) ||
      isSensitivePath(target) ||
      guarded.some((dir) => within(real, dir) || within(target, dir))
    )
      return { ok: false, error: "That file holds credentials, so FRIDAY does not open it." };
    const roots =
      mode === "write"
        ? [f.workspace, ...f.write].filter(Boolean)
        : [f.workspace, ...f.read, ...f.write].filter(Boolean);
    // The real path decides: a link inside the workspace that leads elsewhere is outside.
    const inside = roots.some((root) => within(real, realRoot(root)));
    if (!inside)
      return {
        ok: false,
        error:
          mode === "write"
            ? "That path is outside the workspace and the folders you allowed FRIDAY to write."
            : "That path is outside the folders FRIDAY may read.",
      };
    if (
      mode === "write" &&
      f.readOnly.some((root) => within(real, realRoot(root)) || within(target, root))
    )
      return { ok: false, error: "That folder is kept read-only, so FRIDAY does not write in it." };
    return { ok: true, path: target };
  }

  /** A path FRIDAY may read: inside the workspace or a folder the owner granted. */
  const resolveRead = (ctx, p) => resolveIn(ctx, p, "read");
  /** A path FRIDAY may write: inside the workspace or a writable folder, never under a read-only one. */
  const resolveWrite = (ctx, p) => resolveIn(ctx, p, "write");

  /**
   * Where an action writes its result. `opts.out` (the caller's chosen path) wins; otherwise beside `input` as
   * "<name>-<suffix>.<ext>" (or in `opts.dir`). An existing file is refused unless `opts.overwrite` is true.
   */
  function outputPath(ctx, input, opts = {}) {
    let wanted;
    if (opts.out) wanted = String(opts.out);
    else {
      const source = String(input || "");
      const ext = String(opts.ext || path.extname(source).slice(1) || "out").replace(/^\./, "");
      const base = path.basename(source, path.extname(source)) || "output";
      const name = `${base}${opts.suffix ? `-${opts.suffix}` : ""}.${ext}`;
      const dir = opts.dir
        ? String(opts.dir)
        : source
          ? path.dirname(
              path.isAbsolute(source) ? source : path.join(folders(ctx).workspace || "", source),
            )
          : folders(ctx).workspace || "";
      wanted = path.join(dir, name);
    }
    const checked = resolveWrite(ctx, wanted);
    if (!checked.ok) return checked;
    if (!opts.overwrite && fs.existsSync(checked.path))
      return {
        ok: false,
        exists: true,
        path: checked.path,
        error: `${path.basename(checked.path)} already exists. Say overwrite to replace it, or pick another name.`,
      };
    return checked;
  }

  /** Writes a result file atomically (electron/safe-write.cjs), creating its folder. */
  function writeOutput(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const safe = require("./safe-write.cjs");
    safe.writeFileSafe(file, data);
    return { ok: true, path: file, bytes: Buffer.byteLength(data) };
  }

  /* ----------------------------------------------------------- network */

  const agents = new Map();

  /** The direct connections of this runtime: the address is checked again at the moment of connecting. */
  function guardedAgent(allowLocal, undici, trust) {
    if (agents.has(allowLocal)) return agents.get(allowLocal);
    const agent = new undici.Agent({
      keepAliveTimeout: 10_000,
      connections: 16,
      connect: {
        timeout: 30_000,
        autoSelectFamily: true,
        autoSelectFamilyAttemptTimeout: 500,
        ...trust,
        lookup: (host, options, done) => {
          Promise.resolve(lookup(host)).then(
            (answer) => {
              const rows = (Array.isArray(answer) ? answer : [answer]).map((entry) => {
                const address = typeof entry === "string" ? entry : entry.address;
                return { address, family: net.isIPv6(address) ? 6 : 4 };
              });
              if (!rows.length) return done(new Error(`Could not find ${host}.`));
              if (!allowLocal && rows.some((row) => addressClass(row.address)))
                return done(
                  new Error(
                    `${host} now points to this PC or the local network, so it was refused`,
                  ),
                );
              return options.all ? done(null, rows) : done(null, rows[0].address, rows[0].family);
            },
            (error) => done(error),
          );
        },
      },
    });
    agents.set(allowLocal, agent);
    return agent;
  }

  /** null when `url` may be fetched, otherwise why not. DNS answers are checked too (no rebinding to a LAN host). */
  async function checkUrl(url, { allowLocal = false } = {}) {
    let parsed;
    try {
      parsed = new URL(String(url));
    } catch {
      return "That is not a web address.";
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return "Only http and https addresses can be fetched.";
    if (parsed.username || parsed.password)
      return "An address with a user name or password is not fetched.";
    const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const port = Number(parsed.port) || (parsed.protocol === "https:" ? 443 : 80);
    let addresses;
    if (net.isIP(host)) addresses = [host];
    else if (host === "localhost" || host.endsWith(".localhost")) addresses = ["127.0.0.1"];
    else {
      try {
        const answer = await lookup(host);
        addresses = (Array.isArray(answer) ? answer : [answer]).map((entry) =>
          typeof entry === "string" ? entry : entry.address,
        );
      } catch {
        return `Could not find ${host}.`;
      }
    }
    if (!addresses.length) return `Could not find ${host}.`;
    for (const address of addresses) {
      const kind = addressClass(address);
      if (!kind) continue;
      if (!allowLocal)
        return `${host} is on this PC or the local network, which toolkits do not reach.`;
      if (kind === "loopback" && FRIDAY_PORTS.has(port))
        return "That is one of FRIDAY's own services, which a toolkit never calls.";
    }
    return null;
  }

  function cacheFileFor(opts) {
    if (!opts.cacheKey) return null;
    const ctx = isPlain(opts.ctx) ? opts.ctx : {};
    const workspace = opts.cacheRoot || folders(ctx).workspace;
    if (!workspace) return null;
    const toolkit = String(opts.toolkit || ctx.toolkitId || "shared")
      .replace(/^tools\//, "")
      .replace(/[^a-z0-9._-]+/gi, "-");
    const digest = crypto
      .createHash("sha256")
      .update(String(opts.cacheKey))
      .digest("hex")
      .slice(0, 32);
    return path.join(workspace, "cache", "toolkits", toolkit, `${digest}.json`);
  }

  function readCache(file) {
    if (!file) return null;
    try {
      const row = JSON.parse(fs.readFileSync(file, "utf8"));
      return isPlain(row) && typeof row.at === "number" ? row : null;
    } catch {
      return null;
    }
  }

  function writeCache(file, row) {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      require("./safe-write.cjs").writeFileSafe(file, JSON.stringify(row));
    } catch {
      /* a cache that cannot be written only costs a fetch */
    }
  }

  async function readBody(res, maxBytes) {
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const parts = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) {
          parts.push(Buffer.from(value).subarray(0, value.length - (total - maxBytes)));
          try {
            await reader.cancel();
          } catch {
            /* already closed */
          }
          return { text: Buffer.concat(parts).toString("utf8"), truncated: true };
        }
        parts.push(Buffer.from(value));
      }
      return { text: Buffer.concat(parts).toString("utf8"), truncated: false };
    }
    const text = await res.text();
    return text.length > maxBytes
      ? { text: text.slice(0, maxBytes), truncated: true }
      : { text, truncated: false };
  }

  const KEPT_HEADERS = [
    "content-type",
    "deprecation",
    "sunset",
    "etag",
    "last-modified",
    "retry-after",
  ];

  /**
   * GET (or `opts.method`) a page. `{ timeoutMs, maxBytes, headers, sensitiveHeaders, body, method, cacheKey, ttlMs,
   * keep, ctx, toolkit, allowLocal }`. Credential headers are dropped when a redirect leaves the first origin. A fresh cache answers without a request; a failed request answers from an older cache marked
   * `cached: true, stale: true`. Answers `{ ok, status, text, headers, url, cached?, truncated? }`.
   */
  async function fetchText(url, opts = {}) {
    const cacheFile = cacheFileFor(opts);
    // `keep(text)` tells an answer from a page put in its place (a Wi-Fi login): only an answer is cached.
    const usable = (text) => typeof opts.keep !== "function" || opts.keep(text);
    const copy = readCache(cacheFile);
    const cached = copy && usable(copy.value && copy.value.text) ? copy : null;
    const ttl = Number(opts.ttlMs) || 0;
    if (cached && ttl > 0 && now() - cached.at < ttl)
      return { ...cached.value, cached: true, cachedAt: cached.at };
    const timeoutMs = Math.max(500, Number(opts.timeoutMs) || DEFAULT_FETCH_TIMEOUT_MS);
    const maxBytes = Math.max(1024, Number(opts.maxBytes) || DEFAULT_FETCH_MAX_BYTES);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (timer.unref) timer.unref();
    const fallback = (error, extra = {}) =>
      cached
        ? { ...cached.value, cached: true, stale: true, cachedAt: cached.at, warning: error }
        : { ok: false, error, ...extra };
    try {
      let current = String(url);
      let method = String(opts.method || "GET").toUpperCase();
      let body = opts.body;
      let given = isPlain(opts.headers) ? { ...opts.headers } : {};
      // Credentials never follow a redirect to another site: Authorization, Cookie and any header the caller marks
      // sensitive (a stored secret) are dropped at the first hop that leaves the origin.
      const sensitive = new Set(
        [
          "authorization",
          "proxy-authorization",
          "cookie",
          ...(Array.isArray(opts.sensitiveHeaders) ? opts.sensitiveHeaders : []),
        ].map((name) => String(name).toLowerCase()),
      );
      let origin = null;
      try {
        origin = new URL(current).origin;
      } catch {
        origin = null;
      }
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        const refused = await checkUrl(current, { allowLocal: opts.allowLocal === true });
        if (refused) return { ok: false, error: refused, blocked: true };
        if (origin && new URL(current).origin !== origin) {
          given = Object.fromEntries(
            Object.entries(given).filter(([name]) => !sensitive.has(name.toLowerCase())),
          );
          origin = null;
        }
        const headers = {
          "user-agent": USER_AGENT,
          ...given,
        };
        let res;
        try {
          res = await fetchImpl(
            current,
            {
              method,
              headers,
              body: method === "GET" || method === "HEAD" ? undefined : body,
              redirect: "manual",
              signal: controller.signal,
            },
            (undici, trust) => guardedAgent(opts.allowLocal === true, undici, trust),
          );
        } catch (error) {
          if (error && error.code === "LOCAL_ONLY")
            return {
              ok: false,
              privacy: true,
              error: "Privacy mode keeps this request on the PC.",
            };
          if (controller.signal.aborted)
            return fallback(`No answer within ${Math.round(timeoutMs / 1000)} s.`, {
              timedOut: true,
            });
          return fallback(
            `Could not reach ${new URL(current).hostname}: ${error?.cause?.message || error?.message || error}`,
            {
              offline: true,
            },
          );
        }
        if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
          try {
            current = new URL(res.headers.get("location"), current).toString();
          } catch {
            return { ok: false, error: "The site redirects to an address that is not valid." };
          }
          if (
            res.status === 303 ||
            ((res.status === 301 || res.status === 302) && method === "POST")
          ) {
            method = "GET";
            body = undefined;
          }
          continue;
        }
        let text;
        let truncated;
        try {
          ({ text, truncated } = await readBody(res, maxBytes));
        } catch (error) {
          // The connection ended, or the time ran out, in the middle of the page.
          return controller.signal.aborted
            ? fallback(`No answer within ${Math.round(timeoutMs / 1000)} s.`, { timedOut: true })
            : fallback(
                `${new URL(current).hostname} stopped answering in the middle: ${error?.message || error}`,
                { offline: true },
              );
        }
        const kept = {};
        for (const name of KEPT_HEADERS) {
          const value = res.headers.get(name);
          if (value) kept[name] = value;
        }
        const value = {
          ok: res.status >= 200 && res.status < 300,
          status: res.status,
          url: current,
          text,
          headers: kept,
          ...(truncated ? { truncated: true } : {}),
          ...(res.status >= 200 && res.status < 300
            ? {}
            : { error: `The site answered ${res.status}.` }),
        };
        if (value.ok && !truncated && !usable(text))
          return cached ? fallback("The site sent something other than its answer.") : value;
        if (value.ok && !truncated && cacheFile) writeCache(cacheFile, { at: now(), value });
        if (!value.ok && res.status >= 500) return fallback(value.error, { status: res.status });
        return value;
      }
      return { ok: false, error: "Too many redirects." };
    } finally {
      clearTimeout(timer);
    }
  }

  /** fetchText, then JSON.parse: `{ ok, status, json, headers, cached? }`. */
  async function fetchJson(url, opts = {}) {
    const result = await fetchText(url, {
      ...opts,
      headers: { accept: "application/json", ...(isPlain(opts.headers) ? opts.headers : {}) },
    });
    if (!result.ok && !result.cached) return result;
    try {
      const json = JSON.parse(result.text);
      const { text: _text, ...rest } = result;
      return { ...rest, ok: result.ok !== false, json };
    } catch {
      return { ok: false, status: result.status, error: "The answer was not JSON." };
    }
  }

  /* ------------------------------------------------------------- health */

  /** The Python modules of `mods` that are missing, in one process; null when there is no Python to ask. */
  async function missingPythonModules(mods) {
    const wanted = [
      ...new Set(
        (mods || []).map(String).filter((mod) => /^[A-Za-z_][A-Za-z0-9_.]{0,63}$/.test(mod)),
      ),
    ];
    if (!wanted.length) return [];
    const exe = typeof pythonExe === "function" ? pythonExe() : pythonExe;
    if (!exe) return null;
    const code =
      "import importlib.util,json,sys\n" +
      "out={}\n" +
      "for m in json.load(sys.stdin):\n" +
      "    try:\n" +
      "        out[m]=importlib.util.find_spec(m) is not None\n" +
      "    except Exception:\n" +
      "        out[m]=False\n" +
      "print(json.dumps(out))\n";
    const result = await spawnCapture(exe, ["-I", "-c", code], {
      input: JSON.stringify(wanted),
      timeoutMs: 20_000,
    });
    const parsed = lastJson(result.stdout);
    if (!parsed.ok || !isPlain(parsed.value)) return null;
    return wanted.filter((mod) => parsed.value[mod] !== true);
  }

  /** One requirement record: `{ ok, missing:[{bin,catalogId,name}], python:[mods], platformOk, network }`. */
  async function checkRequires(requires, pythonMissing) {
    const req = isPlain(requires) ? requires : {};
    const missing = [];
    for (const entry of Array.isArray(req.bins) ? req.bins : []) {
      const bin = typeof entry === "string" ? entry : entry && entry.bin;
      if (!bin) continue;
      const found = await which(bin);
      if (!found.present) {
        const catalogId = typeof entry === "object" ? entry.catalogId || null : null;
        const row = catalogRow(catalogId);
        missing.push({
          bin: String(bin),
          catalogId: row ? row.id : catalogId,
          name: row ? row.name : String(bin),
        });
      }
    }
    // `anyBins`: one of them is enough. When none is here, each is named, so any one of them can be installed.
    const anyBins = Array.isArray(req.anyBins) ? req.anyBins : [];
    if (anyBins.length) {
      const absent = [];
      let onePresent = false;
      for (const entry of anyBins) {
        const bin = typeof entry === "string" ? entry : entry && entry.bin;
        if (!bin) continue;
        if ((await which(bin)).present) {
          onePresent = true;
          break;
        }
        const catalogId = typeof entry === "object" ? entry.catalogId || null : null;
        const row = catalogRow(catalogId);
        absent.push({
          bin: String(bin),
          catalogId: row ? row.id : catalogId,
          name: row ? row.name : String(bin),
          either: true,
        });
      }
      if (!onePresent) missing.push(...absent);
    }
    const mods = Array.isArray(req.python) ? req.python.map(String) : [];
    const python =
      pythonMissing === null ? mods : mods.filter((mod) => (pythonMissing || []).includes(mod));
    const platforms = Array.isArray(req.platform) ? req.platform.map(String) : [];
    const platformOk = !platforms.length || platforms.includes(platform);
    return {
      ok: missing.length === 0 && python.length === 0 && platformOk,
      missing,
      python,
      platformOk,
      network: req.network === true,
    };
  }

  /**
   * `{ [toolkitId]: { ok, missing, python, platformOk, network, actions: { [name]: {…same} } } }` for the listed
   * toolkits (tools.cjs list items). Cached 5 minutes; `force` asks again. Python is asked once for every module.
   */
  async function healthOf(items, { force = false } = {}) {
    if (!force && healthCache && now() - healthCache.at < HEALTH_TTL_MS) return healthCache.value;
    const list = (Array.isArray(items) ? items : []).filter(
      (item) => item && item.id && (item.tree === undefined || item.tree === "tools"),
    );
    const allMods = new Set();
    for (const item of list) {
      for (const action of item.actions || []) {
        const req = action.requires || item.toolRequires;
        for (const mod of isPlain(req) && Array.isArray(req.python) ? req.python : [])
          allMods.add(String(mod));
      }
    }
    const pythonMissing = allMods.size ? await missingPythonModules([...allMods]) : [];
    const value = {};
    for (const item of list) {
      const actions = {};
      const missing = new Map();
      const python = new Set();
      let platformOk = true;
      let network = false;
      let anyOk = false;
      const own = Array.isArray(item.actions) ? item.actions : [];
      for (const action of own) {
        const state = await checkRequires(
          action.requires || item.toolRequires || null,
          pythonMissing,
        );
        actions[action.name] = state;
        for (const entry of state.missing) missing.set(entry.bin, entry);
        for (const mod of state.python) python.add(mod);
        if (!state.platformOk) platformOk = false;
        if (state.network || action.network) network = true;
        if (state.ok) anyOk = true;
      }
      const all = Object.values(actions);
      value[item.id] = {
        ok: all.every((state) => state.ok),
        partly: !all.every((state) => state.ok) && anyOk,
        missing: [...missing.values()],
        python: [...python],
        platformOk,
        network,
        actions,
      };
    }
    healthCache = { at: now(), value };
    return value;
  }

  /** The whole cached health map (never computes), or null when no check ran in the last 5 minutes. */
  function healthSnapshot() {
    return healthCache && now() - healthCache.at < HEALTH_TTL_MS ? healthCache.value : null;
  }

  /** The cached health of one action (never computes), or null when not known yet. */
  function cachedHealth(toolkitId, actionName) {
    if (!healthCache) return null;
    const entry = healthCache.value[toolkitId];
    if (!entry) return null;
    return actionName ? entry.actions[actionName] || null : entry;
  }

  return {
    which,
    catalogRow,
    catalogRows: () => [...catalogRows().values()],
    need,
    installHint,
    runBin,
    runPython,
    runPowerShell,
    folders,
    resolveRead,
    resolveWrite,
    outputPath,
    writeOutput,
    checkUrl,
    fetchText,
    fetchJson,
    platformGuard,
    checkRequires,
    healthOf,
    cachedHealth,
    healthSnapshot,
    missingPythonModules,
    clearCaches,
    onCleared,
    stopped,
    platform,
  };
}

const runtime = createRuntime();

module.exports = {
  ...runtime,
  runAction,
  createRuntime,
  addressClass,
  isSensitivePath,
  realPlace,
  FRIDAY_PORTS,
  USER_AGENT,
  WHICH_TTL_MS,
  HEALTH_TTL_MS,
};
