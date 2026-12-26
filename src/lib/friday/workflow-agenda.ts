/**
 * What is coming up: the moments the workflows that are on will start by the clock, day by day. A workflow that runs many
 * times a day is one line with its first times, so a five-minute schedule never fills the list. Pure.
 */
import type { WorkflowPackManifest } from "./brain/workflow-forge";
import { nextRunOf } from "./self/workflow-schedule";

export type AgendaRow = {
  id: string;
  name: string;
  /** The first moments of that day, in order. */
  times: number[];
  /** It starts again that day after these. */
  more: boolean;
};
export type AgendaDay = { start: number; rows: AgendaRow[] };

const TIMES = 3;

const dayStart = (at: number, add = 0): number => {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() + add);
  return day.getTime();
};

/** The next `days` days, today first; a day nothing starts on is left out. */
export function agendaOf(
  packs: readonly WorkflowPackManifest[],
  now: number,
  options: { days?: number; paused?: (id: string) => boolean } = {},
): AgendaDay[] {
  const days = options.days ?? 7;
  const active = packs.filter((pack) => pack.enabled && !options.paused?.(pack.id));
  const out: AgendaDay[] = [];
  for (let index = 0; index < days; index += 1) {
    const start = dayStart(now, index);
    const end = dayStart(now, index + 1);
    const rows: AgendaRow[] = [];
    for (const pack of active) {
      const times: number[] = [];
      let at = nextRunOf(pack, index ? start - 1 : now);
      while (at !== null && at < end && times.length < TIMES) {
        times.push(at);
        at = nextRunOf(pack, at);
      }
      if (times.length)
        rows.push({ id: pack.id, name: pack.name, times, more: at !== null && at < end });
    }
    if (rows.length)
      out.push({
        start,
        rows: rows.sort((a, b) => a.times[0]! - b.times[0]! || a.name.localeCompare(b.name)),
      });
  }
  return out;
}

/** "Today", "Tomorrow", "Friday 1 January". Pure. */
export function dayName(start: number, now: number): string {
  if (start === dayStart(now)) return "Today";
  if (start === dayStart(now, 1)) return "Tomorrow";
  return new Date(start).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

export const clockOf = (at: number): string =>
  new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** The next start in few words: "14:30", "tomorrow 09:00", "Fri 1 Jan 09:00". Pure. */
export function whenOf(at: number, now: number): string {
  if (at < dayStart(now, 1)) return clockOf(at);
  if (at < dayStart(now, 2)) return `tomorrow ${clockOf(at)}`;
  const day = new Date(at).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  return `${day.replace(",", "")} ${clockOf(at)}`;
}
