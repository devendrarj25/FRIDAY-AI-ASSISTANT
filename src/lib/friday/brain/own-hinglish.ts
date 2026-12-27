/**
 * FRIDAY · her own fixed lines in Hinglish
 *
 * What she answers without a model (a tool's result, the battery, the drives, a refused step, a failed turn) is built
 * in English in many places. The owner speaks Hinglish, so a turn he asked in Hindi or Hinglish gets the same line in
 * Roman Hinglish: one table, applied where such a line leaves the Brain. A name, a number and a tool's own words are
 * kept as they are, and a line that is not in the table stays as it came. Pure.
 */
import { replyForm } from "../voice-session";

type Rule = readonly [RegExp, string | ((...found: string[]) => string)];

const REASONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^it was denied$/i, "iski permission nahi mili"],
  [/^it took too long$/i, "bahut time lag gaya"],
  [
    /^my local tool service (?:is not running|didn't answer)$/i,
    "mera local tool service jawab nahi de raha",
  ],
  [/^the tool reported a failure$/i, "tool ne error diya"],
];

const why = (reason: string): string =>
  REASONS.find(([pattern]) => pattern.test(reason.trim()))?.[1] ?? reason;

const START_LOCAL = "Models mein ek local model start kijiye.";
/** Why a model did not answer (HEALTH_REASON in electron/model-router.cjs), in his words, and the way out. */
const MODEL_REASONS: ReadonlyArray<readonly [RegExp, string, string]> = [
  [
    /(?:rate limit reached|daily request limit|quota exceeded)[^;]*/,
    "ki limit khatam ho gayi hai",
    `Thodi der baad poochhiye, ya ${START_LOCAL}`,
  ],
  [
    /API key rejected|this key cannot use this model/,
    "ne key nahi maani",
    "Models mein uski key phir se daaliye.",
  ],
  [
    /billing required|account setting required/,
    "ke account mein kuch chahiye",
    `Us provider ka account dekhiye, ya ${START_LOCAL}`,
  ],
  [
    /model not available|blocked in this region/,
    "abhi available nahi hai",
    "Models mein doosra model chuniye.",
  ],
  [
    /not reachable|network error|secure connection could not be verified|a proxy asked for a sign-in/,
    "tak pahunch nahi ho rahi",
    `Internet dekh lijiye, ya ${START_LOCAL}`,
  ],
  [
    /did not respond in time/,
    "ne time par jawab nahi diya",
    "Phir se boliye, ya Models mein tez wala chuniye.",
  ],
  [
    /local AI service did not answer/,
    "ki local service ne jawab nahi diya",
    "Thodi der mein phir boliye.",
  ],
];

/** "Groq Llama API key rejected; Gemini quota exceeded" → who, why and what he can do, short enough to be said. */
function noneAnswered(list: string): string {
  const [first = ""] = list.replace(/\.$/, "").split("; ");
  const found = MODEL_REASONS.find(([pattern]) => pattern.test(first));
  if (!found) return `Maine model try kiye, par kisi ne jawab nahi diya: ${list}`;
  const who = first.replace(found[0], "").trim() || "Us model";
  const more = list.includes("; ") ? ", aur baaki models ne bhi jawab nahi diya" : "";
  return `Maine model try kiya, par ${who} ${found[1]}${more}. ${found[2]}`;
}

