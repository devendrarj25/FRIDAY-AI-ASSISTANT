// FRIDAY · tools/knowledge/papers · Papers
//
// Scientific papers from arXiv, Crossref and OpenAlex, with citations made on this PC.
// One toolkit, many actions: tool.json declares each action (risk, default, params, phrases); run() dispatches on
// `action`. The work is done in ./lib; `ctx.services` (from the desktop) and `ctx.deps` (tests) supply its dependencies.
const { create } = require("./lib/papers.cjs");
const { runner } = require("./lib/api.cjs");
const { depsFromCtx } = require("../knowledge/lib/net.cjs");

module.exports = runner("Papers", require("./tool.json"), create, depsFromCtx);
