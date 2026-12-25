// FRIDAY · tools/knowledge/study-cards · lib/schedule
//
// When a card comes back, one pure function: SM-2, the same arithmetic as the study-tools skill. A card holds
// `{ ease, interval, reps, lapses }`; `next(card, grade, day)` answers its new values and the day it is due. Another
// scheduler only has to answer the same shape. Days are local calendar days as "YYYY-MM-DD".
const GRADES = { again: 1, hard: 3, good: 4, easy: 5 };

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

function next(card, grade, day) {
  const q = GRADES[grade];
  const ease = Math.max(1.3, card.ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)));
  const known = q >= 3;
  const reps = known ? card.reps + 1 : 0;
  const interval = !known
    ? 1
    : card.reps === 0
      ? 1
      : card.reps === 1
        ? 6
        : Math.min(3650, Math.round(Math.max(1, card.interval) * ease));
  return {
    ease: Math.round(ease * 1000) / 1000,
    interval,
    reps,
    lapses: card.lapses + (known || card.reps === 0 ? 0 : 1),
    due: addDays(day, interval),
  };
}

module.exports = { GRADES, next, fresh, dayOf, addDays, daysBetween };
