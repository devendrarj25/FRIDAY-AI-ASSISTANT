/**
 * What the Plugins page knows beyond the list: what each plugin asks for and hears, the one table of events and
 * permissions, and the notes. Read from main, again when the list changes or a plugin writes a new note; no timer.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearch } from "@tanstack/react-router";
import { toast } from "sonner";
import type { CapabilityPageState } from "@/components/friday/capability/use-capability-page";
import { deferEffect } from "@/lib/friday/defer-effect";
import {
  checkPluginUpdates,
  desktopApi,
  grantPlugin,
  invokePlugin,
  listPlugins,
  pluginFacts,
  pluginInsights,
  safeCall,
  type DesktopPlugin,
  type PluginFacts,
  type PluginInsight,
} from "@/lib/friday/desktop";
import { preferences } from "@/lib/friday/preferences";
import { senseSwitch } from "@/lib/friday/senses";
import { usePreferences } from "@/lib/friday/use-preferences";
import { answerWords } from "./plugin-model";

type PluginEvents = {
  onPluginEvent?: (cb: (message: { event?: string } | null) => void) => () => void;
};

/** What a button of a note did, shown on the note itself. */
export interface CardAnswer {
  ok: boolean;
  text: string;
}

/** The three parts of Events and permissions, each a tab of its own (`?section=events&part=`). */
const EVENTS_PARTS = ["yes", "events", "permissions"] as const;
export type EventsPart = (typeof EVENTS_PARTS)[number];

