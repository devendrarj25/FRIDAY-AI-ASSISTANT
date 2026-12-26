/**
 * The owner's switch of one trigger of a workflow, kept beside the workflow and not in it: a workflow that ships with
 * FRIDAY is never copied only to stop one of its schedules. The list every reader takes (the page, chat, the schedule
 * and the trigger watch) already carries these switches, so there is one truth about what may start.
 */
import { formerIdOf, listedId, shippedIdOf } from "./moved-ids";
import { readLocalState, restoreFromDisk, writeState } from "./persist";

const KEY = "friday.workflow-trigger-switches.v1";
// The FRIDAY folder is the store and the browser copy its cache: a new browser profile (a reinstall) reads it back.
restoreFromDisk(KEY, () => undefined);

type Switches = Record<string, Record<string, boolean>>;
/** In the row of his copy: its triggers were drawn anew, so the switches of the shipped one it stands for are not its own. */
const DRAWN = "drawn";
type Row = Record<string, unknown>;

const FIELDS = [
  "kind",
  "when",
  "folder",
  "pattern",
  "after",
  "below",
  "on",
  "minutes",
  "like",
  "contains",
  "minutesBefore",
  "matching",
  "say",
  "ref",
] as const;

/** What makes a trigger the one it is: its kind and what it listens for, never its own switch. Pure. */
export const triggerKey = (trigger: object): string =>
  FIELDS.map((field) => {
    const value = (trigger as Row)[field];
    return (Array.isArray(value) ? value.join(",") : String(value ?? "")).trim().toLowerCase();
  })
    .join("|")
    .replace(/\|+$/, "");

const read = (): Switches => {
  const stored = readLocalState<Switches>(KEY);
  return stored && typeof stored === "object" ? stored : {};
};

const isRow = (value: unknown): value is Row =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The listed items with the owner's trigger switches applied; the same list when he set none. */
export function withTriggerSwitches<T extends { id: string; tree: string }>(items: T[]): T[] {
  const switches = read();
  if (!Object.keys(switches).length) return items;
  const listed = new Set(items.map((item) => item.id));
  // Those he set for a shipped workflow count under the id it had before, and for his copy that stands in its place; an
  // item of his own keeps its own.
  const of = (id: string) => {
    const other = formerIdOf(id) || shippedIdOf(id);
    const counts = other && !switches[id]?.[DRAWN] && listedId(other, listed) === id;
    const before = counts ? switches[other] : undefined;
    return before || switches[id] ? { ...before, ...switches[id] } : undefined;
  };
  return items.map((item) => {
    const own = item.tree === "workflows" ? of(item.id) : undefined;
    if (!own) return item;
    const { triggers, schedule } = item as { triggers?: unknown; schedule?: unknown };
    const rows: unknown[] = Array.isArray(triggers) ? [...triggers] : [];
    // An older file has its schedule as one line; the switch needs it as a trigger.
    const line = typeof schedule === "string" ? schedule.trim() : "";
    const old = { kind: "schedule", when: line };
    if (
      line &&
      own[triggerKey(old)] !== undefined &&
      !rows.some((row) => isRow(row) && row["kind"] === "schedule" && row["when"] === line)
    )
      rows.unshift(old);
    return {
      ...item,
      triggers: rows.map((row) => {
        const on = isRow(row) ? own[triggerKey(row)] : undefined;
        if (on === undefined) return row;
        const { enabled: _enabled, ...rest } = row as Row;
        return on ? rest : { ...rest, enabled: false };
      }),
    };
  });
}

/** Every switch the owner set, for the backup file. */
export const triggerSwitches = (): Switches => read();

/** Takes the switches of a backup file over the ones here. Answers for how many workflows. */
export function restoreTriggerSwitches(value: unknown): number {
  const rows = Object.entries(isRow(value) ? value : {}).flatMap(([id, raw]) => {
    const own = Object.entries(isRow(raw) ? raw : {}).filter(
      (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
    );
    return id.startsWith("workflows/") && own.length
      ? [[id, Object.fromEntries(own)] as const]
      : [];
  });
  if (rows.length) writeState(KEY, { ...read(), ...Object.fromEntries(rows) });
  return rows.length;
}

export function setTriggerSwitch(id: string, trigger: object, on: boolean): void {
  const switches = read();
  writeState(KEY, { ...switches, [id]: { ...switches[id], [triggerKey(trigger)]: on } });
}

/** A workflow saved from the builder carries its triggers as they were drawn: the switches beside it are spent. */
export function clearTriggerSwitches(id: string): void {
  const switches = read();
  const gone = [id, formerIdOf(id)].filter((one) => switches[one]);
  const drawn = switches[shippedIdOf(id)] ? { [id]: { [DRAWN]: true } } : {};
  if (gone.length || Object.keys(drawn).length)
    writeState(KEY, {
      ...Object.fromEntries(Object.entries(switches).filter(([one]) => !gone.includes(one))),
      ...drawn,
    });
}
