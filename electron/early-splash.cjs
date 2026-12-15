/**
 * The first thing on screen when FRIDAY is opened.
 *
 * Double-clicking the EXE used to show nothing until the main process had found the FRIDAY folder, repaired its layout,
 * read the settings and built the real window, and then the interface bundle had to load: on a PC with a virus scanner
 * and a big model folder that is long enough to look like a click that did nothing. This is a small frameless window
 * with the FRIDAY mark and a line that says what is happening, created the moment Electron is ready, before any of
 * that work. It has no script of its own, no preload and no network: one inline page. The real window replaces it when
 * it is shown (electron/main.cjs `reveal`), and it never outlives a fail-safe timer.
 *
 * The window is created hidden and shown on `ready-to-show` (Electron: the page has been painted, so the first thing the
 * owner sees is the finished splash, never an empty dark frame), with a short fail-safe so it always appears. The bootstrap
 * waits for that paint (`whenPainted`) and then lets the message loop run one more turn before the main process loads:
 * the UI thread of Electron is the Node main thread, and a long synchronous load before the first frame leaves a ghost
 * window ("Not Responding" after 5 s, Microsoft Learn: Preventing Hangs in Windows Applications).
 *
 * The window lists every stage of the boot plan (electron/boot-plan.cjs) as one row with its own state, detail and
 * clock, grouped as essential and background. The page ticks those clocks itself, so the list stays live while the main
 * process is blocked. It is sized from the work area of the display that holds the saved window (`splashSizeFor`; the
 * display and the saved window are resolved here, from Electron's `screen` and the settings files, within a few
 * milliseconds), so it is proportionate on a 1366x768 laptop and on a 4K monitor, and a small PC (tier T0) gets no
 * decorative motion.
 *
 * It is not shown for a start at Windows sign-in (FRIDAY waits in the tray then), for the boot self-test and the
 * readiness check (CI has no desktop to show it on), or when FRIDAY_NO_SPLASH=1.
 */
"use strict";

const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const path = require("node:path");
const assets = require("./splash-assets.cjs");
const bootPlan = require("./boot-plan.cjs");

/** The smallest window, and the size when no display is known: it fits a 1366x768 laptop. */
const WIDTH = 480;
const HEIGHT = 380;
/** On a roomy display (work area at least ROOMY_WIDTH x ROOMY_HEIGHT) the window is never smaller than this. */
const ROOMY_MIN_WIDTH = 640;
const ROOMY_MIN_HEIGHT = 480;
const ROOMY_WIDTH = 1600;
const ROOMY_HEIGHT = 840;
/** The largest window, whatever the screen. */
const MAX_WIDTH = 960;
const MAX_HEIGHT = 640;
/** The window takes about this share of the work area (the plan's 34 to 46 percent band). */
const WIDTH_SHARE = 0.4;
const HEIGHT_SHARE = 0.46;
/** The splash never stays longer than this, whatever happens to the main window. */
const MAX_LIFE_MS = 90_000;
/**
 * First look at the window: shown now only when the page has loaded (so it is painted, never an empty dark frame);
 * otherwise it waits for the paint signal, with HARD_FAILSAFE_MS as the last resort.
 */
const SHOW_FAILSAFE_MS = 250;
/** After the page has loaded, the paint signal is waited for this long before it is assumed. */
const PAINT_GRACE_MS = 150;
/** After this long with no report the splash says FRIDAY is still working, so it never looks frozen. */
const SLOW_MS = 4000;
/** The window is shown at the latest this long after it is created, even when the page never reports it has loaded. */
const HARD_FAILSAFE_MS = 1200;
/** The saved window is looked for this long at the most; a slower disk means the fixed size, never a late splash. */
const SAVED_BOUNDS_BUDGET_MS = 40;
/** A settings file larger than this is not read for the saved window (the real one is a few kilobytes). */
const SETTINGS_READ_CAP = 1024 * 1024;
/** One frame (60 Hz): the message loop is given this long after the paint so the frame is presented. */
const FRAME_MS = 16;

const STAGE_IDS = new Set(bootPlan.STAGES.map((stage) => stage.id));
const STAGE_STATES = new Set(["running", "ok", "warn", "missing", "failed", "skipped"]);

