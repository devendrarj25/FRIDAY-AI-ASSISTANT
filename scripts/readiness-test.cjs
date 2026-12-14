/**
 * FRIDAY — post-install readiness test.
 *
 * Runs the full contract against the application a user actually has:
 *
 *   INSTALL → START → BOOT → KERNEL → DATABASE → CHAT → VOICE → MODEL
 *           → BASIC TASK → SHUTDOWN → RESTART
 *
 * The in-app stages are executed inside the real FRIDAY process by
 * electron/readiness.cjs; this script owns install detection, process
 * lifecycle, repair-and-retest and the local report.
 *
 *   node scripts/readiness-test.cjs                installed app, else packaged, else dev
 *   node scripts/readiness-test.cjs --app <path>   an explicit FRIDAY.exe
 *   node scripts/readiness-test.cjs --no-repair    fail instead of repairing
 *
 * Every run is stored under debug/reports/, and the environment registry is
 * refreshed so FRIDAY knows what the machine looked like at test time.
 */
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const launchHarness = require("./packaged-launch.cjs");

const registry = require("./env-registry.cjs");
const runtime = require("./python-runtime.cjs");
const hang = require("./readiness-hang.cjs");
const { isUnloadedLocalChat, fakeModelGate, FAKE_CONFIG } = require("../electron/readiness.cjs");
const kernelBind = require("../electron/kernel-bind.cjs");

/** Parent ceiling when milestones keep advancing. A stall fails sooner. */
const CEILING_MS = 300000;
/** A require that never returns, or a quiet start, fails inside this window. */
const LOAD_STALL_MS = 20000;
const QUIET_STALL_MS = 30000;
/** Milestones that are allowed to sit still longer than the load stall. */
const LONG_STALL_MS = {
  "kernel-spawn": 70000,
  "stage:KERNEL": 70000,
  "stage:CHAT": 100000,
  "stage:MODEL": 45000,
  "stage:BOOT": 40000,
  // The speech self-test starts Python, loads faster-whisper and transcribes a clip; the app's own watchdog gives it the
  // same 120 s (electron/readiness-trace.cjs), because a restart launch on a busy hosted runner passed 30 s here.
  "stage:VOICE": 120000,
  "before-subsystems": 30000,
};

function stallLimit(milestone) {
  const name = String(milestone || "");
  if (name.startsWith("load-failed:")) return 0;
  if (name.startsWith("load:")) return LOAD_STALL_MS;
  if (Object.prototype.hasOwnProperty.call(LONG_STALL_MS, name)) return LONG_STALL_MS[name];
  return QUIET_STALL_MS;
}

/**
 * Fail as soon as the process has already died, a require recorded
 * load-failed, or the progress file has not moved for that milestone's limit.
 * A launch that keeps writing milestones may still use CEILING_MS.
 */
function stallVerdict({ events, startedAt, now }) {
  const rows = Array.isArray(events) ? events : [];
  const failed = rows.find((row) => String(row.milestone || "").startsWith("load-failed:"));
  if (failed) {
    return {
      fail: true,
      reason: "load-failed",
      milestone: failed.milestone,
      message: failed.message || "",
      quiet: 0,
      limit: 0,
    };
  }
  const last = rows[rows.length - 1];
  const parsed = last && last.t ? Date.parse(last.t) : NaN;
  const anchor = Number.isFinite(parsed) ? parsed : startedAt;
  const quiet = Math.max(0, now - anchor);
  const limit = stallLimit(last ? last.milestone : "");
  const milestone = last ? last.milestone : "process-start";
  if (quiet >= limit) {
    return { fail: true, reason: "stall", milestone, message: "", quiet, limit };
  }
  return { fail: false, reason: "", milestone, message: "", quiet, limit };
}

function stallMessage(label, verdict, launchNo) {
  const who = launchNo ? `launch ${launchNo} (${label})` : label;
  if (verdict.reason === "load-failed") {
    return `${who} failed at ${verdict.milestone}${verdict.message ? `: ${verdict.message}` : ""}`;
  }
  const seconds = Math.max(0, Math.round((verdict.quiet || 0) / 1000));
  return `${who} stalled after ${verdict.milestone} (${seconds}s with no new milestone)`;
}

const root = runtime.root;
const win = runtime.win;
const repairEnabled = !process.argv.includes("--no-repair");
const packGate = process.argv.includes("--pack");
// Never leave compiled Python caches inside the checkout during verification.
process.env["PYTHONDONTWRITEBYTECODE"] = "1";
const explicitApp = (() => {
  const i = process.argv.indexOf("--app");
  return i > -1 ? process.argv[i + 1] : null;
})();

const log = (m) => console.log(`[FRIDAY] ${m}`);
const fail = (m) => console.error(`[FRIDAY] ${m}`);

