/** The times a to-do is usually moved to. Only those still ahead are offered. Pure. */
import { dayStart } from "@/lib/friday/task-view";

const HOUR = 3_600_000;

export function laterChoices(now: number): { key: string; label: string; at: number }[] {
  const at = (days: number, hour: number) => {
    const day = new Date(dayStart(now, days));
    day.setHours(hour, 0, 0, 0);
    return day.getTime();
  };
  const weekday = new Date(now).getDay();
  const inThreeHours = Math.ceil((now + 3 * HOUR) / HOUR) * HOUR;
  return [
    { key: "hours", label: "In 3 hours", at: inThreeHours },
    { key: "evening", label: "This evening", at: at(0, 18) },
    { key: "tomorrow", label: "Tomorrow morning", at: at(1, 9) },
    { key: "weekend", label: "Saturday", at: at((6 - weekday + 7) % 7 || 7, 10) },
    { key: "monday", label: "Monday", at: at((1 - weekday + 7) % 7 || 7, 9) },
    { key: "month", label: "In a month", at: at(30, 9) },
  ].filter((choice) => choice.at > now);
}
