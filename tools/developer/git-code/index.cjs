// FRIDAY · tools/developer/git-code · Git & Code
//
// Git status, diff, log, branches and remotes; a code map and impact; commit asks; push and merge are off.
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Git & Code";

const lib = (name) => require(`./lib/${name}.cjs`);

/** Run a moved single-purpose tool from ./lib, with fixed inputs on top. */
const pass =
  (name, fixed = {}) =>
  (input) =>
    lib(name).run({ ...input, ...fixed });

/**
 * A kernel-backed action has no body here: the desktop runs it through the kernel's tool.exec, after the gate
 * (and, above safe, with the owner's one-time token), so the kernel's argument policy and backups apply.
 */
const kernel = (tool) => () => ({
  ok: false,
  needsKernel: true,
  kernelTool: tool,
  error: "This action runs in the FRIDAY kernel. Use it from the FRIDAY desktop app.",
});

/** A revision or branch that starts with "-" would be read by git as an option. */
const optionLike = (value) => /^\s*-/.test(String(value || ""));

const ACTIONS = {
  status: pass("git-status"),
  diff: pass("git-diff"),
  log: pass("git-log"),
  show: (input) =>
    optionLike(input.rev)
      ? { ok: false, error: "A revision cannot start with “-”." }
      : lib("git-show").run(input),
  branches: pass("git-branch"),
  remotes: async (input) => {
    const result = await lib("git-remote").run(input);
    // A remote URL can carry a user name and token (https://user:token@host/...): never hand it on.
    if (result && typeof result.output === "string")
      return {
        ...result,
        output: result.output.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1"),
      };
    return result;
  },
  stashes: pass("git-stash-list"),
  code_map: kernel("code.map"),
  code_impact: kernel("code.impact"),
  project_summary: pass("project-summarise"),
  changelog_draft: pass("changelog-draft"),
  github_config: pass("github-config"),
  commit: pass("git-commit"),
  push: (input) =>
    optionLike(input.branch) || optionLike(input.remote)
      ? { ok: false, error: "A remote or branch cannot start with “-”." }
      : lib("git-push").run(input),
  merge: (input) =>
    optionLike(input.branch)
      ? { ok: false, error: "A branch cannot start with “-”." }
      : lib("git-merge").run(input),
};

/** run({ action, ...params }) — one toolkit, many actions. */
async function run(input = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  try {
    return await ACTIONS[name](params);
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