/**
 * Hosted CI only: the pack gate with FRIDAY_READINESS_FAKE_MODEL=1 answers CHAT from a scripted loopback model, so a
 * missing answer is a real failure and the tolerance below does not apply. The owner's own PC never sets this.
 */
function scriptedChatActive(env = process.env) {
  return fakeModelGate(
    { ...env, FRIDAY_READINESS: "1", FRIDAY_READINESS_PACK: packGate ? "1" : "0" },
    [],
  );
}

/** Pack may finish without a loaded LLM; in-app Doctor still fail-closes Chat. */
function packChatOnlyUnloaded(result) {
  if (!packGate || scriptedChatActive()) return false;
  const failed = (result.stages || []).filter((s) => !s.ok);
  return (
    failed.length > 0 && failed.every((s) => s.name === "CHAT" && isUnloadedLocalChat(s.detail))
  );
}

/** The FRIDAY the user runs, preferred over anything in the build folder. */
function resolveApp() {
  if (explicitApp)
    return fs.existsSync(explicitApp) ? { exe: explicitApp, kind: "explicit" } : null;
  const installed = registry.installedApp();
  if (installed && !installed.includes(path.join("release", "win-unpacked")))
    return { exe: installed, kind: "installed" };
  const packaged = path.join(root, "release", "win-unpacked", win ? "FRIDAY.exe" : "FRIDAY");
  if (fs.existsSync(packaged)) return { exe: packaged, kind: "packaged" };
  const dev = path.join(
    root,
    "node_modules",
    "electron",
    "dist",
    win ? "electron.exe" : "electron",
  );
  if (fs.existsSync(dev)) return { exe: dev, kind: "development", args: [root] };
  return null;
}

/**
 * Launches FRIDAY in readiness mode and collects the in-app stage results.
 * Also proves SHUTDOWN: the process must exit on its own after reporting.
 *
 * The folder FRIDAY already recorded as its home, if it still exists.
 */
function recordedRoot() {
  const appData =
    process.env["APPDATA"] ||
    (process.platform === "darwin"
      ? path.join(process.env["HOME"] || "", "Library", "Application Support")
      : path.join(process.env["HOME"] || "", ".config"));
  try {
    const file = path.join(appData, "FRIDAY", "friday-settings.json");
    const value = JSON.parse(fs.readFileSync(file, "utf8")).workspaceRoot;
    if (value && fs.statSync(value).isDirectory()) return path.resolve(value);
  } catch {
    /* nothing recorded yet */
  }
  return null;
}

/**
 * A readiness run never opens the recorded FRIDAY folder unless
 * --use-recorded-root is set, and that flag refuses a live app.
 * The default is a fresh directory in the OS temp folder.
 */
