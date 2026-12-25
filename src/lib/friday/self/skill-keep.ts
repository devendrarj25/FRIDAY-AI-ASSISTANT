/**
 * FRIDAY · learned skills the owner keeps
 *
 * A learned skill lives in her memory as a goal with its steps. "Keep" makes a real skill of it: an instruction skill
 * (SKILL.md) in the owner's workspace, on the Skills page like any other, with versions, a switch, export and a run log.
 * The steps are his own verified work, so it is on once its check passes. Everything goes through the desktop's one
 * installer; nothing here writes a file.
 */

import { exportSkillMd, skillSlug } from "./skills-standard";
import { getSkill } from "./skill-loop";

export type KeptSkill = {
  ok: boolean;
  /** The capability id of the skill that was written ("skills/custom/weekly-report"). */
  id?: string;
  /** A skill of this name is there already: replace it (its version is kept) or keep both. */
  exists?: boolean;
  suggestedId?: string;
  name?: string;
  version?: string;
  /** It passed and waits for the owner to turn it on, with the reason. */
  waiting?: boolean;
  reason?: string;
  error?: string;
};

type SkillsDesk = {
  writeSkill?: (
    skill: Record<string, unknown>,
    options?: { replace?: boolean },
  ) => Promise<KeptSkill>;
};

const NEEDS_DESKTOP = "Skills are kept in the FRIDAY desktop app.";

async function writeText(
  text: string,
  facts: { id?: string; pasted?: boolean; category?: string },
  replace: boolean,
): Promise<KeptSkill> {
  const desk =
    typeof window === "undefined"
      ? undefined
      : (window.friday as unknown as SkillsDesk | undefined);
  if (!desk?.writeSkill) return { ok: false, error: NEEDS_DESKTOP };
  try {
    return await desk.writeSkill({ kind: "instructions", skillMd: text, ...facts }, { replace });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Makes a learned skill a skill of its own. A candidate or a quarantined one is refused: it has not worked yet.
 * `keepBothAs` writes it under another name when the first one is taken.
 */
export async function keepLearnedSkill(
  skillId: string,
  options: { replace?: boolean; keepBothAs?: string } = {},
): Promise<KeptSkill> {
  const skill = getSkill(skillId);
  if (!skill) return { ok: false, error: "That learned skill is no longer there." };
  if (skill.meta.status !== "active")
    return {
      ok: false,
      error:
        skill.meta.status === "candidate"
          ? "It is still a candidate. Try it on two things you need first."
          : "It is not in use, because it did not work well enough.",
    };
  const name = options.keepBothAs || skillSlug(skill.goal);
  const text = exportSkillMd(skill).replace(/^name: .*$/m, `name: ${skillSlug(name)}`);
  return writeText(text, { category: "learned" }, options.replace === true);
}

/** Takes a whole SKILL.md the owner pasted. It is checked and stays off until he has read it and turns it on. */
export async function bringSkillMd(
  text: string,
  options: { replace?: boolean } = {},
): Promise<KeptSkill> {
  if (!text.trim()) return { ok: false, error: "Paste a SKILL.md first." };
  return writeText(text, { pasted: true }, options.replace === true);
}
