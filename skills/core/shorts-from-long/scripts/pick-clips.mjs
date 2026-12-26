// Finds the parts of a transcript that stand by themselves: they start and end on a sentence, fit the length, do not
// overlap, and are ranked by plain signs that are named. {"srt":"1\n00:00:01,000 --> ...","count":5,"min":15,"max":60}
import { given as read, say, stop } from "./words.mjs";
const given = read();
const time = (text) => {
  const match = /(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?/.exec(text);
  return match
    ? (+match[1] || 0) * 3600 + +match[2] * 60 + +match[3] + (match[4] ? +`0.${match[4]}` : 0)
    : null;
};
const source = String(
  given.srt || given.text || (String(given.prompt).includes("-->") ? given.prompt : ""),
).replace(/\r/g, "");
const cues = [];
for (const block of source.split(/\n\s*\n/)) {
  const lines = block
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const at = lines.findIndex((line) => line.includes("-->"));
  if (at < 0) continue;
  const [from, to] = lines[at].split("-->").map(time);
  const text = lines
    .slice(at + 1)
    .join(" ")
    .replace(/<[^>]+>/g, "")
    .trim();
  if (from !== null && to !== null && to > from && text) cues.push({ from, to, text });
}
if (!cues.length)
  stop(
    "I need the transcript with its times (SRT or VTT). Media Studio can make one from the video.",
  );
const [min, max] = [Number(given.min) || 15, Number(given.max) || 60];
if (!(max > min)) stop("The longest clip must be longer than the shortest.");
const count = Math.max(1, Math.min(20, Number(given.count) || 5));

const ends = (text) => /[.!?।…]["'”’)]*$/.test(text);
const marked = cues.filter((cue) => ends(cue.text)).length >= cues.length / 10;
/** A transcript without full stops is cut where the speaker takes a breath. */
const stopsAfter = (at) =>
  at === cues.length - 1 || (marked ? ends(cues[at].text) : cues[at + 1].from - cues[at].to >= 0.5);
const LEANS =
  /^(?:and|but|so|because|then|also|or|which|that's why|aur|lekin|par|to|toh|phir|kyunki|isliye|और|लेकिन|पर|तो|फिर|क्योंकि|इसलिए)(?=[\s,])/i;
const SIGNS = [
  [
    3,
    "opens with a question",
    (first) =>
      /\?/.test(first) ||
      /^(?:why|how|what|did you know|kya|kyun|kaise|क्या|क्यों|कैसे)(?=\s)/i.test(first),
  ],
  [
    3,
    "promises something",
    (first) =>
      /(?:secret|mistake|nobody|never|stop doing|the truth|biggest|galti|raaz|sach|koi nahi|कभी|गलती|ग़लती|राज़|सच|सबसे)/i.test(
        first,
      ),
  ],
  [2, "has a number in the opening", (first) => /\d/.test(first)],
  [2, "has figures", (_, all) => (all.match(/\d[\d,.]*/g) || []).length >= 2],
  [
    1,
    "tells a story",
    (_, all) => /(?:when i|one day|i was|ek din|jab main|एक दिन|जब मैं)/i.test(all),
  ],
  [
    1,
    "gives a result",
    (_, all) => /(?:that is why|the result|in the end|isliye|nateeja|इसलिए|नतीजा|आखिर)/i.test(all),
  ],
];
const found = [];
for (let start = 0; start < cues.length; start += 1) {
  if (start && !stopsAfter(start - 1)) continue;
  let text = "";
  for (let end = start; end < cues.length; end += 1) {
    text = `${text} ${cues[end].text}`.trim();
    const seconds = cues[end].to - cues[start].from;
    if (seconds > max) break;
    if (seconds < min || !stopsAfter(end)) continue;
    const first = text.split(/(?<=[.!?।])\s+/)[0].slice(0, 160);
    const why = SIGNS.filter(([, , test]) => test(first, text));
    const leans = LEANS.test(text);
    const silence = cues
      .slice(start + 1, end + 1)
      .reduce((sum, cue, at) => sum + Math.max(0, cue.from - cues[start + at].to), 0);
    const score =
      why.reduce((sum, [points]) => sum + points, 0) +
      (leans ? -3 : 1) -
      Math.round((silence / seconds) * 5);
    found.push({
      from: cues[start].from,
      to: cues[end].to,
      seconds: Math.round(seconds * 10) / 10,
      score,
      why: [
        ...why.map(([, name]) => name),
        leans ? "leans on what came before" : "stands by itself",
      ],
      opening: first,
    });
  }
}
found.sort((a, b) => b.score - a.score || a.seconds - b.seconds || a.from - b.from);
const clips = [];
// A weak part is offered only when there is nothing better.
const worth = found.some((clip) => clip.score > 0) ? found.filter((clip) => clip.score > 0) : found;
for (const clip of worth)
  if (clips.length < count && clips.every((one) => clip.to <= one.from || clip.from >= one.to))
    clips.push(clip);
const clock = (seconds) => {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};
say({
  transcriptSeconds: Math.round(cues.at(-1).to),
  clips: clips.map((clip, at) => ({
    rank: at + 1,
    start: clock(clip.from),
    end: clock(clip.to),
    ...clip,
  })),
  answer: clips.length
    ? `${clips.length} part${clips.length > 1 ? "s" : ""}: ${clips.map((clip) => `${clock(clip.from)} to ${clock(clip.to)} (${clip.why.join(", ")})`).join("; ")}.`
    : `No part between ${min} and ${max} seconds starts and ends on a whole sentence. Allow a longer clip.`,
});
