/** Words and names around a skill that was written into the owner's workspace. Everything here is pure. */
import { describeVerification, type CapabilityVerification } from "@/lib/friday/marketplace";
import type { KeptSkill } from "@/lib/friday/self/skill-keep";

/** "skills/custom/weekly-report-2" as the name of a SKILL.md. */
export const slugOf = (id: string | undefined): string => id?.split("/").pop() ?? "";

/** A lesson that came as a SKILL.md is "name: what it is for"; its name is the first part. "" when it has none. */
export const shortName = (goal: string): string =>
  /^([^:]{3,64}):\s/.exec(goal.trim())?.[1]?.trim() ?? "";

/** The same SKILL.md under another name, for Keep both. */
export const renamed = (skillMd: string, name: string): string =>
  skillMd.replace(/^name:.*$/m, `name: ${name}`);

/** What became of it: main answers the check with the skill. */
export function keptWords(kept: KeptSkill): string {
  const { verification } = kept as KeptSkill & { verification?: CapabilityVerification };
  const name = kept.name || slugOf(kept.id) || "The skill";
  return `${name} is on your Skills page. ${
    verification
      ? describeVerification(verification)
      : kept.waiting
        ? kept.reason || "It waits for you to turn it on."
        : "Its check passed."
  }`;
}
