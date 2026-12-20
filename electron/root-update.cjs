"use strict";
/**
 * FRIDAY - the whole-folder update from GitHub, for the app (Settings > Updates > Update the whole folder).
 *
 * ONE engine does the work: scripts/update-root.cjs (the same code `npm run update:root` runs). This file runs it off the
 * main loop, in a worker thread, because its inventory, hashing and copying are synchronous and would freeze the window,
 * and the worker's own timers keep the shared update lock's heartbeat alive. The worker is this same file.
 *
 * What travels where:
 *  - The owner's own token (Settings > Updates, Electron safeStorage) goes to the worker once, in workerData, and from there
 *    only into the environment of the git child (GIT_CONFIG_*). Never argv, a file, .git/config, the remote URL, an event
 *    or a result: every string that leaves the worker is scrubbed of it. No gh login, no GITHUB_TOKEN is ever read.
 *  - Progress is a stream of plain events ({ type: "step" | "row" | "fetch" | "log" | "done", ... }); the result of a job is
 *    the engine's own ({ code, rows, snapshot, from, to, changedFiles, ... }), with the exit codes 0..6 of update-root.
 *  - The shared record (system/update-record.json) and lock (system/update.lock) are the engine's: the app and
 *    `npm run update:root` never run together, and a held lock is reported with who holds it.
 *
 * One job at a time. Cancel is honoured until the sources start to change (the merge is the last, atomic step).
 */
const path = require("node:path");
const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");

/** A script of scripts/: beside this file in a checkout, in resources/scripts of an installed app. */
function loadScript(name) {
  return require("./release-engine-loader.cjs").load({
    inArchive: path.resolve(__dirname, "..", "scripts", name),
    beside: () => require("./resource-paths.cjs").resolveResourceFile(`scripts/${name}`),
  });
}
const loadEngine = () => loadScript("update-root.cjs");

const OPS = Object.freeze([
  "status",
  "check",
  "apply",
  "undo",
  "snapshots",
  "remove-snapshot",
  "retry-setup",
  "trust-folder",
  "build",
]);

/** The jobs that change the folder: quitting while one runs is asked about first, and the kernel is stopped around them. */
const CHANGING_OPS = Object.freeze(["apply", "undo", "build", "retry-setup"]);

/**
 * The jobs the page shows as a run (steps, rows, a log): the changing jobs and the check. Only these stream progress and
 * the closing "end" event; a status read, a snapshot list, a removal or a trust fix answer with their result alone.
 */
const PROGRESS_OPS = Object.freeze([...CHANGING_OPS, "check"]);

/** The folders a build replaces (scripts/build-pipeline.cjs cleans these and stops what runs from them). */
const BUILD_OUTPUTS = Object.freeze(["release", "dist-desktop"]);

/** The app's own folders inside a FRIDAY root: the installed program, the test copy and the shared Python runtime. */
const APP_OWN_FOLDERS = Object.freeze(["App", "TestApp", "runtime"]);

/** `file` lies strictly inside `dir` (case-blind on Windows, where C:\X and c:\x are one folder). */
function insideDir(dir, file, platform = process.platform) {
  if (!dir || !file) return false;
  const p = platform === "win32" ? path.win32 : path.posix;
  const fold = (value) => (platform === "win32" ? value.toLowerCase() : value);
  const rel = p.relative(fold(p.resolve(dir)), fold(p.resolve(file)));
  return Boolean(rel) && !rel.startsWith("..") && !p.isAbsolute(rel);
}

/**
 * Where this app runs, measured against the FRIDAY root. Only a program inside what the build replaces (release/ or
 * dist-desktop/) blocks a build: Windows will not replace a running program, and the build stops what runs from there.
 * The installed program in <root>\App is never touched by a build, so it is reported apart (runningFromRoot) and is
 * no reason to refuse one.
 */
function runningContext({ root, execPath, packaged, platform = process.platform }) {
  if (!packaged || !root || !execPath) return { runningInside: false, runningFromRoot: false };
  const p = platform === "win32" ? path.win32 : path.posix;
  return {
    runningInside: BUILD_OUTPUTS.some((dir) => insideDir(p.join(root, dir), execPath, platform)),
    runningFromRoot: insideDir(root, execPath, platform),
  };
}

