// FRIDAY · tools/productivity/money-desk · Money Desk
//
// UPI collect QR, expenses, who owes whom, statement import, budgets and an invoice register, on the owner's own booksn// (`ctx.services.ledger`). Every answer is private. FRIDAY never pays: there is no payment call anywhere here.
// tool.json declares each action (risk, default, params, phrases); the work is in ./lib, with `ctx.services` (the
// desktop) or `ctx.deps` (tests) as its dependencies.
const { create } = require("./lib/money-desk.cjs");
const { depsFromCtx } = require("../../knowledge/knowledge/lib/net.cjs");
const { toolkit } = require("../snippets/lib/local-store.cjs");

const ACTIONS = Object.keys(require("./tool.json").actions);

module.exports = { run: toolkit("Money Desk", ACTIONS, create, depsFromCtx), actions: ACTIONS };
