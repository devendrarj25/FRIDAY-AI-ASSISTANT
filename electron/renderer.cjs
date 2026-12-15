/**
 * FRIDAY · packaged renderer loader (single authoritative implementation).
 *
 * Why this exists
 * ---------------
 * The desktop bundle (vite.electron.config.ts -> dist-desktop/) is an ES-module
 * build with code-split route chunks. Chromium refuses to evaluate module
 * scripts and dynamic `import()` over `file://` (origin `null` fails the CORS
 * check), so `win.loadFile('.../dist-desktop/index.html')` produced a document
 * that either stayed blank or mounted the shell and then failed on every route
 * chunk. Nothing was missing from app.asar — the *protocol* was wrong.
 *
 * The fix is one privileged, standard scheme, `friday://app/...`, served from
 * `path.join(app.getAppPath(), 'dist-desktop')`. That path is correct both in
 * development (project root) and packaged (inside app.asar), asar reads work
 * through fs, and module scripts / dynamic imports / CSS / images all load with
 * a real origin. Development with FRIDAY_DEV_URL is unchanged.
 *
 * The scheme is registered with `codeCache: true` (it needs `standard`), so V8 keeps the compiled code of every script
 * of the bundle between starts instead of compiling it again each launch. The handler lists the bundle once, streams
 * each file through Chromium's own file loader (`net.fetch`, no whole-file read into the main process), gives every
 * answer a Last-Modified and an ETag, and marks the content-hashed assets immutable. `index.html` stays `no-cache` and
 * keeps its CSP header, so a new build is picked up at once.
 */
const { app, protocol, net } = require("electron");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { navigationAllowed } = require("./navigation-policy.cjs");
const { isAborted } = require("./interface-recovery.cjs");
const csp = require("./csp.cjs");

const SCHEME = "friday";
const ORIGIN = `${SCHEME}://app`;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

/** Directory holding the built renderer, inside app.asar when packaged. */
function rendererDir() {
  return path.join(app.getAppPath(), "dist-desktop");
}

function rendererIndex() {
  return path.join(rendererDir(), "index.html");
}

function rendererExists() {
  try {
    return fs.existsSync(rendererIndex());
  } catch {
    return false;
  }
}

/** What the page may do with the scheme. `codeCache` only works together with `standard`. */
const SCHEME_PRIVILEGES = {
  standard: true,
  secure: true,
  supportFetchAPI: true,
  stream: true,
  corsEnabled: true,
  codeCache: true,
};

/**
 * Must run before `app.whenReady()` — privileged schemes cannot be registered
 * afterwards. `standard` gives the page a real origin, which is what makes ES
 * modules and dynamic imports work; `codeCache` keeps V8's compiled scripts between starts.
 */
function registerScheme(protocolApi = protocol) {
  try {
    protocolApi.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: SCHEME_PRIVILEGES }]);
  } catch {
    // Already registered (second call in a test harness) — harmless.
  }
}

const REVALIDATE = "no-cache";
const IMMUTABLE = "public, max-age=31536000, immutable";
/** Vite names every built asset `<name>-<8 hash characters>.<ext>` under assets/: its content is its name. */
const HASHED_ASSET = /^assets\/.+-[A-Za-z0-9_-]{8}(\.[A-Za-z0-9]+)+$/;

/** Every file of the bundle with its size and time, keyed by its path relative to `dir` with forward slashes. */
async function listBundle(dir, fsApi, log) {
  const files = new Map();
  const pending = [""];
  while (pending.length) {
    const rel = pending.pop();
    let entries;
    try {
      entries = await fsApi.promises.readdir(path.join(dir, rel), { withFileTypes: true });
    } catch (error) {
      log(`renderer list failed for ${rel || "/"}: ${String(error && error.message)}`);
      continue;
    }
    await Promise.all(
      entries.map(async (entry) => {
        const key = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          pending.push(key);
          return;
        }
        try {
          const stat = await fsApi.promises.stat(path.join(dir, key));
          if (stat.isFile()) files.set(key, { size: stat.size, mtimeMs: stat.mtimeMs });
        } catch {
          /* gone while listing: a request for it answers from the live check */
        }
      }),
    );
  }
  return files;
}

/** A file that appeared after the listing (a rebuilt bundle in development) or null when there is none. */
async function statFile(file, fsApi) {
  try {
    const stat = await fsApi.promises.stat(file);
    return stat.isFile() ? { size: stat.size, mtimeMs: stat.mtimeMs } : null;
  } catch {
    return null;
  }
}

function validators(info) {
  const headers = { etag: `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"` };
  if (Number.isFinite(info.mtimeMs))
    headers["last-modified"] = new Date(info.mtimeMs).toUTCString();
  return headers;
}

/**
 * The request handler of `friday://app/...`. `fetchFile(url)` streams a file (net.fetch in the app); a file it cannot
 * stream is read from disk instead. Nothing here reads the disk synchronously: the bundle is listed once, in the
 * background, and a request that finds no entry checks the disk asynchronously before it answers 404.
 */
