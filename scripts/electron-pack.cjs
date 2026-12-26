#!/usr/bin/env node
/**
 * FRIDAY · electron-builder wrapper.
 *
 * electron-builder reads package.json SemVer (npm encoding). Artifact names,
 * Windows FILEVERSION (via buildVersion / shortVersion) and the portable/setup filenames must
 * use the public four-part FRIDAY version from config/friday-version.json.
 *
 * It is started with the configuration of scripts/pack-plan.cjs: electron-builder.yml, and one exclusion for each file in a
 * packed folder that FRIDAY does not bring, so a file of the owner's is never in the EXE.
 *
 *   node scripts/electron-pack.cjs --win nsis portable
 */
const fs = require("node:fs");
const os = require("node:os");
const { spawn } = require("node:child_process");
const path = require("node:path");
const engine = require("./release-engine.cjs");
const { leave } = require("./leave.cjs");
const { PREFIX } = require("./console-table.cjs");

const ROOT = path.resolve(__dirname, "..");

/**
 * electron-builder 26 treats a CI run that is not a pull request as
 * `onTagOrDraft` and then requires GH_TOKEN. PR Validation's pack job has no
 * token. Official assets are uploaded later by `gh release create`.
 * An explicit `--publish` on the command line is left as the caller wrote it.
 */
function packPublishArgs(extra) {
  const args = Array.isArray(extra) ? extra : [];
  const listed = args.some(
    (arg) => arg === "--publish" || arg === "-p" || String(arg).startsWith("--publish="),
  );
  return listed ? args.slice() : ["--publish", "never", ...args];
}

/**
 * electron-builder prints every duplicate dependency reference on one line that can run to many
 * kilobytes. The count is the useful part; the full list stays out of the log.
 */
function condenseBuilderLine(line) {
  const text = String(line);
  const at = text.search(/duplicate dependency references/i);
  if (at === -1 || text.length <= 240) return text;
  const head = text.slice(0, at).trimEnd();
  return `${head} duplicate dependency references (${text.length} characters of detail hidden)`;
}

/**
 * One line of electron-builder's download report: `downloading label=nsis-3.0.4.1`, the 25% steps
 * `downloading label=... progress=50%`, `downloaded label=... progress=100%`, or its bar `[=====>   ] 50% | name`.
 * Returns { kind: "start" | "progress" | "done", label, percent } or null for any other line. The lines carry no
 * bytes, speed or time: the relay below adds them.
 */
function parseBuilderDownload(line) {
  const text = String(line).replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  const said =
    /^\s*(?:•\s*)?(downloading|downloaded)\s+label=(\S+)(?:\s+progress=(\d+)%)?\s*$/.exec(text);
  if (said) {
    const percent = said[3] === undefined ? 0 : Number(said[3]);
    const kind =
      said[1] === "downloaded" || percent >= 100 ? "done" : percent > 0 ? "progress" : "start";
    return { kind, label: said[2], percent };
  }
  const bar = /^\s*\[[=> ]*\]\s*(\d+)%\s*\|\s*(\S+)\s*$/.exec(text);
  if (bar) {
    const percent = Number(bar[1]);
    return { kind: percent >= 100 ? "done" : "progress", label: bar[2], percent };
  }
  return null;
}

/**
 * The cache folders electron-builder and Electron's downloader write their archives to, for the size of a finished
 * download: ELECTRON_BUILDER_CACHE and ELECTRON_CACHE, else the per-user defaults on Windows.
 */
function builderCacheFolders(env = process.env) {
  const local = env.LOCALAPPDATA;
  return [
    env.ELECTRON_BUILDER_CACHE ||
      require("./ensure-electron.cjs").builderCacheDir(env) ||
      (local && path.join(local, "electron-builder", "Cache")),
    env.ELECTRON_CACHE || (local && path.join(local, "electron", "Cache")),
    path.join(ROOT, ".cache", "electron-builder"),
  ].filter(Boolean);
}

/**
 * Turns electron-builder's download lines into rows of the one download format (scripts/download-board.cjs):
 * ONE `fetching <name>` line when a download starts, its 25% steps dropped, then the finished row with the size
 * (the archive that appeared in the cache folders), the time and the speed, e.g. `nsis-3.0.4.1  [####] 100%  14 MB in 6s
 * 2.3 MB/s`. electron-builder reports no bytes itself, so the size is what the cache folders gained; when no archive
 * is found the row says `ready` and the time, and claims nothing else. `relay(line)` returns null for a line that is not
 * a download line (print it as it is) or the lines to print instead (an empty list drops it).
 */
