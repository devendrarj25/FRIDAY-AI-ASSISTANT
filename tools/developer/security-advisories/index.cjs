// FRIDAY · tools/developer/security-advisories · Security Advisories
//
// Known flaws, the versions that fix them, lock file checks and end-of-life dates. Defensive look-ups only.
// One toolkit, many actions: tool.json declares each action (risk, default, params, phrases); run() dispatches on
// `action`. The work is done in ./lib; `ctx.services` (from the desktop) and `ctx.deps` (tests) supply its dependencies.
const { create } = require("./lib/advisories.cjs");
const { runner } = require("../../knowledge/papers/lib/api.cjs");
const { depsFromCtx } = require("../../knowledge/knowledge/lib/net.cjs");

module.exports = runner("Security Advisories", require("./tool.json"), create, depsFromCtx);
