// Halves the search: which version, setting or half of the data to try next, and which one broke it.
// {"list":["v1","v2","v3","v4","v5"],"results":{"v1":"good","v5":"bad"}}    oldest first; "skip" what cannot be tried
import { given as read, say, stop } from "./words.mjs";
const given = read();
const list = (given.list || []).map(String);
if (list.length < 2)
  stop(
    "To halve the search I need the versions or steps, oldest first, and which one works and which one fails.",
  );
const results = given.results || {};
const unknown = Object.keys(results).filter((name) => !list.includes(name));
if (unknown.length) stop(`Not in the list: ${unknown.join(", ")}.`);
const wrong = Object.entries(results).find(([, value]) => !["good", "bad", "skip"].includes(value));
if (wrong) stop(`${wrong[0]} must be good, bad or skip.`);
const at = (word) => list.flatMap((name, index) => (results[name] === word ? [index] : []));
const good = Math.max(-1, ...at("good"));
const bad = Math.min(list.length, ...at("bad"));
if (good < 0 || bad === list.length) {
  const next = good < 0 ? list[0] : list.at(-1);
  say({
    next,
    answer: `First try ${next}: I need one that works and a later one that does not.`,
  });
  process.exit(0);
}
if (good > bad)
  stop(
    `${list[bad]} is bad but the later ${list[good]} is good: the fault comes and goes, so halving cannot find it. Look for something that changes between runs.`,
  );
const between = list.slice(good + 1, bad);
const open = between.filter((name) => results[name] !== "skip");
if (!between.length)
  say({
    found: list[bad],
    answer: `${list[bad]} broke it; ${list[good]} still worked. Read only what changed between the two.`,
  });
else if (!open.length)
  say({
    suspects: [...between, list[bad]],
    answer: `One of ${[...between, list[bad]].join(", ")} broke it. The ones between could not be tried, so read their changes.`,
  });
else {
  const next = open[Math.floor((open.length - 1) / 2)];
  const tries = Math.ceil(Math.log2(open.length + 1));
  say({
    next,
    left: open.length,
    triesLeft: tries,
    answer: `Try ${next} next. It works in ${list[good]} and fails in ${list[bad]}; at most ${tries} more ${tries === 1 ? "try" : "tries"}.`,
  });
}
