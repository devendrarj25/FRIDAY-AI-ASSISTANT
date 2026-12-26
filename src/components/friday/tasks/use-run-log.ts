/** The one run log, every kind, with the names of its items; read again when main writes a line. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CAPABILITY_TREES } from "@/lib/friday/brain/capability-words";
import { toolRuns } from "@/lib/friday/brain/tool-forge";
import { deferEffect } from "@/lib/friday/defer-effect";
import { desktopApi, isDesktopApp, pluginFacts, type PluginFacts } from "@/lib/friday/desktop";
import { actionWords, type RunLine } from "@/lib/friday/tasks-activity";

/** The newest lines of each kind: a busy kind must not push the quiet ones out. Main answers at most 100 per read. */
const PER_KIND = 100;

/** Connected services write their calls to the same log. */
const LOGGED = [...CAPABILITY_TREES, "connectors"] as const;

type Bridge = {
  listCapabilities?: () => Promise<{ items?: { id: string; name: string }[] }>;
  onToolRunsChanged?: (listener: () => void) => () => void;
};
const bridge = () => desktopApi() as unknown as Bridge | null;

export type RunLog = {
  supported: boolean;
  /** Newest first; null while it is read. */
  runs: RunLine[] | null;
  error: string | null;
  reload: () => void;
  nameOf: (id: string) => string;
  /** What a line did, in plain words: the event a plugin heard ("FRIDAY starts"), the action of anything else. */
  actionOf: (id: string, action: string) => string;
};

/** "tools/data/pdf-desk" without its name: "pdf desk"; "connectors/mcp:files" is "files". */
const plainName = (id: string) =>
  (id.split("/").at(-1) ?? id).replace(/^mcp:/, "").replace(/[-_]+/g, " ");

export function useRunLog(active: boolean): RunLog {
  const supported = isDesktopApp();
  const [runs, setRuns] = useState<RunLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [facts, setFacts] = useState<PluginFacts | null>(null);
  const named = useRef(false);

  const load = useCallback(async () => {
    if (!supported) return;
    try {
      const parts = await Promise.all(LOGGED.map((kind) => toolRuns(kind, PER_KIND)));
      setRuns((parts.flat() as unknown as RunLine[]).sort((a, b) => b.at - a.at));
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The run log could not be read.");
    }
    if (named.current) return;
    try {
      setFacts(await pluginFacts());
      const listed = await bridge()?.listCapabilities?.();
      if (!listed?.items) return;
      named.current = true;
      setNames(new Map(listed.items.map((item) => [item.id, item.name])));
    } catch {
      /* the ids are shown instead */
    }
  }, [supported]);

  useEffect(() => (active ? deferEffect(() => void load()) : undefined), [active, load]);
  useEffect(() => {
    if (!active) return undefined;
    let timer: number | null = null;
    const off = bridge()?.onToolRunsChanged?.(() => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        void load();
      }, 400);
    });
    return () => {
      off?.();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [active, load]);

  const nameOf = useCallback((id: string) => names.get(id) ?? plainName(id), [names]);
  const actionOf = useCallback(
    (id: string, action: string) =>
      facts?.events.find((event) => event.hook === action)?.summary ?? actionWords(id, action),
    [facts],
  );
  return useMemo(
    () => ({ supported, runs, error, reload: () => void load(), nameOf, actionOf }),
    [supported, runs, error, load, nameOf, actionOf],
  );
}