/** Pure: whether this start shows the splash. */
function shouldShow({ env = process.env, argv = process.argv, loginArg = "--friday-login" } = {}) {
  if (env.FRIDAY_BOOT_SELFTEST || env.FRIDAY_READINESS === "1") return false;
  if (String(env.FRIDAY_NO_SPLASH || "") === "1") return false;
  if (Array.isArray(argv) && argv.includes(loginArg)) return false;
  if (Array.isArray(argv) && argv.some((arg) => /friday-(boot-selftest|readiness)/.test(arg))) {
    return false;
  }
  return true;
}

const escapeHtml = (text) =>
  String(text).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] || c,
  );

/**
 * Pure: the one inline script of the page. It runs in the splash's own renderer, so it keeps going while the main
 * process is blocked: the elapsed seconds tick (the whole start and every running stage), and a quiet start says it is
 * still working. The main process calls `__fs.report()` on every fact it sends, `__fs.note(text, tone)` for a problem
 * and `__fs.stage(id, state, detail, ms)` for a stage of the boot plan (`ms` is how long a running stage has already
 * run, or how long a finished one took).
 */
function splashScript() {
  return `(function(){var d=document,t=d.getElementById("t"),n=d.getElementById("n"),b=d.getElementById("bc"),s=Date.now(),r=s,k="",a={};
function f(m){return m<1e4?(m/1e3).toFixed(1)+"s":Math.floor(m/1e3)+"s"}
window.__fs={report:function(){r=Date.now()},note:function(x,c){k=x||"";n.textContent=k;n.className=c||"";if(!k)r=Date.now()},
stage:function(i,q,x,m){var e=d.getElementById("r-"+i);if(!e)return;var c=e.querySelector(".c"),u=d.querySelectorAll("#bg li"),z=0,j;
e.setAttribute("data-s",q);e.querySelector(".d").textContent=x||"";
if(q==="running"){if(!a[i])a[i]={at:Date.now()-(m>0?m:0),el:c};c.textContent=Math.floor((Date.now()-a[i].at)/1e3)+"s"}else{delete a[i];c.textContent=m>=100?f(m):""}
for(j=0;j<u.length;j++){if(/^(ok|warn|missing|failed|skipped)$/.test(u[j].getAttribute("data-s")))z++}
b.textContent=z+" of "+u.length;r=Date.now()}};
setInterval(function(){var w=Date.now(),i;t.textContent=Math.floor((w-s)/1000)+"s";
for(i in a)a[i].el.textContent=Math.floor((w-a[i].at)/1000)+"s";
if(!k){if(w-r>${SLOW_MS}){n.textContent="Still working, one moment";n.className="slow"}else if(n.className==="slow"){n.textContent="";n.className=""}}},500)})();`;
}

/** The CSP source for the inline script: its SHA-256, so only this exact script may run. */
function scriptHash(script = splashScript()) {
  return `'sha256-${crypto.createHash("sha256").update(script, "utf8").digest("base64")}'`;
}

/** Pure: one row of the list, waiting until the main process reports its stage. */
const stageRow = (stage) =>
  `<li id="r-${escapeHtml(stage.id)}" data-s="waiting"><i class="k"></i><span class="l">${escapeHtml(stage.label)}</span><span class="d"></span><span class="c"></span></li>`;

/**
 * Pure: the page. Everything is inline (CSP allows only inline style, the one hashed script, and data: images and fonts).
 * `tier` is the hardware tier the bootstrap knows ("T0" is a small PC): it gets no decorative motion.
 */
