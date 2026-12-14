#!/usr/bin/env node
/**
 * Whole-folder update smoke (CI): proves that scripts/update-root.cjs takes a FRIDAY folder from one commit to
 * another without touching the owner's data, and that it stops when it must.
 *
 *   node scripts/root-update-smoke.cjs --repo <checkout> --base <sha> --head <sha> (--work <dir> | --work-temp) [--json] [--engine <file>]
 *
 * --work-temp makes a fresh folder under the system temp folder and removes it at the end, so a developer machine can
 * run the smoke twice in a row. When --base equals --head (FRIDAY Release and a manual run validate one commit, so
 * there is no separate base), the update starts from head^; a head without a parent is refused (exit 2).
 *
 * The checkout under test is only read. In --work it builds a bare mirror (base is `main`, head is `ci/head`), clones
 * it at base as "the FRIDAY folder", seeds user data and runs `update-root.cjs --root <clone> --branch ci/head
 * --remote-name origin --json-events`. --remote-name is the existing seam that picks a remote whatever it points at;
 * the official-repository guard of the engine is not changed or bypassed. Four cases:
 *   update     exit 0, HEAD is head, every seeded file is byte for byte the same, backup/update-* exists, nothing deleted
 *   diverged   exit 3 twice (plain, then --merge with a conflict), local commit and data intact, safety ref kept
 *   collision  exit 4, the owner's untracked file that the update would overwrite is untouched
 *   archive    a downloaded copy of base (no .git) updated from a zip of head (git archive, local --zip route): exit 0,
 *              every seeded file byte for byte the same, the archive record names head, the files of head are there
 * The engine runs `npm ci` in the clone (step 7), so the update case takes a while on the real repository.
 * The checkout must have the history of base and head (not a shallow clone). Exit 0 all cases pass, 1 a case failed,
 * 2 the arguments or the setup were unusable.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const AT = String.fromCharCode(64);
const IDENT = { name: "friday-smoke", email: `friday-smoke${AT}localhost.invalid` };
const EXIT = Object.freeze({ OK: 0, DIVERGED: 3, COLLISION: 4 });
// One engine run may take this long (step 7 runs npm ci on the real repository). The root-update-windows job of PR
// Validation has a longer timeout (45 minutes), so the smoke reports its own timeout before the runner stops the job.
const ENGINE_TIMEOUT_MS = 40 * 60 * 1000;
const SHA = /^[0-9a-fA-F]{7,64}$/;

class SmokeSetupError extends Error {}

// The engine and every git it starts get the throwaway identity from the environment, never from a git config, so a
// runner or a PC with no user.name and user.email still reaches the real merge (the engine refuses a merge with no
// identity and invents none). Nothing is written to the checkout's or the owner's git config.
function cleanEnv() {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: IDENT.name,
    GIT_AUTHOR_EMAIL: IDENT.email,
    GIT_COMMITTER_NAME: IDENT.name,
    GIT_COMMITTER_EMAIL: IDENT.email,
  };
  for (const key of Object.keys(env)) {
    if (
      /^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR)$/.test(
        key,
      )
    )
      delete env[key];
  }
  return env;
}

function git(cwd, args, { allowFail = false } = {}) {
  const result = spawnSync(
    "git",
    [
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.safecrlf=false",
      "-c",
      "commit.gpgsign=false",
      "-c",
      `user.name=${IDENT.name}`,
      "-c",
      `user.email=${IDENT.email}`,
      ...args,
    ],
    { cwd, encoding: "utf8", env: cleanEnv() },
  );
  if (result.error) throw new SmokeSetupError(`git could not start: ${result.error.message}`);
  if (result.status !== 0 && !allowFail) {
    throw new SmokeSetupError(
      `git ${args.slice(0, 3).join(" ")} failed: ${
        String(result.stderr || result.stdout)
          .trim()
          .split("\n")[0]
      }`,
    );
  }
  return {
    status: result.status,
    stdout: String(result.stdout || "").trim(),
    stderr: String(result.stderr || ""),
  };
}

const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function write(folder, rel, content) {
  const file = path.join(folder, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function bytesFor(label, size) {
  // Deterministic, not text: a hash chain, so a changed byte anywhere is a changed hash.
  const out = [];
  let block = crypto.createHash("sha256").update(label).digest();
  while (out.length * 32 < size) {
    out.push(block);
    block = crypto.createHash("sha256").update(block).digest();
  }
  return Buffer.concat(out).subarray(0, size);
}

function resolveCommit(repo, ref, label) {
  if (!SHA.test(String(ref || "")))
    throw new SmokeSetupError(
      `${label} must be a commit sha (7 to 64 hex digits), got: ${ref || "(missing)"}`,
    );
  const found = git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
    allowFail: true,
  });
  if (found.status !== 0 || !found.stdout) {
    throw new SmokeSetupError(
      `${label} ${ref} is not a commit in ${repo}. Fetch it with its history first.`,
    );
  }
  return found.stdout;
}

function prepareWork(work) {
  const dir = path.resolve(work);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
    throw new SmokeSetupError(`--work ${dir} is not empty; give an empty or new folder`);
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** A bare mirror: base is main, head is ci/head, plus two small branches on base for the refusal cases. */
function buildMirror({ repo, base, head, work }) {
  const mirror = path.join(work, "mirror.git");
  git(work, ["init", "--bare", "-b", "main", mirror]);
  const pushed = git(
    repo,
    ["push", mirror, `${base}:refs/heads/main`, `${head}:refs/heads/ci/head`],
    { allowFail: true },
  );
  if (pushed.status !== 0) {
    throw new SmokeSetupError(
      `could not copy base and head into the mirror (${pushed.stderr.trim().split("\n").pop()}). A shallow checkout cannot do this: fetch with the full history.`,
    );
  }
  const scratch = path.join(work, "scratch");
  git(work, ["clone", "--quiet", "--single-branch", "--branch", "main", mirror, scratch]);
  for (const [branch, file, text] of [
    ["ci/diverge", "ci-smoke-conflict.txt", "the remote side\n"],
    ["ci/collide", "ci-smoke-collision.txt", "the update's file\n"],
  ]) {
    git(scratch, ["checkout", "--quiet", "-b", branch, "main"]);
    write(scratch, file, text);
    git(scratch, ["add", "--", file]);
    git(scratch, ["commit", "--quiet", "-m", `test: ${branch}`]);
    git(scratch, ["push", "--quiet", "origin", `${branch}:refs/heads/${branch}`]);
  }
  return mirror;
}

