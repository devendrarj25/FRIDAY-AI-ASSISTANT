// FRIDAY · tools/knowledge/study-cards · lib/schedule
//
// When a card comes back, one pure function: FSRS version 6 with its published default weights (open-spaced-repetition,
// MIT), aimed at remembering nine of ten cards. A card holds `{ stability, difficulty, ease, interval, reps, lapses }`;
// `next(card, grade, day)` answers its new values and the day it is due. A card of an older deck has only the ease and
// the interval: they are read as a memory of that length, so its rhythm goes on from where it is. The ease is still kept,
// both for the list of weak cards and for an older FRIDAY that opens the same deck. Days are local calendar days as
// "YYYY-MM-DD".
const GRADES = { again: 1, hard: 2, good: 3, easy: 4 };
const W = [
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
  0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
];
const LONGEST = 3650;

const two = (n) => String(n).padStart(2, "0");
const dayOf = (at) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
/** Calendar days added to a day (counted in UTC, so a clock change never moves one). */
const addDays = (day, n) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

const fresh = (day) => ({ ease: 2.5, interval: 0, reps: 0, lapses: 0, due: day });

const { exp } = Math;
const between = (value, low, high) => Math.min(high, Math.max(low, value));
const FACTOR = 0.9 ** (-1 / W[20]) - 1;
/** How likely a card is still known after so many days: 0.9 when as many have passed as its stability. */
const recall = (days, stability) => (1 + (FACTOR * days) / stability) ** -W[20];
const firstDifficulty = (grade) => W[4] - exp(W[5] * (grade - 1)) + 1;

/** What an ease and an interval of SM-2 say about the memory: the interval was the time it held. */
function memoryOf(card) {
  if (card.stability > 0 && card.difficulty > 0) return card;
  const stability = Math.max(0.1, card.interval);
  const growth = exp(W[8]) * stability ** -W[9] * (exp(0.1 * W[10]) - 1);
  return { stability, difficulty: between(11 - (card.ease - 1) / growth, 1, 10) };
}

function memoryAfter(card, g, elapsed) {
  if (!card.reps && !card.interval)
    return { stability: W[g - 1], difficulty: between(firstDifficulty(g), 1, 10) };
  const { stability: s, difficulty: d } = memoryOf(card);
  const known = recall(elapsed, s);
  const eased = d - (W[6] * (g - 3) * (10 - d)) / 9;
  const difficulty = between(W[7] * firstDifficulty(4) + (1 - W[7]) * eased, 1, 10);
  if (g === 1) {
    const left = W[11] * d ** -W[12] * ((s + 1) ** W[13] - 1) * exp(W[14] * (1 - known));
    return { stability: between(left, 0.001, s), difficulty };
  }
  const gain =
    exp(W[8]) *
    (11 - d) *
    s ** -W[9] *
    (exp(W[10] * (1 - known)) - 1) *
    (g === 2 ? W[15] : 1) *
    (g === 4 ? W[16] : 1);
  return { stability: s * (1 + gain), difficulty };
}

const daysFor = (stability) => between(Math.round(stability), 1, LONGEST);

/** `elapsed` is the days since the last look; without it the card is taken as looked at on its day. */
function next(card, grade, day, elapsed = card.interval) {
  const g = GRADES[grade];
  const memory = memoryAfter(card, g, Math.max(0, elapsed));
  const after = (one) => daysFor(memoryAfter(card, one, Math.max(0, elapsed)).stability);
  // The better the grade, the longer the wait; a missed card is seen tomorrow whatever is left of it.
  const least = Math.min(after(2), after(3));
  const hard = Math.max(least, Math.min(after(1), least) + 1);
  const good = Math.max(after(3), hard + 1);
  const interval = [1, hard, good, Math.max(after(4), good + 1)][g - 1];
  const round = (value) => Math.round(value * 10_000) / 10_000;
  // The ease as SM-2 counts it: again 1, hard 3, good 4, easy 5 of 5.
  const short = [4, 2, 1, 0][g - 1];
  const ease = Math.max(1.3, card.ease + (0.1 - short * (0.08 + short * 0.02)));
  return {
    stability: round(memory.stability),
    difficulty: round(memory.difficulty),
    ease: Math.round(ease * 1000) / 1000,
    interval: Math.min(LONGEST, interval),
    reps: g === 1 ? 0 : card.reps + 1,
    lapses: card.lapses + (g === 1 && card.reps > 0 ? 1 : 0),
    due: addDays(day, Math.min(LONGEST, interval)),
  };
}

module.exports = { GRADES, next, fresh, dayOf, addDays, daysBetween };
