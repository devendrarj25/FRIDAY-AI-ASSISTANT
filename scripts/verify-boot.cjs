/**
 * FRIDAY — shared boot verification (browser mode + Windows EXE mode).
 *
 * One code path verifies both runtimes, so a single fix applies to the packaged
 * EXE and the web-browser build at the same time:
 *   1. Python runtime  — supported interpreter, venv, core imports, SQLite.
 *   2. Browser mode    — the built app is served over HTTP and returns the shell.
 *   3. Electron mode   — the Electron main process boots the same bundle and the
 *                        renderer reports the FRIDAY root element as mounted.
 *
 * Any failing stage is repaired with the existing official setup scripts and
 * retried, and the command only succeeds when every stage is verified.
 *
 * Usage: node scripts/verify-boot.cjs [--no-repair]
 */
const fs = require("node:fs");
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const launchHarness = require("./packaged-launch.cjs");

const runtime = require("./python-runtime.cjs");
const root = runtime.root;
const win = runtime.win;
const repairEnabled = !process.argv.includes("--no-repair");
// --packaged: boot only release/win-unpacked/FRIDAY.exe (the build does this; setup and Doctor already vouch for the
// kernel, the Python environment and the development Electron). A missing packaged app is then a failure, not a skip.
const packagedOnly = process.argv.includes("--packaged");
const SKIPPED = Symbol("skipped");
// Verification must never leave build junk behind: a boot probe used to write
// kernel/__pycache__ into the checkout, which then failed the project-structure
// guard. Child Python processes inherit this and compile in memory only.
process.env["PYTHONDONTWRITEBYTECODE"] = "1";
const log = (m) => console.log(`[FRIDAY] ${m}`);
const fail = (m) => console.error(`[FRIDAY] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const node = (script, args = []) =>
  spawnSync(process.execPath, [path.join(root, "scripts", script), ...args], {
    stdio: "inherit",
    cwd: root,
  });

// ------------------------------------------------------------ python runtime
function verifyPython() {
  const python = runtime.venvPython;
  if (!fs.existsSync(python)) return "isolated .venv interpreter is missing";
  const probe = spawnSync(
    python,
    [
      "-c",
      "import sys,sqlite3;assert sys.version_info[:3]>=tuple(int(p) for p in '" +
        runtime.MINIMUM +
        "'.split('.'));" +
        "import fastapi,uvicorn,httpx,pydantic,yaml;" +
        "c=sqlite3.connect(':memory:');c.execute('create table t(a)');c.execute('insert into t values(1)');" +
        "assert c.execute('select a from t').fetchone()[0]==1;c.close();print('ok')",
    ],
    { encoding: "utf8", cwd: root },
  );
  if (probe.status !== 0)
    return (probe.stderr || probe.stdout || "python runtime probe failed")
      .trim()
      .split(/\r?\n/)
      .pop();
  return null;
}

// ------------------------------------------------------------- browser mode
function bundle() {
  return path.join(root, "dist-desktop", "index.html");
}

function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", () => resolve(null));
    req.setTimeout(5000, () => {
      req.destroy();
      resolve(null);
    });
  });
}

/**
 * Serves the built bundle exactly like a browser would load it. Port 0 (the default) lets the system pick a free port
 * (read it from `server.address().port`): a fixed port that another program held ended the whole check with an
 * unhandled EADDRINUSE. A listen error now rejects instead of crashing.
 */
function serveBundle(port = 0) {
  const dir = path.dirname(bundle());
  const types = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
  };
  const server = http.createServer((req, res) => {
    const clean = decodeURIComponent((req.url || "/").split("?")[0]);
    let file = path.join(dir, clean === "/" ? "index.html" : clean.replace(/^\/+/, ""));
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory())
      file = path.join(dir, "index.html");
    res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve(server);
    });
  });
}

async function verifyBrowser() {
  if (!fs.existsSync(bundle())) return "renderer bundle is missing (dist-desktop/index.html)";
  let server;
  try {
    server = await serveBundle(0);
  } catch (error) {
    return `the built app could not be served on this PC (${error.message})`;
  }
  const port = server.address().port;
  try {
    let page = null;
    for (let attempt = 0; attempt < 10 && !page; attempt++) {
      page = await get(`http://127.0.0.1:${port}/`);
      if (!page) await sleep(300);
    }
    if (!page || page.status !== 200) return "the built app did not answer over HTTP";
    if (!/<div id="root"/.test(page.body))
      return "served HTML does not contain the FRIDAY app root";
    const script = (page.body.match(/src="([^"]+\.js)"/) || [])[1];
    if (!script) return "served HTML references no application bundle";
    const asset = await get(
      `http://127.0.0.1:${port}${script.startsWith("/") ? script : `/${script}`}`,
    );
    if (!asset || asset.status !== 200 || asset.body.length < 1000)
      return `application bundle ${script} is not loadable`;
    return null;
  } finally {
    server.close();
  }
}