function cloneAtBase({ work, mirror, name, branch }) {
  const folder = path.join(work, name, "FRIDAY");
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  git(work, ["clone", "--quiet", "--single-branch", "--branch", "main", mirror, folder]);
  git(folder, ["checkout", "--quiet", "--no-track", "-b", branch, "main"]);
  return folder;
}

/** The owner's data: ignored database and model files, memory and conversations, and an untracked file of his own. */
function seed(folder, { base, head, repo }) {
  const taken = (rel) =>
    [base, head].some(
      (ref) => git(repo, ["cat-file", "-e", `${ref}:${rel}`], { allowFail: true }).status === 0,
    );
  const pick = (rel, alt) => (taken(rel) ? alt : rel);
  const files = [
    [pick("database/friday.sqlite3", "database/friday.smoke.sqlite3"), bytesFor("database", 4096)],
    [pick("memory/smoke-notes.md", "memory/smoke-notes.extra.md"), "what the owner told FRIDAY\n"],
    [
      pick("memory/facts/smoke-entry.json", "memory/facts/smoke-entry.extra.json"),
      '{"fact":"kept"}\n',
    ],
    [
      pick("conversations/active/smoke-chat.json", "conversations/active/smoke-chat.extra.json"),
      '{"m":"hello"}\n',
    ],
    [
      pick("conversations/history/smoke-old.json", "conversations/history/smoke-old.extra.json"),
      "[1,2,3]\n",
    ],
    [pick("models/smoke-dummy.gguf", "models/smoke-dummy.extra.gguf"), bytesFor("model", 2048)],
    ["owner-own-notes.smoke.txt", "a file the owner keeps beside FRIDAY\n"],
  ];
  const hashes = new Map();
  for (const [rel, content] of files) hashes.set(rel, sha256(write(folder, rel, content)));
  return hashes;
}