function createDownloadRelay({
  now = Date.now,
  folders = builderCacheFolders,
  env = process.env,
} = {}) {
  const open = new Map();
  const claimed = new Set();
  let first = 0;
  const archiveFor = (label, since) => {
    const { archiveFilesSince } = require("./ensure-electron.cjs");
    const files = folders(env).flatMap((dir) => archiveFilesSince(dir, since));
    const named = files.filter(
      (item) =>
        !claimed.has(item.file) &&
        path.basename(item.file).toLowerCase().includes(label.toLowerCase()),
    );
    const pick = named[0] || files.find((item) => !claimed.has(item.file));
    if (pick) claimed.add(pick.file);
    return pick ? pick.bytes : 0;
  };
  return (line) => {
    const hit = parseBuilderDownload(line);
    if (!hit) return null;
    const at = now();
    if (!open.has(hit.label)) {
      open.set(hit.label, at);
      first = first || at;
      if (hit.kind === "start" || hit.kind === "progress") {
        return [`${PREFIX} fetching ${hit.label}`];
      }
    }
    if (hit.kind !== "done" || claimed.has(`done:${hit.label}`)) return [];
    claimed.add(`done:${hit.label}`);
    const began = open.get(hit.label);
    const seconds = Math.max(0, (at - began) / 1000);
    const bytes = archiveFor(hit.label, began - 2000);
    const { renderRow } = require("./download-board.cjs");
    return [
      renderRow(
        {
          id: hit.label,
          state: "done",
          bytesTotal: bytes,
          seconds,
          note: bytes > 0 ? "" : "ready",
        },
        14,
      ),
    ];
  };
}

/**
 * Forward a stream line by line, condensing the oversized lines. `relay`, when given, may answer a line with the lines to
 * print in its place (see createDownloadRelay). Returns a flush function.
 */
function lineForwarder(write, relay = null) {
  let rest = "";
  const emit = (line) => {
    const instead = relay ? relay(line) : null;
    if (instead) for (const text of instead) write(`${text}\n`);
    else write(`${condenseBuilderLine(line)}\n`);
  };
  const push = (chunk) => {
    rest += chunk;
    let at;
    while ((at = rest.search(/\r?\n/)) !== -1) {
      const eol = rest[at] === "\r" ? 2 : 1;
      emit(rest.slice(0, at));
      rest = rest.slice(at + eol);
    }
  };
  push.flush = () => {
    if (rest) {
      const instead = relay ? relay(rest) : null;
      if (instead) for (const text of instead) write(`${text}\n`);
      else write(condenseBuilderLine(rest));
    }
    rest = "";
  };
  return push;
}

/**
 * The environment the child electron-builder runs with: ELECTRON_BUILDER_CACHE is the one folder setup
 * (ensure-electron.cjs) and the build (build-pipeline.cjs applyBuildCache) already use, so a pack that runs on its own
 * (preflight, a hand run) finds the verified NSIS tools there and does not download them a second time.
 */
function packCacheEnv(env = process.env) {
  const { builderCacheDir } = require("./ensure-electron.cjs");
  return { ...env, ELECTRON_BUILDER_CACHE: builderCacheDir(env) };
}

/** Exit code when 7-Zip's multithreaded encoder failed twice; scripts/build-pipeline.cjs turns it into its own hint. */
const SEVENZIP_FAILED_EXIT = 75;

/**
 * The 7z level of the one retry. Level 3 is 7-Zip's HC4 match finder with one thread per chunk; levels 5, 7 and 9 use the
 * multithreaded BT4 match finder (two threads per chunk) whose consistency check raises "The failure in hardware (RAM or
 * CPU), OS or program" (C/LzmaEnc.c CheckErrors, C/LzFindMt.c). Still plain LZMA2 with the BCJ filter electron-builder pins
 * for the install-time extractor, so the installer stays valid. electron-builder reads it from ELECTRON_BUILDER_COMPRESSION_LEVEL.
 */
const RETRY_COMPRESSION_LEVEL = 3;

/** What 7-Zip prints for its multithreaded encoder failing (E_OUTOFMEMORY text kept: the lower level also uses less memory). */
const SEVENZIP_ENCODER_MESSAGE =
  /failure in hardware \(RAM or CPU\), OS or program|Can'?t allocate required memory|ERROR: Not enough memory/i;

function isSevenZipEncoderFailure(text) {
  return SEVENZIP_ENCODER_MESSAGE.test(String(text || ""));
}

/** The last `limit` characters of everything the child printed. `tail(chunk)` appends, `tail.text()` reads. */
function createTail(limit = 65536) {
  let text = "";
  const push = (chunk) => {
    text += chunk;
    if (text.length > limit) text = text.slice(-limit);
  };
  push.text = () => text;
  return push;
}

/**
 * Runs the packing; on 7-Zip's encoder failure packs ONCE more at RETRY_COMPRESSION_LEVEL. `run(env)` resolves
 * { status, tail }. Returns the exit code: 0, electron-builder's own code for any other failure, SEVENZIP_FAILED_EXIT when
 * the 7-Zip failure stays or cannot be retried (FRIDAY_PACK_RETRY=0, or the caller already set a level of 3 or lower).
 */
