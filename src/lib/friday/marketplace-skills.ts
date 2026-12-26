/**
 * FRIDAY · the skills of the marketplace.
 *
 * Most of what this shelf once offered ships with FRIDAY by now and does more there: those entries are "built in" and name
 * the item that does the work (its own switch turns it on, nothing is written). Three do a job nothing shipped does, and
 * install as real skills with typed inputs, examples that must pass, and sentences in English, Hinglish and Hindi.
 */
import type { MarketPack, MarketRisk } from "./marketplace";

const pack = (
  slug: string,
  name: string,
  description: string,
  category: string,
  tags: string[],
  rest: Partial<MarketPack>,
): MarketPack => ({
  slug,
  tree: "skills",
  segment: "custom",
  name,
  description,
  category,
  version: "1.2.0",
  author: "FRIDAY Marketplace",
  permissions: [],
  risk: "safe",
  tags,
  ...rest,
});

/** An entry that is something FRIDAY has already. */
const shipped = (
  slug: string,
  name: string,
  description: string,
  category: string,
  builtin: string,
  tags: string[],
  risk: MarketRisk = "safe",
): MarketPack => pack(slug, name, description, category, tags, { builtin, risk });

const SPLIT = String.raw`const NOISE = /\b(?:split|settle|the|bill|expenses?|kharcha|hisab|karo|of|for|ke|ka|liye|and|aur)\b/gi;
const paise = (value) => Math.round(Number(String(value).replace(/,/g, "")) * 100);
const inr = (value) => "₹" + (value / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const names = (text) =>
  text.split(/,|\n|;|&|\s+(?:and|aur|or)\s+|\s+और\s+/i).map((one) => one.replace(NOISE, " ").replace(/[.:!?]/g, " ").trim()).filter(Boolean);

/** "Ravi paid 1200 for the hotel, Asha 300, Kiran paid nothing" */
function said(text) {
  const rows = [];
  for (const part of text.replace(/(\d),(?=\d)/g, "$1").split(/,|\n|;|\s+(?:and|aur)\s+|\s+और\s+/i)) {
    const hit = /^\s*(?:(?:split|settle)\s*:?\s*)?([\p{L}\p{M}][\p{L}\p{M}.' -]*?)\s*(?:ne|ने)?\s*(?:has\s+)?(?:paid|gave|spent|diya|diye|दिए|दिया|[:=])?\s*(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?|nothing|kuch nahi|zero|कुछ नहीं)/iu.exec(part);
    if (hit) rows.push({ person: hit[1].trim(), amount: /^\d/.test(hit[2]) ? hit[2] : 0 });
  }
  return rows;
}

export async function run(input) {
  const text = String(input.prompt || "");
  let rows = Array.isArray(input.payments) ? input.payments.map((one) => ({ person: String(one?.person ?? one?.name ?? ""), amount: one?.amount })) : [];
  let people = Array.isArray(input.people) ? input.people.map(String) : typeof input.people === "string" ? names(input.people) : [];
  const total = input.amount;
  const equally = /\b(?:paid|gave|spent|di?ya|diye)\b|दिए|दिया/i.test(text) ? null : /(\d[\d,]*(?:\.\d+)?)[^\d]*?\b(?:among|between|amongst|with)\s+(.+)$/iu.exec(text);
  if (!rows.length && total === undefined && !equally) rows = said(text);
  if (!rows.length) {
    const hit = equally;
    const amount = total ?? hit?.[1];
    if (!people.length && hit) people = names(hit[2]);
    if (amount === undefined || people.length < 2)
      return { ok: false, needsInput: ["payments"], error: "Who paid how much? For example: Ravi paid 1200, Asha paid 300, Kiran paid 0." };
    const share = paise(amount);
    if (!(share > 0)) return { ok: false, error: "The amount must be more than zero." };
    const each = Math.floor(share / people.length);
    const shares = people.map((person, index) => ({ person, share: (each + (index < share - each * people.length ? 1 : 0)) / 100 }));
    return { ok: true, answer: inr(share) + " between " + people.length + " people is " + inr(shares[0].share * 100) + (shares.some((one) => one.share !== shares[0].share) ? " or a paisa less" : "") + " each.", total: share / 100, shares };
  }
  const paid = new Map(people.map((person) => [person, 0]));
  for (const row of rows) {
    const amount = paise(row.amount ?? NaN);
    if (!row.person.trim() || !Number.isFinite(amount) || amount < 0)
      return { ok: false, error: "Every payment needs a name and an amount of zero or more." };
    paid.set(row.person.trim(), (paid.get(row.person.trim()) || 0) + amount);
  }
  if (paid.size < 2) return { ok: false, needsInput: ["people"], error: "Who else shares this? Name everybody, also those who paid nothing." };
  const sum = [...paid.values()].reduce((all, one) => all + one, 0);
  if (!sum) return { ok: false, error: "Nobody paid anything, so there is nothing to settle." };
  const each = Math.floor(sum / paid.size);
  let extra = sum - each * paid.size;
  const balance = [...paid].map(([person, amount]) => ({ person, paid: amount, open: amount - each - (extra-- > 0 ? 1 : 0) }));
  const owed = balance.filter((one) => one.open > 0).map((one) => ({ ...one })).sort((a, b) => b.open - a.open);
  const owes = balance.filter((one) => one.open < 0).map((one) => ({ ...one, open: -one.open })).sort((a, b) => b.open - a.open);
  const transfers = [];
  while (owes.length && owed.length) {
    const amount = Math.min(owes[0].open, owed[0].open);
    transfers.push({ from: owes[0].person, to: owed[0].person, amount: amount / 100 });
    owes[0].open -= amount;
    owed[0].open -= amount;
    if (!owes[0].open) owes.shift();
    if (!owed[0].open) owed.shift();
  }
  return {
    ok: true,
    answer: transfers.length ? transfers.map((one) => one.from + " gives " + one.to + " " + inr(one.amount * 100)).join(", ") + ". Then everybody paid " + inr(sum / paid.size) + "." : "Everybody paid the same: nothing to settle.",
    total: sum / 100,
    people: balance.map((one) => ({ person: one.person, paid: one.paid / 100, balance: one.open / 100 })),
    transfers,
  };
}
`;