/** A Node.js process (node or node.exe), the one kind of program outside node_modules that can hold it. */
const isNode = (item) => /^node(\.exe)?$/i.test(String((item && item.name) || "").trim());

/**
 * The engine's "what runs from this folder" scan for an in-app run. npm ci only replaces node_modules: the app's own
 * processes (its helpers under <root>\App or <root>\TestApp, a Python under <root>\runtime) hold nothing there, so
 * they never defer it. A Node.js is never dropped, wherever it runs from: a runtime\node\node.exe may run a tool out of
 * node_modules, and the engine counts it as a holder. The own folders are scanned once per job. The CMD run keeps the
 * engine's whole-root scan.
 */
function appProcessScan(root, scan) {
  let own = null;
  const ownPids = async () => {
    if (own) return own;
    own = new Set();
    for (const dir of APP_OWN_FOLDERS) {
      try {
        for (const item of (await scan(path.join(root, dir))) || []) {
          if (item && item.pid) own.add(item.pid);
        }
      } catch {
        /* an unreadable process list hides nothing here: the folder scan below still runs */
      }
    }
    return own;
  };
  return async (dir) => {
    const found = (await scan(dir)) || [];
    if (!found.length) return found;
    const mine = await ownPids();
    return found.filter((item) => item && (isNode(item) || !mine.has(item.pid)));
  };
}

/**
 * Cancel reaches a download too: the shared flag is polled and turned into an AbortSignal, so a slow GitHub download
 * (with its retries) stops when the owner presses Cancel, not after the whole archive has arrived.
 */
function cancelSignal(isCancelled, everyMs = 250) {
  const controller = new AbortController();
  const check = () => {
    if (!controller.signal.aborted && isCancelled()) controller.abort();
  };
  check();
  const timer = setInterval(check, everyMs);
  return {
    signal: controller.signal,
    stop: () => clearInterval(timer),
  };
}

/** The refusal of a build while FRIDAY runs from what the build replaces: the same words buildOnly gives. */
const RUNNING_INSIDE_BUILD =
  "FRIDAY is running from inside this folder, and the build replaces release/ (Windows will not replace a running program). Close FRIDAY and build from CMD: scripts\\build-windows.cmd. Nothing was changed.";

/* ------------------------------------------------------------------------- the worker side -- */

async function runJob(
  { op, args = {}, token = "", cancelFlag, resourcesDir = "" },
  overrides = {},
) {
  const engine = overrides.engine || loadEngine();
  const snapshots = overrides.snapshots || loadScript("update-root-snapshots.cjs");
  const flag = cancelFlag ? new Int32Array(cancelFlag) : null;
  const post = overrides.post || ((event) => parentPort.postMessage({ kind: "event", event }));
  // Git for Windows reads the system proxy from the environment; the app's own network stack is not used by git.
  try {
    await (overrides.exportProxy || (() => loadScript("net-env.cjs").exportSystemProxy()))();
  } catch {
    /* a missing proxy reading never stops an update */
  }
  const root = path.resolve(String(args.root || ""));
  const isCancelled = () => Boolean(flag && Atomics.load(flag, 0) === 1);
  const cancel = cancelSignal(isCancelled);
  const common = {
    root,
    by: "in-app",
    fromApp: true,
    token,
    onEvent: post,
    isCancelled,
    signal: cancel.signal,
  };
  const quietDeps = {
    // Never a prompt in the app: the token comes from Settings (safeStorage) or the run says it needs one.
    canAsk: () => false,
    // The app is running by definition. It matters only when it runs from what the build replaces (an EXE under
    // release/): main says so in args.runningInside, and the engine then tells the owner to close FRIDAY before a build.
    isRunning: () => args.runningInside === true,
    processesUnder: appProcessScan(
      root,
      overrides.scan || ((dir) => loadScript("build-pipeline.cjs").processesUnder(dir)),
    ),
    out: (line) => post({ type: "log", line: String(line).slice(0, 400), at: Date.now() }),
  };
  try {
    return await runOp(op, args, { engine, snapshots, root, common, quietDeps, resourcesDir });
  } finally {
    cancel.stop();
  }
}

