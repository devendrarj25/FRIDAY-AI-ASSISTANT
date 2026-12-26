/** How the notification list reads its rows: which ones a filter shows, and equal alerts as one row. Pure. */
import type { Notification } from "./notifications";

export type NoticeFilter = "all" | "needs" | "errors";

/** "Needs you" is what waits for the owner: a decision, a warning or a failure. */
export function matchesNotice(item: Pick<Notification, "level">, filter: NoticeFilter): boolean {
  if (filter === "errors") return item.level === "error";
  if (filter === "needs")
    return item.level === "action" || item.level === "warn" || item.level === "error";
  return true;
}

/** Numbers and addresses change between two copies of one alert; the words do not. */
const sameWords = (value: string) => value.replace(/\d[\d.:]*/g, "#").trim();

export type NoticeGroup = {
  /** The newest of the equal alerts: the one the row shows. */
  item: Notification;
  /** Every alert behind the row, the newest first. */
  ids: string[];
};

/** Alerts that say the same thing (source, title and detail, numbers aside) are one row, in the list's own order. */
export function groupNotices(items: readonly Notification[]): NoticeGroup[] {
  const groups = new Map<string, NoticeGroup>();
  for (const item of items) {
    const key = [item.source, item.level, sameWords(item.title), sameWords(item.detail)].join("\n");
    const held = groups.get(key);
    if (held) held.ids.push(item.id);
    else groups.set(key, { item, ids: [item.id] });
  }
  return [...groups.values()];
}
