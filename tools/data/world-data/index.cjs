// FRIDAY · tools/data/world-data · World Data
//
// Country statistics (GDP, population, inflation, life expectancy and 1,500 more) from the World Bank: one figure, a
// comparison, a series over the years, a country profile, and a CSV file. Every figure carries its year.
// tool.json declares each action (risk, default, params, phrases); the work is in ./lib, with `ctx.services` (the
// desktop) or `ctx.deps` (tests) as its dependencies.
const { create } = require("./lib/world-data.cjs");
const { depsFromCtx } = require("../../knowledge/knowledge/lib/net.cjs");
const { toolkit } = require("../../productivity/snippets/lib/local-store.cjs");

const ACTIONS = Object.keys(require("./tool.json").actions);

module.exports = { run: toolkit("World Data", ACTIONS, create, depsFromCtx), actions: ACTIONS };
