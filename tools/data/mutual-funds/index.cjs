// FRIDAY · tools/data/mutual-funds · Mutual Funds
//
// Indian mutual funds: search, latest and past NAV, returns, a SIP over the real NAVs, and the owner's own holdings, kept
// on this PC. Information only: nothing here buys, sells or advises.
// tool.json declares each action (risk, default, params, phrases); the work is in ./lib, with `ctx.services` (the
// desktop) or `ctx.deps` (tests) as its dependencies.
const { create } = require("./lib/mutual-funds.cjs");
const { depsFromCtx } = require("../../knowledge/knowledge/lib/net.cjs");
const { toolkit } = require("../../productivity/snippets/lib/local-store.cjs");

const ACTIONS = Object.keys(require("./tool.json").actions);

module.exports = { run: toolkit("Mutual Funds", ACTIONS, create, depsFromCtx), actions: ACTIONS };