async function runOp(op, args, { engine, snapshots, root, common, quietDeps, resourcesDir }) {
  switch (op) {
    case "status":
      return engine.rootStatus(root, { resourcesDir });
    case "check":
    case "apply":
      // An update that ends in a build would stop the very program it runs in (the build stops what runs from
      // release/): it is refused before anything changes, with the words a plain build gets.
      if (op === "apply" && args.build === true && args.runningInside === true) {
        return {
          ok: false,
          code: engine.EXIT ? engine.EXIT.REFUSED : 2,
          rows: [],
          message: RUNNING_INSIDE_BUILD,
          runningInside: true,
        };
      }
      return engine.updateRoot(
        {
          ...common,
          check: op === "check",
          branch: args.branch || undefined,
          remote: args.remote || undefined,
          keepLocal: args.keepLocal === true,
          discardLocal: args.discardLocal === true,
          switchBranch: args.switchBranch === true,
          // A diverged checkout is joined only when the owner picked how; the engine never picks for them.
          merge: args.join === "merge",
          rebase: args.join === "rebase",
          build: op === "apply" && args.build === true,
          // A folder without .git: where the newest sources come from ("github", or "local" with the zip's path).
          // The panel has no console, so nothing is asked: a private repository uses the token saved in Settings.
          source: ["github", "local"].includes(args.source) ? args.source : undefined,
          // An installed (packaged) FRIDAY has no sources: the engine refuses to unpack a repository into its data folder.
          packaged: args.packaged === true,
          zip: typeof args.zip === "string" && args.zip ? args.zip : undefined,
        },
        quietDeps,
      );
    case "build":
      return engine.buildOnly(
        { ...common, packaged: args.packaged === true, runningInside: args.runningInside === true },
        quietDeps,
      );
    case "undo":
      return snapshots.undoUpdate({ ...common, snapshot: String(args.snapshot || "") }, quietDeps);
    case "retry-setup":
      return engine.retrySetup(common, quietDeps);
    case "snapshots":
      return { ok: true, snapshots: snapshots.listSnapshots(root) };
    case "remove-snapshot":
      return snapshots.removeSnapshot(root, String(args.name || ""));
    case "trust-folder":
      return engine.trustFolder(root);
    default:
      return { ok: false, error: `Unknown job ${op}.` };
  }
}

if (!isMainThread && workerData && workerData.rootUpdateJob && parentPort) {
  runJob(workerData.rootUpdateJob).then(
    (result) => parentPort.postMessage({ kind: "result", result }),
    (error) =>
      parentPort.postMessage({
        kind: "error",
        error: loadEngine().scrub(String((error && error.message) || error)),
      }),
  );
}

/* ---------------------------------------------------------------------------- the main side -- */

/**
 * @param {{ getRoot: () => string, getToken: (root: string) => string, send: (channel: string, payload: unknown) => void,
 *           resourcesDir?: string, worker?: (job: object) => Worker }} deps
 */
