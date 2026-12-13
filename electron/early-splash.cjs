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
 * It is not shown for a start at Windows sign-in (FRIDAY waits in the tray then), for the boot self-test and the
 * readiness check (CI has no desktop to show it on), or when FRIDAY_NO_SPLASH=1.
 */
"use strict";

const crypto = require("node:crypto");
const assets = require("./splash-assets.cjs");

const WIDTH = 480;
const HEIGHT = 380;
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
/** One frame (60 Hz): the message loop is given this long after the paint so the frame is presented. */
const FRAME_MS = 16;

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
 * process is blocked: the elapsed seconds tick, and a quiet start says it is still working. The main process calls
 * `__fs.report()` on every fact it sends and `__fs.note(text, tone)` for a problem.
 */
function splashScript() {
  return `(function(){var d=document,t=d.getElementById("t"),n=d.getElementById("n"),s=Date.now(),r=s,k="";
window.__fs={report:function(){r=Date.now()},note:function(x,c){k=x||"";n.textContent=k;n.className=c||"";if(!k)r=Date.now()}};
setInterval(function(){var w=Date.now();t.textContent=Math.floor((w-s)/1000)+"s";
if(!k){if(w-r>${SLOW_MS}){n.textContent="Still working, one moment";n.className="slow"}else if(n.className==="slow"){n.textContent="";n.className=""}}},500)})();`;
}

/** The CSP source for the inline script: its SHA-256, so only this exact script may run. */
function scriptHash(script = splashScript()) {
  return `'sha256-${crypto.createHash("sha256").update(script, "utf8").digest("base64")}'`;
}

/** Pure: the page. Everything is inline (CSP allows only inline style, the one hashed script, and data: images and fonts). */
function splashHtml(status = "Starting FRIDAY") {
  const script = splashScript();
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; script-src ${scriptHash(script)}">
<title>FRIDAY</title>
<style>
@font-face{font-family:"FridaySplashDisplay";font-weight:700;src:url(data:font/woff2;base64,${assets.ORBITRON_700_LATIN_FRIDAY}) format("woff2")}
@font-face{font-family:"FridaySplashBody";font-weight:500;src:url(data:font/woff2;base64,${assets.RAJDHANI_500_ASCII}) format("woff2")}
html,body{margin:0;height:100%;background:${assets.SPLASH_BACKGROUND};color:#e8edf5;overflow:hidden;user-select:none;-webkit-app-region:drag}
body{display:grid;place-items:center;text-align:center;font-family:"FridaySplashBody","Segoe UI",system-ui,sans-serif;border:1px solid rgba(90,209,255,.18);box-sizing:border-box}
.logo{display:block;margin:0 auto;width:120px;height:120px;object-fit:contain;animation:b 3.2s ease-in-out infinite}
.word{margin:18px 0 0;font:700 34px "FridaySplashDisplay","Segoe UI",sans-serif;letter-spacing:.3em;padding-left:.3em;color:#00d4ff;text-shadow:0 0 18px rgba(0,212,255,.45)}
.line{margin:10px 0 0;font-size:15px;font-weight:500;color:#e8edf5}
.bar{position:relative;margin:20px auto 0;width:300px;height:5px;border-radius:999px;overflow:hidden;background:rgba(255,255,255,.1)}
.meta{display:flex;justify-content:space-between;gap:12px;margin:8px auto 0;width:300px;font:500 12px ui-monospace,"Cascadia Mono",Consolas,monospace;color:rgba(232,237,245,.62)}
.meta #n{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;flex:1}
.meta #n.slow{color:#ffb454}.meta #n.fail{color:#ff6b6b}.meta #t{flex:none}
.bar i,.bar u{position:absolute;left:0;top:0;display:block;width:100%;height:100%;border-radius:999px;transform-origin:left;will-change:transform}
.bar u{background:rgba(0,212,255,.38);transform:scaleX(.04);animation:c 45s cubic-bezier(.08,.7,.2,1) forwards}
.bar i{background:#00d4ff;transform:scaleX(.04);transition:transform .45s cubic-bezier(.22,1,.36,1)}
@keyframes b{0%,100%{transform:scale(1);opacity:.92}50%{transform:scale(1.04);opacity:1}}
@keyframes c{from{transform:scaleX(.04)}to{transform:scaleX(.94)}}
@media (prefers-reduced-motion:reduce){.logo{animation:none}.bar i{transition:none}.bar u{animation:none;transform:scaleX(.2)}}
</style></head>
<body><main>
<img class="logo" alt="" src="data:image/png;base64,${assets.SPLASH_LOGO_PNG}">
<p class="word">FRIDAY</p>
<p class="line" id="s" role="status" aria-live="polite">${escapeHtml(status)}</p>
<div class="bar" id="b" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="4" aria-label="FRIDAY start-up progress"><u></u><i id="p"></i></div>
<p class="meta" role="status" aria-live="off"><span id="n"></span><span id="t">0s</span></p>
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

const nothing = {
  shown: false,
  status() {},
  progress() {},
  note() {},
  fail() {},
  close() {},
  shownAt: 0,
  whenPainted: () => Promise.resolve(),
};

/**
 * Registers the splash on `app.whenReady()` (the first callback of the main process, so it runs before the slow work)
 * and returns { status(text), close(), whenPainted(ms), shown }. Never throws: a splash that cannot be drawn is just
 * not drawn.
 */
function create({
  app,
  BrowserWindow,
  env = process.env,
  argv = process.argv,
  loginArg = "--friday-login",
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

  app.whenReady().then(() => {
    if (closed) return;
    try {
      win = new BrowserWindow({
        width: WIDTH,
        height: HEIGHT,
        show: false,
        frame: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        center: true,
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
      void win.loadURL(splashUrl());
      lifeTimer = setTimer(() => handle.close(), MAX_LIFE_MS);
      lifeTimer?.unref?.();
    } catch (error) {
      log(`early splash not drawn: ${String((error && error.message) || error)}`);
      handle.close();
    }
  });
  return handle;
}

module.exports = {
  create,
  shouldShow,
  splashHtml,
  splashUrl,
  splashScript,
  scriptHash,
  HARD_FAILSAFE_MS,
  WIDTH,
  HEIGHT,
  MAX_LIFE_MS,
  SHOW_FAILSAFE_MS,
  PAINT_GRACE_MS,
  FRAME_MS,
  SLOW_MS,
};
