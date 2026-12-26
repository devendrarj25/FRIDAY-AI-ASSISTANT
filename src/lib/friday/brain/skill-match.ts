/**
 * FRIDAY · what a request says to a skill
 *
 * Loaded by the skill router only when a skill may run. Two questions, both answered from the words alone, on this PC and
 * without a model:
 *   skillArgs    the typed inputs of a skill that the request already gives (the argument reader of the tool router), and
 *                the ones it does not;
 *   nearSkills   the skills a request comes close to when it names none, weighted by how rare each word is, so "how many
 *                steps for a three metre staircase" can reach the stair helper.
 */

import type { ToolParamSchema, ToolParamsSchema } from "../capability-trees";
import { isCommandWord, meaningWords, orderShape } from "./tool-phrases";
import { extractArgs, validateArgs } from "./tool-router";
import type { SkillRow } from "./skill-router";

/** Inputs an older skill names without a type that can only be a number, by a word of the name. */
const NUMBER_NAME =
  /(?:^|_|\b)(?:rise|riser|going|rate|area|length|width|height|depth|thickness|spacing|slope|price|entry|stop|target|amount|qty|quantity|count|kg|cm|mm|days|hours|minutes|people|guests|servings|period|principal|monthly|years|months|total|tip|tax|cost|budget|weight|age|pct|percent|win|loss|risk|capital|equity|account|shares|speed|distance|kmh|km|rooms|floors|bags|litres|liters|steps|reps|calories|grams)(?:$|_|\b)/i;
const LIST_NAME = /^(?:closes|prices|values|returns|series|numbers|scores|highs|lows)$/i;

const humanize = (name: string): string =>
  name
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase()
    .trim();

const hasTypes = (params: ToolParamsSchema | null | undefined): boolean =>
  Object.values(params?.properties ?? {}).some((schema) => Boolean(schema.type ?? schema.enum));

/**
 * The input form the reader fills. A skill with typed `params` is read by them. An older one only names its inputs: those
 * that can only be numbers are filled when the request says their name or unit, unless the skill says it reads the sentence
 * itself (it lists `prompt`).
 */
export function readableParams(skill: SkillRow): ToolParamsSchema | null {
  // A skill with a `prompt` field of its own reads the sentence itself, better than a guess per field could.
  if (skill.params?.properties?.["prompt"]) return null;
  if (skill.params && hasTypes(skill.params)) return skill.params;
  const names = skill.inputs ?? [];
  if (names.includes("prompt")) return null;
  const properties: Record<string, ToolParamSchema> = {};
  for (const name of names) {
    if (LIST_NAME.test(name)) properties[name] = { type: "array", items: { type: "number" } };
    else if (NUMBER_NAME.test(humanize(name))) properties[name] = { type: "number" };
  }
  return Object.keys(properties).length ? { type: "object", properties, required: [] } : null;
}

export type SkillArgs = {
  args: Record<string, unknown>;
  /** Required inputs the request does not give, by name. */
  missing: string[];
};

export function skillArgs(skill: SkillRow, prompt: string): SkillArgs {
  const params = readableParams(skill);
  if (!params) return { args: {}, missing: [] };
  const read = extractArgs(prompt, params, {
    drop: [skill.name, skill.category, ...(skill.keywords ?? [])],
    phrases: skill.phrases ?? [],
  });
  const check = validateArgs(params, read);
  // A value that does not fit its field is left out: the skill then says what it wants, instead of working on a slip.
  const bad = new Set(check.errors.map((line) => line.split(" ")[0]));
  const args = Object.fromEntries(Object.entries(check.args).filter(([name]) => !bad.has(name)));
  return { args, missing: (params.required ?? []).filter((name) => !(name in args)) };
}

/** The one question that gets a skill its next missing input. */
export function askFor(skill: SkillRow, names: string[]): string {
  const name = names[0]!;
  const schema = skill.params?.properties?.[name] as
    (ToolParamSchema & { description?: string }) | undefined;
  const about = String(schema?.description ?? "")
    .replace(/[.\s]+$/, "")
    .trim();
  const label = humanize(name);
  const example = examplePart(skill, name);
  return `For ${skill.name} I need ${/^(?:a|an|the)\b/i.test(label) ? label : `the ${label}`}${
    about && about.toLowerCase() !== label
      ? ` (${about.charAt(0).toLowerCase()}${about.slice(1)})`
      : ""
  }.${example ? ` For example: ${example}.` : ""} What is it?`;
}

function examplePart(skill: SkillRow, name: string): string {
  for (const example of skill.examples ?? []) {
    const value = example.input?.[name];
    if (typeof value === "string" || typeof value === "number") return String(value).slice(0, 60);
  }
  return "";
}

/* -------------------------------------------------------------------- near by */

type Doc = { skill: SkillRow; weight: Map<string, number> };
type NearIndex = { signature: string; docs: Doc[]; idf: Map<string, number> };
let cached: NearIndex | null = null;