function create({ getRoot, getToken, send, resourcesDir = "", worker }) {
  let current = null; // { op, worker, flag, startedAt, settled }
  let reading = null; // the one status read in flight, shared by every caller (the read-only route)

  const idle = () => !current;

  /**
   * Runs one job in a worker and settles with its result (never rejects). `events` says whether the job streams
   * progress: only those jobs send the closing { type: "end" } event, so a status read or a snapshot list never looks
   * like a run to the page.
   */
  function spawn(
    op,
    args,
    { root, token = "", flag = new SharedArrayBuffer(4), events, readOnly = false, onSettle },
  ) {
    const job = { op, args: { ...args, root }, token, cancelFlag: flag, resourcesDir };
    const instance = worker
      ? worker(job)
      : new Worker(__filename, {
          workerData: { rootUpdateJob: job },
          // A read beside a running job takes no optional git lock (index refresh), so it never blocks the job's git.
          ...(readOnly ? { env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } } : {}),
        });
    return {
      instance,
      finished: new Promise((resolve) => {
        let settled = false;
        const done = (value) => {
          if (settled) return;
          settled = true;
          if (onSettle) onSettle();
          const result =
            value && typeof value === "object" ? value : { ok: false, error: "No answer." };
          if (events)
            send("root-update:progress", { type: "end", op, at: Date.now(), code: result.code });
          resolve(result);
        };
        instance.on("message", (message) => {
          if (message.kind === "event") {
            if (events) send("root-update:progress", { ...message.event, op });
          } else if (message.kind === "result") done(message.result);
          else if (message.kind === "error") {
            done({
              ok: false,
              code: 1,
              error: message.error || "The update stopped unexpectedly.",
            });
          }
        });
        instance.on("error", (error) =>
          done({ ok: false, code: 1, error: String((error && error.message) || error) }),
        );
        instance.on("exit", (code) => {
          if (!settled) {
            done({
              ok: false,
              code: 1,
              error: `The update process ended unexpectedly (${code}). Nothing is half-applied unless the sources were already updated: press Check to see.`,
            });
          }
        });
      }),
    };
  }

  function start(op, args = {}) {
    if (!OPS.includes(op)) return Promise.resolve({ ok: false, error: `Unknown job ${op}.` });
    const root = getRoot();
    if (!root) return Promise.resolve({ ok: false, error: "No FRIDAY workspace is selected." });
    if (current) {
      return Promise.resolve({
        ok: false,
        busy: true,
        error: `The folder update is already running (${current.op}). Wait for it to finish.`,
      });
    }
    const needsToken = op === "check" || op === "apply";
    const flag = new SharedArrayBuffer(4);
    const entry = { op, worker: null, flag, startedAt: Date.now(), settled: null };
    current = entry;
    const { instance, finished } = spawn(op, args, {
      root,
      token: needsToken ? String(getToken(root) || "") : "",
      flag,
      events: PROGRESS_OPS.includes(op),
      onSettle: () => {
        if (current === entry) current = null;
      },
    });
    entry.worker = instance;
    entry.settled = finished;
    return finished;
  }

  /**
   * The folder's status for the page, outside the one-job slot: it only reads (the record, the lock, the snapshots and
   * git's view), so it answers while a job runs, with `running` set, instead of a busy refusal. Reads that overlap
   * (the page's mount, focus and after-job refreshes) share one worker and one answer.
   */
  function readStatus() {
    const root = getRoot();
    if (!root) return Promise.resolve({ ok: false, error: "No FRIDAY workspace is selected." });
    // Shared only while the job picture is the same: a read begun during a job is not handed to a caller after that job
    // ended, so the refresh after an apply never shows the folder as it was before it.
    if (reading && reading.root === root && reading.job === current) return reading.promise;
    const { finished } = spawn("status", {}, { root, events: false, readOnly: Boolean(current) });
    const entry = { root, job: current, promise: finished };
    reading = entry;
    void finished.then(() => {
      if (reading === entry) reading = null;
    });
    return finished;
  }

  return {
    idle,
    running: () => (current ? { op: current.op, startedAt: current.startedAt } : null),
    readStatus,
    /** Settles when the running job has ended (at once when none runs). Never rejects. */
    whenIdle: () =>
      current && current.settled ? current.settled.then(() => undefined) : Promise.resolve(),
    status: () => start("status"),
    check: (args) => start("check", args),
    apply: (args) => start("apply", args),
    undo: (args) => start("undo", args),
    retrySetup: () => start("retry-setup"),
    snapshots: () => start("snapshots"),
    removeSnapshot: (name) => start("remove-snapshot", { name }),
    trustFolder: () => start("trust-folder"),
    build: (args) => start("build", args),
    /** Asks the running job to stop at its next safe point (before the sources change). */
    cancel() {
      if (!current) return { ok: false, error: "Nothing is running." };
      Atomics.store(new Int32Array(current.flag), 0, 1);
      return { ok: true };
    },
  };
}

/**
 * Quitting or restarting while a job that changes the folder runs. Killing the worker mid-job leaves the snapshot
 * unfinished, a half swap for the next run to undo and a build running on with no app behind it, so the owner is asked
 * first: Wait (FRIDAY closes by itself when the job ends) or Quit anyway (the job is cancelled at its next safe point,
 * which also stops a running npm and its whole tree, and the quit waits for that, bounded). With no window to ask, the
 * job is cancelled and awaited the same bounded way. A status read, a check or a snapshot list is never asked about.
 * @param {{ updater: { running: () => ({ op: string } | null), cancel: () => unknown, whenIdle: () => Promise<void> },
 *           ask: (job: { op: string }) => Promise<"wait" | "quit" | null>, waitMs?: number, log?: (line: string) => void }} deps
 */
