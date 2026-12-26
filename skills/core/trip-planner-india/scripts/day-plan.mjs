// Lays places over the days of a trip so that opening hours, travel and meals fit, and adds up the money.
// {"start":"2027-01-10","days":3,"dayStart":"09:00","dayEnd":"19:00","people":2,"budget":30000,
//  "places":[{"name":"Amber Fort","area":"Amer","hours":2.5,"opens":"08:00","closes":"17:30","closedOn":["Monday"],"ticket":100}],
//  "travelMinutes":{"Amer>City":40},"perDay":{"stay":2500,"food":800,"local":600},"transport":4000}
// ticket and food are for one person; stay, local and transport are for the whole group. Travel nobody gave is 45 minutes
// between areas and 15 inside one, and is named as a guess.
import { amountFor, dates, given as read, plain, say, stop } from "./words.mjs";
const given = read();
const prompt = String(given.prompt || "");
if (prompt) {
  const line = plain(prompt);
  given.days ??= /(\d+)\s*(?:-\s*)?days\b/.exec(line)?.[1];
  given.start ??= dates(prompt)[0];
  given.budget ??= amountFor(prompt, /budget|kharcha|बजट/) ?? undefined;
  given.people ??= /(\d+)\s*(?:people|persons?|adults|log|logo|logon|लोग|लोगों)/.exec(line)?.[1];
}
const DAY = 86_400_000;
const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const days = Number(given.days);
if (!given.places?.length && Number(given.budget) > 0 && days > 0) {
  // Only money and days so far: a first split to plan with.
  const head = Math.max(1, Number(given.people) || 1);
  const day = Math.round(Number(given.budget) / days);
  const part = (share) => Math.round((day * share) / 10) * 10;
  const split = {
    stay: part(0.4),
    food: part(0.25),
    local: part(0.2),
    sights: part(0.1),
    spare: part(0.05),
  };
  say({
    perDay: day,
    perPersonPerDay: Math.round(day / head),
    split,
    answer: `₹${day.toLocaleString("en-IN")} a day for ${head}${head > 1 ? ` (₹${Math.round(day / head).toLocaleString("en-IN")} each)` : ""}, before the journey there and back. A start to plan with: stay ${split.stay}, food ${split.food}, local travel ${split.local}, sights ${split.sights}, spare ${split.spare}. For a day plan I need the places and the first day.`,
  });
  process.exit(0);
}
const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(given.start || ""));
const start = match ? Date.UTC(+match[1], +match[2] - 1, +match[3]) : NaN;
if (!match || new Date(start).toISOString().slice(0, 10) !== given.start)
  stop("I need the first day as a date like 2027-01-10: closing days depend on it.");
if (!Number.isInteger(days) || days < 1 || days > 30) stop("I need the number of days, 1 to 30.");
if (!given.places?.length) stop("I need the places you want to see.");
const minutes = (text, fallback) => {
  if (text === undefined || text === null || text === "") return fallback;
  const time = /^(\d{1,2}):(\d{2})$/.exec(String(text));
  if (!time || +time[1] > 24 || +time[2] > 59) stop(`${text} is no time like 09:00.`);
  return +time[1] * 60 + +time[2];
};
const clock = (value) =>
  `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(Math.round(value) % 60).padStart(2, "0")}`;