const JSON_FIELDS = String.raw`const read = (value) => {
  if (typeof value !== "string") return value;
  return JSON.parse(value);
};
const at = (row, place) => String(place).split(".").reduce((value, key) => (value === null || value === undefined ? undefined : value[key]), row);

export async function run(input) {
  if (input.data === undefined || input.data === "") return { ok: false, needsInput: ["data"], error: "Give me the JSON: one object or a list of them." };
  let data, map;
  try { data = read(input.data); } catch (error) { return { ok: false, error: "That is not valid JSON: " + error.message }; }
  try { map = read(input.map); } catch (error) { return { ok: false, error: "The field list is not valid JSON: " + error.message }; }
  const pairs = map && typeof map === "object" && !Array.isArray(map) ? Object.entries(map) : [];
  if (!pairs.length) return { ok: false, needsInput: ["map"], error: 'Which fields? For example {"city": "address.city"}: the new name, then the place it comes from.' };
  const rows = Array.isArray(data) ? data : [data];
  const missing = new Map();
  const out = rows.map((row, index) => Object.fromEntries(pairs.map(([name, place]) => {
    const value = at(row, place);
    if (value === undefined) missing.set(place, [...(missing.get(place) || []), index + 1]);
    return [name, value === undefined ? null : value];
  })));
  const gaps = [...missing].map(([place, lines]) => ({ place, rows: lines.length, first: lines[0] }));
  return {
    ok: true,
    answer: out.length + (out.length === 1 ? " row" : " rows") + " with " + pairs.length + (pairs.length === 1 ? " field." : " fields.") + (gaps.length ? " Not found: " + gaps.map((one) => one.place + " in " + one.rows + (one.rows === 1 ? " row" : " rows")).join(", ") + "." : ""),
    rows: out,
    missing: gaps,
  };
}
`;

