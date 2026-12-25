// FRIDAY · tools/productivity/contacts · Contacts & Messages
//
// The owner's address book on this PC, vCard in and out, birthdays, and drafts that open in WhatsApp, SMS or mail for then// owner to send. Every answer is private: the book never goes to a model. FRIDAY never presses Send.
// tool.json declares each action (risk, default, params, phrases); the work is in ./lib, with `ctx.services` (the
// desktop) or `ctx.deps` (tests) as its dependencies.
const { create } = require("./lib/contacts.cjs");
const { depsFromCtx } = require("../../knowledge/knowledge/lib/net.cjs");
const { toolkit } = require("../snippets/lib/local-store.cjs");

const ACTIONS = Object.keys(require("./tool.json").actions);

module.exports = {
  run: toolkit("Contacts & Messages", ACTIONS, create, depsFromCtx),
  actions: ACTIONS,
};