function splashHtml(status = "Starting FRIDAY", { tier = "" } = {}) {
  const script = splashScript();
  const essential = bootPlan.STAGES.filter((stage) => !stage.background);
  const behind = bootPlan.STAGES.filter((stage) => stage.background);
  return `<!doctype html>
<html lang="en"${tier === "T0" ? ' class="lean"' : ""}><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; script-src ${scriptHash(script)}">
<title>FRIDAY</title>
<style>
@font-face{font-family:"FridaySplashDisplay";font-weight:700;src:url(data:font/woff2;base64,${assets.ORBITRON_700_LATIN_FRIDAY}) format("woff2")}
@font-face{font-family:"FridaySplashBody";font-weight:500;src:url(data:font/woff2;base64,${assets.RAJDHANI_500_ASCII}) format("woff2")}
html,body{margin:0;height:100%;background:${assets.SPLASH_BACKGROUND};color:#e8edf5;overflow:hidden;user-select:none;-webkit-app-region:drag}
body{font-family:"FridaySplashBody","Segoe UI",system-ui,sans-serif;border:1px solid rgba(90,209,255,.18);box-sizing:border-box}
main{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.2fr);align-items:center;gap:min(4vw,36px);width:100%;height:100%;box-sizing:border-box;padding:min(5vh,32px) min(5vw,40px)}
.brand{min-width:0;text-align:center}
.logo{display:block;margin:0 auto;width:min(120px,26vh);height:min(120px,26vh);object-fit:contain;animation:b 3.2s ease-in-out infinite}
.word{margin:min(18px,4vh) 0 0;font:700 min(34px,8.4vh) "FridaySplashDisplay","Segoe UI",sans-serif;letter-spacing:.3em;padding-left:.3em;color:#00d4ff;text-shadow:0 0 18px rgba(0,212,255,.45)}
.line{margin:min(10px,2.4vh) 0 0;font-size:min(15px,3.8vh);font-weight:500;color:#e8edf5}
.bar{position:relative;margin:min(20px,4.6vh) auto 0;width:100%;max-width:300px;height:5px;border-radius:999px;overflow:hidden;background:rgba(255,255,255,.1)}
.meta{display:flex;justify-content:space-between;gap:12px;margin:8px auto 0;width:100%;max-width:300px;font:500 12px ui-monospace,"Cascadia Mono",Consolas,monospace;color:rgba(232,237,245,.62)}
.meta #n{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;flex:1}
.meta #n.slow{color:#ffb454}.meta #n.fail{color:#ff6b6b}.meta #t{flex:none}
.bar i,.bar u{position:absolute;left:0;top:0;display:block;width:100%;height:100%;border-radius:999px;transform-origin:left;will-change:transform}
.bar u{background:rgba(0,212,255,.38);transform:scaleX(.04);animation:c 45s cubic-bezier(.08,.7,.2,1) forwards}
.bar i{background:#00d4ff;transform:scaleX(.04);transition:transform .45s cubic-bezier(.22,1,.36,1)}
.plan{min-width:0;text-align:left}
.g{display:flex;justify-content:space-between;margin:0 0 min(4px,.9vh);font:500 min(11px,2.8vh) ui-monospace,"Cascadia Mono",Consolas,monospace;letter-spacing:.08em;text-transform:uppercase;color:rgba(232,237,245,.62)}
.g+ul+.g{margin-top:min(10px,2.4vh)}
ul{margin:0;padding:0;list-style:none}
li{display:flex;align-items:center;gap:8px;height:min(18px,4.1vh);font-size:min(13px,3.3vh);color:#e8edf5}
li[data-s=waiting],li[data-s=skipped]{color:rgba(232,237,245,.55)}
.k{position:relative;flex:none;width:11px;height:11px;box-sizing:border-box;border-radius:50%}
.l{flex:0 1 auto;min-width:0;max-width:62%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.d{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:min(12px,3vh);color:rgba(232,237,245,.62)}
.c{flex:none;margin-left:auto;font:500 min(12px,3vh) ui-monospace,"Cascadia Mono",Consolas,monospace;font-variant-numeric:tabular-nums;color:rgba(232,237,245,.62)}
li[data-s=ok] .d{display:none}li[data-s=warn] .d{color:#ffb454}li[data-s=missing] .d,li[data-s=failed] .d{color:#ff6b6b}
li[data-s=waiting] .k{border:1.5px dashed rgba(232,237,245,.4)}
li[data-s=running] .k{border:2px solid rgba(0,212,255,.25);border-top-color:#00d4ff;animation:r 1s linear infinite}
li[data-s=ok] .k{background:#5fe88f}
li[data-s=ok] .k::after{content:"";position:absolute;left:3.5px;top:1.5px;width:3px;height:5px;border:solid #031a0c;border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}
li[data-s=warn] .k{border:2px solid #ffb454}
li[data-s=warn] .k::after{content:"";position:absolute;left:2px;top:2px;width:3px;height:3px;border-radius:50%;background:#ffb454}
li[data-s=missing] .k,li[data-s=failed] .k{background:#ff6b6b}
li[data-s=missing] .k::before,li[data-s=failed] .k::before,li[data-s=missing] .k::after,li[data-s=failed] .k::after{content:"";position:absolute;left:2.5px;top:4.5px;width:6px;height:1.5px;background:#1a0505;transform:rotate(45deg)}
li[data-s=missing] .k::after,li[data-s=failed] .k::after{transform:rotate(-45deg)}
li[data-s=skipped] .k{border-top:1.5px solid rgba(232,237,245,.4);height:0;margin:5px 0;border-radius:0}
@keyframes b{0%,100%{transform:scale(1);opacity:.92}50%{transform:scale(1.04);opacity:1}}
@keyframes c{from{transform:scaleX(.04)}to{transform:scaleX(.94)}}
@keyframes r{to{transform:rotate(360deg)}}
@media (max-width:520px){main{grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);gap:14px;padding:min(5vh,24px) 20px}.word{font-size:min(26px,7vh)}.l{max-width:70%}}
@media (prefers-reduced-motion:reduce){.logo{animation:none}.bar i{transition:none}.bar u{animation:none;transform:scaleX(.2)}li[data-s=running] .k{animation:none}}
html.lean .logo{animation:none}html.lean li[data-s=running] .k{animation:none;background:#00d4ff}
</style></head>
<body><main>
<section class="brand">
<img class="logo" alt="" src="data:image/png;base64,${assets.SPLASH_LOGO_PNG}">
<p class="word">FRIDAY</p>
<p class="line" id="s" role="status" aria-live="polite">${escapeHtml(status)}</p>
<div class="bar" id="b" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="4" aria-label="FRIDAY start-up progress"><u></u><i id="p"></i></div>
<p class="meta" role="status" aria-live="off"><span id="n"></span><span id="t">0s</span></p>
</section>
<section class="plan" aria-label="Start-up steps">
<p class="g">Essential</p>
<ul id="es">${essential.map(stageRow).join("")}</ul>
<p class="g"><span>Background</span><span id="bc">0 of ${behind.length}</span></p>
<ul id="bg">${behind.map(stageRow).join("")}</ul>
</section>
</main>
<script>${script}</script>
</body></html>`;
}

