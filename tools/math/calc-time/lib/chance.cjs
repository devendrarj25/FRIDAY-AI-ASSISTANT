// FRIDAY · tools/math/calc-time · lib/chance
//
// Dice and coins from the system's own random source: every side comes up equally often.
const crypto = require("node:crypto");

const MOST = 10;

/** `count` throws of `throwOne`, or the plain reason why not. */
function throws(count, what, throwOne) {
  const times = count === undefined || count === null || count === "" ? 1 : Number(count);
  if (!Number.isInteger(times) || times < 1 || times > MOST)
    return { ok: false, error: `I can throw 1 to ${MOST} ${what} at a time.` };
  return { ok: true, results: Array.from({ length: times }, throwOne) };
}

async function dice({ count } = {}) {
  const thrown = throws(count, "dice", () => crypto.randomInt(1, 7));
  if (!thrown.ok) return thrown;
  const { results } = thrown;
  const total = results.reduce((sum, value) => sum + value, 0);
  const answer = results.length === 1 ? String(total) : `${results.join(", ")} (total ${total})`;
  return { ok: true, dice: results, total, answer };
}

async function coin({ count } = {}) {
  const thrown = throws(count, "coins", () => (crypto.randomInt(0, 2) ? "heads" : "tails"));
  if (!thrown.ok) return thrown;
  const { results } = thrown;
  const heads = results.filter((side) => side === "heads").length;
  const answer =
    results.length === 1
      ? results[0]
      : `${results.join(", ")} (${heads} heads, ${results.length - heads} tails)`;
  return { ok: true, coins: results, heads, tails: results.length - heads, answer };
}

module.exports = { dice, coin };
