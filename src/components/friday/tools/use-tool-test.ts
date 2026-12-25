/**
 * The Test box: one toolkit, one action, its arguments and the last answer. A run goes through the same approval gate
 * as chat and voice, and its answer belongs to the action that gave it, so it never stands beside another tool.
 */
import { useState } from "react";
import { toast } from "sonner";
import { invokeToolPack } from "@/lib/friday/brain/tool-forge";
import {
  parseArgs,
  sampleArgs,
  testInput as testPayload,
  type ToolActionView,
  type ToolMissing,
  type ToolkitView,
} from "./tool-model";

/** Characters of an answer the page draws; Copy takes all of it. */
export const OUTPUT_SHOWN = 8000;

export interface ToolTestResult {
  toolId: string;
  /** "Toolkit · action". */
  label: string;
  action: string;
  ok: boolean;
  at: number;
  ms: number | null;
  output: string;
}

const outputText = (value: unknown): string => {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return String(value);
  }
};

export function useToolTest({
  toolkits,
  onInstall,
  onRan,
}: {
  toolkits: ToolkitView[];
  onInstall: (missing: ToolMissing) => void;
  /** A run ended: the logs read again. */
  onRan: () => void;
}) {
  const [target, setTarget] = useState<{ id: string; action: string } | null>(null);
  /** What the owner typed; null shows the action's own example. */
  const [typed, setTyped] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState<ToolTestResult | null>(null);

  const row = target ? (toolkits.find((t) => t.id === target.id) ?? null) : null;
  const action =
    row?.actions.find((a) => a.name === target?.action) ??
    row?.actions.find((a) => a.enabled) ??
    row?.actions[0];
  const text = typed ?? sampleArgs(action);

  /** Points the box at a toolkit (and one of its actions), with that action's example in it. */
  const pick = (id: string, name = "") => {
    if (result && result.toolId !== id) setResult(null);
    setTarget({ id, action: name });
    setTyped(null);
  };

  const runAction = async (t: ToolkitView, a: ToolActionView, args: Record<string, unknown>) => {
    setRunning(a.key);
    const label = t.single ? t.name : `${t.name} · ${a.name}`;
    const done = (ok: boolean, output: string, ms: number | null = null) =>
      setResult({ toolId: t.id, label, action: a.name, ok, at: Date.now(), ms, output });
    try {
      const answer = await invokeToolPack(t.id, testPayload(t, a.name, args), {
        allowDisabled: true,
      });
      const ms = (answer as { ms?: number } | null)?.ms ?? null;
      if (answer?.ok) {
        toast.success(`${label} ran${ms ? ` in ${ms} ms` : ""}.`);
        done(true, outputText((answer as { value?: unknown }).value) || "(no output)", ms);
        return;
      }
      const message = String((answer as { error?: string })?.error || "The tool test failed.");
      done(false, message, ms);
      // A missing program answers needsInstall: the toast offers the same Install as the row.
      const need = (answer as { needsInstall?: Partial<ToolMissing> } | null)?.needsInstall;
      toast.error(
        message,
        need?.catalogId
          ? {
              action: {
                label: "Install",
                onClick: () =>
                  onInstall({
                    bin: need.bin ?? "",
                    catalogId: need.catalogId ?? "",
                    name: need.name || need.catalogId || "",
                  }),
              },
            }
          : undefined,
      );
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "The tool test failed.";
      done(false, message);
      toast.error(message);
    } finally {
      setRunning(null);
      onRan();
    }
  };

  const run = async () => {
    if (!row || !action || running) return;
    const parsed = parseArgs(text);
    if (!parsed.ok) {
      toast.error(parsed.error);
      return;
    }
    await runAction(row, action, parsed.args);
  };

  return {
    row,
    action,
    text,
    setText: setTyped,
    pick,
    run,
    runAction,
    /** The action key that runs now. */
    running,
    result: result && row && result.toolId === row.id ? result : null,
    clearResult: () => setResult(null),
  };
}

export type ToolTest = ReturnType<typeof useToolTest>;