const FIELDS: [number, (skill: SkillRow) => string][] = [
  [1, (skill) => `${skill.name} ${(skill.parts ?? []).map((part) => part.name).join(" ")}`],
  [
    1,
    (skill) =>
      [...(skill.triggers ?? []), ...(skill.phrases ?? []), ...(skill.keywords ?? [])].join(" , "),
  ],
  [0.8, (skill) => skill.summary],
  // What it can be told is what it is about: "winRate" and "avgLoss" belong to an expectancy skill.
  [0.7, (skill) => (skill.inputs ?? []).map(humanize).join(" , ")],
  [0.5, (skill) => (skill.description ?? "").slice(0, 1024)],
];

const wordsIn = (text: string): string[] =>
  meaningWords(text.replace(/\{[^}]*\}/g, " ")).filter(
    (word) => /^\p{L}/u.test(word) && !isCommandWord(word),
  );

function indexOf(skills: SkillRow[]): NearIndex {
  const signature = skills
    .map((skill) => `${skill.id}:${skill.version}:${skill.updatedAt ?? ""}`)
    .join("|");
  if (cached?.signature === signature) return cached;
  const docs = skills.map((skill) => {
    const weight = new Map<string, number>();
    for (const [value, field] of FIELDS)
      for (const word of wordsIn(field(skill)))
        if (value > (weight.get(word) ?? 0)) weight.set(word, value);
    return { skill, weight };
  });
  const seen = new Map<string, number>();
  for (const doc of docs)
    for (const word of doc.weight.keys()) seen.set(word, (seen.get(word) ?? 0) + 1);
  const idf = new Map([...seen].map(([word, count]) => [word, Math.log(1 + docs.length / count)]));
  cached = { signature, docs, idf };
  return cached;
}

export type NearSkill = { skill: SkillRow; score: number; words: number };

/** From here on the best match may run by itself, when it is also this far ahead of the next one. */
export const NEAR_SURE = 0.72;
/** Two words say little, so they must be nearly the whole request. */
export const NEAR_SURE_SHORT = 0.9;
export const NEAR_GAP = 0.15;
/** From here on a skill is worth naming to the model, which then decides. */
export const NEAR_HINT = 0.3;

/** A greeting asks for nothing, whatever a word of it means elsewhere ("good" is also "sahi hai kya"). */
const GREETING =
  /^\s*(?:good\s+(?:morning|afternoon|evening|night)|hello|hi+|hey|namast[ea]|namaskar|suprabhat|shubh\s+\S+|नमस्ते|नमस्कार|सुप्रभात|शुभ\s+\S+)(?:[\s,!.]+(?:friday|sir|ji|dear|फ्राइडे|जी))*[\s,!.]*$/iu;

/**
 * The skills whose own words cover most of what the request says, best first: the share of the request's meaning, by word
 * rarity, that a skill speaks about. Only for a request: small talk, a story and a "how do I" reach none.
 */
export function nearSkills(prompt: string, skills: SkillRow[], limit = 6): NearSkill[] {
  const request = prompt.split(/\n/)[0]!.slice(0, 400);
  if (GREETING.test(request)) return [];
  const { order } = orderShape(request);
  const asked = [...new Set(wordsIn(request))];
  if (!order || asked.length < 2 || asked.length > 30) return [];
  const { docs, idf } = indexOf(skills);
  const rare = Math.log(1 + docs.length);
  const rareEnough = Math.log(1 + docs.length / 2);
  const weights = asked.map((word) => [word, idf.get(word) ?? rare * 0.6] as const);
  const all = weights.reduce((sum, [, weight]) => sum + weight, 0);
  const found: NearSkill[] = [];
  for (const { skill, weight } of docs) {
    if (!skill.enabled || skill.risk !== "safe") continue;
    let got = 0;
    let count = 0;
    // One word is enough only when it names this skill and hardly any other ("leftover", "sourdough").
    let telling = false;
    for (const [word, value] of weights) {
      const own = weight.get(word);
      if (!own) continue;
      got += own * value;
      count += 1;
      telling ||= own === 1 && value >= rareEnough;
    }
    const score = got / all;
    if ((count >= 2 || telling) && score >= NEAR_HINT) found.push({ skill, score, words: count });
  }
  return found.sort((a, b) => b.score - a.score || b.words - a.words).slice(0, limit);
}

/** The one near skill sure enough to run without asking a model, or null. */
export function sureNear(near: NearSkill[]): SkillRow | null {
  const [top, next] = near;
  if (!top || top.words < 2 || top.score < (top.words < 3 ? NEAR_SURE_SHORT : NEAR_SURE))
    return null;
  return top.score - (next?.score ?? 0) >= NEAR_GAP ? top.skill : null;
}

/** What something was, or what it costs today: no sum FRIDAY could do with a value more. */
const NOT_A_SUM =
  /\bkitne\s+k[aei]\s+(?:hai|hain|mil\w*)\b|\b(?:aaj|today)\S*\s+.*\b(?:rate|price|bhav|bhaav|daam)\b|\b(?:price|rate)\s+(?:of|in)\b|कितने\s+क[ाीे]\s+है|(?:^|\s)(?:tha|thi|the)[\s?.!]*$|(?:था|थी|थे)[\s?.!।]*$|^\s*(?:what|how\s+(?:much|many))\s+(?:was|were|did)\s/iu;
export const noSum = (line: string): boolean => NOT_A_SUM.test(line);
