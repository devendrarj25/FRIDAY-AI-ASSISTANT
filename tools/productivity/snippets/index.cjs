// FRIDAY · tools/productivity/snippets · Snippets & Quick Links
//
// Saved texts with placeholders and saved links or folders with a search slot. Nothing listens to the keyboard: a filledn// snippet is returned or put on the clipboard. Texts are private: what a snippet says goes to the owner only.
// tool.json declares each action (risk, default, params, phrases); the work is in ./lib, with `ctx.services` (the
// desktop) or `ctx.deps` (tests) as its dependencies.
const { create } = require("./lib/snippets.cjs");
const { depsFromCtx } = require("../../knowledge/knowledge/lib/net.cjs");
const { toolkit } = require("./lib/local-store.cjs");

const ACTIONS = Object.keys(require("./tool.json").actions);

module.exports = {
  run: toolkit("Snippets & Quick Links", ACTIONS, create, depsFromCtx),
  actions: ACTIONS,
};
