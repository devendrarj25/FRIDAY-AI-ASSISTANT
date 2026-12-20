// FRIDAY · tools/developer/git-code · lib/git-push (was tools/developer/git-push)
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");
const contract = require(path.join(ELECTRON, "friday-contract.cjs"));
const sandbox = require(path.join(ELECTRON, "sandbox.cjs"));

function repo(input = {}) {
  return input.root || contract.rootFromEnv() || contract.CHECKOUT_ROOT;
}

async function run(input = {}) {
  const dir = repo(input);
  if (input.probe) return { ok: true, probe: true, cwd: dir, would: "push" };
  const remote = String(input.remote || "origin").trim();
  const branch = String(input.branch || "").trim();
  // Same rule as the kernel's git.push: a branch is named, and main or master is never pushed to.
  if (!branch) return { ok: false, error: "Name the branch to push." };
  const target = branch
    .split(":")
    .pop()
    .replace(/^refs\/heads\//, "");
  if (/^(main|master)$/i.test(target) || /^(main|master)$/i.test(branch.split(":")[0])) {
    return { ok: false, refused: true, error: "Pushing to main or master is refused." };
  }
  if (/^-/.test(remote) || /^-/.test(branch))
    return { ok: false, error: "A remote or branch cannot start with “-”." };
  const args = ["push", remote, branch];
  const result = await sandbox.runCommand("git", args, dir, 60000);
  const output = String(result.output || "").slice(0, 8000);
  const ok = Boolean(result.ok) || result.code === 0;
  return {
    ok,
    cwd: dir,
    remote,
    branch: branch || null,
    output,
    ...(ok ? {} : { error: output || "git push failed" }),
  };
}

module.exports = { run };
