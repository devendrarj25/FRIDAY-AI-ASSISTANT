// What a job advert asks for against what a resume shows, word by word, with the line that proves it.
import { given, say, stop } from "./words.mjs";

const input = given();
let job = String(input.job ?? "");
let resume = String(input.resume ?? "");
if (!job || !resume) {
  // Both pasted in one message: "JD: ... Resume: ..."
  const parts =
    /(?:^|\n)\s*(?:jd|job(?: description| advert| post)?)\s*[:\-]\s*([\s\S]+?)\n\s*(?:my )?(?:resume|cv|bio-?data)\s*[:\-]\s*([\s\S]+)/i.exec(
      String(input.prompt ?? ""),
    );
  job ||= parts?.[1] ?? "";
  resume ||= parts?.[2] ?? "";
}
if (job.trim().length < 40) stop("I need the text of the job advert (paste it or drop the file).");
if (resume.trim().length < 40) stop("I need your resume as text (paste it or drop the file).");

const SKIP = new Set(
  "a an the and or of to in for with on at by from as is are be will you your we our this that have has who what their they it its must should can may not all any more than work working works job role candidate candidates ideal looking seeking team company join strong good excellent great ability able skills skill knowledge experience experienced years year plus preferred required requirement requirements responsibilities responsibility including include etc using use used well new across within per day days time full india location salary apply hiring about us least minimum least one two three also other such into both high level based need needs know understand understanding hands".split(
    " ",
  ),
);
const norm = (word) => word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+#]+$/gu, "");
const SAME = {
  js: "javascript",
  ts: "typescript",
  reactjs: "react",
  "react.js": "react",
  nodejs: "node",
  "node.js": "node",
  postgres: "postgresql",
  k8s: "kubernetes",
  excel: "excel",
  "ms-excel": "excel",
  communicating: "communication",
  managed: "manage",
  managing: "manage",
  management: "manage",
  manager: "manage",
  tests: "testing",
  tested: "testing",
  test: "testing",
  led: "lead",
  leading: "lead",
  sales: "sale",
  reports: "report",
  reporting: "report",
};
const root = (word) => {
  const base = SAME[word] ?? word;
  return base.length > 5 ? base.replace(/(?:ing|ed|es|s)$/, "") : base;
};
const words = (text) =>
  (text.match(/[\p{L}\p{N}][\p{L}\p{N}+#./-]*/gu) || [])
    .map(norm)
    .filter((word) => word.length > 1 && !SKIP.has(word) && !/^\d+$/.test(word));

const lines = job
  .split(/\n|(?<=[.;])\s+/)
  .map((line) => line.trim())
  .filter(Boolean);
const wanted = new Map();
for (const line of lines) {
  const must = /must|required|mandatory|minimum|need/i.test(line);
  const nice = /nice|preferred|plus|bonus|good to have/i.test(line);
  const list = words(line);
  const add = (key, show, weight) => {
    const old = wanted.get(key) || { show, weight: 0 };
    old.weight += weight;
    wanted.set(key, old);
  };
  const weight = must ? 3 : nice ? 1 : 2;
  list.forEach((word) => add(root(word), word, weight));
}
const have = resume
  .split(/\n|(?<=[.;])\s+/)
  .map((line) => line.trim())
  .filter(Boolean);
const index = new Map();
for (const line of have)
  for (const word of words(line)) if (!index.has(root(word))) index.set(root(word), line);
const rows = [...wanted]
  // A word that stands in the advert once and is no name of a thing says little.
  .filter(
    ([, one]) =>
      one.weight >= 3 ||
      /[+#./\d]|^(?:sql|aws|gst|tally|seo|crm|api|git|css|html|sap|java|excel|python|react|node|figma|canva|autocad|javascript|typescript)$/.test(
        one.show,
      ),
  )
  .sort((a, b) => b[1].weight - a[1].weight)
  .slice(0, 25)
  .map(([key, one]) => ({
    asks: one.show,
    weight: one.weight,
    shown: index.has(key),
    ...(index.has(key) ? { proof: index.get(key).slice(0, 140) } : {}),
  }));
if (!rows.length)
  stop("The advert text names no clear requirement. Paste the part with the requirements.");
const all = rows.reduce((sum, row) => sum + row.weight, 0);
const got = rows.filter((row) => row.shown).reduce((sum, row) => sum + row.weight, 0);
const missing = rows.filter((row) => !row.shown).map((row) => row.asks);
const plainLines = have.filter((line) =>
  /^(?:[-*•]\s*)?(?:responsible for|worked on|helped|involved in|handled)/i.test(line),
);
const noNumber = have.filter((line) => /^[-*•]/.test(line) && !/\d/.test(line));
const years = /(\d+)\s*\+?\s*(?:-|to)?\s*(?:\d+)?\s*years?/i.exec(job)?.[1] ?? null;
say({
  answer: `Your resume shows ${rows.length - missing.length} of the ${rows.length} main things the advert asks for (${Math.round((got / all) * 100)}% by weight). Not shown: ${missing.slice(0, 8).join(", ") || "nothing"}.`,
  match: Math.round((got / all) * 100),
  requirements: rows,
  missing,
  ask: missing
    .slice(0, 5)
    .map((word) => `Have you done anything with ${word}? Where, and what came out of it?`),
  weakLines: [...new Set([...plainLines, ...noNumber])].slice(0, 6),
  ...(years ? { yearsAsked: Number(years) } : {}),
  rule: "A missing point goes into the resume only if you really have it.",
});
