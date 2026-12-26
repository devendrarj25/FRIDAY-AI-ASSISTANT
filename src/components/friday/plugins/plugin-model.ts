/** What the Plugins page says about a plugin, read from what main lists of it. Everything here is pure. */
import type {
  DesktopPlugin,
  PluginEvent,
  PluginFacts,
  PluginInsight,
  PluginPermission,
} from "@/lib/friday/desktop";
import { permissionLines } from "@/components/friday/tools/tool-model";

export type Toggles = Readonly<Record<string, boolean>>;

/** An event in the owner's words ("You copied text"); its own name when this FRIDAY does not know it. */
export const eventWords = (facts: PluginFacts | null, hook: string): string =>
  facts?.events.find((event) => event.hook === hook)?.summary ?? hook;

/** The sense switches this plugin's events need and that are off now, each once. */
export function missingSenses(
  plugin: Pick<DesktopPlugin, "hooks">,
  facts: PluginFacts | null,
  toggles: Toggles,
): string[] {
  const senses = plugin.hooks.flatMap(
    (hook) => facts?.events.find((event) => event.hook === hook)?.sense ?? [],
  );
  return [...new Set(senses)].filter((sense) => toggles[sense] !== true);
}

/**
 * What a plugin may do, by its own buttons and words and not by the plugin as one thing: one that watches quietly can
 * still have a button that writes. Pure.
 */
export function pluginMayDo(
  plugin: Pick<DesktopPlugin, "permissions" | "toolInfo" | "commandInfo" | "uses">,
): string[] {
  const doors = [...(plugin.toolInfo ?? []), ...(plugin.commandInfo ?? [])];
  return [
    ...permissionLines({
      permissions: plugin.permissions,
      actions: doors.map((door) => ({ name: door.label, risk: door.risk })),
    }),
    ...(plugin.uses?.length
      ? [
          `May ask for ${plugin.uses.length} of FRIDAY's tools; one that changes something asks you itself.`,
        ]
      : []),
  ];
}

export interface EventRow extends PluginEvent {
  hearers: DesktopPlugin[];
  /** Null: this event needs no switch. */
  switchedOn: boolean | null;
}

/** Every event with the plugins that hear it, the ones that are heard first. */
export function eventRows(
  facts: PluginFacts | null,
  plugins: readonly DesktopPlugin[],
  toggles: Toggles,
): EventRow[] {
  const rows = (facts?.events ?? []).map((event) => ({
    ...event,
    hearers: plugins.filter((plugin) => plugin.hooks.includes(event.hook)),
    switchedOn: event.sense ? toggles[event.sense] === true : null,
  }));
  return [
    ...rows.filter((row) => row.hearers.length),
    ...rows.filter((row) => !row.hearers.length),
  ];
}

export interface PermissionRow extends PluginPermission {
  askers: DesktopPlugin[];
}

/** Every permission a plugin can ask for, and any word it asks for that FRIDAY does not know, with who asks. */
export function permissionRows(
  facts: PluginFacts | null,
  plugins: readonly DesktopPlugin[],
): PermissionRow[] {
  const known = new Map((facts?.permissions ?? []).map((entry) => [entry.name, entry]));
  for (const plugin of plugins)
    for (const entry of plugin.permissionInfo ?? [])
      if (!known.has(entry.name)) known.set(entry.name, entry);
  const rows = [...known.values()].map((entry) => ({
    ...entry,
    askers: plugins.filter((plugin) => plugin.permissions.includes(entry.name)),
  }));
  return [...rows.filter((row) => row.askers.length), ...rows.filter((row) => !row.askers.length)];
}

export type NoteFilter = "all" | "warn" | "good" | "info";

export const NOTE_LABEL: Record<PluginInsight["level"], string> = {
  warn: "Look at this",
  good: "Good",
  info: "Info",
};

export const noteTone = (level: PluginInsight["level"]) =>
  level === "warn" ? "destructive" : level === "good" ? "accent" : "muted";

const LOOK_FIRST: Record<PluginInsight["level"], number> = { warn: 0, good: 1, info: 1 };

/**
 * The notes a filter shows; the search reads the plugin's name, the title and the text. What needs a look comes first,
 * then by name: a card never jumps away because its own button made it newer.
 */
export function shownNotes(
  notes: readonly PluginInsight[],
  filter: string,
  query: string,
): PluginInsight[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const kept = notes.filter((note) => {
    if (filter !== "all" && note.level !== filter) return false;
    const text = `${note.name} ${note.title} ${note.text}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return kept.sort(
    (a, b) => LOOK_FIRST[a.level] - LOOK_FIRST[b.level] || a.name.localeCompare(b.name),
  );
}

/** "freeGb" and "free_gb" as words: a number of a note names itself. */
export const metricLabel = (key: string): string =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase();

const DAY: Record<string, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

/** One time a plugin set for itself: "at 08:00 on Monday and Friday", "every 60 minutes". */
export function timeWords(entry: Record<string, unknown>): string {
  if (Number(entry["everyMinutes"]) > 0) {
    const minutes = Number(entry["everyMinutes"]);
    return minutes % 60 === 0
      ? minutes === 60
        ? "every hour"
        : `every ${minutes / 60} hours`
      : `every ${minutes} minutes`;
  }
  const days = (Array.isArray(entry["days"]) ? entry["days"] : []).map(
    (day) => DAY[String(day).toLowerCase().slice(0, 3)] ?? String(day),
  );
  const on = days.length
    ? ` on ${days.length > 1 ? `${days.slice(0, -1).join(", ")} and ${days.at(-1)}` : days[0]}`
    : " every day";
  return entry["at"] ? `at ${String(entry["at"])}${on}` : "at a time it sets itself";
}

/** The answer of a run as short words: what the plugin said, else its data. */
export function answerWords(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "object") return String(value);
  const said = value as Record<string, unknown>;
  for (const key of ["answer", "message", "text", "summary", "note"])
    if (typeof said[key] === "string" && said[key]) return said[key];
  return "";
}
