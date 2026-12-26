/** The work setups as the page holds them: the list, and one action at a time with its answer said. */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { deferEffect } from "@/lib/friday/defer-effect";
import {
  listSetups,
  setupAction,
  type SetupAnswer,
  type WorkSetup,
} from "@/lib/friday/work-setups";

/** What an action of the toolkit came to, in one line. */
export function setupWords(action: string, name: string, answer: SetupAnswer): string {
  if (!answer.ok) return answer.error ?? "It did not work.";
  const { value } = answer;
  const listed = (key: string) =>
    Array.isArray(value[key]) && (value[key] as unknown[]).length
      ? (value[key] as unknown[]).map(String).join(", ")
      : "";
  if (action === "launch_setup")
    return [
      `${name}: ${Number(value["opened"] ?? 0)} opened, ${Number(value["alreadyOpen"] ?? 0)} were open already.`,
      listed("set") ? `Set: ${listed("set")}.` : "",
      listed("notSet") ? `Not set: ${listed("notSet")}.` : "",
      String(value["note"] ?? ""),
    ]
      .filter(Boolean)
      .join(" ");
  if (action === "close_setup")
    return [`${name}: ${Number(value["closed"] ?? 0)} windows closed.`, String(value["note"] ?? "")]
      .filter(Boolean)
      .join(" ");
  return `${name} is saved.`;
}

export function useSetups(supported: boolean) {
  const [setups, setSetups] = useState<WorkSetup[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = useCallback(async () => {
    if (!supported) return;
    try {
      setSetups(await listSetups());
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The setups could not be read.");
    }
  }, [supported]);
  useEffect(() => deferEffect(() => void load()), [load]);

  /** One action at a time; the answer is said, and the list is read again when it changed something. */
  const act = async (
    action: string,
    name: string,
    input: Record<string, unknown> = {},
    quietly = false,
  ): Promise<SetupAnswer> => {
    setBusy(`${action}:${name}`);
    try {
      const answer = await setupAction(action, { name, ...input });
      if (!quietly || !answer.ok) {
        if (!answer.exists)
          toast[answer.ok ? "success" : "error"](setupWords(action, name, answer));
      }
      await load();
      return answer;
    } catch (failure) {
      const text = failure instanceof Error ? failure.message : "It did not work.";
      toast.error(text);
      return { ok: false, error: text, value: {} };
    } finally {
      setBusy("");
    }
  };
  return { setups, error, busy, load, act };
}
export type SetupsState = ReturnType<typeof useSetups>;
