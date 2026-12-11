/**
 * The first file of FRIDAY (package.json `main`): it puts the splash on screen before the main process is loaded.
 *
 * `electron/main.cjs` is a large module with a long list of requires; Electron cannot emit `ready` until the entry
 * script has finished, so the splash used to wait for all of it (about 200 ms on a fast PC, much more with a virus
 * scanner reading every file). This entry does only the cheap, pre-ready part (the launch arguments, the portable
 * folders, the graphics fallback and the Chromium switches: electron/pre-ready.cjs), registers the splash, and loads
 * `main.cjs` once the app is ready and the splash has painted its first frame (or after PAINT_CAP_MS at the latest),
 * then yields one turn of the message loop so that frame is presented. The main process then finds the splash handle in
 * `globalThis.__fridayBootstrap` and drives it like before.
 *
 * Two more things happen here because they must come before the big synchronous load of `main.cjs`:
 *   - V8's compile cache is switched on (Node `module.enableCompileCache`), so `main.cjs` and every module it requires
 *     load from the cache, the biggest compile of the whole start;
 *   - a relaunch (update, restart, repair) waits for the previous FRIDAY to close with a timer, not with a blocking
 *     sleep, so the splash keeps painting and the window never turns into "Not Responding".
 *
 * It defers nothing for the harness runs (boot self-test, readiness check), for a start that shows no splash (sign-in
 * start, FRIDAY_NO_SPLASH=1), or for a second launch while FRIDAY already runs (that one must leave at once, not flash a
 * splash): those load `main.cjs` straight away, exactly as before.
 */
"use strict";

const enteredAt = Date.now();
const preReady = require("./pre-ready.cjs");
preReady.applyLaunchArgs();

const LOGIN_ARG = "--friday-login";
const RESTART_ARG = "--friday-restart=1";
/** The most the first paint is waited for: after this the main process loads anyway. */
const PAINT_CAP_MS = 1500;
const { app, BrowserWindow } = require("electron");

/** The compile cache lives in the data folder, which is final once pre-ready has run. Harness runs keep it off. */
function enableCompileCache(app, env) {
  if (preReady.isHarness(env)) return;
  try {
    require("node:module").enableCompileCache?.(
      require("node:path").join(app.getPath("userData"), "compile-cache"),
    );
  } catch {
    /* no code cache: the same code, started a little slower */
  }
}

/** The stall journal records every moment the main thread did not pump messages (electron/stall-journal.cjs). */
function armStallJournal(app, env) {
  try {
    const path = require("node:path");
    const journal = require("./stall-journal.cjs").shared;
    const armed = journal.arm({
      fallbackDir: path.join(app.getPath("userData"), "logs"),
      childProcess: require("node:child_process"),
      env,
    });
    if (armed) {
      process.once("exit", () => journal.flushSync());
      app.once("will-quit", () => journal.flushSync());
    }
  } catch {
    /* no journal: the app starts the same */
  }
}

/** A relaunch waits for the previous FRIDAY without blocking the thread; main.cjs then finds the lock free. */
async function waitForPreviousFriday(app, splash) {
  if (!process.argv.includes(RESTART_ARG) || preReady.isHarness(process.env)) return;
  try {
    const path = require("node:path");
    const lifecycle = require("./app-lifecycle.cjs");
    splash.status("Closing the previous FRIDAY");
    await lifecycle.waitForPreviousInstanceAsync({
      file: path.join(app.getPath("userData"), "lifecycle.json"),
    });
  } catch {
    /* main.cjs repeats the check */
  }
}

function loadMain(splash) {
  try {
    require("./stall-journal.cjs").setPhase("loading-main");
    require("./main.cjs");
  } catch (error) {
    splash.close();
    try {
      require("electron").dialog.showErrorBox(
        "FRIDAY failed to start",
        String((error && error.stack) || error),
      );
    } catch {
      /* the console below still has it */
    }
    process.stderr.write(`[FRIDAY] load failed: ${(error && error.stack) || error}\n`);
    process.exit(1);
  }
}

function start() {
  const env = process.env;
  const early = require("./early-splash.cjs");
  const path = require("node:path");
  const state = preReady.apply({ app });
  enableCompileCache(app, env);
  armStallJournal(app, env);
  const showSplash =
    !preReady.isHarness(env) &&
    early.shouldShow({ env, argv: process.argv, loginArg: LOGIN_ARG }) &&
    !preReady.anotherInstanceRunning(path.join(app.getPath("userData"), "lifecycle.json"));
  if (!showSplash) {
    if (process.argv.includes(RESTART_ARG) && !preReady.isHarness(env)) {
      void waitForPreviousFriday(app, { status() {} }).then(() => loadMain({ close() {} }));
      return;
    }
    require("./main.cjs");
    return;
  }
  const splash = early.create({ app, BrowserWindow, env, argv: process.argv, loginArg: LOGIN_ARG });
  globalThis.__fridayBootstrap = {
    splash,
    marks: { bootstrap: enteredAt, "splash-created": Date.now() },
    portableMode: state.portableMode,
  };
  void app.whenReady().then(async () => {
    const marks = globalThis.__fridayBootstrap.marks;
    marks["app-ready"] = Date.now();
    await splash.whenPainted(PAINT_CAP_MS);
    if (splash.shownAt) marks["splash-shown"] = splash.shownAt;
    await waitForPreviousFriday(app, splash);
    loadMain(splash);
  });
}

start();
