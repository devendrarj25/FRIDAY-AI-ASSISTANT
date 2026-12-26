/**
 * The Test box: one item, one of its actions, its arguments and the last answer. A run goes through the same approval gate
 * as chat and voice, and its answer belongs to the action that gave it, so it never stands beside another item.
 */
import { useRef, useState } from "react";
import { toast } from "sonner";
import { invokeToolPack } from "@/lib/friday/brain/tool-forge";
import { desktopApi, safeCall } from "@/lib/friday/desktop";
import type { CapabilityView } from "./capability-model";
import {
  parseArgs,
  sampleArgs,
  testInput as testPayload,
  type ToolActionView,
  type ToolMissing,
} from "../tools/tool-model";

/** Characters of an answer the page draws; Copy takes all of it. */
export const OUTPUT_SHOWN = 8000;

export interface TestResult {
  toolId: string;
  /** "Name · action". */
  label: string;
  action: string;
  ok: boolean;
  at: number;
  ms: number | null;
  output: string;
  /** The answer is for the owner's eyes only: main keeps it from every model, the voice and the logs. */
  onlyYou: boolean;
  /** It ended because these inputs were missing. */
  needs?: readonly string[];
}

export const outputText = (value: unknown): string => {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return String(value);
  }
};

/** Runs one item for the Test box, through the same gate as chat and voice. */
export type InvokeItem = (
  id: string,
  input: Record<string, unknown>,
  options: { allowDisabled: boolean; trigger: "page" },
) => Promise<unknown>;

export function useTestBox({
  toolkits,
  invoke = invokeToolPack as InvokeItem,
  onInstall,
  onRan,
}: {
  toolkits: CapabilityView[];
  invoke?: InvokeItem | undefined;
  onInstall: (missing: ToolMissing) => void;
  /** A run ended: the logs read again. */
  onRan: () => void;
}) {
  const [target, setTarget] = useState<{ id: string; action: string } | null>(null);
  /** What the owner typed; null shows the action's own example. */
  const [typed, setTyped] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const shown = useRef({ id: "", action: "" });
  const [result, setResult] = useState<TestResult | null>(null);

  const row = target ? (toolkits.find((t) => t.id === target.id) ?? null) : null;
  const action =
    row?.actions.find((a) => a.name === target?.action) ??
    row?.actions.find((a) => a.enabled) ??
    row?.actions[0];
  const text = typed ?? sampleArgs(action);

  /** Points the box at an item (and one of its actions), with that action's example in it. */
  const pick = (id: string, name = "") => {
    if (result && result.toolId !== id) setResult(null);
    setTarget({ id, action: name });
    shown.current = { id, action: name };
    setTyped(null);
  };

  const runAction = async (t: CapabilityView, a: ToolActionView, args: Record<string, unknown>) => {
    setRunning(a.key);
    const label = t.single ? t.name : `${t.name} · ${a.name}`;
    const onlyYou = a.private || a.sensitive;
    const said = (ok: boolean, output: string, ms: number | null = null): TestResult => ({
      toolId: t.id,
      label,
      action: a.name,
      ok,
      at: Date.now(),
      ms,
      output,
      onlyYou,
    });
    const done = (...answer: Parameters<typeof said>) => setResult(said(...answer));
    try {
      const answer = (await invoke(t.id, testPayload(t, a.name, args), {
        allowDisabled: true,
        trigger: "page",
      })) as { ok?: boolean } | null;
      const ms = (answer as { ms?: number } | null)?.ms ?? null;
      if (answer?.ok) {
        toast.success(`${label} ran${ms ? ` in ${ms} ms` : ""}.`);
        done(true, outputText((answer as { value?: unknown }).value) || "(no output)", ms);
        return;
      }
      const message = String((answer as { error?: string })?.error || "The test failed.");
      const missing = (answer as { needsInput?: unknown } | null)?.needsInput;
      if (Array.isArray(missing) && missing.length) {
        const needs = missing.map(String);
        setResult({ ...said(false, message, ms), needs });
        toast.message(`${label} needs ${needs.join(", ")}.`);
        return;
      }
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
      const message = failure instanceof Error ? failure.message : "The test failed.";
      done(false, message);
      toast.error(message);
    } finally {
      setRunning(null);
      onRan();
    }
  };

  /** Runs an action on its own example, with the sample files that example names in place first. */
  const runExample = async (t: CapabilityView, a: ToolActionView) => {
    setRunning(a.key);
    const example = { ...a.example };
    const prepare = desktopApi()?.prepareToolExample;
    const ready = prepare
      ? await safeCall("toolpacks:example", () => prepare(example), { fallback: null })
      : { ok: true, input: example };
    if (!ready?.ok) {
      toast.error(ready?.error || "The sample files could not be prepared.");
      setRunning(null);
      return;
    }
    const input = ready.input ?? example;
    // The owner may have moved to another item while the files were copied: its box is not written over.
    if (shown.current.id === t.id && (!shown.current.action || shown.current.action === a.name))
      setTyped(JSON.stringify(input, null, 2));
    await runAction(t, a, input);
  };

  const run = async () => {
    if (!row || !action || running) return;
    // The untouched example runs with its sample files; anything the owner typed runs as typed.
    if (typed === null && action.example) return runExample(row, action);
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
    runExample,
    /** The action key that runs now. */
    running,
    result: result && row && result.toolId === row.id ? result : null,
    clearResult: () => setResult(null),
  };
}

export type TestBox = ReturnType<typeof useTestBox>;
