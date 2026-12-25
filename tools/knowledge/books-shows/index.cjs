// FRIDAY · tools/knowledge/books-shows · Books & Shows
//
// Books from Open Library, TV series from TVmaze, and the owner's own reading and watching list.
// One toolkit, many actions: tool.json declares each action (risk, default, params, phrases); run() dispatches on
// `action`. The work is done in ./lib; `ctx.services` (from the desktop) and `ctx.deps` (tests) supply its dependencies.
const { create } = require("./lib/books-shows.cjs");
const { runner } = require("../papers/lib/api.cjs");
const { depsFromCtx } = require("../knowledge/lib/net.cjs");

module.exports = runner("Books & Shows", require("./tool.json"), create, depsFromCtx);