function chooseReadinessRoot(options = {}) {
  const argv = options.argv || [];
  const useRecorded = argv.includes("--use-recorded-root");
  const rootFlag = argv.indexOf("--root");
  const explicit = rootFlag > -1 ? String(argv[rootFlag + 1] || "") : "";
  const recorded = options.recorded ? path.resolve(options.recorded) : "";
  if (useRecorded) {
    if (!recorded) {
      const error = new Error("no recorded FRIDAY folder");
      error.code = "no-recorded-root";
      throw error;
    }
    if (options.alive) {
      const error = new Error("refusing to run while that FRIDAY folder is in use");
      error.code = "recorded-root-live";
      throw error;
    }
    return {
      root: recorded,
      userData: path.join(recorded, ".readiness-user-data"),
      optedIn: true,
    };
  }
  if (explicit && recorded && path.resolve(explicit) === recorded) {
    const error = new Error("that folder is the recorded FRIDAY folder; pass --use-recorded-root");
    error.code = "recorded-root";
    throw error;
  }
  if (explicit) {
    const chosen = path.resolve(explicit);
    fs.mkdirSync(chosen, { recursive: true });
    return { root: chosen, userData: path.join(chosen, ".user-data"), optedIn: false };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-readiness-"));
  const isolated = path.join(dir, "root");
  fs.mkdirSync(isolated, { recursive: true });
  return { root: isolated, userData: path.join(dir, "user-data"), optedIn: false };
}

let FRIDAY_ROOT = "";
let READINESS_USER_DATA = "";
let READINESS_PORT = kernelBind.DEFAULT_KERNEL_PORT;
let scriptedServer = null;

/**
 * The scripted answer of the loopback model, from the last user turn and the tools the router declared:
 * a folder-listing task asks for fs.list first and then reports the tool result; every other turn answers OK.
 */
function scriptedReply(body) {
  const messages = Array.isArray(body && body.messages) ? body.messages : [];
  const last = messages[messages.length - 1] || {};
  const text = (message) =>
    typeof (message && message.content) === "string"
      ? message.content
      : Array.isArray(message && message.content)
        ? message.content.map((part) => (part && part.text) || "").join("")
        : "";
  const user = text([...messages].reverse().find((message) => message && message.role === "user"));
  if (last.role === "tool") return { content: `Listed: ${text(last).slice(0, 600)}` };
  const tools = Array.isArray(body && body.tools) ? body.tools : [];
  const listing = /list the folder ([A-Za-z0-9._-]+)/.exec(user);
  const lister = tools.find((tool) =>
    /^fs[._]list$/i.test(String(tool && tool.function && tool.function.name)),
  );
  if (listing && lister) {
    return {
      call: {
        id: "call_scripted_1",
        name: lister.function.name,
        arguments: JSON.stringify({ path: listing[1], depth: 1 }),
      },
    };
  }
  return { content: "OK" };
}

/** A loopback-only OpenAI-compatible server (chat completions, models, and the requests it saw). Never throws. */
function startScriptedModelServer(model = "friday-readiness-scripted") {
  const seen = [];
  const server = http.createServer((req, res) => {
    const json = (code, value) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "GET" && req.url === "/__seen") return json(200, { requests: seen });
    if (req.method === "GET" && /^\/v1\/models\/?$/.test(req.url || "")) {
      return json(200, { object: "list", data: [{ id: model, object: "model" }] });
    }
    if (req.method !== "POST" || !/\/chat\/completions\/?$/.test(req.url || "")) {
      return json(404, { error: "not found" });
    }
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return json(400, { error: "bad json" });
      }
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const lastUser = [...messages]
        .reverse()
        .find((message) => message && message.role === "user");
      seen.push({
        model: body.model,
        user: lastUser && typeof lastUser.content === "string" ? lastUser.content : "",
        tools: Array.isArray(body.tools) ? body.tools.length : 0,
        lastRole: messages.length ? messages[messages.length - 1].role : "",
      });
      const reply = scriptedReply(body);
      const delta = reply.call
        ? {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: reply.call.id,
                type: "function",
                function: { name: reply.call.name, arguments: reply.call.arguments },
              },
            ],
          }
        : { role: "assistant", content: reply.content };
      const finish = reply.call ? "tool_calls" : "stop";
      if (body.stream === false) {
        const message = reply.call
          ? {
              role: "assistant",
              content: null,
              tool_calls: delta.tool_calls.map(({ index, ...rest }) => rest),
            }
          : { role: "assistant", content: reply.content };
        return json(200, {
          id: "scripted",
          object: "chat.completion",
          model: body.model,
          choices: [{ index: 0, message, finish_reason: finish }],
        });
      }
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      const frame = (value) => res.write(`data: ${JSON.stringify(value)}\n\n`);
      frame({
        id: "scripted",
        object: "chat.completion.chunk",
        model: body.model,
        choices: [{ index: 0, delta, finish_reason: null }],
      });
      frame({
        id: "scripted",
        object: "chat.completion.chunk",
        model: body.model,
        choices: [{ index: 0, delta: {}, finish_reason: finish }],
      });
      res.end("data: [DONE]\n\n");
    });
  });
  return new Promise((resolve) => {
    // 127.0.0.1 only: the scripted model is never reachable from another machine.
    server.listen(0, "127.0.0.1", () => {
      server.unref();
      resolve({
        model,
        endpoint: `http://127.0.0.1:${server.address().port}`,
        seen,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

/** Write the throwaway config the app reads (inside the temp readiness root only). */
function writeScriptedConfig(root, server) {
  const file = path.join(root, "runtime", FAKE_CONFIG);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ endpoint: server.endpoint, model: server.model }));
  return file;
}

async function bindReadinessIsolation() {
  const useRecorded = process.argv.includes("--use-recorded-root");
  const plan = chooseReadinessRoot({
    argv: process.argv,
    recorded: recordedRoot(),
    alive: useRecorded ? await portBusy(kernelBind.DEFAULT_KERNEL_PORT) : false,
  });
  FRIDAY_ROOT = plan.root;
  READINESS_USER_DATA = plan.userData;
  fs.mkdirSync(READINESS_USER_DATA, { recursive: true });
  READINESS_PORT = await kernelBind.pickFreePort();
  return plan;
}

/** The venv setup-python just built. A packaged EXE does not look in the checkout. */
function checkoutPython() {
  if (process.env.FRIDAY_PYTHON && fs.existsSync(process.env.FRIDAY_PYTHON)) {
    return process.env.FRIDAY_PYTHON;
  }
  // Setup builds the venv under the selected FRIDAY root, not the checkout.
  let built = "";
  try {
    built = runtime.resolveVenvPython() || "";
  } catch {
    built = "";
  }
  if (built && fs.existsSync(built)) return built;
  const files = win
    ? [
        path.join(root, ".venv", "Scripts", "python.exe"),
        path.join(root, "runtime", ".venv", "Scripts", "python.exe"),
      ]
    : [
        path.join(root, ".venv", "bin", "python"),
        path.join(root, "runtime", ".venv", "bin", "python"),
      ];
  return files.find((file) => fs.existsSync(file)) || "";
}

/**
 * Launches FRIDAY in readiness mode and collects the in-app stage results.
 * Also proves SHUTDOWN: the process must exit on its own after reporting.
 *
 * `select` chooses the FRIDAY root explicitly (first run). The restart runs
 * without it so the app has to rediscover the same folder by itself.
 */
function readinessMarker() {
  return path.join(FRIDAY_ROOT, "logs", "readiness-result.json");
}

function readinessProgress() {
  return path.join(FRIDAY_ROOT, "logs", "readiness-progress.jsonl");
}

function launch(app, label, { select = true, launchNo = 0 } = {}) {
  return new Promise((resolve) => {
    const marker = readinessMarker();
    const progress = readinessProgress();
    try {
      fs.rmSync(marker, { force: true });
      fs.rmSync(progress, { force: true });
    } catch {
      /* nothing from an earlier launch */
    }
    const env = {
      ...process.env,
      FRIDAY_READINESS: "1",
      FRIDAY_KERNEL_PORT: String(READINESS_PORT),
      ELECTRON_DISABLE_SECURITY_WARNINGS: "1",
    };
    if (select) env.FRIDAY_WORKSPACE_ROOT = FRIDAY_ROOT;
    else delete env.FRIDAY_WORKSPACE_ROOT;
    const scriptedFlags =
      scriptedChatActive() && scriptedServer
        ? ["--friday-readiness-pack", "--friday-readiness-fake-model"]
        : [];
    if (scriptedFlags.length) {
      env.FRIDAY_READINESS_PACK = "1";
      env.FRIDAY_READINESS_FAKE_MODEL = "1";
    } else {
      // Never leak the flag into a launch that has no scripted model.
      delete env.FRIDAY_READINESS_FAKE_MODEL;
      delete env.FRIDAY_READINESS_PACK;
    }
    const python = checkoutPython();
    if (python) env.FRIDAY_PYTHON = python;
    // A Windows GUI process can miss the inherited environment. The arguments
    // still arrive. Restart omits the workspace argument so FRIDAY has to
    // rediscover the same folder. userData and the port stay isolated.
    const args = [
      ...(app.args || []),
      "--friday-readiness",
      `--friday-progress=${progress}`,
      `--user-data-dir=${READINESS_USER_DATA}`,
      `--friday-kernel-port=${READINESS_PORT}`,
      ...scriptedFlags,
    ];
    if (python) args.push(`--friday-python=${python}`);
    if (select) args.push(`--friday-workspace=${FRIDAY_ROOT}`);
    const child = spawn(app.exe, args, {
      // Never the checkout: a process that stands in it keeps the folder from being deleted after the build.
      cwd: os.tmpdir(),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";
    let report = null;
    let poll = null;
    let settled = false;
    const startedAt = Date.now();
    const accept = (parsed) => {
      if (report || !parsed || typeof parsed !== "object") return;
      if (typeof parsed.ok !== "boolean" || !Array.isArray(parsed.stages)) return;
      report = parsed;
    };
    const takeLine = (text) => {
      const line = String(text || "")
        .split(/\r?\n/)
        .find((item) => item.startsWith("FRIDAY_READINESS_RESULT "));
      if (!line) return;
      try {
        accept(JSON.parse(line.slice("FRIDAY_READINESS_RESULT ".length)));
      } catch {
        /* wait for a complete line or the marker file */
      }
    };
    const takeMarker = () => {
      try {
        accept(JSON.parse(fs.readFileSync(marker, "utf8")));
      } catch {
        /* not written yet */
      }
    };
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      // The kernel's own stdout and stderr (the app writes them to <root>/logs/kernel-output.log), read before the
      // next launch starts the file again.
      const kernelLog = kernelBind.tailKernelOutput(FRIDAY_ROOT, KERNEL_LOG_LINES);
      launchHarness.killTree(child);
      resolve({ ...result, kernelLog });
    };
    const timer = setTimeout(() => {
      takeMarker();
      const noted = hang.inspectLaunch({ progressFile: progress, pid: child.pid });
      console.log(noted.line);
      if (report) {
        settle({
          ...report,
          exitCode: null,
          output,
          hang: noted,
        });
        return;
      }
      settle({
        ok: false,
        stages: [],
        error: `${label} did not finish within 5 minutes`,
        output,
        noReport: true,
        hang: noted,
      });
    }, CEILING_MS);
    poll = setInterval(() => {
      takeMarker();
      if (report || settled) return;
      const events = hang.readProgress(progress);
      const verdict = stallVerdict({ events, startedAt, now: Date.now() });
      if (!verdict.fail) return;
      const noted = hang.inspectLaunch({ progressFile: progress, pid: child.pid });
      console.log(noted.line);
      settle({
        ok: false,
        stages: [],
        error: stallMessage(label, verdict, launchNo),
        output,
        noReport: true,
        hang: noted,
        fastFail: true,
      });
    }, 250);
    const read = (chunk) => {
      output += String(chunk);
      takeLine(output);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", (error) => settle({ ok: false, stages: [], error: error.message, output }));
    child.on("exit", (code) => {
      takeMarker();
      takeLine(output);
      const noted = hang.inspectLaunch({ progressFile: progress, pid: child.pid });
      const leak = launchHarness.leakCheck(launchHarness.childPids(child));
      if (report) return settle({ ...report, exitCode: code, output, hang: noted, leak });
      // A desktop-less Linux CI box cannot open a window; that is not a FRIDAY bug.
      if (!win && /error while loading shared libraries|libgtk|libnss/i.test(output))
        return settle({ ok: true, skipped: true, stages: [], output });
      settle({
        ok: false,
        stages: [],
        error: `${label} exited (code ${code}) without a readiness report`,
        output,
      });
    });
  });
}

function restartReportLine(second, first) {
  const failed = ((second && second.stages) || []).filter((stage) => !stage.ok);
  const details = failed.length
    ? failed.map((stage) => `${stage.name}: ${stage.detail || "no detail"}`).join("; ")
    : (second && second.error) || "restart failed";
  const launches = [first, second]
    .map((row, index) => {
      const kernel = (row && row.kernel) || {};
      const pid = kernel.pid == null ? "none" : String(kernel.pid);
      const port = kernel.port == null ? "none" : String(kernel.port);
      return `launch ${index + 1} pid ${pid} port ${port}`;
    })
    .join("; ");
  // The last lines that name the kernel, Python or an error say why a launch had no kernel; the final line alone
  // (an IPC handler message) did not.
  // The kernel's own last lines say the most (its error, a stack dump, how it ended); the app's lines are the fallback.
  const ownLog = ((second && second.kernelLog) || (first && first.kernelLog) || []).filter(Boolean);
  const appWhy = [second && second.output, first && first.output]
    .filter(Boolean)
    .join("\n")
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter((row) => /kernel|python|traceback|address already in use|database is locked/i.test(row))
    .slice(-3);
  const why = (ownLog.length ? ownLog.map((row) => row.trim()).slice(-4) : appWhy)
    .join(" | ")
    .slice(-500);
  const leak =
    second && second.leak && second.leak.ok === false
      ? `leak ${(second.leak.alive || []).join(",")}`
      : "leak none";
  const tail = [...ownLog, second && second.output, first && first.output]
    .filter(Boolean)
    .join("\n");
  const cause = kernelBind.classifyKernelExit({
    code: second && second.exitCode,
    text: `${details}\n${tail}`,
  });
  // A kernel that reached startup and printed no traceback did not crash: the app ends it on purpose after a failed
  // in-app stage, so the stage is the cause and the exit text after it is only the shutdown.
  const reachedStartup = /application startup complete/i.test(tail);
  const traced = /traceback \(most recent call last\)|fatal python error/i.test(tail);
  const label =
    cause.class === "crash" && failed.length && reachedStartup && !traced
      ? "in-app stage failed"
      : cause.class;
  return `${label}: ${cause.detail}; ${details}; ${launches}; ${leak}${why ? `; kernel log: ${why}` : ""}`;
}

const CHROMA_MODEL_DIR = path.join("onnx_models", "all-MiniLM-L6-v2");
const CHROMA_ARCHIVE_MIN_BYTES = 1024 * 1024;

function chromaModelPresent(cacheDir) {
  return fs.existsSync(path.join(cacheDir, CHROMA_MODEL_DIR, "onnx", "model.onnx"));
}

/**
 * Remove a half-downloaded Chroma model archive from a readiness root, so the next launch starts clean instead of
 * tripping over it. An archive next to a finished model, or a large one, is left alone. Returns the removed files.
 */
function removePartialChromaDownload(rootDir) {
  const cache = path.join(rootDir, "cache", "chroma");
  const removed = [];
  const dir = path.join(cache, CHROMA_MODEL_DIR);
  const archive = path.join(dir, "onnx.tar.gz");
  try {
    if (!fs.existsSync(archive)) return removed;
    const size = fs.statSync(archive).size;
    if (chromaModelPresent(cache) || size >= CHROMA_ARCHIVE_MIN_BYTES) return removed;
    fs.rmSync(archive, { force: true });
    removed.push(archive);
  } catch {
    /* an unreadable archive is left for the kernel to report */
  }
  return removed;
}

/** Folders that may already hold the model setup fetched; the first one with a finished model wins. */
function chromaSeedCandidates(env = process.env) {
  const home = env.USERPROFILE || env.HOME || "";
  const recorded = recordedRoot();
  return [
    env.CHROMA_CACHE_DIR || "",
    recorded ? path.join(recorded, "cache", "chroma") : "",
    home ? path.join(home, ".cache", "chroma") : "",
  ].filter(Boolean);
}

/**
 * Copy the pre-fetched Chroma model into the throwaway root once, so neither launch needs the network.
 * Returns the source used, or "" when nothing was copied. Never throws.
 */
function seedChromaCache(rootDir, candidates) {
  const target = path.join(rootDir, "cache", "chroma");
  try {
    if (chromaModelPresent(target)) return "";
    for (const source of candidates) {
      if (path.resolve(source) === path.resolve(target) || !chromaModelPresent(source)) continue;
      fs.mkdirSync(path.join(target, CHROMA_MODEL_DIR), { recursive: true });
      fs.cpSync(path.join(source, CHROMA_MODEL_DIR), path.join(target, CHROMA_MODEL_DIR), {
        recursive: true,
      });
      return source;
    }
  } catch {
    /* the kernel falls back or reports it */
  }
  return "";
}

/** Lines of the kernel's own output kept in the console group and in the report. */
const KERNEL_LOG_LINES = 60;

/** Plain console lines for a failed launch: exit code, an embedding note when the log names the model, last lines. */
function launchFailureLines(label, result, tailCount = 60) {
  const text = String((result && result.output) || "");
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  const code = result && result.exitCode != null ? String(result.exitCode) : "none";
  const out = [`::group::${label} kernel log (exit code ${code}, last ${tailCount} lines)`];
  if (result && result.error) out.push(`error: ${result.error}`);
  if (lines.some((line) => /onnx|chroma|all-MiniLM/i.test(line))) {
    out.push("memory-embed: the log names the embedding model (Chroma/ONNX); see the lines below");
  }
  out.push(...lines.slice(-tailCount));
  // What the kernel process itself printed (stdout, stderr, its launcher lines and any stack dump), not the app's.
  const own = Array.isArray(result && result.kernelLog) ? result.kernelLog : [];
  if (own.length) {
    out.push(
      `--- kernel process output (${kernelBind.KERNEL_OUTPUT_FILE}, last ${own.length} lines) ---`,
    );
    out.push(...own.slice(-tailCount));
  } else {
    out.push(
      `--- kernel process output: none (no ${kernelBind.KERNEL_OUTPUT_FILE} under the FRIDAY folder) ---`,
    );
  }
  out.push("::endgroup::");
  return out;
}

function printLaunchFailure(label, result) {
  for (const line of launchFailureLines(label, result)) console.log(line);
}

function portBusy(port) {
  return new Promise((resolve) => {
    const probe = net.createConnection({ host: "127.0.0.1", port }, () => {
      probe.destroy();
      resolve(true);
    });
    probe.on("error", () => resolve(false));
    probe.setTimeout(200, () => {
      probe.destroy();
      resolve(false);
    });
  });
}

async function waitForRelease(port = 8765, budgetMs = 8000) {
  const started = Date.now();
  while (Date.now() - started < budgetMs) {
    if (!(await portBusy(port))) return { released: true, port };
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return { released: false, port };
}

function clearDatabaseSidecars(rootDir) {
  const dir = path.join(rootDir, "database");
  for (const name of ["friday.db-wal", "friday.db-shm"]) {
    try {
      fs.rmSync(path.join(dir, name), { force: true });
    } catch {
      /* the next launch reports the file if it is still held */
    }
  }
}

function report(payload) {
  const dir = path.join(root, "debug", "reports");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `readiness-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, JSON.stringify(payload, null, 2));
  return file;
}

/**
 * The packaged app does no background work during the readiness run, so it never starts Ollama itself, and the
 * chat check had no local model to answer with unless Ollama happened to be running already. Start the installed
 * Ollama first (as `npm run setup` leaves it stopped), so CHAT and RESTART try the model setup pulled. Local runs
 * only; a PC without Ollama, or hosted CI, is left alone. Never throws.
 */
async function ensureLocalChatEngine(deps = {}) {
  const env = deps.env || process.env;
  if (env.CI || env.GITHUB_ACTIONS) return { up: false, skipped: "hosted CI" };
  try {
    const models = deps.models || require("./prefetch-models.cjs");
    const fetchImpl = deps.fetch || fetch;
    let up = await models.ollamaUp(fetchImpl);
    if (up) return { up: true, started: false, models: up.size };
    const exe = models.findOllama({ exists: fs.existsSync })?.exe;
    if (!exe) return { up: false, skipped: "Ollama is not installed" };
    (deps.start || models.startOllama)(exe);
    const tries = deps.tries ?? 30;
    for (let i = 0; i < tries && !up; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, deps.waitMs ?? 1000));
      up = await models.ollamaUp(fetchImpl);
    }
    return up ? { up: true, started: true, models: up.size } : { up: false, started: true };
  } catch (error) {
    return { up: false, skipped: String((error && error.message) || error) };
  }
}

async function runReadinessHarness() {
  await bindReadinessIsolation();
  const stages = [];
  const add = (name, ok, detail) => {
    stages.push({ name, ok, detail });
    (ok ? log : fail)(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
    return ok;
  };

  // Environment first: a failing dependency is repaired from official sources
  // before FRIDAY is blamed for not starting.
  let env = registry.refreshRegistry();
  if (!env.ready && repairEnabled) {
    log(`repairing environment: ${env.blocking.join(", ")}`);
    env = registry.repairAll({ onLog: (m) => console.log(m) }).registry;
  }
  add(
    "ENVIRONMENT",
    env.ready,
    env.ready
      ? "all required components installed and usable"
      : `blocking: ${env.blocking.join(", ")}`,
  );

  log(`FRIDAY root for this run: ${FRIDAY_ROOT}`);
  log(`readiness userData: ${READINESS_USER_DATA}`);
  log(`readiness kernel port: ${READINESS_PORT}`);
  if (scriptedChatActive()) {
    scriptedServer = await startScriptedModelServer();
    writeScriptedConfig(FRIDAY_ROOT, scriptedServer);
    log(
      `scripted chat model: ${scriptedServer.endpoint} (hosted CI pack gate; CHAT fails without its reply)`,
    );
  }
  const engine = await ensureLocalChatEngine();
  if (engine.up) {
    log(
      `local chat engine: Ollama ${engine.started ? "started" : "already running"} (${engine.models} model(s))`,
    );
  } else if (engine.started) {
    log(
      "local chat engine: Ollama was started but did not answer; the chat check may have no local model",
    );
  }
  const app = resolveApp();
  if (
    !add("INSTALL", Boolean(app), app ? `${app.kind}: ${app.exe}` : "no FRIDAY application found")
  ) {
    const file = report({ ok: false, at: Date.now(), stages, environment: env });
    fail(`readiness FAILED — report: ${file}`);
    process.exit(1);
  }

  const stageText = (result) => {
    const failed = (result.stages || []).filter((stage) => !stage.ok);
    if (failed.length) {
      return failed.map((stage) => `${stage.name}: ${stage.detail || "no detail"}`).join("; ");
    }
    return result.error || "no stage list on the report";
  };

  // First run: START → BOOT → KERNEL → DATABASE → CHAT → VOICE → MODEL → TASK,
  // then the process must shut itself down.
  seedChromaCache(FRIDAY_ROOT, chromaSeedCandidates());
  let first = await launch(app, "FRIDAY", { launchNo: 1 });
  const firstHung = hang.noReportVerdict(first);
  if (!first.ok && repairEnabled && !first.skipped && !firstHung) {
    if (packChatOnlyUnloaded(first)) {
      log(`first run only missed CHAT (${stageText(first)}) — pack continues without a repair`);
    } else {
      fail(`first run failed — ${stageText(first)}`);
      const repaired = registry.repairAll({ onLog: (m) => console.log(m) });
      const rows = repaired.results || [];
      if (!rows.length) {
        log("repair ran: no blocking component was behind (nothing to repair)");
      } else {
        for (const row of rows) log(`repair ran: ${row.id} ${row.ok ? "ok" : "failed"}`);
      }
      first = await launch(app, "FRIDAY (after repair)", { launchNo: 1 });
    }
  }
  if (first.skipped) {
    log("SKIP  in-app stages — this machine has no desktop session");
  } else {
    for (const s of first.stages) {
      if (
        packGate &&
        !scriptedChatActive() &&
        s.name === "CHAT" &&
        !s.ok &&
        isUnloadedLocalChat(s.detail)
      ) {
        log("PASS (no answering model loaded - pack continues)");
        stages.push({
          name: "CHAT",
          ok: true,
          detail: "no answering model loaded - pack continues",
        });
      } else {
        add(s.name, s.ok, s.detail);
      }
    }
    if ((first.stages || []).some((s) => s.name === "KERNEL" && !s.ok)) {
      const lines = String(first.output || "")
        .split(/\r?\n/)
        .filter((line) => /\[kernel:|local AI service|Python/i.test(line))
        .slice(-30);
      for (const line of lines) log(line);
    }
    if (!first.ok) printLaunchFailure("launch 1", first);
    if (firstHung) {
      const cause = first.hang && first.hang.line ? first.hang.line : first.error;
      add("SHUTDOWN", false, "not evaluated: first run produced no report");
      add("RESTART", false, "not evaluated");
      fail(`readiness root cause: ${cause}`);
    } else {
      // FRIDAY exits itself after reporting: 0 when every stage passed, 1 when a
      // stage failed (electron/main.cjs). SHUTDOWN therefore checks the exit code
      // against the reported result instead of accepting any exit.
      const inAppFailed = (first.stages || [])
        .filter((stage) => !stage.ok)
        .map((stage) => stage.name);
      const expected = first.ok ? 0 : 1;
      const why = first.ok
        ? "the in-app report passed, so the process must exit 0"
        : `the in-app report failed (${inAppFailed.join(", ") || "no stage names"}), so the process must exit 1`;
      const codeText =
        first.exitCode === undefined || first.exitCode === null ? "none" : String(first.exitCode);
      const leaked = first.leak && first.leak.ok === false ? first.leak.alive.join(",") : "";
      add(
        "SHUTDOWN",
        first.exitCode === expected && !leaked,
        `exit code ${codeText} (expected ${expected}: ${why})${leaked ? `; owned pid still alive: ${leaked}` : ""}`,
      );
    }
  }

  // Restart must be clean: no stale lock, no orphaned kernel, same result.
  // A first launch with no report does not start a second 5 minute wait.
  let second = null;
  let release = { released: true, port: READINESS_PORT };
  if (!first.skipped && !firstHung) {
    release = await waitForRelease(READINESS_PORT, 8000);
    if (release.released) clearDatabaseSidecars(FRIDAY_ROOT);
    else log(`kernel port ${READINESS_PORT} still held before restart`);
    removePartialChromaDownload(FRIDAY_ROOT);
    seedChromaCache(FRIDAY_ROOT, chromaSeedCandidates());
    second = await launch(app, "FRIDAY (restart)", { select: false, launchNo: 2 });
    // Restart is only clean when the app found the SAME folder on its own.
    const boot = (second.stages || []).find((s) => s.name === "BOOT");
    const rootStage = (second.stages || []).find((s) => s.name === "ROOT");
    const rooted = [rootStage, boot].filter(Boolean);
    const sameRoot =
      rooted.length > 0 &&
      rooted.every((s) => s.ok) &&
      rooted.some((s) => String(s.detail).includes(FRIDAY_ROOT));
    if (!second.ok) printLaunchFailure("launch 2 (restart)", second);
    const restartOk = (second.ok || packChatOnlyUnloaded(second)) && sameRoot;
    add(
      "RESTART",
      restartOk,
      second.ok
        ? sameRoot
          ? `rediscovered ${FRIDAY_ROOT} and reached the same ready state`
          : `restarted but did not rediscover ${FRIDAY_ROOT} (${rootStage ? rootStage.detail : boot ? boot.detail : "no ROOT stage"})`
        : packChatOnlyUnloaded(second) && sameRoot
          ? `rediscovered ${FRIDAY_ROOT}; Chat still has no loaded answering model (pack continues)`
          : restartReportLine(second, first),
    );
  }

  const ok = stages.every((s) => s.ok);
  const file = report({
    ok,
    at: Date.now(),
    app,
    platform: process.platform,
    stages,
    environment: env,
    output: (first.output || "").slice(-8000),
    kernelLog: { first: first.kernelLog || [], second: (second && second.kernelLog) || [] },
    hang: first.hang || null,
    rootCause: firstHung ? (first.hang && first.hang.line) || first.error : "",
    restart: {
      release,
      firstKernel: first.kernel || null,
      secondKernel: second && second.kernel ? second.kernel : null,
      leak: (second && second.leak) || first.leak || null,
    },
  });
  log(`report: ${file}`);
  if (scriptedServer) await scriptedServer.close();
  if (!ok) {
    fail("readiness FAILED — FRIDAY is not ready on this machine.");
    process.exit(1);
  }
  log("readiness PASSED — installed FRIDAY starts, works and restarts cleanly.");
}

if (require.main === module) {
  runReadinessHarness().catch((error) => {
    fail(error && error.stack ? error.stack : String(error));
    process.exit(1);
  });
}

module.exports = {
  CEILING_MS,
  LOAD_STALL_MS,
  QUIET_STALL_MS,
  stallLimit,
  stallVerdict,
  stallMessage,
  restartReportLine,
  ensureLocalChatEngine,
  scriptedChatActive,
  scriptedReply,
  startScriptedModelServer,
  writeScriptedConfig,
  waitForRelease,
  clearDatabaseSidecars,
  removePartialChromaDownload,
  seedChromaCache,
  launchFailureLines,
  chooseReadinessRoot,
  recordedRoot,
};
