/**
 * What a capability page knows beyond the list: health, usage, reliability and the run log, read from main and kept live by
 * main's own broadcasts. No timer of its own: "5 min ago" moves on the shared one-second clock.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { toolRuns } from "@/lib/friday/brain/tool-forge";
import { desktopApi, onInstallerCatalogChanged, safeCall } from "@/lib/friday/desktop";
import { deferEffect } from "@/lib/friday/defer-effect";
import { onVisibleSecond } from "@/lib/friday/frame-clock";
import {
  normalizeHealth,
  normalizeReliability,
  normalizeUsage,
  usageFromRuns,
  type ToolHealth,
  type ToolRun,
} from "../tools/tool-model";
import type { CapabilityKind } from "./capability-model";

/** What a capability page asks main for beyond the list. Each may be missing on an older main. */
type CapabilityBridge = {
  toolHealth?: (force?: boolean) => Promise<unknown>;
  onToolHealthChanged?: (cb: (info: unknown) => void) => () => void;
  toolUsage?: () => Promise<unknown>;
  clearToolRuns?: () => Promise<{ ok?: boolean; error?: string } | null>;
  onToolRunsChanged?: (cb: (info: unknown) => void) => () => void;
};

export const capabilityBridge = () => desktopApi() as unknown as CapabilityBridge | null;

/** The browser's own online signal (no timer): an item that needs the network reads Offline while it is false. */
const onlineStore = {
  subscribe: (fn: () => void) => {
    window.addEventListener("online", fn);
    window.addEventListener("offline", fn);
    return () => {
      window.removeEventListener("online", fn);
      window.removeEventListener("offline", fn);
    };
  },
  get: () => (typeof navigator === "undefined" ? true : navigator.onLine !== false),
};

/** Lines of the run log one read asks for. */
const READ = 100;

/** `items` and `installedSignature` only say when to read again: a new list, or a program that arrived. */
export function useCapabilityLive(
  kind: CapabilityKind,
  supported: boolean,
  items: unknown,
  installedSignature: string,
) {
  const [health, setHealth] = useState<Record<string, ToolHealth>>({});
  const [usageRaw, setUsageRaw] = useState<unknown>(null);
  const [recent, setRecent] = useState<ToolRun[] | null>(null);
  const [recentError, setRecentError] = useState<string | null>(null);
  /** Raised when a run was journaled or the log was cleared: an open tool reads its own runs again. */
  const [runsVersion, setRunsVersion] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const online = useSyncExternalStore(onlineStore.subscribe, onlineStore.get, () => true);
  // "5 min ago" moves on the shared one-second clock and re-renders at most every 30 s.
  useEffect(() => onVisibleSecond((t) => setNow((prev) => (t - prev >= 30_000 ? t : prev))), []);

  const loadHealth = useCallback(async (force = false) => {
    const api = capabilityBridge();
    if (!api?.toolHealth) return;
    const result = await safeCall("toolpacks:health", () => api.toolHealth?.(force), {
      fallback: null,
    });
    if (result) setHealth(normalizeHealth(result));
  }, []);

  const loadUsage = useCallback(async () => {
    const api = capabilityBridge();
    if (!api?.toolUsage) return;
    setUsageRaw(await safeCall("toolpacks:usage", () => api.toolUsage?.(), { fallback: null }));
  }, []);

  const loadRuns = useCallback(async () => {
    if (!supported) return;
    try {
      // Every item of this kind (the tree's name); main keeps up to 100 lines per read. A line of another kind is left
      // out here too, for a log that does not know the kinds.
      const runs = (await toolRuns(kind, READ)) as unknown as ToolRun[];
      setRecent(runs.filter((run) => !/^[a-z]+\//.test(run.id) || run.id.startsWith(`${kind}/`)));
      setRecentError(null);
    } catch (failure) {
      setRecentError(failure instanceof Error ? failure.message : "The run log could not be read.");
    }
    await loadUsage();
  }, [kind, supported, loadUsage]);

  useEffect(() => deferEffect(() => void loadHealth()), [loadHealth, items, installedSignature]);
  useEffect(() => deferEffect(() => void loadRuns()), [loadRuns, items]);
  // A finished install, an update or a rescan changes what is on this PC: health reads again.
  useEffect(() => onInstallerCatalogChanged(() => void loadHealth()), [loadHealth]);
  // Main says when its health cache was cleared (an install, a scan, a catalogue change): read it again, live.
  useEffect(() => capabilityBridge()?.onToolHealthChanged?.(() => void loadHealth()), [loadHealth]);
  // A run from chat, voice, MCP or the Test box was journaled: Recent runs, Used, Runs today and an open tool's own
  // runs read again, at most once per burst (a plan's steps land together).
  useEffect(() => {
    let timer: number | null = null;
    const off = capabilityBridge()?.onToolRunsChanged?.(() => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        setRunsVersion((n) => n + 1);
        void loadRuns();
      }, 400);
    });
    return () => {
      off?.();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [loadRuns]);

  const usage = useMemo(
    () => normalizeUsage(usageRaw) ?? (recent ? usageFromRuns(recent, now) : null),
    [usageRaw, recent, now],
  );
  const reliability = useMemo(() => normalizeReliability(usageRaw), [usageRaw]);

  /** A run made on this page just ended, or the log was emptied here: everything that shows runs reads again. */
  const runsChanged = useCallback(() => {
    setRunsVersion((n) => n + 1);
    void loadRuns();
  }, [loadRuns]);

  /** Runs since midnight: null while the log was not read, "100+" when the read did not reach midnight. */
  const runsToday = useMemo(() => {
    if (!recent) return null;
    const { today } = usageFromRuns(recent, now);
    return today >= READ ? `${READ}+` : today;
  }, [recent, now]);

  return {
    health,
    runsToday,
    usage,
    reliability,
    recent,
    recentError,
    runsVersion,
    now,
    online,
    loadHealth,
    loadUsage,
    loadRuns,
    runsChanged,
  };
}