const SEGMENTS = String.raw`export async function run(input) {
  const text = String(input.text ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) return { ok: false, needsInput: ["text"], error: "Paste the text that will be translated." };
  const max = input.maxChars === undefined ? 400 : Number(input.maxChars);
  if (!Number.isInteger(max) || max < 40 || max > 20000) return { ok: false, error: "The limit per part is a whole number from 40 to 20000 characters." };
  const segments = [];
  // A paragraph never shares a part with the next one; a sentence is cut only when it is longer than the limit by itself.
  for (const [index, paragraph] of text.split(/\n\s*\n/).entries()) {
    let open = "";
    const close = () => { if (open) segments.push({ part: segments.length + 1, paragraph: index + 1, characters: open.length, text: open }); open = ""; };
    for (let sentence of paragraph.trim().split(/(?<=[.!?।॥…]["'”’)]?)\s+|\n+/).filter(Boolean)) {
      while (sentence.length > max) {
        close();
        const cut = sentence.lastIndexOf(" ", max);
        open = sentence.slice(0, cut > 0 ? cut : max);
        sentence = sentence.slice(open.length).trim();
        close();
      }
      if (open && open.length + 1 + sentence.length > max) close();
      open = open ? open + " " + sentence : sentence;
    }
    close();
  }
  const longest = Math.max(...segments.map((one) => one.characters));
  return { ok: true, answer: segments.length + (segments.length === 1 ? " part" : " parts") + " of at most " + max + " characters; the longest has " + longest + ".", count: segments.length, longest, segments };
}
`;

const field = (type: string, description: string, more: Record<string, unknown> = {}) => ({
  type,
  description,
  ...more,
});
const inputs = (properties: Record<string, unknown>) => ({
  params: { type: "object", required: [], additionalProperties: true, properties },
});

