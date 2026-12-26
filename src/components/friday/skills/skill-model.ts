/** What the Skills page says about a skill and about what FRIDAY learned. Everything here is pure. */
import type { ToolUsage } from "@/components/friday/tools/tool-model";
import type { SkillRow } from "@/lib/friday/brain/skill-router";
import { masteryOf, type MasteryLevel } from "@/lib/friday/self/mastery";
import type { Skill, SkillStatus } from "@/lib/friday/self/skill-loop";

export type SkillKind = NonNullable<SkillRow["kind"]>;

export const KIND_LABEL: Record<SkillKind, string> = {
  code: "Works it out",
  instructions: "Method",
  native: "FRIDAY's own",
};

export const KIND_HINT: Record<SkillKind, string> = {
  code: "A small program: it takes your values and gives one answer",
  instructions: "Written instructions (SKILL.md) FRIDAY follows while she answers",
  native: "Part of FRIDAY herself",
};

export const LEVELS: readonly MasteryLevel[] = [
  "Expert",
  "Advanced",
  "Intermediate",
  "Basic",
  "Untrained",
];

export interface SkillMastery {
  runs: number;
  mastery: number;
  level: MasteryLevel;
}

/** How well a skill does, from the one run log. A skill that never ran is untrained, never a guess. */
export function skillMastery(usage: ToolUsage | null, id: string): SkillMastery {
  const used = usage?.toolkits[id];
  const runs = used?.runs ?? 0;
  const worked = used?.ok ?? 0;
  return { runs, ...masteryOf(runs, worked) };
}

/** The input of a skill as the Test form knows it: its typed fields, without the words of the request. */
export function fieldsOf(skill: SkillRow | undefined): Record<string, object> {
  const { prompt: _words, ...fields } = (skill?.params?.properties ?? {}) as Record<string, object>;
  return fields;
}

/** Things to try as they stand: the skill's own examples, then sentences without a blank to fill. */
export function triesOf(skill: SkillRow | undefined): {
  label: string;
  prompt: string;
  fields: Record<string, unknown>;
}[] {
  const examples = (skill?.examples ?? []).map(({ input }) => {
    const { prompt, ...fields } = (
      typeof input === "string" ? { prompt: input } : (input ?? {})
    ) as Record<string, unknown>;
    const words = typeof prompt === "string" ? prompt : "";
    const values = Object.entries(fields)
      .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
      .join(", ");
    return { label: words || values || "Nothing given", prompt: words, fields };
  });
  const said = (skill?.phrases ?? [])
    .filter((phrase) => !/[{}]/.test(phrase))
    .map((phrase) => ({ label: phrase, prompt: phrase, fields: {} }));
  const seen = new Set<string>();
  return [...examples, ...said]
    .filter(({ label }) => !seen.has(label) && seen.add(label))
    .slice(0, 6);
}

/** The first line of an answer: what the skill leads with. */
export function answerOf(value: unknown): string {
  if (typeof value === "string") return value;
  const said = (value ?? {}) as Record<string, unknown>;
  return typeof said["answer"] === "string" ? said["answer"] : "";
}

/* ------------------------------------------------------------------ learned */

export const LEARNED_LABEL: Record<SkillStatus, string> = {
  active: "In use",
  candidate: "Being tried",
  quarantined: "Set aside",
  retired: "Older version",
};

export const LEARNED_TONE: Record<SkillStatus, "accent" | "warning" | "destructive" | "muted"> = {
  active: "accent",
  candidate: "warning",
  quarantined: "destructive",
  retired: "muted",
};

export const ORIGIN_LABEL: Record<Skill["meta"]["origin"], string> = {
  "verified-run": "a run that worked",
  "owner-correction": "you",
  web: "the web",
  file: "a file",
  "tool-output": "a tool",
  transcript: "a transcript",
  "model-text": "a model",
};

/** A learned skill with the versions before and after it, newest first; one entry per line of versions. */
export interface LearnedLine {
  /** The version in use, else the newest. */
  head: Skill;
  versions: Skill[];
}

export function learnedLines(skills: readonly Skill[]): LearnedLine[] {
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  const rootOf = (skill: Skill): string => {
    const seen = new Set<string>();
    let at = skill;
    while (at.meta.parent && byId.has(at.meta.parent) && !seen.has(at.id)) {
      seen.add(at.id);
      at = byId.get(at.meta.parent)!;
    }
    return at.id;
  };
  const lines = new Map<string, Skill[]>();
  for (const skill of skills) {
    const root = rootOf(skill);
    lines.set(root, [...(lines.get(root) ?? []), skill]);
  }
  return [...lines.values()].map((versions) => {
    const sorted = [...versions].sort((a, b) => b.meta.version - a.meta.version);
    // A version being tried needs the owner most; then the one in use.
    const head =
      sorted.find((skill) => skill.meta.status === "candidate") ??
      sorted.find((skill) => skill.meta.status === "active") ??
      sorted[0]!;
    return { head, versions: sorted };
  });
}