function createQuitGuard({ updater, ask, waitMs = 30_000, log = () => {} }) {
  let deferred = null; // the latest quit or restart waiting for the job
  let closing = false; // the owner chose to quit (now or after the job): nothing should start again meanwhile
  const changing = () => {
    const job = updater.running();
    return job && CHANGING_OPS.includes(job.op) ? job : null;
  };
  const bounded = (ms) =>
    Promise.race([
      updater.whenIdle(),
      new Promise((resolve) => {
        const timer = setTimeout(resolve, Math.max(0, ms));
        if (timer && typeof timer.unref === "function") timer.unref();
      }),
    ]);
  /** Cancel a changing job and wait for it to settle, at most `ms`. True when nothing still runs. */
  async function stop(ms = waitMs) {
    if (!changing()) return true;
    try {
      updater.cancel();
    } catch {
      /* the job may have ended between the two calls */
    }
    await bounded(ms);
    return !changing();
  }
  /** Runs `go` (the quit or the restart) now, after the owner's answer, or when the job ends. */
  async function gate(reason, go) {
    const job = changing();
    if (!job) return go();
    let choice = null;
    try {
      choice = await ask(job);
    } catch {
      choice = null;
    }
    if (!changing()) return go();
    closing = true;
    if (choice === "wait") {
      log(`${reason || "quit"}: waiting for the folder update (${job.op}) to finish`);
      const first = !deferred;
      deferred = go;
      if (first) {
        void updater.whenIdle().then(() => {
          const next = deferred;
          deferred = null;
          if (next) next();
        });
      }
      return false;
    }
    deferred = null;
    log(`${reason || "quit"}: cancelling the folder update (${job.op}) first`);
    await stop(waitMs);
    return go();
  }
  return { gate, stop, waiting: () => Boolean(deferred), closing: () => closing };
}

/**
 * The zip the owner picked in the native file dialog. The page never holds a path: main keeps the chosen path here under
 * an opaque id and hands the page only { id, name, bytes }. Check and apply send the id back; a path string from the page
 * is never used. One pick at a time: a new pick replaces the old one, and a finished apply forgets it.
 * @param {{ showOpenDialog: () => Promise<{ canceled: boolean, filePaths: string[] }>, statSync?: (p: string) => { size: number, isFile: () => boolean } }} deps
 */
function createZipPicker({ showOpenDialog, statSync = require("node:fs").statSync, randomId }) {
  let held = null; // { id, path, name, bytes }
  const makeId = randomId || (() => require("node:crypto").randomBytes(12).toString("hex"));
  return {
    async pick() {
      let chosen;
      try {
        chosen = await showOpenDialog();
      } catch (error) {
        return { ok: false, error: String((error && error.message) || error) };
      }
      if (!chosen || chosen.canceled || !chosen.filePaths || !chosen.filePaths[0]) {
        return { ok: false, declined: true, error: "No zip was chosen. Nothing was changed." };
      }
      const file = String(chosen.filePaths[0]);
      let stat;
      try {
        stat = statSync(file);
      } catch {
        return { ok: false, error: "That file could not be read." };
      }
      if (!stat.isFile() || !/\.zip$/i.test(file)) {
        return { ok: false, error: "Choose a .zip file." };
      }
      held = { id: makeId(), path: file, name: path.basename(file), bytes: stat.size };
      return { ok: true, id: held.id, name: held.name, bytes: held.bytes };
    },
    /** The path behind an id, or "" for an id that is not the one held. */
    resolve: (id) => (held && typeof id === "string" && id === held.id ? held.path : ""),
    forget: () => {
      held = null;
    },
  };
}

module.exports = {
  create,
  createZipPicker,
  createQuitGuard,
  runningContext,
  appProcessScan,
  cancelSignal,
  runJob,
  OPS,
  CHANGING_OPS,
  PROGRESS_OPS,
  RUNNING_INSIDE_BUILD,
  loadEngine,
};