/**
 * Pure: the page as a data URL, encoded once. The fonts and the logo are already base64, so the page is percent-encoded
 * (only the few characters a URL needs; the base64 alphabet stays as it is) instead of being base64-encoded a second
 * time, which made the payload a third larger for nothing.
 */
function splashUrl(html = splashHtml()) {
  const body = encodeURIComponent(html)
    .replace(/%2B/g, "+")
    .replace(/%2F/g, "/")
    .replace(/%3D/g, "=")
    .replace(/%3A/g, ":")
    .replace(/%2C/g, ",");
  return `data:text/html;charset=utf-8,${body}`;
}

const isRect = (rect) =>
  Boolean(rect) &&
  ["width", "height"].every((key) => Number.isFinite(rect[key]) && rect[key] > 0) &&
  ["x", "y"].every((key) => Number.isFinite(rect[key]));

/**
 * Pure: the splash window for a display's work area ({x, y, width, height} in device-independent pixels): about 40
 * percent of the width and 46 percent of the height, 640x480 at the least and 960x640 at the most on a roomy screen,
 * 480x380 at the least on a small one (a 1366x768 laptop gets 546x380), never larger than the work area, and centred
 * in it. Without a usable work area the answer is the smallest size with no position (Electron centres it).
 */
function splashSizeFor(workArea) {
  if (!isRect(workArea)) return { width: WIDTH, height: HEIGHT };
  const roomy = workArea.width >= ROOMY_WIDTH && workArea.height >= ROOMY_HEIGHT;
  const floorWidth = roomy ? ROOMY_MIN_WIDTH : WIDTH;
  const floorHeight = roomy ? ROOMY_MIN_HEIGHT : HEIGHT;
  const fit = (share, size, floor, ceiling, room) =>
    Math.min(room, Math.max(floor, Math.min(ceiling, Math.round(size * share))));
  const width = fit(WIDTH_SHARE, workArea.width, floorWidth, MAX_WIDTH, workArea.width);
  const height = fit(HEIGHT_SHARE, workArea.height, floorHeight, MAX_HEIGHT, workArea.height);
  return {
    width,
    height,
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
  };
}

