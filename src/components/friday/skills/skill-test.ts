/** The owner's own Test of a skill, through the same gate as chat. A skill that is off or was never checked may be tried. */
import type { CapabilityView } from "@/components/friday/capability/capability-model";
import { outputText, type TestResult } from "@/components/friday/capability/use-test-box";
import { invokeToolPack } from "@/lib/friday/brain/tool-forge";
import { answerOf } from "./skill-model";

export interface SkillAnswer {
  ok?: boolean;
  value?: unknown;
  error?: string;
  ms?: number;
  /** The inputs it lacks. */
  needsInput?: string[];
  /** The request was not for it, or lacked something: no fault of the skill. */
  refused?: boolean;
  private?: boolean;
}

const TEST_RUN = { allowDisabled: true, test: true, trigger: "page" };

/** One call of a skill as a Test. It goes to main directly, so it is in the run log and teaches FRIDAY nothing. */
export const askSkill = async (id: string, input: Record<string, unknown>): Promise<SkillAnswer> =>
  (await invokeToolPack(id, input, TEST_RUN)) as SkillAnswer;

/** Words typed after a script, quoted ones kept together. Pure. */
export const scriptWords = (line: string): string[] =>
  [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((hit) => hit[1] ?? hit[2] ?? "");

/** What the box shows of an answer: it leads with the skill's own sentence, or says what is still needed. Pure. */
export function answerText(answer: SkillAnswer): string {
  if (answer.ok) {
    const lead = answerOf(answer.value);
    const all = outputText(answer.value);
    return (lead && lead !== all ? `${lead}\n\n${all}` : all) || "(no output)";
  }
  const why = answer.error || "The skill gave no answer.";
  return answer.needsInput?.length
    ? `${why}\n\nIt still needs: ${answer.needsInput.join(", ")}`
    : why;
}

export async function runSkillTest(
  row: CapabilityView,
  fields: Record<string, unknown>,
  words: string,
  isPrivate: boolean,
): Promise<TestResult & { refused: boolean }> {
  const started = Date.now();
  const prompt = words.trim();
  const answer = await askSkill(row.id, { ...fields, ...(prompt ? { prompt } : {}) }).catch(
    (failure: unknown): SkillAnswer => ({
      ok: false,
      error: failure instanceof Error ? failure.message : "The test failed.",
    }),
  );
  return {
    toolId: row.id,
    label: row.name,
    action: "",
    ok: answer.ok === true,
    at: Date.now(),
    ms: answer.ms ?? Date.now() - started,
    output: answerText(answer),
    onlyYou: isPrivate || answer.private === true,
    refused: answer.refused === true,
    ...(answer.needsInput?.length ? { needs: answer.needsInput } : {}),
  };
}
