// FRIDAY · tools/knowledge/study-cards · Study Cards
//
// Decks that stay, a daily review with spaced repetition, quizzes and draft cards made from the owner's notes.
// tool.json declares each action (risk, default, params, phrases); the work is in ./lib, with `ctx.services` (the
// desktop) or `ctx.deps` (tests) as its dependencies.
const { create } = require("./lib/study-cards.cjs");
const { depsFromCtx } = require("../../knowledge/knowledge/lib/net.cjs");
const { toolkit } = require("../../productivity/snippets/lib/local-store.cjs");

const ACTIONS = Object.keys(require("./tool.json").actions);

module.exports = { run: toolkit("Study Cards", ACTIONS, create, depsFromCtx), actions: ACTIONS };