/**
 * The splash window's size and position: on the display that holds the saved window (so it opens where the owner's
 * window was), else on the primary display. Electron's `screen` is only usable once the app is ready.
 */
function placementFor(screen, savedBounds) {
  try {
    const display =
      screen && isRect(savedBounds) && typeof screen.getDisplayMatching === "function"
        ? screen.getDisplayMatching(savedBounds)
        : screen?.getPrimaryDisplay?.();
    return splashSizeFor(display?.workArea);
  } catch {
    return splashSizeFor(null);
  }
}

/** Reads one settings file as an object with a bounded asynchronous read. Absent, large or invalid: null. Never throws. */
async function readSettingsObject(file) {
  let handle = null;
  try {
    handle = await fsp.open(file, "r");
    const { size } = await handle.stat();
    if (!(size > 0 && size <= SETTINGS_READ_CAP)) return null;
    const buffer = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buffer, 0, size, 0);
    const parsed = JSON.parse(buffer.toString("utf8", 0, bytesRead));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  } finally {
    try {
      await handle?.close();
    } catch {
      /* nothing left to close */
    }
  }
}

/**
 * The saved window bounds ({x, y, width, height}) the main process restores (`windowState`, electron/main.cjs
 * readWindowState): in the settings file of the user data folder, overridden by the workspace copy that file points to
 * (`workspaceRoot`, <root>/config/friday-settings.json), the same two files and the same precedence as `readSettings`.
 * Bounded asynchronous reads; null when there is none or anything fails.
 */
async function readSavedBounds(userDataDir) {
  try {
    if (!userDataDir || typeof userDataDir !== "string") return null;
    const bootstrap = await readSettingsObject(path.join(userDataDir, "friday-settings.json"));
    let state = bootstrap && bootstrap.windowState;
    const root = bootstrap && bootstrap.workspaceRoot;
    if (typeof root === "string" && root) {
      const workspace = await readSettingsObject(path.join(root, "config", "friday-settings.json"));
      if (workspace && workspace.windowState !== undefined) state = workspace.windowState;
    }
    if (!state || typeof state !== "object") return null;
    const { x, y, width, height } = state;
    const bounds = { x, y, width, height };
    return isRect(bounds) ? bounds : null;
  } catch {
    return null;
  }
}

/** Electron's `screen` (usable once the app is ready), or null where there is none. */
function electronScreen() {
  try {
    return require("electron").screen || null;
  } catch {
    return null;
  }
}

const nothing = {
  shown: false,
  status() {},
  stage() {},
  progress() {},
  note() {},
  fail() {},
  close() {},
  shownAt: 0,
  whenPainted: () => Promise.resolve(),
};

/**
 * Registers the splash on `app.whenReady()` (the first callback of the main process, so it runs before the slow work)
 * and returns { status(text), stage(event), progress(percent, text), note(text, tone), fail(cause), close(),
 * whenPainted(ms), shown }. Never throws: a splash that cannot be drawn is just
 * not drawn.
 */
