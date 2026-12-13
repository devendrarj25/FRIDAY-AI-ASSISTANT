#!/usr/bin/env node
/**
 * FRIDAY - the Windows-simulation test lane.
 *
 * Linux preflight cannot run the tests-windows job, and several Windows-only failures came from
 * code that reads the runner's environment (SystemRoot, PATHEXT, USERPROFILE, ComSpec): the code
 * returns bare names on Linux and absolute System32 paths on a Windows runner, so the Linux run
 * passed and the hosted run failed. This lane runs the tests that mention those names again,
 * with a Windows-shaped environment. It adds coverage only; `npm test` is unchanged.
 *
 *   node scripts/test-win-sim.cjs            the matching tests with the Windows environment
 *   node scripts/test-win-sim.cjs --list     print the files and the environment, run nothing
 *   node scripts/test-win-sim.cjs --stress   also run them single-threaded beside CPU burners
 *                                            (slow-runner timing races); opt in, never default
 *
 * This is a simulation on this machine's OS. It is not a Windows verification.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { spawnDirect } = require("./win-spawn.cjs");

const root = path.resolve(__dirname, "..");
const testsDir = path.join(root, "core", "__tests__");

/** What a windows-latest runner sets and the production code reads. */
const WINDOWS_ENV = {
  SystemRoot: "C:\\Windows",
  windir: "C:\\Windows",
  ComSpec: "C:\\Windows\\System32\\cmd.exe",
  PATHEXT: ".COM;.EXE;.BAT;.CMD;.VBS;.JS;.WS;.MSC",
  USERPROFILE: "C:\\Users\\RUNNER~1",
};

/** A test belongs to the lane when it mentions a name the Windows environment changes. */
const TRIGGER =
  /\b(?:powershell|taskkill|SystemRoot|windir|ComSpec|PATHEXT|USERPROFILE|RUNNER~1|System32)\b/;

function simFiles(dir = testsDir) {
  return fs
    .readdirSync(dir)
    .filter((name) => /\.test\.(?:ts|tsx)$/.test(name))
    .filter((name) => TRIGGER.test(fs.readFileSync(path.join(dir, name), "utf8")))
    .sort()
    .map((name) => `core/__tests__/${name}`);
}

function simEnv(base = process.env) {
  return { ...base, ...WINDOWS_ENV };
}

function vitestArgs(files, extra = []) {
  return ["vitest", "run", "--testTimeout=60000", ...extra, ...files];
}

function npxBin() {
  return process.platform === "win32" ? "npx.cmd" : "npx";
}

function runLane(files, env, extra = []) {
  return spawnDirect(npxBin(), vitestArgs(files, extra), { cwd: root, stdio: "inherit", env });
}

/** CPU burners sized to the cores, so a timing race in a test that holds only on an idle machine shows. */
function startBurners(count = Math.max(1, require("node:os").cpus().length)) {
  const code = "const t=Date.now();while(Date.now()-t<600000){}";
  return Array.from({ length: count }, () =>
    spawn(process.execPath, ["-e", code], { stdio: "ignore" }),
  );
}

function main(argv = process.argv.slice(2)) {
  const files = simFiles();
  if (argv.includes("--list")) {
    console.log(`[FRIDAY] test-winsim: ${files.length} file(s)`);
    for (const file of files) console.log(`  ${file}`);
    console.log(`[FRIDAY] environment: ${JSON.stringify(WINDOWS_ENV)}`);
    return 0;
  }
  console.log(
    `[FRIDAY] test-winsim: ${files.length} test file(s) with a Windows-shaped environment (a simulation, not Windows)`,
  );
  let status = runLane(files, simEnv()).status;
  if (status === 0 && argv.includes("--stress")) {
    console.log("[FRIDAY] test-winsim --stress: one worker beside CPU burners");
    const burners = startBurners();
    try {
      status = runLane(files, simEnv(), [
        "--pool=threads",
        "--poolOptions.threads.maxThreads=1",
      ]).status;
    } finally {
      for (const burner of burners) burner.kill();
    }
  }
  return status == null ? 1 : status;
}

module.exports = { WINDOWS_ENV, TRIGGER, simFiles, simEnv, vitestArgs, main };

if (require.main === module) process.exit(main());