export function usePluginsLive(page: CapabilityPageState) {
  const { supported, rows, refresh, runsVersion, openRow } = page;
  const { toggles } = usePreferences();
  const [plugins, setPlugins] = useState<ReadonlyMap<string, DesktopPlugin> | null>(null);
  const [facts, setFacts] = useState<PluginFacts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<PluginInsight[] | null>(null);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [latest, setLatest] = useState<Readonly<Record<string, string>>>({});
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [answers, setAnswers] = useState<Readonly<Record<string, CardAnswer>>>({});

  const [eventsPart, setEventsPart] = useState<EventsPart>("yes");
  // A link to one part is applied once, while rendering; the page then takes it out of the address.
  const { part } = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as { part?: string };
  const [linked, setLinked] = useState<string | undefined>();
  if (linked !== part) {
    setLinked(part);
    const named = EVENTS_PARTS.find((key) => key === part);
    if (named) setEventsPart(named);
  }

  const load = useCallback(async () => {
    if (!supported) return;
    try {
      const [listed, table] = await Promise.all([listPlugins(), pluginFacts()]);
      setPlugins(new Map(listed.map((plugin) => [plugin.id, plugin])));
      setFacts(table.ok ? table : null);
      setError(table.ok ? null : "FRIDAY did not say which events and permissions there are.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The plugins could not be read.");
    }
  }, [supported]);
  const loadNotes = useCallback(async () => {
    if (!supported) return;
    try {
      setNotes(await pluginInsights());
      setNotesError(null);
    } catch (failure) {
      setNotesError(failure instanceof Error ? failure.message : "The notes could not be read.");
    }
  }, [supported]);

  // `rows` is a new list after every change main tells of (a switch, an install, a yes).
  useEffect(() => deferEffect(() => void load()), [load, rows]);
  useEffect(() => deferEffect(() => void loadNotes()), [loadNotes, rows, runsVersion]);
  useEffect(
    () =>
      (desktopApi() as unknown as PluginEvents | null)?.onPluginEvent?.((message) => {
        if (message?.event === "plugins:notes-changed") void loadNotes();
      }),
    [loadNotes],
  );

  // Whether the open plugin has settings: only its manifest knows, and main reads it.
  const [settingsOf, setSettingsOf] = useState("");
  const openId = openRow?.id ?? "";
  useEffect(() => {
    if (!openId) return;
    let live = true;
    void safeCall(
      `toolpacks:pack-settings:${openId}`,
      () => desktopApi()?.toolPackSettings?.(openId),
      { fallback: null },
    ).then((found) => {
      if (live && found?.ok && found.fields.length + found.secrets.length > 0)
        setSettingsOf(openId);
    });
    return () => {
      live = false;
    };
  }, [openId]);

  const hold = async (key: string, job: () => Promise<unknown>) => {
    setBusy((now) => new Set(now).add(key));
    try {
      await job();
    } finally {
      setBusy((now) => {
        const next = new Set(now);
        next.delete(key);
        return next;
      });
    }
  };

  /** Main shows the owner what the plugin wants and takes his yes; false takes a yes back. */
  const allow = (id: string, allowed: boolean) =>
    hold(`grant:${id}`, async () => {
      const name = plugins?.get(id)?.name ?? id;
      const done = (await grantPlugin(id, allowed)) as {
        ok: boolean;
        declined?: boolean;
        error?: string;
      };
      if (!done.ok) {
        if (done.declined) toast.message(`Nothing changed: ${name} stays silent.`);
        else toast.error(done.error || "That could not be saved.");
        return;
      }
      toast.success(
        allowed ? `${name} may work now.` : `${name} gets no more until you allow it again.`,
      );
      await refresh();
    });

  /** A sense switch, the same one Settings has. */
  const setSense = (toggle: string, on: boolean) => {
    preferences.setToggle(toggle, on);
    toast.success(`${senseSwitch(toggle)?.label ?? toggle} is ${on ? "on" : "off"}.`);
  };

  /** A button of a note: a command of its plugin, through the one gate. */
  const press = (note: PluginInsight, action: NonNullable<PluginInsight["actions"]>[number]) =>
    hold(`card:${note.id}`, async () => {
      const said = (answer: CardAnswer) => setAnswers((all) => ({ ...all, [note.id]: answer }));
      try {
        const done = await invokePlugin(note.id, action.command, action.args);
        if (done.ok)
          said({
            ok: true,
            text: answerWords((done as { result?: unknown }).result) || `${action.label}: done.`,
          });
        else said({ ok: false, text: done.error || "That did not work." });
      } catch (failure) {
        said({
          ok: false,
          text: failure instanceof Error ? failure.message : "That did not work.",
        });
      }
      await loadNotes();
    });

  /** Asks the source of every added plugin for a newer version. */
  const checkUpdates = async () => {
    setChecking(true);
    try {
      const result = await checkPluginUpdates();
      if (!result.ok) {
        toast.error(result.error || "Could not check for plugin updates.", {
          action: { label: "Retry", onClick: () => void checkUpdates() },
        });
        return;
      }
      const found = Object.fromEntries(
        (result.plugins ?? [])
          .filter((plugin) => plugin.updateAvailable && plugin.latest)
          .map((plugin) => [plugin.id, String(plugin.latest)]),
      );
      setLatest(found);
      const count = Object.keys(found).length;
      const asked = (result.plugins ?? []).filter((plugin) => plugin.github).length;
      if (count) toast.info(`${count} ${count === 1 ? "plugin has" : "plugins have"} an update.`);
      else
        toast.success(
          asked
            ? "Checked: no plugin has a newer version at its source."
            : "Built-in plugins come with FRIDAY's own updates, and no plugin of yours has a source to ask.",
        );
    } catch (failure) {
      toast.error(
        failure instanceof Error ? failure.message : "Could not check for plugin updates.",
        { action: { label: "Retry", onClick: () => void checkUpdates() } },
      );
    } finally {
      setChecking(false);
    }
  };

  const list = useMemo(() => [...(plugins?.values() ?? [])], [plugins]);
  return {
    /** Null until they were read once. */
    plugins,
    list,
    facts,
    error,
    load,
    notes,
    notesError,
    loadNotes,
    toggles,
    /** The open plugin, when it has settings. */
    settingsOf,
    /** The open part of Events and permissions, and the way to one from anywhere on the page. */
    eventsPart,
    showEvents: (next: EventsPart) => {
      setEventsPart(next);
      page.setSection("events");
    },
    allow,
    setSense,
    press,
    answers,
    working: (key: string) => busy.has(key),
    latest,
    checking,
    checkUpdates,
  };
}

export type PluginsLive = ReturnType<typeof usePluginsLive>;