export const MARKET_SKILLS: MarketPack[] = [
  /* ------------------------------------------------------- real installs */
  pack(
    "money.split",
    "Settle shared expenses",
    "Who gives whom how much after a trip or a shared dinner, with the fewest payments, exact to the paisa. It pays nothing.",
    "finance",
    ["money", "trip", "friends"],
    {
      code: SPLIT,
      inputs: ["prompt", "payments", "people", "amount"],
      manifest: {
        ...inputs({
          prompt: field("string", "Who paid what, in your own words"),
          payments: field("array", "Who paid what: a list of { person, amount }", {
            items: { type: "object" },
          }),
          people: field("array", "Everybody who shares, also those who paid nothing", {
            items: { type: "string" },
          }),
          amount: field("number", "One amount to split equally, in rupees", { minimum: 0 }),
        }),
        examples: [
          {
            input: { prompt: "Ravi paid 1200, Asha paid 300, Kiran paid 0" },
            expect: { total: 1500 },
          },
          { input: { amount: 100, people: ["Ravi", "Asha", "Kiran"] }, expect: { total: 100 } },
        ],
        phrases: [
          "settle the trip expenses {payments}",
          "who owes whom after the trip",
          "split the dinner bill between {people}",
          "trip ka hisab barabar karo",
          "kisko kitna dena hai trip ka",
          "dosto me kharcha baanto",
          "ट्रिप का हिसाब बराबर करो",
          "किसको कितना देना है",
          "दोस्तों में खर्चा बाँटो",
        ],
        triggers: ["settle expenses", "who owes whom", "split the bill"],
      },
    },
  ),
  pack(
    "json.transform",
    "Pick JSON fields",
    "Takes chosen fields out of a JSON object or list, also nested ones, under new names, and says which rows lack one.",
    "data",
    ["json", "etl"],
    {
      code: JSON_FIELDS,
      inputs: ["data", "map"],
      manifest: {
        ...inputs({
          data: { description: "The JSON: one object or a list, as text or data" },
          map: { description: 'New name to old place, like {"city": "address.city"}' },
        }),
        examples: [
          {
            input: {
              data: '[{"id":1,"address":{"city":"Pune"}},{"id":2}]',
              map: { city: "address.city" },
            },
            expect: { rows: [{ city: "Pune" }, { city: null }] },
          },
        ],
        phrases: [
          "pick fields from this json",
          "rename the json fields",
          "flatten nested json into columns",
          "is json se fields nikalo",
          "json ke fields ka naam badlo",
          "json se sirf ye field chahiye",
          "इस जेसन से फील्ड निकालो",
          "जेसन के फील्ड का नाम बदलो",
          "जेसन से सिर्फ ये फील्ड चाहिए",
        ],
        triggers: ["json fields", "json mapping"],
      },
    },
  ),
  pack(
    "text.translate-prep",
    "Cut text for translation",
    "Cuts a long text into parts under a character limit, never through a sentence that fits, with paragraphs kept apart.",
    "language",
    ["translate", "text"],
    {
      code: SEGMENTS,
      inputs: ["text", "maxChars"],
      manifest: {
        ...inputs({
          text: field("string", "The text to cut"),
          maxChars: field("integer", "Most characters in one part, 400 when not given", {
            minimum: 40,
            maximum: 20000,
          }),
        }),
        examples: [
          {
            input: {
              text: "First sentence here. Second sentence stands here.\n\nNew paragraph.",
              maxChars: 40,
            },
            expect: { count: 3 },
          },
        ],
        phrases: [
          "cut this text into parts for translation",
          "split the document into translation segments",
          "segment this text under 500 characters",
          "translation ke liye text ke tukde karo",
          "is text ko translation segments me todo",
          "lambe text ko chhote parts me baanto translation ke liye",
          "अनुवाद के लिए टेक्स्ट के टुकड़े करो",
          "इस टेक्स्ट को अनुवाद के हिस्सों में बाँटो",
          "लंबे टेक्स्ट को अनुवाद के लिए काटो",
        ],
        triggers: ["translation segments", "segment for translation"],
      },
    },
  ),

  /* ----------------------------------------------------- built in already */
  shipped(
    "text.summarise",
    "Summarise text",
    "A summary of pasted text or a file in the length you ask for.",
    "language",
    "tools/productivity/language-studio#summarize",
    ["text", "summary"],
  ),
  shipped(
    "text.rewrite",
    "Rewrite in a tone",
    "Rewrites a text shorter, friendlier or more formal.",
    "language",
    "tools/productivity/language-studio#rewrite",
    ["text", "tone"],
  ),
  shipped(
    "text.keywords",
    "Extract keywords",
    "The words that matter in a text and how often each stands there.",
    "language",
    "skills/core/doc-writing-analysis",
    ["nlp", "text"],
  ),
  shipped(
    "text.action-items",
    "Extract action items",
    "Tasks with who and when out of notes or a transcript, in English, Hinglish and Hindi.",
    "productivity",
    "skills/custom/off-action-tracker",
    ["tasks", "meeting"],
  ),
  shipped(
    "text.diff",
    "Compare two texts",
    "What was added and removed between two versions, line by line.",
    "language",
    "tools/text/text-toolkit#diff",
    ["diff", "text"],
  ),
  shipped(
    "csv.parse",
    "Parse CSV",
    "Reads CSV text into rows with its headings, quoted cells included.",
    "data",
    "tools/data/data-toolkit#csv",
    ["csv", "data"],
  ),
  shipped(
    "data.stats",
    "Numeric statistics",
    "Mean, median, spread and range of a list of numbers.",
    "data",
    "tools/math/math-units#stats",
    ["statistics", "numbers"],
  ),
  shipped(
    "data.dedupe",
    "Deduplicate records",
    "Finds and removes repeated rows of a table by one or more columns.",
    "data",
    "skills/core/dat-table-tools",
    ["data", "duplicates"],
  ),
  shipped(
    "web.extract-links",
    "Extract links from a page",
    "Every link of a web page with its text.",
    "web",
    "tools/browser/web#extract_links",
    ["web", "links"],
  ),
  shipped(
    "web.readable",
    "Readable article text",
    "Reads a page as plain text, without menus and adverts.",
    "web",
    "skills/custom/web.read",
    ["web", "article"],
  ),
  shipped(
    "web.api-probe",
    "Probe an HTTP endpoint",
    "Does an address answer, with which status and headers.",
    "web",
    "tools/data/http-client#head",
    ["http", "api"],
  ),
  shipped(
    "web.rss",
    "Read an RSS feed",
    "The newest items of your RSS and Atom feeds.",
    "web",
    "tools/knowledge/news-feeds#read",
    ["rss", "news"],
  ),
  shipped(
    "net.latency",
    "Network latency check",
    "Is the internet there, and how quickly does it answer.",
    "network",
    "tools/network/network-doctor#diagnostics",
    ["network", "latency"],
  ),
  shipped(
    "files.find-duplicates",
    "Find duplicate files",
    "Files that are the same byte for byte in a folder. It deletes nothing.",
    "files",
    "tools/filesystem/files#find_duplicates",
    ["files", "duplicates"],
  ),
  shipped(
    "files.tree",
    "Folder size report",
    "The biggest folders inside a folder.",
    "files",
    "tools/filesystem/disk-analyzer#folder_sizes",
    ["files", "size"],
  ),
  shipped(
    "files.bulk-rename",
    "Bulk rename files",
    "Renames many files at once, shows old and new names first, and can undo it.",
    "files",
    "tools/filesystem/bulk-rename",
    ["files", "rename"],
    "write",
  ),
  shipped(
    "code.review",
    "Static code review",
    "Reads pasted code or a diff and names each finding with its line.",
    "developer",
    "skills/custom/code-review",
    ["code", "review"],
  ),
  shipped(
    "code.dependency-audit",
    "Dependency audit",
    "Checks the dependencies of a project for known problems. It runs the package manager, so it is off until you turn it on.",
    "developer",
    "tools/developer/dev-runner#dep_audit",
    ["npm", "security"],
    "exec",
  ),
  shipped(
    "code.scaffold",
    "Start a project from a template",
    "Writes the first files of a new project, with a test.",
    "developer",
    "tools/developer/dev-env#new_project",
    ["code", "template"],
    "write",
  ),
  shipped(
    "git.repo-status",
    "Git repository report",
    "What a project folder is: branch, state, languages and how it is run.",
    "developer",
    "tools/developer/git-code#project_summary",
    ["git", "repository"],
  ),
  shipped(
    "docs.changelog",
    "Draft a changelog entry",
    "Changelog lines, the next version number and a commit message from your changes.",
    "developer",
    "skills/custom/code-change-kit",
    ["changelog", "release"],
  ),
  shipped(
    "docs.markdown-outline",
    "Markdown outline",
    "The contents list of a Markdown text, with its headings as links.",
    "documents",
    "skills/core/doc-text-tools",
    ["markdown", "outline"],
  ),
  shipped(
    "system.disk-usage",
    "Disk usage snapshot",
    "Free and used space on every drive.",
    "system",
    "tools/filesystem/disk-analyzer#drives",
    ["disk", "storage"],
  ),
  shipped(
    "system.process-report",
    "Load report",
    "How the PC is doing right now: processor, memory, drives and time since start.",
    "system",
    "tools/system/system-monitor#overview",
    ["cpu", "memory"],
  ),
  shipped(
    "time.schedule-plan",
    "Plan a schedule",
    "Tasks with their minutes laid out as blocks of the day.",
    "productivity",
    "skills/core/cal-planner",
    ["plan", "time"],
  ),
  shipped(
    "plan.breakdown",
    "Break a goal into steps",
    "A goal as ordered steps you can tick off, as a draft first.",
    "productivity",
    "tools/productivity/task-planner#break_down",
    ["goal", "plan"],
  ),
  shipped(
    "memory.digest",
    "Daily digest",
    "Your day from your own tasks and reminders, and what is late.",
    "productivity",
    "agents/system/chief-of-staff",
    ["digest", "day"],
  ),
];
