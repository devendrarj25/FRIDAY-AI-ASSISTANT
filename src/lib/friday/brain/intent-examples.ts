/**
 * FRIDAY · intent examples (the local semantic tier)
 *
 * The word rules in brain-catalog.ts are the fast path and stay first. When they have no opinion (nothing matched)
 * or cannot choose between two intents (a margin of zero), this tier ranks the catalog by how much the owner's
 * words look like example sentences of each intent, in English, Hinglish and Devanagari. The look-alike measure is
 * a cosine over character trigrams of the words (script folded to Roman where the voice tables know the word), so it
 * survives spelling variants ("kholo", "kholna", "खोलो") that a keyword list misses. It is local, deterministic,
 * needs no model, and never sends the text anywhere, so a SENSITIVE line is as safe here as anywhere.
 *
 * The same measure ranks a tool or skill shortlist before a router scores it (top-k, with an escape hatch for a
 * prompt that names an item). Method: example-utterance routes with a cheap-first chain, as recorded in
 * ARCHITECTURE.md (The intent engine, in layers).
 */

import type { IntentId } from "../brain-catalog";
import { foldScript } from "./lexicon";

/** Example sentences per intent. Written for FRIDAY; none is copied from a public dataset. */
export const INTENT_EXAMPLES: Partial<Record<IntentId, string[]>> = {
  coding: [
    "there is a bug in my function and the test fails",
    "mere code me bug hai, test fail ho raha hai",
    "मेरे कोड में बग है और टेस्ट फेल हो रहा है",
    "refactor this module and keep the behaviour",
    "is function ko clean karo aur test likho",
  ],
  research: [
    "find the best sources and summarise what they say",
    "is topic par research karo aur summary batao",
    "इस विषय पर रिसर्च करो और सार बताओ",
    "compare these two options and explain the difference",
  ],
  reasoning: [
    "help me decide between two designs and explain the trade offs",
    "mujhe decide karna hai kaun sa design better hai",
    "मुझे तय करना है कौन सा डिज़ाइन बेहतर है",
  ],
  vision: [
    "look at this screenshot and read the text in it",
    "is photo me kya likha hai padh do",
    "इस तस्वीर में क्या लिखा है पढ़ दो",
  ],
  voice: [
    "read this out loud to me",
    "ise bol kar sunao",
    "इसे बोलकर सुनाओ",
    "dictate what I say and write it down",
  ],
  automation: [
    "run this every morning without me asking",
    "ye kaam roz subah apne aap karo",
    "यह काम हर सुबह अपने आप करो",
    "make a workflow out of these steps",
  ],
  system: [
    "how is the machine doing right now, is anything slow",
    "computer slow chal raha hai, cpu aur disk dekho",
    "कंप्यूटर धीमा चल रहा है, सीपीयू और डिस्क देखो",
  ],
  memory: [
    "remember that I prefer short answers",
    "ye yaad rakhna ki mujhe chhote jawab pasand hain",
    "यह याद रखना कि मुझे छोटे जवाब पसंद हैं",
  ],
  install: [
    "download and install the latest version of this program",
    "ye software download karke install kar do",
    "यह सॉफ्टवेयर डाउनलोड करके इंस्टॉल कर दो",
  ],
  "self-app": [
    "how do you work inside and what are your parts",
    "tum andar se kaise kaam karti ho, tumhare parts kya hain",
    "तुम अंदर से कैसे काम करती हो, तुम्हारे हिस्से कौन से हैं",
    "explain your brain and your modules to me",
    "tum kaun ho, apne baare me batao",
    "तुम कौन हो",
  ],
  "pc-hardware": [
    "what graphics card and how much memory does this computer have",
    "is computer me kaun sa graphics card aur kitni ram hai",
    "इस कंप्यूटर में कौन सा ग्राफिक्स कार्ड और कितनी रैम है",
  ],
  "pc-software": [
    "which programs are installed on this computer",
    "is computer me kaun kaun se software install hain",
    "इस कंप्यूटर में कौन कौन से सॉफ्टवेयर इंस्टॉल हैं",
  ],
  "apps-running": [
    "which apps are open and running right now",
    "abhi kaun kaun si apps chal rahi hain",
    "अभी कौन कौन से ऐप चल रहे हैं",
  ],
  "local-runner": [
    "is the local model server running and what does it hold",
    "local model server chal raha hai kya, usme kya loaded hai",
    "लोकल मॉडल सर्वर चल रहा है क्या, उसमें क्या लोड है",
  ],
  "local-model": [
    "which local models do I have downloaded and which one is loaded",
    "mere pc par kaun se local model utare hue hain",
    "मेरे पास कौन से लोकल मॉडल डाउनलोड हैं",
  ],
  "cloud-provider": [
    "which cloud models are free and which provider needs a key",
    "kaun sa cloud model free hai aur kis provider ko key chahiye",
    "कौन सा क्लाउड मॉडल फ्री है और किस प्रोवाइडर को की चाहिए",
  ],
  "files-and-root": [
    "where is that file in your folder",
    "wo file tumhare folder me kahan hai",
    "वह फाइल तुम्हारे फोल्डर में कहाँ है",
  ],
  "fix-repair": [
    "something is broken, find out why and repair it",
    "kuch kharab ho gaya hai, pata karo kyun aur theek karo",
    "कुछ खराब हो गया है, पता करो क्यों और ठीक करो",
  ],
  settings: [
    "change a setting and turn a feature on",
    "ek setting badlo aur wo feature on kar do",
    "एक सेटिंग बदलो और वह फीचर चालू कर दो",
  ],
};

