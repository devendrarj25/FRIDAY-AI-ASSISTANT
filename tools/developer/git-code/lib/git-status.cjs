// FRIDAY · tools/developer/git-code · lib/git-status (was tools/developer/git-status)
//
// Spawn git status via electron/sandbox.cjs runCommand. Read-only.
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const fs = require("node:fs");
const contract = require(path.join(ELECTRON, "friday-contract.cjs"));
const sandbox = require(path.join(ELECTRON, "sandbox.cjs"));
const { READ, cutNote, failed } = require("./say.cjs");

function repo(input = {}) {
  return input.root || contract.rootFromEnv() || contract.CHECKOUT_ROOT;
}

async function git(root, args, timeoutMs = 45000) {
  return sandbox.runCommand("git", args, root, timeoutMs);
}

async function run({ root } = {}) {
  const dir = repo({ root });
  const result = await git(dir, [...READ, "status", "--porcelain=v1", "-b"]);
  if (!result.ok && result.code !== 0) return failed(result, dir, "git status failed.");
  const dirty = String(result.output || "")
    .split(/\n/)
    .filter((line) => line && !line.startsWith("##"));
  return {
    ok: true,
    cwd: dir,
    branchLine:
      String(result.output || "")
        .split(/\n/)
        .find((line) => line.startsWith("##")) || null,
    dirty,
    // The changed files that are still there, by their path alone: a renamed one by its new name.
    files: dirty
      .filter((line) => !/^(?:D.|.D)/.test(line))
      .map((line) =>
        line
          .slice(3)
          .split(" -> ")
          .at(-1)
          .replace(/^"(.*)"\r?$/, "$1")
          .trim(),
      ),
    ...cutNote(result.output),
  };
}

module.exports = { run };