const [from, to] = [minutes(given.dayStart, 540), minutes(given.dayEnd, 1140)];
if (to <= from) stop("The day ends before it starts.");
const places = given.places.map((place) => {
  if (!place?.name) stop("Every place needs a name.");
  return {
    name: String(place.name),
    area: String(place.area || given.base || "City"),
    stay: Math.round((Number(place.hours) > 0 ? Number(place.hours) : 1.5) * 60),
    opens: minutes(place.opens, 0),
    closes: minutes(place.closes, 1440),
    closedOn: (place.closedOn || []).map((name) => String(name).slice(0, 3).toLowerCase()),
    ticket: Number(place.ticket) || 0,
    known: Boolean(place.opens && place.closes),
    must: place.must !== false,
  };
});
const guessed = new Set();
const travel = (a, b) => {
  const table = given.travelMinutes || {};
  const told = table[`${a}>${b}`] ?? table[`${b}>${a}`];
  if (Number(told) >= 0 && told !== null && told !== undefined) return Number(told);
  if (a !== b) guessed.add(`${a} to ${b}`);
  return a === b ? 15 : 45;
};
const base = String(given.base || places[0].area);
/** One way to fill the days; `most` is how many minutes of sights a day takes before the rest waits for the next one. */
function fill(most) {
  const left = [...places];
  const plan = [];
  for (let index = 0; index < days; index += 1) {
    const date = new Date(start + index * DAY);
    const day = NAMES[date.getUTCDay()];
    let now = from;
    let area = base;
    let lunch = false;
    let seenToday = 0;
    const stops = [];
    while (seenToday < most) {
      // Next is what can be finished soonest from here: near, open, and not closed today.
      const options = left
        .filter((place) => !place.closedOn.includes(day.slice(0, 3).toLowerCase()))
        .map((place) => {
          const ride = stops.length || place.area !== base ? travel(area, place.area) : 0;
          let arrive = now + ride;
          const eat = !lunch && arrive >= 750 ? 60 : 0;
          arrive = Math.max(arrive + eat, place.opens);
          return { place, ride, eat, arrive, leave: arrive + place.stay };
        })
        .filter(({ place, leave }) => leave <= Math.min(to, place.closes));
      if (!options.length) break;
      const next = options.sort(
        (a, b) =>
          Number(b.place.must) - Number(a.place.must) ||
          a.leave - a.place.stay - (b.leave - b.place.stay) ||
          a.place.closes - b.place.closes,
      )[0];
      if (next.eat) lunch = true;
      seenToday += next.place.stay;
      stops.push({
        from: clock(next.arrive),
        to: clock(next.leave),
        place: next.place.name,
        area: next.place.area,
        travelMinutes: next.ride,
        ...(next.eat ? { mealBefore: true } : {}),
      });
      left.splice(left.indexOf(next.place), 1);
      now = next.leave;
      area = next.place.area;
    }
    plan.push({
      day: index + 1,
      date: date.toISOString().slice(0, 10),
      weekday: day,
      stops,
      freeFrom: clock(now),
    });
  }
  return { left, plan };
}
const all = places.reduce((sum, place) => sum + place.stay, 0);
const [even, full] = [fill(all / days), fill(Infinity)];
const { left, plan } = even.left.length <= full.left.length ? even : full;
const notes = [];
const unseen = left.map((place) => {
  const closed = plan.every((row) =>
    place.closedOn.includes(row.weekday.slice(0, 3).toLowerCase()),
  );
  return `${place.name}${closed ? " (closed on every day of the trip)" : place.stay > Math.min(to, place.closes) - Math.max(from, place.opens) ? " (does not fit into its opening hours)" : ""}`;
});
if (unseen.length)
  notes.push(`No room for ${unseen.join(", ")}: add a day, start earlier, or leave it out.`);
const unknown = places.filter((place) => !place.known).map((place) => place.name);
if (unknown.length) notes.push(`Opening hours not given for ${unknown.join(", ")}: check them.`);
if (guessed.size) notes.push(`Travel time is a guess for ${[...guessed].join(", ")}.`);

const people = Math.max(1, Math.round(Number(given.people) || 1));
const perDay = given.perDay || {};
const nights = Math.max(0, days - 1);
const seen = places.filter((place) => !left.includes(place));
const cost = {
  stay: (Number(perDay.stay) || 0) * nights,
  food: (Number(perDay.food) || 0) * days * people,
  local: (Number(perDay.local) || 0) * days,
  tickets: seen.reduce((sum, place) => sum + place.ticket, 0) * people,
  transport: Number(given.transport) || 0,
};
const total = Object.values(cost).reduce((sum, value) => sum + value, 0);
const rupees = (value) => `₹${Math.round(value).toLocaleString("en-IN")}`;
const missing = ["stay", "food", "local"].filter((name) => !(Number(perDay[name]) > 0));
if (total && missing.length) notes.push(`Not in the total: ${missing.join(", ")}.`);
const budget = Number(given.budget);
if (budget > 0)
  notes.push(
    total > budget
      ? `${rupees(total - budget)} over the budget of ${rupees(budget)}.`
      : `${rupees(budget - total)} of the budget is left.`,
  );
say({
  plan,
  unseen,
  cost: { ...cost, total, perPerson: Math.round(total / people), people, nights },
  guessedTravel: [...guessed],
  notes,
  answer: `${plan.map((row) => `Day ${row.day} (${row.weekday}): ${row.stops.map((one) => `${one.from} ${one.place}`).join(", ") || "free"}`).join(". ")}.${total ? ` Cost about ${rupees(total)} for ${people}, ${rupees(total / people)} each.` : ""}${notes.length ? ` ${notes.join(" ")}` : ""}`,
});