async function packWithRetry({
  run,
  env = process.env,
  log = (text) => console.log(`${PREFIX} ${text}`),
}) {
  const first = await run(env);
  if (first.status === 0 || !isSevenZipEncoderFailure(first.tail)) return first.status;
  const said =
    String(first.tail)
      .split(/\r?\n/)
      .find((line) => SEVENZIP_ENCODER_MESSAGE.test(line)) || "";
  const level = String(env.ELECTRON_BUILDER_COMPRESSION_LEVEL ?? "").trim();
  if (String(env.FRIDAY_PACK_RETRY ?? "").trim() === "0" || /^[0-3]$/.test(level))
    return SEVENZIP_FAILED_EXIT;
  log(
    `NOTICE 7-Zip stopped while compressing the Portable payload (${said.trim().slice(0, 160)}).`,
  );
  log(
    `packing again, once, at 7z level ${RETRY_COMPRESSION_LEVEL} (single-threaded encoder; the installer stays a valid LZMA2 archive)`,
  );
  const second = await run({
    ...env,
    ELECTRON_BUILDER_COMPRESSION_LEVEL: String(RETRY_COMPRESSION_LEVEL),
  });
  if (second.status === 0) return 0;
  return isSevenZipEncoderFailure(second.tail) ? SEVENZIP_FAILED_EXIT : second.status;
}

/** Starts electron-builder once; resolves { status, tail } with the forwarded output kept for the 7-Zip check. */
function spawnBuilder(args, env, root = ROOT) {
  return new Promise((resolve) => {
    const tail = createTail();
    const child = spawn(process.execPath, args, {
      cwd: root,
      stdio: ["inherit", "pipe", "pipe"],
      env: packCacheEnv(env),
    });
    const relay = createDownloadRelay({ env });
    const out = lineForwarder((t) => process.stdout.write(t), relay);
    const err = lineForwarder((t) => process.stderr.write(t), relay);
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      tail(chunk);
      out(chunk);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      tail(chunk);
      err(chunk);
    });
    child.on("error", (e) => {
      console.error(`ERROR: electron-builder did not start: ${e.message}`);
      resolve({ status: 1, tail: "" });
    });
    child.on("close", (code) => {
      out.flush();
      err.flush();
      resolve({ status: code === null ? 1 : code, tail: tail.text() });
    });
  });
}

/** Writes the configuration of this pack to a folder of its own: { file, remove }. */
function writePackConfig(root = ROOT) {
  const { planOf, configOf } = require("./pack-plan.cjs");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pack-"));
  const file = path.join(folder, "electron-builder.json");
  fs.writeFileSync(file, `${JSON.stringify(configOf(planOf({ root })), null, 2)}\n`);
  return { file, remove: () => fs.rmSync(folder, { recursive: true, force: true }) };
}

function main() {
  const identity = engine.readCanonicalIdentity({ root: ROOT });
  if (!identity) {
    console.error("ERROR: Unable to resolve canonical FRIDAY version. Packaging stopped.");
    process.exit(1);
  }
  if (
    identity.releaseVersion.replace(/-.*$/, "") === "0.0.0" ||
    identity.releaseVersion.startsWith("0.0.0")
  ) {
    console.error("ERROR: refusing to package FRIDAY 0.0.0.");
    process.exit(1);
  }
  if (!identity.fourPart) {
    console.error(
      "ERROR: refusing to package a three-part identity. config/friday-version.json is required so CMD/CI never name artifacts from the npm encoding (1.0.0) as if they were public 1.0.0.0.",
    );
    process.exit(1);
  }

  const extra = packPublishArgs(process.argv.slice(2));
  const config = writePackConfig();
  const args = [
    path.join(ROOT, "node_modules", "electron-builder", "cli.js"),
    "--config",
    config.file,
    ...engine.electronBuilderArgs(identity),
    ...extra,
  ];

  // A clean environment (one "Path" key, each folder once): electron-builder itself starts npm and node by name.
  const env = require("./win-spawn.cjs").cleanEnv({
    ...require("./core-env.cjs").buildJobsEnv(),
    ...process.env,
  });
  // The folder setup fetched and verified NSIS into (packCacheEnv): a standalone pack reads it instead of downloading again.
  packWithRetry({ run: (runEnv) => spawnBuilder(args, runEnv), env }).then(
    (status) => {
      config.remove();
      if (status === 0) {
        // electron-builder's latest.yml uses the npm encoding. Rewrite it to the
        // public four-part identity before verify-build / checksums run.
        engine.syncLatestYml(identity, { root: ROOT });
      }
      leave(status);
    },
    (error) => {
      config.remove();
      console.error(`ERROR: packaging stopped: ${error && error.message ? error.message : error}`);
      leave(1);
    },
  );
}

module.exports = {
  packPublishArgs,
  writePackConfig,
  condenseBuilderLine,
  lineForwarder,
  parseBuilderDownload,
  createDownloadRelay,
  builderCacheFolders,
  packCacheEnv,
  SEVENZIP_FAILED_EXIT,
  RETRY_COMPRESSION_LEVEL,
  isSevenZipEncoderFailure,
  createTail,
  packWithRetry,
};

if (require.main === module) main();
