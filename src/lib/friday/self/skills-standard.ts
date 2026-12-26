/**
 * FRIDAY · the Agent Skills format (SKILL.md), in and out
 *
 * An Agent Skill is a folder whose required file is `SKILL.md`: front matter with `name` and `description`,
 * then instructions. FRIDAY's learned skills are procedures in her one memory store; this module reads and
 * writes the open format so a skill can move between tools. The format has no security rules of its own, so
 * FRIDAY's are the ones that apply: an imported file is **data** until the owner accepts it and then it only
 * becomes a *candidate* that must pass held-out cases before it is ever used; the same screen as any learned
 * skill refuses orders to the assistant, downloads, secrets and safety switches. Exporting writes the instructions
 * only.
 *
 * This is the door for a short procedure she may learn. A whole SKILL.md folder, with its text, references and
 * scripts, is an instruction skill of its own: it is installed on the Skills page (electron/skill-runtime.cjs), and
 * skill-keep.ts makes one out of a learned skill.
 */

import type { ProcedureStep } from "./learning-engine";
import { writeSkill, type Skill, type WriteResult } from "./skill-loop";

export type ParsedSkillMd = {
  ok: boolean;
  errors: string[];
  name: string;
  description: string;
  body: string;
  steps: ProcedureStep[];
};

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME = 64;
const MAX_DESCRIPTION = 1024;
const MAX_FILE = 20_000;

const unquote = (value: string): string => {
  const double = /^"((?:[^"\\]|\\.)*)"$/.exec(value);
  if (double) {
    try {
      return String(JSON.parse(value));
    } catch {
      return double[1] ?? "";
    }
  }
  const single = /^'((?:[^']|'')*)'$/.exec(value);
  return single ? (single[1] ?? "").replace(/''/g, "'") : value.replace(/\s+#.*$/, "");
};

/**
 * The top level fields of the front matter as text, multi-line ones included: `description: >-` and a value that goes on,
 * indented, on the next lines are one line of words. The same reading as electron/skill-standard.cjs.
 */
function frontMatter(text: string): { fields: Record<string, string>; body: string } | null {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(
    text.replace(/^\uFEFF/, ""),
  );
  if (!match) return null;
  const fields: Record<string, string> = {};
  let open = "";
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const pair = /^([A-Za-z][\w-]*):(?:\s+(.*)|\s*)$/.exec(line);
    if (pair) {
      open = (pair[1] ?? "").toLowerCase();
      const value = (pair[2] ?? "").trim();
      fields[open] = /^[>|][-+\d]*\s*(?:#.*)?$/.test(value) ? "" : value;
    } else if (open && /^\s+\S/.test(line)) {
      fields[open] = `${fields[open] ?? ""} ${line.trim()}`.trim();
    }
  }
  for (const [name, value] of Object.entries(fields)) fields[name] = unquote(value);
  return { fields, body: (match[2] ?? "").replace(/\r\n/g, "\n") };
}

function stepsOf(body: string): ProcedureStep[] {
  const steps: ProcedureStep[] = [];
  for (const line of body.split(/\r?\n/)) {
    const item = /^\s*(?:\d+[.)]|[-*])\s+(.+?)\s*$/.exec(line);
    if (!item) continue;
    const instruction = (item[1] ?? "").replace(/\*\*|__|`/g, "").trim();
    if (instruction.length < 3) continue;
    const title =
      instruction
        .split(/[.:;—-]\s/)[0]
        ?.split(/\s+/)
        .slice(0, 8)
        .join(" ") ?? instruction;
    steps.push({ title: title.slice(0, 120), instruction });
  }
  return steps;
}

export function parseSkillMd(text: string): ParsedSkillMd {
  const raw = String(text ?? "");
  const fail = (errors: string[]): ParsedSkillMd => ({
    ok: false,
    errors,
    name: "",
    description: "",
    body: "",
    steps: [],
  });
  if (!raw.trim()) return fail(["the file is empty"]);
  if (raw.length > MAX_FILE) return fail([`the file is larger than ${MAX_FILE} characters`]);
  const parsed = frontMatter(raw);
  if (!parsed)
    return fail(["no front matter: a SKILL.md starts with --- name and description ---"]);
  const errors: string[] = [];
  const name = parsed.fields["name"] ?? "";
  const description = parsed.fields["description"] ?? "";
  if (!name) errors.push("name is required");
  else if (name.length > MAX_NAME || !NAME.test(name)) {
    errors.push("name must be lowercase letters, digits and single hyphens, up to 64 characters");
  }
  if (!description) errors.push("description is required");
  else if (description.length > MAX_DESCRIPTION) {
    errors.push(`description is longer than ${MAX_DESCRIPTION} characters`);
  }
  const body = parsed.body.replace(/<!--[\s\S]*?-->/g, "").trim();
  const steps = stepsOf(body);
  if (!steps.length) errors.push("the instructions have no list of steps to follow");
  return { ok: errors.length === 0, errors, name, description, body, steps };
}

/**
 * Take an owner-chosen SKILL.md in as a candidate. It is data first: nothing here runs, and nothing becomes
 * active until held-out cases pass (`promoteCandidate`). A skill that fails FRIDAY's screen is refused with
 * the reason.
 */
export function importSkillMd(text: string): {
  parsed: ParsedSkillMd;
  written: WriteResult | null;
} {
  const parsed = parseSkillMd(text);
  if (!parsed.ok) return { parsed, written: null };
  const goal = `${parsed.name.replace(/-/g, " ")}: ${parsed.description}`.slice(0, 200);
  const written = writeSkill({
    goal,
    steps: parsed.steps.slice(0, 12),
    origin: "owner-correction",
    verified: true,
    asCandidate: true,
    source: `skill/standard:${parsed.name}`,
  });
  return { parsed, written };
}

export const skillSlug = (goal: string): string =>
  goal
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_NAME) || "skill";

/** Words that would read as anything but text in the front matter are put in quotes. */
const quoted = (value: string): string =>
  /^[\p{L}\p{N}(][^:#"'`\\{}[\]]*$/u.test(value) ? value : JSON.stringify(value);

/** A learned skill as a SKILL.md: instructions only, with her bookkeeping in `metadata`. */
export function exportSkillMd(skill: Pick<Skill, "goal" | "steps" | "meta" | "utility">): string {
  const name = skillSlug(skill.goal);
  const goal = skill.goal
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/, "");
  // A goal that came from a SKILL.md says already when to use it.
  const description = (
    /\buse (?:when|on|for)\b/i.test(goal)
      ? `${goal}.`
      : `${goal}. Use when the owner asks for this.`
  ).slice(0, MAX_DESCRIPTION);
  return [
    "---",
    `name: ${name}`,
    `description: ${quoted(description)}`,
    "metadata:",
    `  friday-version: ${skill.meta.version}`,
    `  friday-wins: ${skill.meta.wins}`,
    `  friday-losses: ${skill.meta.losses}`,
    "---",
    "",
    `# ${skill.goal}`,
    "",
    ...skill.steps.map((step, i) => `${i + 1}. ${step.instruction}`),
    "",
  ].join("\n");
}