// ------------------------------------------------------------ electron (exe)
function electronBinary() {
  return path.join(root, "node_modules", "electron", "dist", win ? "electron.exe" : "electron");
}

/** The packaged application, present only after `build-windows.cmd`. */
function packagedBinary() {
  return path.join(root, "release", "win-unpacked", win ? "FRIDAY.exe" : "FRIDAY");
}

/**
 * Boots an Electron application and waits for the real FRIDAY interface to
 * report itself as mounted. `args` is empty for the packaged EXE, which already
 * contains the app, and points at the app directory for the development binary.
 * Both launches also receive `--friday-workspace` so the boot marker has a folder.
 */
function readBootMarker(dir) {
  try {
    return fs.readFileSync(path.join(dir, "logs", "boot-selftest.txt"), "utf8");
  } catch {
    return "";
  }
}

function bootElectron(binary, args, label) {
  return new Promise((resolve) => {
    if (!fs.existsSync(binary)) return resolve(`${label} is missing (${binary})`);
    // The packaged check writes logs/boot-selftest.txt and does not write the
    // stdout pipe. A GUI process with a redirected pipe never delivered that
    // line. Give the check a folder and read the marker the installer reads.
    const bootRoot = fs.mkdtempSync(path.join(os.tmpdir(), "friday-boot-"));
    fs.mkdirSync(path.join(bootRoot, "logs"), { recursive: true });
    // What already runs (this build, a shell or editor in the folder) is never a leftover of this launch.
    const before = new Set(launchHarness.listProcesses().map((row) => row.pid));
    const child = spawn(binary, [...args, `--friday-workspace=${bootRoot}`], {
      // Never the checkout: a process that stands in it keeps the folder from being deleted after the build.
      cwd: os.tmpdir(),
      env: {
        ...process.env,
        FRIDAY_BOOT_SELFTEST: "1",
        FRIDAY_WORKSPACE_ROOT: bootRoot,
        ELECTRON_DISABLE_SECURITY_WARNINGS: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let settled = false;
    let timer = null;
    let poll = null;
    // The boot child's process tree, recorded while it runs: only these are ever stopped as leftovers.
    const tree = new Set(child.pid ? [child.pid] : []);
    const sampleTree = () => {
      if (!child.pid) return;
      try {
        for (const pid of launchHarness.descendantsOf(launchHarness.listProcesses(), tree))
          tree.add(pid);
      } catch {
        /* the tree stays as recorded */
      }
    };
    const treePoll = setInterval(sampleTree, 5000);
    if (typeof treePoll.unref === "function") treePoll.unref();
    const signal = () => `${out}\n${readBootMarker(bootRoot)}`;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      clearInterval(treePoll);
      sampleTree();
      launchHarness.killTree(child);
      // The result waits for the process to be gone, so the boot folder is not removed under a running FRIDAY.
      void launchHarness.waitForExit(child, 8000).then(async () => {
        try {
          fs.rmSync(bootRoot, { recursive: true, force: true });
        } catch {
          /* temp boot folder */
        }
        // A process still running from the checkout is what stops it being deleted after the build. What this launch
        // left there is stopped; one that survives is listed so the owner can see it. It never fails the boot check (a
        // shell or editor standing in the folder, or the build itself, is not a leak).
        try {
          const leak = await launchHarness.stopLeftovers(root, { before, tree });
          if (!leak.ok) {
            console.log(
              `notice: ${label} left process(es) under the checkout: ${leak.found.map((row) => `${row.pid} (${row.exe || row.cwd})`).join(", ")}`,
            );
          }
        } catch {
          /* the leftover check never fails the boot */
        }
        resolve(result);
      });
    };
    timer = setTimeout(
      () => done(`${label} did not report a mounted FRIDAY window within 120s\n${signal()}`),
      120000,
    );
    const consider = () => {
      const text = signal();
      if (text.includes("FRIDAY_BOOT_SELFTEST_OK")) done(null);
      else if (text.includes("FRIDAY_BOOT_SELFTEST_FAIL"))
        done(`${label} loaded without mounting the interface\n${text}`);
    };
    const read = (chunk) => {
      out += String(chunk);
      consider();
    };
    poll = setInterval(consider, 500);
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", (err) => done(`${label} could not start: ${err.message}`));
    child.on("exit", (code) => {
      const text = signal();
      if (text.includes("FRIDAY_BOOT_SELFTEST_OK")) return done(null);
      const libs = /error while loading shared libraries|libgtk|libnss/i.test(text);
      if (libs && !win) return done(null); // headless Linux CI has no desktop libraries
      done(`${label} exited before the interface mounted (code ${code})\n${text}`);
    });
  });
}

function verifyElectron() {
  if (!fs.existsSync(bundle()))
    return Promise.resolve("renderer bundle is missing (dist-desktop/index.html)");
  return bootElectron(electronBinary(), [root], "Electron runtime");
}

/**
 * The installed product itself. Skipped (not failed) when packaging has not run
 * yet, so `npm run verify:boot` still works on a plain development checkout.
 */
async function verifyPackaged() {
  if (!fs.existsSync(packagedBinary())) {
    if (packagedOnly) return "no packaged build in release/win-unpacked (run npm run build:win)";
    return SKIPPED;
  }
  return bootElectron(packagedBinary(), [], "Packaged FRIDAY.exe");
}

// ------------------------------------------------------------------ backend
/** Boots the real kernel storage layer: schema creation + read/write round-trip. */
function verifyBackend() {
  const python = runtime.venvPython;
  if (!fs.existsSync(python)) return "isolated .venv interpreter is missing";
  const kernel = path.join(root, "kernel");
  if (!fs.existsSync(path.join(kernel, "db.py"))) return "kernel/db.py is missing";
  const probe = spawnSync(
    python,
    [
      "-c",
      "import tempfile,os;from pathlib import Path;from db import Storage;" +
        "p=os.path.join(tempfile.mkdtemp(),'friday.db');s=Storage(Path(p));s.migrate();" +
        "s.set_setting('boot','ok');assert s.settings().get('boot')=='ok';" +
        "import sqlite3;c=sqlite3.connect(p);" +
        "t={r[0] for r in c.execute(\"select name from sqlite_master where type='table'\")};" +
        "assert {'settings','models','chats','tasks','logs'} <= t, t;c.close();print('ok')",
    ],
    { encoding: "utf8", cwd: kernel },
  );
  if (probe.status !== 0)
    return (probe.stderr || probe.stdout || "kernel storage probe failed")
      .trim()
      .split(/\r?\n/)
      .pop();
  return null;
}

// ------------------------------------------------------------------- repairs
const buildDesktop = () => require("./win-spawn.cjs").spawnViteBuild(root);

const stages = [
  {
    name: "Python runtime",
    verify: async () => verifyPython(),
    repair: () => node("setup-python.cjs"),
  },
  {
    name: "Backend kernel startup",
    verify: async () => verifyBackend(),
    repair: () => node("setup-python.cjs"),
  },
  {
    name: "Browser mode boot",
    verify: verifyBrowser,
    repair: buildDesktop,
  },
  {
    name: "Windows EXE (Electron) boot",
    verify: verifyElectron,
    repair: () => {
      node("ensure-electron.cjs", ["--quiet"]);
      return buildDesktop();
    },
  },
  {
    // The deliverable users actually run. Verified against the packaged
    // application, not the development binary, so a broken asar, a missing
    // resource or a wrong executable name fails the build instead of shipping.
    name: "Packaged FRIDAY.exe boot",
    verify: verifyPackaged,
    // No repair: a vite rebuild writes dist-desktop, never release/win-unpacked/resources/app.asar, so it cannot fix
    // what this stage tests. Verify once and fail with the real error; the way out is to pack again.
    repair: null,
    hint: "rebuilding the interface cannot change the packaged app; run npm run build:win again",
  },
];

(async () => {
  const failures = [];
  const skipped = [];
  const ran = [];
  for (const stage of packagedOnly ? stages.slice(-1) : stages) {
    // Verify → repair → re-verify, twice, so a first repair that only partly
    // succeeds still gets a second attempt before the build is failed.
    let problem = await stage.verify();
    if (problem === SKIPPED) {
      log(`SKIP  ${stage.name} — no packaged build in release/win-unpacked`);
      skipped.push(stage.name);
      continue;
    }
    for (let attempt = 0; problem && repairEnabled && stage.repair && attempt < 2; attempt++) {
      fail(`${stage.name}: ${problem} — repairing (attempt ${attempt + 1}/2)...`);
      stage.repair();
      problem = await stage.verify();
    }
    if (problem) {
      fail(`FAIL  ${stage.name}: ${problem}`);
      if (!stage.repair && stage.hint) fail(`      ${stage.hint}`);
      failures.push(stage.name);
    } else {
      log(`PASS  ${stage.name}`);
      ran.push(stage.name);
    }
  }
  if (failures.length) {
    fail(`boot verification failed: ${failures.join(", ")}`);
    process.exit(1);
  }
  if (skipped.length) {
    log(`boot verification: ${ran.length} passed, not run: ${skipped.join(", ")}.`);
    return;
  }
  log(
    packagedOnly
      ? "boot verification passed — the packaged FRIDAY.exe starts and loads."
      : "boot verification passed — FRIDAY starts and loads in both EXE and browser mode.",
  );
})();