function createHandler({ dir, fsApi = fs, fetchFile = (url) => net.fetch(url), log = () => {} }) {
  const index = path.join(dir, "index.html");
  const listing = listBundle(dir, fsApi, log).catch(() => new Map());

  async function body(file) {
    try {
      const upstream = await fetchFile(pathToFileURL(file).href);
      if (upstream.ok && upstream.body) return upstream.body;
    } catch {
      /* the file loader cannot read it (for example inside an archive): read it directly */
    }
    return fsApi.promises.readFile(file);
  }

  return async (request) => {
    let pathname = "/";
    try {
      pathname = decodeURIComponent(new URL(request.url).pathname);
    } catch {
      pathname = "/";
    }
    if (!pathname || pathname === "/") pathname = "/index.html";

    // Resolve inside the bundle only: no traversal out of dist-desktop.
    const target = path.join(dir, path.normalize(pathname).replace(/^([/\\])+/, ""));
    const withinBundle = target === dir || target.startsWith(dir + path.sep);
    if (pathname.includes("\0") || !withinBundle) {
      log(`renderer request refused: ${pathname}`);
      return new Response("Not found", { status: 404 });
    }

    let file = target;
    let key = path.relative(dir, target).split(path.sep).join("/");
    let info = (await listing).get(key) || (await statFile(target, fsApi));
    if (!info) {
      // Client-routed URLs (no file on disk) fall back to the shell document,
      // exactly like a static web host. Missing asset requests must NOT be
      // rewritten to HTML, or the failure becomes a confusing parse error.
      if (path.extname(target)) {
        log(`renderer asset missing: ${pathname}`);
        return new Response("Not found", { status: 404 });
      }
      file = index;
      key = "index.html";
      info = (await listing).get(key) || (await statFile(index, fsApi));
      if (!info) return new Response("Not found", { status: 404 });
    }

    try {
      const contentType = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
      const headers = {
        "content-type": contentType,
        "cache-control": HASHED_ASSET.test(key) ? IMMUTABLE : REVALIDATE,
        ...validators(info),
      };
      if (contentType.startsWith("text/html")) {
        headers[csp.headerName()] = csp.reportOnlyHeader();
      }
      return new Response(await body(file), { status: 200, headers });
    } catch (error) {
      log(`renderer read failed for ${pathname}: ${String(error && error.message)}`);
      return new Response("Read error", { status: 500 });
    }
  };
}

let handlerInstalled = false;

/**
 * Install the file server for `friday://app/...`. Safe to call more than once. The bundle is listed the moment this
 * runs, so calling it right after ready (before the window is built) has the list ready for the first request.
 */
function registerHandler(log = () => {}) {
  if (handlerInstalled) return;
  handlerInstalled = true;
  protocol.handle(SCHEME, createHandler({ dir: rendererDir(), log }));
}

/**
 * Load the interface into a window.
 * @param {object} [options]
 * @param {string|null} [options.route] client route to open (defaults to "/").
 * @returns {{mode:string, target:string}} what was loaded, for diagnostics.
 */
function attachReportOnly(contents) {
  const ses = contents && contents.session;
  if (!ses || ses.__fridayCsp || !ses.webRequest || !ses.webRequest.onHeadersReceived) return;
  ses.__fridayCsp = true;
  ses.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...(details.responseHeaders || {}) };
    const type = String(headers["content-type"] || headers["Content-Type"] || "");
    if (details.resourceType === "mainFrame" || type.includes("text/html")) {
      headers[csp.headerName()] = [csp.reportOnlyHeader()];
    }
    callback({ responseHeaders: headers });
  });
}

function load(win, { devUrl = null, log = () => {}, onFailure = () => {}, route = null } = {}) {
  const contents = win && win.webContents;
  if (contents) attachReportOnly(contents);
  if (contents && !contents.__fridayNavGuard) {
    contents.__fridayNavGuard = true;
    contents.on("will-navigate", (event, url) => {
      if (navigationAllowed(url, devUrl || process.env.FRIDAY_DEV_URL || "")) return;
      event.preventDefault();
      log(`blocked navigation: ${url}`);
    });
  }
  const appPath = app.getAppPath();
  const index = rendererIndex();
  const exists = rendererExists();
  const suffix = route && route !== "/" ? `/${String(route).replace(/^\/+/, "")}` : "";
  log(
    `renderer: packaged=${app.isPackaged} appPath=${appPath} resources=${process.resourcesPath} renderer=${index} rendererExists=${exists}`,
  );

  // `loadURL` rejects with ERR_ABORTED (-3) when another navigation replaced this one. That is not a failure of the
  // interface, so the caller is told which kind it got (`info.aborted`) and decides (electron/interface-recovery.cjs).
  const rejected = (err) => onFailure(String(err), { aborted: isAborted(err), missing: false });

  if (devUrl) {
    const target = suffix ? `${devUrl.replace(/\/+$/, "")}${suffix}` : devUrl;
    win.loadURL(target).catch(rejected);
    return { mode: "dev-server", target };
  }

  if (!exists) {
    onFailure(
      `The FRIDAY interface bundle is missing.\n\nExpected: ${index}\n\nRun "npm run build:desktop" before packaging.`,
      { aborted: false, missing: true },
    );
    return { mode: "missing", target: index };
  }

  registerHandler(log);
  const url = suffix ? `${ORIGIN}${suffix}` : `${ORIGIN}/index.html`;
  win.loadURL(url).catch(rejected);
  return { mode: "packaged", target: url };
}

module.exports = {
  SCHEME,
  ORIGIN,
  rendererDir,
  rendererIndex,
  rendererExists,
  SCHEME_PRIVILEGES,
  registerScheme,
  createHandler,
  registerHandler,
  load,
  // exported for tooling/tests that need the raw fetcher
  net,
};
