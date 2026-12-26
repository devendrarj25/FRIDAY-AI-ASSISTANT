/**
 * The ready lists of the to-do list (GST and tax, home bills, a tender, salary, travel …). One file holds them for the
 * page and for the task-planner toolkit: tools/productivity/task-planner/lib/ready-lists.json.
 */
import lists from "../../../tools/productivity/task-planner/lib/ready-lists.json";
import { personalDesk, type DeskTask, type TaskPriority } from "./personal-desk";
import { readTaskLine } from "./task-words";

export type ReadyItem = {
  title: string;
  /** "every month on the 7th 11 am", "tomorrow 11 am"; none for no date. */
  when?: string;
  priority?: TaskPriority;
  estimateMin?: number;
  steps?: string[];
};
export type ReadyList = {
  id: string;
  name: string;
  also: string[];
  about: string;
  list: string;
  items: ReadyItem[];
};

export const READY_LISTS = lists as ReadyList[];

/** The one ready list the words mean, by its name or another word for it; null when none or more than one does. Pure. */
export function readyListOf(words: string): ReadyList | null {
  const said = words.trim().toLowerCase();
  if (!said) return null;
  const exact = READY_LISTS.find((entry) => entry.id === said || entry.name.toLowerCase() === said);
  if (exact) return exact;
  const near = READY_LISTS.filter(
    (entry) =>
      entry.name.toLowerCase().includes(said) || entry.also.some((word) => said.includes(word)),
  );
  return near.length === 1 ? near[0]! : null;
}

/** Its tasks that are not open on the list already. Pure. */
export const missingOf = (entry: ReadyList, tasks: readonly DeskTask[]): ReadyItem[] => {
  const have = new Set(
    tasks.filter((task) => !task.done && task.list === entry.list).map((task) => task.title),
  );
  return entry.items.filter((item) => !have.has(item.title));
};

/** Puts what is missing of a ready list on the to-do list, in its order. */
export function startReadyList(entry: ReadyList, now = Date.now()): DeskTask[] {
  const items = missingOf(entry, personalDesk.getSnapshot().tasks);
  return [...items]
    .reverse()
    .map((item) => {
      const when = item.when ? readTaskLine(item.when, now) : null;
      return personalDesk.add(item.title, when?.dueAt ?? null, {
        list: entry.list,
        priority: item.priority ?? "normal",
        estimateMin: item.estimateMin ?? null,
        repeat: when?.repeat ?? null,
        steps: (item.steps ?? []).map((title, index) => ({
          id: `step-${now.toString(36)}-${index}`,
          title,
          done: false,
        })),
      });
    })
    .reverse();
}