function create({
  app,
  BrowserWindow,
  env = process.env,
  argv = process.argv,
  loginArg = "--friday-login",
  tierHint = "",
  screen = null,
  savedBounds = null,
  log = () => {},
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (!app || typeof app.whenReady !== "function" || !BrowserWindow) return nothing;
  if (!shouldShow({ env, argv, loginArg })) return nothing;

  let win = null;
  let closed = false;
  let revealed = false;
  let loaded = false;
  let lifeTimer = null;
  let shownPercent = 4;
  let lastStatus = "";
  /** The last report of every stage of the plan, replayed when the page has loaded. A running stage keeps its start. */
  const stages = new Map();
  let paintSignal = () => undefined;
  /** Runs one small statement in the splash page. The page may be gone or not loaded yet: the next fact will do. */
  const inPage = (code) => {
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.executeJavaScript(code).catch(() => undefined);
    } catch {
      /* nothing to draw into */
    }
  };
  const sendStage = (id, { state, startedAt, detail, ms }) => {
    const took = state === "running" ? Math.max(0, Date.now() - startedAt) : ms;
    inPage(
      `(function(){if(window.__fs)window.__fs.stage(${JSON.stringify(id)},${JSON.stringify(state)},${JSON.stringify(detail)},${took})})()`,
    );
  };
  const painted = new Promise((resolve) => {
    paintSignal = resolve;
  });
  // The frame is on screen: give the message loop one turn and one frame so it is presented before the caller starts
  // its long synchronous work.
  const settled = painted.then(
    () =>
      new Promise((resolve) =>
        setImmediate(() => {
          setTimer(resolve, FRAME_MS);
        }),
      ),
  );
  const handle = {
    /** A splash exists (it is shown the moment it is painted). */
    shown: false,
    /** Date.now() when the splash became visible, or 0. */
    shownAt: 0,
    status(text) {
      lastStatus = String(text || "");
      inPage(
        `(function(){var e=document.getElementById("s");if(e)e.textContent=${JSON.stringify(String(text).slice(0, 80))};if(window.__fs)window.__fs.report()})()`,
      );
    },
    /**
     * One stage of the boot plan changed ({stage, state, detail, ms}, the `boot:progress` event): its row shows the
     * state, the detail and a clock that the page ticks itself. An unknown stage or state is ignored.
     */
    stage(event) {
      const id = event && event.stage;
      const state = event && event.state;
      if (!STAGE_IDS.has(id) || !STAGE_STATES.has(state)) return;
      const before = stages.get(id);
      const startedAt =
        state === "running"
          ? before && before.state === "running"
            ? before.startedAt
            : Date.now()
          : 0;
      const next = {
        state,
        startedAt,
        detail: String(event.detail || "").slice(0, 80),
        ms: Math.max(0, Number(event.ms) || 0),
      };
      stages.set(id, next);
      sendStage(id, next);
    },
    /** The line under the bar: why it is slow or what failed. tone is "slow", "fail" or "" (clears it). */
    note(text, tone = "") {
      inPage(
        `(function(){if(window.__fs)window.__fs.note(${JSON.stringify(String(text || "").slice(0, 80))},${JSON.stringify(tone)})})()`,
      );
    },
    /** A start step failed: the cause is shown on the splash and stays until the main window replaces it. */
    fail(cause) {
      handle.note(`Problem: ${String(cause || "unknown").slice(0, 60)}`, "fail");
    },
    /** The bar follows the boot plan's weights: a real percent, never backwards, with the line naming the work. */
    progress(percent, text) {
      const next = Math.max(
        shownPercent,
        Math.min(99, Math.max(4, Math.round(Number(percent) || 0))),
      );
      shownPercent = next;
      if (text) handle.status(text);
      inPage(
        `(function(){var p=document.getElementById("p"),b=document.getElementById("b");if(p)p.style.transform="scaleX(${(next / 100).toFixed(2)})";if(b)b.setAttribute("aria-valuenow","${next}");if(window.__fs)window.__fs.report()})()`,
      );
    },
    close() {
      closed = true;
      paintSignal();
      if (lifeTimer) clearTimer(lifeTimer);
      lifeTimer = null;
      const target = win;
      win = null;
      handle.shown = false;
      try {
        if (target && !target.isDestroyed()) target.destroy();
      } catch {
        /* already gone */
      }
    },
    /** Resolves when the first frame has been painted and presented, or after `ms` at the latest: the main work then starts. */
    whenPainted(ms = 300) {
      return Promise.race([settled, new Promise((resolve) => setTimer(resolve, ms))]);
    },
  };

  // The program is loading from this moment until the main process reports that its code has loaded.
  handle.stage({ stage: "program", state: "running", detail: "" });

  /**
   * The saved window, when it was not given: read from the settings files within SAVED_BOUNDS_BUDGET_MS. Returns the
   * bounds (or null) at once when nothing can be read, so that a start without a user data folder stays synchronous.
   */
  const resolveSavedBounds = () => {
    if (savedBounds) return savedBounds;
    let dir = "";
    try {
      dir = typeof app.getPath === "function" ? app.getPath("userData") : "";
    } catch {
      dir = "";
    }
    if (!dir) return null;
    let timer = null;
    const budget = new Promise((resolve) => {
      timer = setTimer(() => resolve(null), SAVED_BOUNDS_BUDGET_MS);
      timer?.unref?.();
    });
    return Promise.race([readSavedBounds(dir), budget]).then((bounds) => {
      if (timer) clearTimer(timer);
      return bounds;
    });
  };

  const open = (saved) => {
    if (closed) return;
    try {
      const place = placementFor(screen || electronScreen(), saved);
      win = new BrowserWindow({
        width: place.width,
        height: place.height,
        ...(place.x === undefined ? { center: true } : { x: place.x, y: place.y }),
        show: false,
        frame: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        title: "FRIDAY",
        backgroundColor: assets.SPLASH_BACKGROUND,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          devTools: false,
          spellcheck: false,
          backgroundThrottling: false,
        },
      });
      handle.shown = true;
      win.setMenuBarVisibility?.(false);
      win.webContents.on("will-navigate", (event) => event.preventDefault());
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      const reveal = () => {
        if (revealed || closed || !win || win.isDestroyed()) return;
        revealed = true;
        try {
          win.show();
          handle.shownAt = Date.now();
        } catch {
          /* a window that cannot be shown is closed by the fail-safe timer */
        }
      };
      const paintedNow = () => {
        reveal();
        paintSignal();
      };
      win.once?.("ready-to-show", paintedNow);
      // Reports that came before the page existed are applied the moment it has loaded.
      win.webContents.once("did-finish-load", () => {
        loaded = true;
        handle.progress(shownPercent, lastStatus);
        for (const [id, report] of stages) sendStage(id, report);
        const grace = setTimer(paintedNow, PAINT_GRACE_MS);
        grace?.unref?.();
      });
      win.webContents.once("did-fail-load", paintedNow);
      // Paint-aware fail-safe: at the first look the window is shown only when the page has loaded (its frame is
      // then painted or about to be); a page still loading is waited for until the hard limit, so an empty dark
      // frame is never put on screen unless the page is truly stuck.
      const failsafe = setTimer(() => {
        if (loaded) reveal();
      }, SHOW_FAILSAFE_MS);
      failsafe?.unref?.();
      const hard = setTimer(reveal, HARD_FAILSAFE_MS);
      hard?.unref?.();
      void win.loadURL(splashUrl(splashHtml(lastStatus || undefined, { tier: tierHint })));
      lifeTimer = setTimer(() => handle.close(), MAX_LIFE_MS);
      lifeTimer?.unref?.();
    } catch (error) {
      log(`early splash not drawn: ${String((error && error.message) || error)}`);
      handle.close();
    }
  };

  app.whenReady().then(() => {
    if (closed) return;
    let saved = null;
    try {
      saved = resolveSavedBounds();
    } catch {
      saved = null;
    }
    if (saved && typeof saved.then === "function") {
      void saved.then(open, () => open(null));
    } else {
      open(saved);
    }
  });
  return handle;
}

module.exports = {
  create,
  shouldShow,
  splashHtml,
  splashUrl,
  splashSizeFor,
  placementFor,
  readSavedBounds,
  splashScript,
  scriptHash,
  HARD_FAILSAFE_MS,
  WIDTH,
  HEIGHT,
  MAX_WIDTH,
  MAX_HEIGHT,
  ROOMY_MIN_WIDTH,
  ROOMY_MIN_HEIGHT,
  MAX_LIFE_MS,
  SHOW_FAILSAFE_MS,
  SAVED_BOUNDS_BUDGET_MS,
  PAINT_GRACE_MS,
  FRAME_MS,
  SLOW_MS,
};