type Vector = Map<string, number>;

const WORD = /[\p{L}\p{M}\p{N}]+/gu;

/** Words every sentence has: they say nothing about which intent it is, so they are left out of the look-alike measure. */
const FILLER = new Set(
  "a an the of to in on for at by is are was do does did can could will my me your you i it this that these those and or but with from as be so if then than too also please mere mera meri me ko ka ki ke se par pe hai hain ho hu hun raha rahi rahe karo kar do de dena ye wo woh is us aur ya bhi kya tum tumhare apne mujhe mujhko hamare है हैं का की के को से में पर और या भी क्या यह वह मेरे मेरा मेरी तुम तुम्हारे अपने मुझे कर करो दो दे रहा रही रहे".split(
    " ",
  ),
);

function vectorOf(text: string, idf?: Map<string, number>): Vector {
  const vec: Vector = new Map();
  for (const word of foldScript(text).match(WORD) ?? []) {
    if (word.length < 2 || FILLER.has(word)) continue;
    const padded = ` ${word} `;
    for (let i = 0; i + 3 <= padded.length; i += 1) {
      const gram = padded.slice(i, i + 3);
      const weight = idf ? (idf.get(gram) ?? 0) : 1;
      if (weight > 0) vec.set(gram, (vec.get(gram) ?? 0) + weight);
    }
  }
  return vec;
}

const norm = (vec: Vector): number => {
  let sum = 0;
  for (const value of vec.values()) sum += value * value;
  return Math.sqrt(sum);
};

function cosine(a: Vector, an: number, b: Vector, bn: number): number {
  if (!an || !bn) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [gram, value] of small) dot += value * (large.get(gram) ?? 0);
  return dot / (an * bn);
}

type Compiled = { rows: { id: IntentId; vec: Vector; n: number }[]; idf: Map<string, number> };
let compiled: Compiled | null = null;

