// FRIDAY · tools/data/crypto-prices · Crypto Prices
//
// Cryptocurrency prices, their history and the largest coins, in rupees and dollars, from CoinPaprika. Read only: no
// wallet, no keys, no trading, and nothing is polled.
// tool.json declares each action (risk, default, params, phrases); the work is in ./lib, with `ctx.services` (the
// desktop) or `ctx.deps` (tests) as its dependencies.
const { create } = require("./lib/crypto-prices.cjs");
const { depsFromCtx } = require("../../knowledge/knowledge/lib/net.cjs");
const { toolkit } = require("../../productivity/snippets/lib/local-store.cjs");

const ACTIONS = Object.keys(require("./tool.json").actions);

module.exports = { run: toolkit("Crypto Prices", ACTIONS, create, depsFromCtx), actions: ACTIONS };