function runEngine({ engine, folder, branch, extra = [] }) {
  const result = spawnSync(
    process.execPath,
    [
      engine,
      "--root",
      folder,
      "--branch",
      branch,
      "--remote-name",
      "origin",
      "--json-events",
      ...extra,
    ],
    {
      cwd: folder,
      encoding: "utf8",
      env: cleanEnv(),
      timeout: ENGINE_TIMEOUT_MS,
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  const events = [];
  for (const line of String(result.stdout || "").split(/\r?\n/)) {
    if (!line.trim().startsWith("{")) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      /* a line that is not an event is ignored */
    }
  }
  const final = events.filter((event) => event && event.type === "result").pop() || null;
  return {
    status: result.status === null ? -1 : result.status,
    timedOut: Boolean(result.error && /ETIMEDOUT/.test(String(result.error.code))),
    spawnError: result.error ? result.error.message : "",
    stderr: String(result.stderr || ""),
    events,
    result: final,
    message: final && final.message ? String(final.message) : "",
  };
}

function dataProblems(folder, hashes) {
  const problems = [];
  for (const [rel, want] of hashes) {
    const file = path.join(folder, ...rel.split("/"));
    if (!fs.existsSync(file)) problems.push(`${rel} was deleted`);
    else if (sha256(file) !== want) problems.push(`${rel} changed`);
  }
  return problems;
}

function head(folder) {
  return git(folder, ["rev-parse", "HEAD"]).stdout;
}

function finishCase(name, problems, extra = {}) {
  return { name, pass: problems.length === 0, problems, ...extra };
}

function expectExit(run, code, problems) {
  if (run.spawnError) problems.push(`the update did not run: ${run.spawnError}`);
  if (run.status !== code) {
    problems.push(
      `exit ${run.status}, expected ${code}${run.message ? ` (${run.message.slice(0, 200).replace(/\s+/g, " ")})` : ""}${run.stderr ? ` stderr: ${run.stderr.trim().split("\n")[0].slice(0, 200)}` : ""}`,
    );
  } else if (!run.result) {
    problems.push("the engine printed no result event");
  } else if (run.result.code !== code) {
    problems.push(`the result event says ${run.result.code}, expected ${code}`);
  }
}

function updateCase(ctx) {
  const branch = "ci/head";
  const folder = cloneAtBase({ ...ctx, name: "update", branch });
  const hashes = seed(folder, ctx);
  const tracked = git(folder, ["ls-files"]).stdout.split("\n").filter(Boolean);
  const run = runEngine({ engine: ctx.engine, folder, branch });
  const problems = [];
  expectExit(run, EXIT.OK, problems);
  if (head(folder) !== ctx.head)
    problems.push(`HEAD is ${head(folder).slice(0, 12)}, expected ${ctx.head.slice(0, 12)}`);
  problems.push(...dataProblems(folder, hashes));
  const backups = fs.existsSync(path.join(folder, "backup"))
    ? fs.readdirSync(path.join(folder, "backup")).filter((name) => name.startsWith("update-"))
    : [];
  if (!backups.length) problems.push("no backup/update-* snapshot was written");
  const headFiles = git(ctx.repo, ["ls-tree", "-r", "--name-only", ctx.head])
    .stdout.split("\n")
    .filter(Boolean);
  const missing = headFiles.filter((rel) => !fs.existsSync(path.join(folder, ...rel.split("/"))));
  if (missing.length)
    problems.push(`${missing.length} file(s) of head are missing, first: ${missing[0]}`);
  const deleted = git(folder, ["status", "--porcelain", "--untracked-files=no"])
    .stdout.split("\n")
    .filter((line) => /^( D|D )/.test(line));
  if (deleted.length)
    problems.push(`${deleted.length} tracked file(s) show as deleted, first: ${deleted[0]}`);
  const stillThere = tracked.filter(
    (rel) => headFiles.includes(rel) && !fs.existsSync(path.join(folder, ...rel.split("/"))),
  );
  if (stillThere.length) problems.push(`${stillThere.length} file(s) kept by head were removed`);
  return finishCase("update", problems, { exit: run.status, backups: backups.length });
}

function divergedCase(ctx) {
  const branch = "ci/diverge";
  const folder = cloneAtBase({ ...ctx, name: "diverged", branch });
  const hashes = seed(folder, ctx);
  write(folder, "ci-smoke-conflict.txt", "the local side\n");
  git(folder, ["add", "--", "ci-smoke-conflict.txt"]);
  git(folder, ["commit", "--quiet", "-m", "test: local commit"]);
  const before = head(folder);
  const problems = [];
  const plain = runEngine({ engine: ctx.engine, folder, branch });
  expectExit(plain, EXIT.DIVERGED, problems);
  if (head(folder) !== before)
    problems.push("a plain run moved HEAD although the history had diverged");
  const merge = runEngine({ engine: ctx.engine, folder, branch, extra: ["--merge"] });
  expectExit(merge, EXIT.DIVERGED, problems);
  if (head(folder) !== before) problems.push("the aborted merge left HEAD somewhere else");
  const refs = git(folder, ["for-each-ref", "--format=%(refname)", "refs/friday/"])
    .stdout.split("\n")
    .filter(Boolean);
  if (!refs.length) problems.push("no safety ref under refs/friday/ was kept");
  else if (
    git(folder, ["merge-base", "--is-ancestor", before, refs[0]], { allowFail: true }).status !== 0
  ) {
    problems.push("the safety ref does not hold the local commit");
  }
  const gitDir = git(folder, ["rev-parse", "--absolute-git-dir"]).stdout;
  if (fs.existsSync(path.join(gitDir, "MERGE_HEAD"))) problems.push("a merge was left in progress");
  const conflict = path.join(folder, "ci-smoke-conflict.txt");
  if (
    !fs.existsSync(conflict) ||
    fs.readFileSync(conflict, "utf8").replace(/\r\n/g, "\n") !== "the local side\n"
  ) {
    problems.push("the local commit's file changed");
  }
  problems.push(...dataProblems(folder, hashes));
  return finishCase("diverged", problems, {
    exit: plain.status,
    mergeExit: merge.status,
    safetyRefs: refs.length,
  });
}

function collisionCase(ctx) {
  const branch = "ci/collide";
  const folder = cloneAtBase({ ...ctx, name: "collision", branch });
  const hashes = seed(folder, ctx);
  const mine = write(folder, "ci-smoke-collision.txt", "the owner's own file\n");
  const before = head(folder);
  const run = runEngine({ engine: ctx.engine, folder, branch });
  const problems = [];
  expectExit(run, EXIT.COLLISION, problems);
  if (head(folder) !== before) problems.push("HEAD moved although the update was refused");
  if (!fs.existsSync(mine) || fs.readFileSync(mine, "utf8") !== "the owner's own file\n") {
    problems.push("the owner's file was overwritten or removed");
  }
  problems.push(...dataProblems(folder, hashes));
  return finishCase("collision", problems, { exit: run.status });
}

/** A downloaded copy of base (the mirror's base, without .git) updated from a zip of head through the local --zip route. */
function archiveCase(ctx) {
  const folder = path.join(ctx.work, "archive", "FRIDAY");
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  git(ctx.work, ["clone", "--quiet", "--single-branch", "--branch", "main", ctx.mirror, folder]);
  fs.rmSync(path.join(folder, ".git"), { recursive: true, force: true });
  const hashes = seed(folder, ctx);
  const zip = path.join(ctx.work, "archive", "FRIDAY-AI-ASSISTANT-ci-head.zip");
  // git archive writes the commit into the zip comment, which the archive route reads as the commit it carries.
  git(ctx.repo, [
    "archive",
    "--format=zip",
    "--prefix=FRIDAY-AI-ASSISTANT-ci-head/",
    "-o",
    zip,
    ctx.head,
  ]);
  const run = runEngine({ engine: ctx.engine, folder, branch: "main", extra: ["--zip", zip] });
  const problems = [];
  expectExit(run, EXIT.OK, problems);
  // A first archive run (no earlier record) moves a loose top-level file the archive does not carry into the snapshot,
  // never deletes it (Undo puts it back): such a file passes only when the snapshot holds it byte for byte.
  const saved = snapshotHashes(path.join(folder, "backup"));
  for (const problem of dataProblems(folder, hashes)) {
    const rel = problem.replace(/ was deleted$/, "");
    const kept = rel !== problem && !rel.includes("/") && saved.get(rel) === hashes.get(rel);
    if (!kept) problems.push(problem);
  }
  if (fs.existsSync(path.join(folder, ".git")))
    problems.push("the downloaded copy gained a .git folder");
  let record = null;
  try {
    record = JSON.parse(
      fs.readFileSync(path.join(folder, "system", "update-archive.json"), "utf8"),
    );
  } catch {
    problems.push("the archive record system/update-archive.json was not written");
  }
  if (record && String(record.commit || "") !== ctx.head)
    problems.push(
      `the archive record names ${String(record.commit || "no commit").slice(0, 12)}, expected ${ctx.head.slice(0, 12)}`,
    );
  const headFiles = git(ctx.repo, ["ls-tree", "-r", "--name-only", ctx.head])
    .stdout.split("\n")
    .filter(Boolean);
  const missing = headFiles.filter((rel) => !fs.existsSync(path.join(folder, ...rel.split("/"))));
  if (missing.length)
    problems.push(`${missing.length} file(s) of head are missing, first: ${missing[0]}`);
  for (const rel of ["package.json", "package-lock.json"]) {
    if (!headFiles.includes(rel)) continue;
    const want = git(ctx.repo, ["show", `${ctx.head}:${rel}`]).stdout;
    let have = "";
    try {
      have = fs.readFileSync(path.join(folder, rel), "utf8").trim();
    } catch {
      have = "";
    }
    if (have !== want.trim()) problems.push(`${rel} is not the head version after the update`);
  }
  return finishCase("archive", problems, { exit: run.status });
}

/** name -> sha256 of every file under a snapshot folder (the first match of a name wins). */
function snapshotHashes(dir) {
  const found = new Map();
  const walk = (at) => {
    let entries = [];
    try {
      entries = fs.readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && !found.has(entry.name)) found.set(entry.name, sha256(full));
    }
  };
  walk(dir);
  return found;
}