/** Each rule reads one whole sentence or line that this app itself writes; the tests build them with the real writers. */
const RULES: readonly Rule[] = [
  // A tool's result, a refused step.
  [/^Done — (.+?): (\d+) found, starting with /gm, "Ho gaya, $1: $2 mile, sabse pehle "],
  [/^Done — (.+?):$/gm, "Ho gaya, $1:"],
  [/^Done — (.+?)\.(?=\s|$)/gm, "Ho gaya: $1."],
  [/^Done\. (?=\S)/gm, "Ho gaya. "],
  [
    /^Nothing to show for (.+?) — the list came back empty\.$/gm,
    "$1: list khaali aayi, dikhane ko kuch nahi hai.",
  ],
  [
    /^I couldn't (.+?) — (.+?)\.?$/gm,
    (_, label, reason) => `${label} nahi ho paya: ${why(reason!)}.`,
  ],
  [/^Cancelled — I did not (?:run )?(.+?)\.$/gm, "Theek hai, $1 nahi kiya."],
  [
    /^(.+? · .+?) needs (.+?)\. Tell me that and I will run it\.$/gm,
    "$1 ke liye ye chahiye: $2. Bata dijiye, main chala dungi.",
  ],
  // Work taken as a job (task-runners.ts).
  [
    /^Started on the desktop — (\d+) step\(s\), checkpointed after each one\.$/gm,
    "Shuru kar diya, $1 step ka kaam hai.",
  ],
  [
    /^Queued on the desktop — (\d+) step\(s\), number (\d+) in line\.$/gm,
    "Line mein laga diya, number $2 par hai, $1 step ka kaam hai.",
  ],
  [
    /^Started in the background — (\d+) subtask\(s\), checkpointed after each one\.$/gm,
    "Background mein shuru kar diya, $1 hisson mein.",
  ],
  [
    /^It keeps running even if you close this view.*$/gm,
    "Ye chalta rahega, khatam hote hi bata dungi. Tab tak aur kuch bhi poochhiye.",
  ],
  [
    /^Queued — that is (\d+) subtask\(s\), number (\d+) in line\.$/gm,
    "Line mein laga diya, number $2 par hai, $1 hisson ka kaam hai.",
  ],
  [/^I am still on: (.+)$/gm, "Abhi main ispar hoon: $1"],
  [
    /^Nothing is dropped; I start it as soon as .*$/gm,
    'Kuch chhootega nahi, abhi wala kaam khatam hote hi ise shuru karungi. Abhi badalna ho to "interrupt" boliye.',
  ],
  // Who she is, what she knows of him.
  [
    /^I'm (.+?), a personal assistant on this PC\. Models are tools I use\.$/gm,
    "Main $1 hoon, aapki personal assistant, isi PC par. Models mere tools hain.",
  ],
  [
    /^You have not told me your name yet\. Say "my name is \.\.\." and I keep it on this PC\.$/gm,
    'Aapne abhi tak apna naam nahi bataya. "Mera naam ..." boliye, main isi PC par yaad rakhungi.',
  ],
  [/^Your name here is (.+?)\.$/gm, "Aapka naam $1 hai."],
  [
    /^Nothing stored on that yet\. Tell me and I'll remember it\.$/gm,
    "Iske baare mein abhi kuch yaad nahi hai. Bata dijiye, main yaad rakhungi.",
  ],
  [
    /^I can talk with you, open and control things on this PC, .*$/gm,
    "Main aapse baat kar sakti hoon, is PC par cheezein khol aur chala sakti hoon, cheezein dhoondh sakti hoon, zaroori baatein yaad rakhti hoon aur aapke tools se kaam karti hoon.",
  ],
  [/^In (.+?) it's (.+)\.$/gm, "$1 mein abhi $2 hai."],
  // This PC, as pc-awareness.ts reports it.
  [
    /^I can only read this machine's hardware from the desktop app.*$/gm,
    "Ye main sirf desktop app mein padh sakti hoon.",
  ],
  [/^Battery is at (\d+)% and charging\.$/gm, "Battery $1% hai aur charge ho rahi hai."],
  [
    /^Battery is at (\d+)%, running on battery(?: — roughly (\d+)h (\d+)m left)?\./gm,
    (_, level, hours, minutes) =>
      `Battery ${level}% hai${hours ? `, lagbhag ${hours === "0" ? "" : `${hours} ghante `}${minutes} minute chalegi` : ""}.`,
  ],
  [
    /Worth plugging in before anything heavy\./g,
    "Koi bhaari kaam karne se pehle charger laga lijiye.",
  ],
  [
    /^This machine doesn't report a battery — it looks like a desktop\.$/gm,
    "Is PC mein battery nahi dikh rahi, ye desktop lagta hai.",
  ],
  [
    /^You're offline right now — nothing is reaching the network\.$/gm,
    "Abhi internet nahi chal raha, aap offline hain.",
  ],
  [/^You're online\./gm, "Haan, internet chal raha hai."],
  [/Measured download ([\d.]+) Mbps\./g, "Download speed $1 Mbps hai."],
  [
    /That's the browser's own estimate, not a live probe\./g,
    "Ye andaaza hai, abhi naapa hua nahi.",
  ],
  [/CPU is at (\d+)% across (\d+) cores/g, "CPU $1% par hai, $2 cores"],
  [
    /RAM: (\S+ GB) of (\S+ GB) in use, (\S+ GB) free\./g,
    "RAM: $2 mein se $1 use ho rahi hai, $3 khaali hai.",
  ],
  [/This machine has been up (.+?)\.$/gm, "Ye PC $1 se chal raha hai."],
  [/^Here(?:'s your drive|\s?are your drives):$/gm, "Aapki drives:"],
  [
    /^(• .+?) — (\S+ GB) free of (\S+ GB) \((\d+)% used, .+? in use\)$/gm,
    "$1 — $3 mein se $2 khaali ($4% bhari)",
  ],
  [/^Plenty of room everywhere\.$/gm, "Jagah kaafi hai."],
  [
    /^(.+?) is getting tight — worth clearing something before the next big model download\.$/gm,
    "$1 mein jagah kam ho rahi hai. Agla bada model download karne se pehle kuch hata dijiye.",
  ],
  // A failed turn (failure-text.ts).
  [
    /^FRIDAY cannot reach the network right now\..*$/gm,
    "Abhi internet nahi mil raha. PC ke models phir bhi jawab denge, cloud wale internet aate hi. Tab phir bhejiye.",
  ],
  [
    /^This turn stayed on this PC: it is private or would cost money.*$/gm,
    "Ye baat isi PC par rahi: ye private hai ya iske paise lagte, isliye cloud model use nahi kiya. Models mein local model chuniye, ya wahan allow kijiye.",
  ],
  [
    /^That model is not installed\..*$/gm,
    "Wo model installed nahi hai. Models mein doosra chuniye ya wahi install kijiye, phir bhejiye.",
  ],
  [
    /^The model took too long to answer\..*$/gm,
    "Model ne jawab dene mein bahut time laga diya. Phir se bhejiye, ya Models mein tez wala chuniye.",
  ],
  [
    /^FRIDAY's local AI service dropped out\..*$/gm,
    "Meri local AI service band ho gayi thi. Wo khud chalu ho jaati hai, thodi der mein phir bhejiye.",
  ],
  [
    /^The model stopped in the middle of its answer\..*$/gm,
    "Model beech mein hi ruk gaya. Regenerate dabaiye.",
  ],
  // No model could answer: the reason leads (blockedSummary in the main process), the details stay as they are.
  [
    /^I tried (?:one model|the models) and none answered: (.+)$/gm,
    (_, list) => noneAnswered(list!),
  ],
  [
    /^That was too long for (.+?)'s (?:\d+k )?window even after trimming\. .*$/gm,
    "Ye baat $1 ke liye bahut lambi ho gayi. Nayi chat shuru kijiye, ya Models mein bada model chuniye.",
  ],
  // The router's own codes (explainUnavailable): what is missing under the cost mode he set, and the way out.
  [
    /^(?:FREE_MODEL_TEMPORARILY_UNAVAILABLE: )?verified free models are rate-limited or quota-exhausted\..*$/gm,
    `Free models ki limit abhi khatam ho gayi hai. Thodi der baad poochhiye, ya ${START_LOCAL}`,
  ],
  [
    /^(?:NO_FREE_MODEL_AVAILABLE: )?(?:no verified free local or cloud model could answer|none of the cloud models you picked are verified free|Cloud-only \+ Free-only has no verified free cloud model)\..*$/gm,
    "Abhi koi free model jawab nahi de sakta, aur paid models band hain. Models mein ek local model start kijiye, ya free provider ki key jodiye.",
  ],
  [
    /^(?:No paid model is eligible right now|Paid-only is on, but paid AI access is off|None of the cloud models you picked are paid-classified)\b.*$/gm,
    "Aapne sirf paid models chune hain aur abhi koi paid model chal nahi sakta. Models mein paid access on kijiye, ya Paid-only band kijiye.",
  ],
  [
    /^None of the models you picked are eligible under (?:local|cloud)-only .*$/gm,
    "Aapke chune hue models abhi jawab nahi de sakte. Models mein doosra model chuniye, ya mode badal dijiye.",
  ],
  [
    /^I looked at .+? and found no model I am allowed to use right now\.$/gm,
    "Abhi koi aisa model nahi mila jise main use kar sakun. Models mein ek jod dijiye.",
  ],
  [
    /^I am offline and no local model is running\.$/gm,
    `Internet nahi hai aur is PC par koi model bhi nahi chal raha. ${START_LOCAL}`,
  ],
  [
    /^No model is connected or running right now\.$/gm,
    `Abhi koi model connected ya chalu nahi hai. ${START_LOCAL}`,
  ],
  [
    /^I can't answer that one on my own — it needs a connected AI model, and none is reachable right now\.$/gm,
    "Iska jawab dene ke liye AI model chahiye, aur abhi koi mil nahi raha.",
  ],
  [
    /^(?:I can still do plenty without one|What I can still do): .*$/gm,
    "Model ke bina bhi main itna kar sakti hoon: hisaab, time aur date, jo mujhe yaad hai, aur aapke tools (app kholna, band karna, windows ki list).",
  ],
  [
    /^Want me to help you connect a model in Models.*$/gm,
    "Models kholkar model connect karne mein help karun?",
  ],
];

/** One of her own fixed answers in Roman Hinglish. What the table does not know is returned as it came. */
export function ownHinglish(line: string): string {
  let text = line;
  for (const [pattern, words] of RULES)
    text = typeof words === "string" ? text.replace(pattern, words) : text.replace(pattern, words);
  return text;
}

/** Her own fixed answer to what he said: in Hinglish when he spoke Hindi or Hinglish, as it stands otherwise. */
export function ownAnswer(prompt: string, line: string): string {
  return replyForm(prompt) === "en" ? line : ownHinglish(line);
}
