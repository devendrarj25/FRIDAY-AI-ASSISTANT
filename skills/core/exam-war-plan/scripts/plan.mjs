// Turns a syllabus into a dated plan that really fits the hours there are.
// {"today":"2027-01-01","exam":"2027-02-15","hoursPerDay":5,"topics":[{"name":"Polity","hours":30,"weight":3}],
//  "restDays":["Sunday"],"off":["2027-01-26"],"finalRevisionDays":5,"buffer":0.15}
// A topic without hours gets a share of the time by its weight (1 when left out). done:true leaves a topic out.
import { linesOf, pasted } from "./pasted.mjs";
import { dates, given as read, say, stop } from "./words.mjs";
const given = read();
const prompt = String(given.prompt || "");
if (prompt) {
  const now = given.today || new Date().toISOString().slice(0, 10);
  given.exam ||=
    dates(prompt).find((date) => date > now) || dates(prompt)[0] || comingDate(prompt, now);
  given.hoursPerDay ??= /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|ghante|ghanta|घंटे|घंटा)/i.exec(prompt)?.[1];
  // "topics: Polity 30h, Economy 20h, Maps" or one topic a line under the request
  const named =
    /(?:topics?|subjects?|chapters?|syllabus|vishay|विषय|अध्याय)\s*(?:are|is|hain|hai|हैं)?\s*[:：-]\s*([^\n]+)/i.exec(
      prompt,
    )?.[1];
  // "... 3 ghante roz: maths, reasoning, english": a list in one line behind the colon.
  const under = pasted(prompt) || (/^[^\n]*?[:：]\s+([^\n]*[,;][^\n]*)$/.exec(prompt)?.[1] ?? "");
  given.topics ||= (
    named ? named.split(/[,;]/) : linesOf(under).length === 1 ? under.split(/[,;]/) : linesOf(under)
  )
    .map((line) => line.replace(/^[-*•\d.)\s]+(?=\p{L})/u, "").trim())
    .filter((line) => /\p{L}/u.test(line) && line.length < 80)
    .map((line) => {
      const hours = /(\d+(?:\.\d+)?)\s*(?:h|hours?|hrs?|ghante|घंटे)(?![\p{L}\p{M}])/iu.exec(line);
      return {
        name: line.replace(hours?.[0] || "", "").replace(/[\s:(),-]+$/, ""),
        ...(hours ? { hours: Number(hours[1]) } : {}),
      };
    });
}
/** "15 Feb" is the next 15 February. */
function comingDate(text, now) {
  const hit =
    /(?<!\d)(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/i.exec(
      text,
    );
  if (!hit) return null;
  const year = Number(now.slice(0, 4));
  return (
    [year, year + 1]
      .map((one) => dates(`${hit[1]} ${hit[2]} ${one}`)[0])
      .find((date) => date > now) || null
  );
}
const DAY = 86_400_000;
const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const day = (text, what) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || ""));
  const time = match ? Date.UTC(+match[1], +match[2] - 1, +match[3]) : NaN;
  if (!match || new Date(time).toISOString().slice(0, 10) !== text)
    stop(`${what} must be a date like 2027-02-15.`);
  return time;
};
const iso = (time) => new Date(time).toISOString().slice(0, 10);
const tidy = (hours) => Math.round(hours * 100) / 100;

if (!given.exam) stop("I need the date of the exam.");
if (!given.topics?.length)
  stop("I need the topics of the syllabus, with the hours each one takes if you know them.");
const perDay = Number(given.hoursPerDay);
if (!(perDay > 0 && perDay <= 16)) stop("I need the hours a day you can really study (up to 16).");
const now = new Date();
const today = given.today
  ? day(given.today, "today")
  : Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
const exam = day(given.exam, "exam");
if (exam <= today) stop(`The exam date ${given.exam} is not after ${iso(today)}.`);

const rest = new Set((given.restDays || []).map((name) => String(name).slice(0, 3).toLowerCase()));
const off = new Set((given.off || []).map((text) => iso(day(text, "off"))));
const free = [];
for (let time = today; time < exam; time += DAY) {
  const name = NAMES[new Date(time).getUTCDay()];
  if (!rest.has(name.slice(0, 3).toLowerCase()) && !off.has(iso(time)))
    free.push({ date: iso(time), day: name });
}
if (!free.length) stop("Every day until the exam is a rest day or off.");

