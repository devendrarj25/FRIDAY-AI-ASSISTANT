/** Initialise FRIDAY's canonical folders and SQLite schema with the live venv. */
const fs = require("node:fs");
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();
const path = require("node:path");
const fridayRoot = require("./friday-root.cjs");
const pythonRuntime = require("./python-runtime.cjs");
const paths = require("../electron/friday-paths.cjs");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
paths.restoreCheckoutCollisions(root);
const python = pythonRuntime.resolveVenvPython();
// One selected folder owns everything. Nothing is written to AppData or the
// user home; without a selected folder this falls back to a development
// folder inside the checkout and says so.
const picked = fridayRoot.workspaceRootOrDev({ persist: true });
const workspace = picked.root;
const dataRoot = process.env.FRIDAY_DATA_DIR || fridayRoot.layout(workspace).data;
if (picked.development) {
  require("../electron/staged-assets.cjs").recordStaging(workspace);
  console.log(`[FRIDAY] no FRIDAY folder selected yet — using dev folder ${workspace}`);
}
if (picked.note) {
  // The chosen folder is not the one CMD was opened in (kept), or the CMD folder replaced a stale pointer: say so once, as a notice.
  console.log(`[FRIDAY] ${fridayRoot.printable(picked.note)}`);
  try {
    require("./setup-notices.cjs").recordNotice(
      {
        id: "other:friday-folder",
        kind: "other",
        label: "FRIDAY folder",
        reason: picked.note,
        intentional: true,
        repair: "npm run setup",
      },
      { root: workspace, print: false },
    );
  } catch {
    /* a notice that cannot be written never stops init */
  }
} else if (!process.env.CI && !process.env.GITHUB_ACTIONS) {
  // The CMD folder is the chosen root now: an older note about another folder no longer applies.
  try {
    require("./setup-notices.cjs").clearNotice("other:friday-folder", { root: workspace });
  } catch {
    /* best effort */
  }
}

if (!fs.existsSync(python)) {
  console.error(`[FRIDAY] isolated Python is missing: ${python}`);
  process.exit(1);
}
// Same contract the EXE uses at boot (`ensureStructure`) — not a second folder list.
paths.setRoot(workspace);
paths.ensureStructure(workspace);
fs.mkdirSync(dataRoot, { recursive: true });
// The folder describes itself (root.json, permissions.json, CHANGELOG.md): written only when absent.
try {
  const { version } = require("../package.json");
  require("../electron/root-registry.cjs").ensureRootDescriptors(workspace, { version });
} catch (error) {
  console.log(`[FRIDAY] NOTICE root descriptors not written: ${error && error.message}`);
}
// In the source checkout the installer folder is a tracked source tree, so the structure leaves it alone; a CMD
// build places its outputs in these git-ignored children, so they are made here, empty.
if (fridayRoot.sameFolder(workspace, root)) {
  for (const child of ["installers", "manifests", "logs"]) {
    try {
      fs.mkdirSync(path.join(workspace, "installer", child), { recursive: true });
    } catch {
      /* placed again by the build when it needs them */
    }
  }
}

const wake = require("../electron/wake-engine.cjs");
const wakeModel = wake.installBundledModel();
if (wakeModel) {
  console.log(`[FRIDAY] wake model ready: ${wakeModel}`);
} else {
  console.log(
    "[FRIDAY] no wake model is installed (none ships until one is trained on real recordings): the wake word is matched in the transcript",
  );
}

const kernel = paths.resolveKernelSource(root) || path.join(root, "kernel");
// ONE canonical database: <FRIDAY folder>/database/friday.sqlite3, exactly the
// file kernel/main.py opens. Nothing writes a second store under data/.
const db = process.env.FRIDAY_DB_PATH || fridayRoot.layout(workspace).database;
fs.mkdirSync(path.dirname(db), { recursive: true });

const code = [
  "import json, sqlite3, sys",
  `sys.path.insert(0, ${JSON.stringify(kernel)})`,
  "from db import SCHEMA",
  `db = ${JSON.stringify(db)}`,
  "conn = sqlite3.connect(db)",
  "conn.executescript(SCHEMA)",
  "conn.commit()",
  "integrity = conn.execute('PRAGMA integrity_check').fetchone()[0]",
  "tables = [r[0] for r in conn.execute(\"SELECT name FROM sqlite_master WHERE type='table'\")]",
  "conn.close()",
  "print(json.dumps({'integrity': integrity, 'tables': tables}))",
].join("\n");
const result = spawnSync(python, ["-c", code], { encoding: "utf8", cwd: root });
if (result.status !== 0) {
  console.error(
    `[FRIDAY] database initialization failed: ${(result.stderr || result.stdout || "unknown error").trim()}`,
  );
  process.exit(1);
}
const report = JSON.parse(result.stdout.trim().split(/\r?\n/).pop());
if (report.integrity !== "ok" || !report.tables.includes("chats")) {
  console.error(`[FRIDAY] database verification failed: ${JSON.stringify(report)}`);
  process.exit(1);
}
console.log(`[FRIDAY] runtime ready: ${workspace}`);
console.log(
  `[FRIDAY] database ready: ${db} (${report.tables.length} tables, integrity ${report.integrity})`,
);