/** The examples as vectors, each trigram weighted by how few examples hold it (a trigram in every example counts little). */
function examples(): Compiled {
  if (!compiled) {
    const lines = (Object.entries(INTENT_EXAMPLES) as [IntentId, string[]][]).flatMap(
      ([id, rows]) => rows.map((line) => ({ id, line })),
    );
    const df = new Map<string, number>();
    for (const { line } of lines)
      for (const gram of vectorOf(line).keys()) df.set(gram, (df.get(gram) ?? 0) + 1);
    const idf = new Map<string, number>();
    for (const [gram, count] of df) idf.set(gram, Math.log(1 + lines.length / count));
    compiled = {
      idf,
      rows: lines.map(({ id, line }) => {
        const vec = vectorOf(line, idf);
        return { id, vec, n: norm(vec) };
      }),
    };
  }
  return compiled;
}

export type ExampleRank = { id: IntentId; score: number };

/** The catalog intents, best look-alike first. Each intent scores as its closest example; 0 means no overlap at all. */
export function rankByExamples(text: string, k = 3): ExampleRank[] {
  const { rows, idf } = examples();
  const vec = vectorOf(text, idf);
  const n = norm(vec);
  if (!n) return [];
  const best = new Map<IntentId, number>();
  for (const row of rows) {
    const score = cosine(vec, n, row.vec, row.n);
    if (score > (best.get(row.id) ?? 0)) best.set(row.id, score);
  }
  return [...best.entries()]
    .map(([id, score]) => ({ id, score: Number(score.toFixed(3)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

/** A reading is taken only when it is this alike an example and clearly ahead of the next one. */
export const EXAMPLE_MIN_SCORE = 0.5;
export const EXAMPLE_MIN_GAP = 0.08;

/** The intent the examples settle on, or null when they are not sure enough to override "no opinion". */
export function settleByExamples(
  text: string,
): { id: IntentId; score: number; runnerUp: IntentId | null; gap: number } | null {
  const [top, next] = rankByExamples(text, 2);
  if (!top || top.score < EXAMPLE_MIN_SCORE) return null;
  const gap = top.score - (next?.score ?? 0);
  if (gap < EXAMPLE_MIN_GAP) return null;
  return { id: top.id, score: top.score, runnerUp: next?.id ?? null, gap: Number(gap.toFixed(3)) };
}

/* ------------------------------------------------------------------ shortlist */

export const SHORTLIST_K = 12;
/** A list up to this many times k is scored whole: trimming only pays on a catalog much larger than the cut. */
export const SHORTLIST_WHOLE = 3;

/**
 * Keep the top-k items for a prompt before a router scores them, so a catalog of hundreds of tools is not all put in
 * front of a model. Escape hatch: a list that is not much longer than k is returned whole, and an item whose name or id appears
 * in the prompt is always kept. The order of the rest is the look-alike score of the item's own words.
 */
export function shortlist<T>(
  prompt: string,
  items: T[],
  describe: (item: T) => { name: string; text: string },
  k = SHORTLIST_K,
): T[] {
  if (items.length <= k * SHORTLIST_WHOLE) return items;
  // A request with two asks ("scan this for secrets and what is my bmi") is scored per clause, and an item keeps the
  // best of its clause scores, so one ask cannot drown the other.
  const clauses = [
    prompt,
    ...String(prompt || "").split(/\s*(?:,|;|\band\b|\baur\b|\bthen\b|\bplus\b|\balso\b)\s*/i),
  ]
    .map((part) => part.trim())
    .filter((part) => part.length > 1)
    .map((part) => {
      const vec = vectorOf(part);
      return { vec, n: norm(vec) };
    });
  const lower = String(prompt || "").toLowerCase();
  const scored = items.map((item, index) => {
    const info = describe(item);
    const named = info.name.length >= 4 && lower.includes(info.name.toLowerCase());
    const itemVec = vectorOf(`${info.name} ${info.text}`);
    const itemNorm = norm(itemVec);
    const score = Math.max(0, ...clauses.map((c) => cosine(c.vec, c.n, itemVec, itemNorm)));
    return { item, index, named, score };
  });
  const kept = scored.filter((row) => row.named);
  const rest = scored
    .filter((row) => !row.named)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  return [...kept, ...rest].slice(0, Math.max(k, kept.length)).map((row) => row.item);
}
