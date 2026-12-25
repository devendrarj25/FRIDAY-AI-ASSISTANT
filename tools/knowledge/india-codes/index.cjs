// FRIDAY · tools/knowledge/india-codes · India Codes
//
// Bank branches by IFSC or by bank and place, post offices by PIN code or name, and a format check of IFSC, PAN, GSTIN,
// UPI ids and PIN codes that never leaves this PC. Account and Aadhaar numbers are refused.
// tool.json declares each action (risk, default, params, phrases); the work is in ./lib, with `ctx.services` (the
// desktop) or `ctx.deps` (tests) as its dependencies.
const { create } = require("./lib/india-codes.cjs");
const { depsFromCtx } = require("../knowledge/lib/net.cjs");
const { toolkit } = require("../../productivity/snippets/lib/local-store.cjs");

const ACTIONS = Object.keys(require("./tool.json").actions);

module.exports = { run: toolkit("India Codes", ACTIONS, create, depsFromCtx), actions: ACTIONS };
