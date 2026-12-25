// FRIDAY · tools/developer/package-lookup · Package Lookup
//
// Packages as npm, PyPI, NuGet, crates.io, Maven Central, Go and RubyGems describe them today. Read only.
// One toolkit, many actions: tool.json declares each action (risk, default, params, phrases); run() dispatches on
// `action`. The work is done in ./lib; `ctx.services` (from the desktop) and `ctx.deps` (tests) supply its dependencies.
const { create } = require("./lib/packages.cjs");
const { runner } = require("../../knowledge/papers/lib/api.cjs");
const { depsFromCtx } = require("../../knowledge/knowledge/lib/net.cjs");

module.exports = runner("Package Lookup", require("./tool.json"), create, depsFromCtx);
