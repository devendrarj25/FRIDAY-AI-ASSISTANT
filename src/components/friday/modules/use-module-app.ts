/** One open module: its forms and records as main reads them, the last answer, and every step of the owner in it. */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { deferEffect } from "@/lib/friday/defer-effect";
import { desktopApi, safeCall } from "@/lib/friday/desktop";
import type { ModuleDataChange } from "@/lib/friday/module-views";
import {
  argsFor,
  type AppForm,
  type ModuleAct,
  type ModuleAnswer,
  type ModuleApp,
} from "./module-app-model";

export type AppResult = {
  answer: ModuleAnswer;
  act: ModuleAct;
  at: number;
  /** What the owner may let it do now, with exactly the values that were looked at. */
  next?: { act: ModuleAct; args: Record<string, unknown> };
};

/** `opensOn` is true where the app is opened to be used and is switched on: it then starts with its own report. */
export function useModuleApp(id: string, runsVersion: number, onRan: () => void, opensOn = false) {
  const [app, setApp] = useState<ModuleApp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState<AppResult | null>(null);
  const [changing, setChanging] = useState(false);

  const load = useCallback(async () => {
    const answer = await safeCall(`modules:report:${id}`, () => desktopApi()?.moduleReport?.(id), {
      fallback: null,
    });
    if (answer?.ok) {
      setApp(answer);
      setError(null);
    } else setError(answer?.error || "This module could not be opened.");
  }, [id]);
  // A run from chat or a schedule may have saved a record: the page reads the app again with the run log.
  useEffect(() => deferEffect(() => void load()), [load, runsVersion]);

  const invoke = async (
    act: ModuleAct,
    args: Record<string, unknown>,
    next?: AppResult["next"],
    quiet = false,
  ) => {
    if (running) return;
    setRunning(act.name);
    try {
      const answer = ((await desktopApi()?.invokeModulePack?.(
        id,
        { action: act.name, args },
        { trigger: "page" },
      )) ?? { ok: false, error: "The module gave no answer." }) as ModuleAnswer;
      setResult({ answer, act, at: Date.now(), ...(answer.ok && next ? { next } : {}) });
      if (quiet) return;
      if (answer.ok) toast.success(`${act.title}: ready.`);
      else toast.error(answer.error || `${act.title} did not work.`);
      if (answer.saved) await load();
    } catch (failure) {
      const reason = failure instanceof Error ? failure.message : "The module broke off.";
      setResult({ answer: { ok: false, error: reason }, act, at: Date.now() });
      if (!quiet) toast.error(reason);
    } finally {
      setRunning(null);
      onRan();
    }
  };

  /** The form's own button: the look first where there is one, else the action itself. */
  const submit = ({ act, preview }: AppForm, args: Record<string, unknown>) =>
    preview ? invoke(preview, argsFor(preview, args), { act, args }) : invoke(act, args);

  const opened = useRef("");
  const start =
    opensOn && app?.home?.action
      ? app.actions?.find((act) => act.name === app.home?.action && act.risk === "safe")
      : undefined;
  useEffect(() => {
    if (!start || opened.current === id) return;
    opened.current = id;
    return deferEffect(() => void invoke(start, {}, undefined, true));
  });

  const change = async (what: ModuleDataChange, said: string) => {
    setChanging(true);
    try {
      const answer = await safeCall(
        `modules:data:${id}`,
        () => desktopApi()?.changeModuleData?.(id, what),
        { fallback: null },
      );
      if (!answer?.ok) {
        toast.error(answer?.error || "The records could not be changed.");
        return;
      }
      toast.success(said);
      await load();
    } finally {
      setChanging(false);
    }
  };

  return {
    app,
    error,
    load,
    running,
    result,
    clearResult: () => setResult(null),
    submit,
    goOn: () => result?.next && invoke(result.next.act, result.next.args),
    changing,
    remove: (collection: string, key: string) =>
      change({ op: "remove", collection, key }, "Record removed."),
    clear: (collection: string, title: string) =>
      change({ op: "clear", collection }, `${title}: cleared.`),
  };
}

export type OpenModule = ReturnType<typeof useModuleApp>;