const topics = given.topics
  .map((topic) => (typeof topic === "string" ? { name: topic } : topic))
  .filter((topic) => topic?.name && !topic.done)
  .map((topic) => ({
    name: String(topic.name),
    weight: Number(topic.weight) > 0 ? Number(topic.weight) : 1,
    hours: Number(topic.hours) > 0 ? Number(topic.hours) : null,
  }));
if (!topics.length) stop("Every topic is marked done: only revision is left.");

const finals = Math.min(
  Math.max(0, Math.round(Number(given.finalRevisionDays ?? Math.max(1, free.length * 0.15)))),
  free.length - 1,
);
const buffer = Math.min(0.5, Math.max(0, Number(given.buffer ?? 0.15)));
const learning = free.slice(0, free.length - finals);
// Of each learning day one part is new work; the rest is the buffer, used to look at older topics again.
const fresh = perDay * (1 - buffer);
const room = tidy(learning.length * fresh);

const asked = topics.reduce((sum, topic) => sum + (topic.hours ?? 0), 0);
const open = topics.filter((topic) => topic.hours === null);
const weights = open.reduce((sum, topic) => sum + topic.weight, 0);
// Beside topics with known hours one without gets what is usual for its weight; when none is known they share the time.
const known = topics.filter((topic) => topic.hours !== null);
const usual = known.length ? asked / known.reduce((sum, topic) => sum + topic.weight, 0) : Infinity;
const left = Math.min(Math.max(0, room - asked), usual * weights);
for (const topic of open) topic.hours = tidy((left * topic.weight) / weights);
const need = tidy(topics.reduce((sum, topic) => sum + topic.hours, 0));

const facts = {
  daysToExam: Math.round((exam - today) / DAY),
  studyDays: free.length,
  learningDays: learning.length,
  finalRevisionDays: finals,
  hoursNeeded: need,
  hoursForNewWork: room,
};
const starved = open.length > 0 && left <= 0;
if (need > room + 0.01 || starved) {
  const more = tidy(need / learning.length / (1 - buffer));
  const drop = [];
  let over = need - room;
  for (const topic of [...topics].sort((a, b) => a.weight - b.weight || b.hours - a.hours)) {
    if (over <= 0) break;
    drop.push(topic.name);
    over -= topic.hours;
  }
  say({
    fits: false,
    ...facts,
    hoursPerDayNeeded: more,
    leaveOut: drop,
    answer: `It does not fit: ${need} hours of topics, ${room} hours for new work${starved ? ", and nothing is left for the topics without hours" : ""}. Either study ${Math.ceil(more * 4) / 4} hours a day, or leave out or shorten ${drop.join(", ") || "a topic"}.`,
  });
  process.exit(0);
}

// The heavy topics first; each one comes back in the buffer after about 3 and 10 days.
const queue = [...topics]
  .sort((a, b) => b.weight - a.weight)
  .map((topic) => ({ ...topic, left: topic.hours }));
const again = [];
const days = learning.map((entry, index) => {
  let hours = fresh;
  const learn = [];
  while (hours > 0.001 && queue.length) {
    const topic = queue[0];
    const part = Math.min(hours, topic.left);
    learn.push({ topic: topic.name, hours: tidy(part) });
    topic.left -= part;
    hours -= part;
    if (topic.left <= 0.001) {
      again.push({ topic: topic.name, on: index + 3 }, { topic: topic.name, on: index + 10 });
      queue.shift();
    }
  }
  const revise = [
    ...new Set(again.filter((row) => row.on === index && row.topic).map((row) => row.topic)),
  ];
  const spare = tidy(perDay * buffer + hours);
  return { ...entry, learn, revise, revisionHours: spare };
});
for (const [index, entry] of free.slice(learning.length).entries()) {
  const share = topics.filter((_, at) => at % finals === index % finals).map((topic) => topic.name);
  days.push({
    ...entry,
    learn: [],
    revise: share.length ? share : ["Full paper against the clock"],
    revisionHours: perDay,
    final: true,
  });
}
say({
  fits: true,
  ...facts,
  spareHours: tidy(room - need),
  topics: topics.map(({ name, hours }) => ({ name, hours })),
  days,
  answer: `It fits: ${need} hours of new work in ${learning.length} days at ${perDay} hours a day, ${tidy(room - need)} hours spare, then ${finals} days of revision before ${given.exam}.`,
});
