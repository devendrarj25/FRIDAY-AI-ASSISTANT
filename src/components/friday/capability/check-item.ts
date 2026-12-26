/**
 * The sandbox check of any listed item, a shipped one too: a copy of its files is tried in a throwaway folder with
 * sample files and the item's own examples. Nothing on the PC is read or changed and nothing is installed.
 */
import { checkCapabilityDraft, readToolPack } from "@/lib/friday/brain/tool-forge";
import type { CapabilityKind } from "./capability-model";
import { editedPack, heavyFiles } from "./pack-edit";

export type CheckLine = { name: string; ok: boolean; detail: string };
export type CheckResult = { ok: boolean; checks: CheckLine[]; error: string; ms: number };
export type CheckedKind = Exclude<CapabilityKind, "tools">;

const lineOf = (raw: unknown): CheckLine => {
  const row = (raw ?? {}) as Partial<CheckLine>;
  return {
    name: String(row.name ?? "check"),
    ok: row.ok === true,
    detail: String(row.detail ?? ""),
  };
};

/** Tries an item as it is on disk. Never throws. */
export async function checkItem(id: string, kind: CheckedKind): Promise<CheckResult> {
  const fail = (error: string): CheckResult => ({ ok: false, checks: [], error, ms: 0 });
  const content = await readToolPack(id);
  if (!content.ok) return fail(content.error || "Its files could not be read.");
  const lost = heavyFiles(content);
  if (lost.length)
    return fail(`${lost.join(", ")} cannot be copied as text, so it can only be checked in place.`);
  const built = editedPack(id, kind, content, {});
  if (!built.ok) return fail(built.error);
  const answer = await checkCapabilityDraft(kind, built.pack);
  const checks = ("checks" in answer && Array.isArray(answer.checks) ? answer.checks : []).map(
    lineOf,
  );
  return {
    ok: answer.ok,
    checks,
    error: answer.ok ? "" : String(answer.error || "It did not pass."),
    ms: "ms" in answer && typeof answer.ms === "number" ? answer.ms : 0,
  };
}

/** A check as one text, for the box that shows an answer as text. */
export const checkText = ({ checks, error }: CheckResult): string =>
  [...checks.map((c) => `${c.ok ? "ok" : "not ok"}: ${c.name}${c.detail ? `, ${c.detail}` : ""}`)]
    .concat(checks.length ? [] : [error])
    .filter(Boolean)
    .join("\n");
