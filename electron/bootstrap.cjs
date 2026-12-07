/**
 * The first file of FRIDAY (package.json `main`): it puts the splash on screen before the main process is loaded.
 *
 * `electron/main.cjs` is a large module with a long list of requires; Electron cannot emit `ready` until the entry
 * script has finished, so the splash used to wait for all of it (about 200 ms on a fast PC, much more with a virus
 * scanner reading every file). This entry does only the cheap, pre-ready part (the launch arguments, the portable
 * folders, the graphics fallback and the Chromium switches: electron/pre-ready.cjs), registers the splash, and loads
 * `main.cjs` once the app is ready and the splash has painted (or after 350 ms at the latest). The main process then
 * finds the splash handle in `globalThis.__fridayBootstrap` and drives it like before.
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
const { app, BrowserWindow } = require("electron");

function start() {
  const env = process.env;
  const early = require("./early-splash.cjs");
  const path = require("node:path");
  const state = preReady.apply({ app });
  const showSplash =
    !preReady.isHarness(env) &&
    early.shouldShow({ env, argv: process.argv, loginArg: LOGIN_ARG }) &&
    !preReady.anotherInstanceRunning(path.join(app.getPath("userData"), "lifecycle.json"));
  if (!showSplash) {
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
    globalThis.__fridayBootstrap.marks["app-ready"] = Date.now();
    if (splash.shown) globalThis.__fridayBootstrap.marks["splash-shown"] = Date.now();
    await splash.whenPainted(350);
    try {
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
  });
}

start();