/** --base equal to --head: start from the parent of head. */
function baseForSameCommit(repo, headSha) {
  const parent = git(repo, ["rev-parse", "--verify", "--quiet", `${headSha}^`], {
    allowFail: true,
  });
  if (parent.status !== 0 || !parent.stdout) {
    throw new SmokeSetupError(
      `--base equals --head and ${headSha.slice(0, 12)} has no parent, so there is no earlier commit to update from`,
    );
  }
  return parent.stdout;
}

function runSmoke(options) {
  const repo = path.resolve(options.repo || "");
  if (!options.repo || !fs.existsSync(path.join(repo, ".git"))) {
    throw new SmokeSetupError("--repo must be a git checkout");
  }
  let base = resolveCommit(repo, options.base, "--base");
  const headSha = resolveCommit(repo, options.head, "--head");
  let baseFrom = "--base";
  if (base === headSha) {
    base = baseForSameCommit(repo, headSha);
    baseFrom = "head^";
  }
  if (git(repo, ["merge-base", "--is-ancestor", base, headSha], { allowFail: true }).status !== 0) {
    throw new SmokeSetupError(
      "--base is not an ancestor of --head: pass the merge commit of the change as --head",
    );
  }
  if (!options.work && !options.workTemp)
    throw new SmokeSetupError("--work <empty folder> or --work-temp is required");
  const engine = path.resolve(options.engine || path.join(repo, "scripts", "update-root.cjs"));
  if (!fs.existsSync(engine)) throw new SmokeSetupError(`the update engine is missing: ${engine}`);
  const work = options.workTemp
    ? fs.mkdtempSync(path.join(os.tmpdir(), "friday-root-update-smoke-"))
    : prepareWork(options.work);
  try {
    const mirror = buildMirror({ repo, base, head: headSha, work });
    const ctx = { repo, base, head: headSha, work, mirror, engine };
    const cases = [updateCase(ctx), divergedCase(ctx), collisionCase(ctx), archiveCase(ctx)];
    return { ok: cases.every((item) => item.pass), base, baseFrom, head: headSha, work, cases };
  } finally {
    if (options.workTemp) fs.rmSync(work, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  const options = { json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = () => {
      i += 1;
      return argv[i];
    };
    if (flag === "--repo") options.repo = value();
    else if (flag === "--base") options.base = value();
    else if (flag === "--head") options.head = value();
    else if (flag === "--work") options.work = value();
    else if (flag === "--engine") options.engine = value();
    else if (flag === "--json") options.json = true;
    else if (flag === "--work-temp") options.workTemp = true;
    else throw new SmokeSetupError(`unknown argument: ${flag}`);
  }
  return options;
}

function printReport(report, json) {
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  for (const item of report.cases) {
    console.log(`${item.pass ? "PASS" : "FAIL"}  root update: ${item.name}`);
    for (const problem of item.problems) console.log(`  - ${problem}`);
    if (!item.pass)
      console.error(`::error title=Root update smoke::${item.name}: ${item.problems[0]}`);
  }
  console.log(
    `root update smoke: ${report.cases.filter((item) => item.pass).length}/${report.cases.length} cases passed`,
  );
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
    const report = runSmoke(options);
    printReport(report, options.json);
    return report.ok ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`::error title=Root update smoke::${message.replace(/[\r\n%]+/g, " ")}`);
    if (options && options.json)
      process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`);
    return 2;
  }
}

module.exports = { runSmoke, parseArgs, main, SmokeSetupError, EXIT, root };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
