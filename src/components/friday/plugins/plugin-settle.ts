/** What waits for the owner on the Plugins page beyond what every capability page finds, one line per thing. */
import type { Page } from "@/components/friday/capability/capability-config";
import type { SettleItem } from "@/components/friday/capability/SettleStrip";
import { senseSwitch } from "@/lib/friday/senses";
import { missingSenses } from "./plugin-model";
import type { PluginsLive } from "./use-plugins-live";

/** More plugins than this that wait for the same yes are one line, which opens the list of them. */
const ONE_BY_ONE = 2;

const named = (names: string[]) =>
  names.length > 2
    ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`
    : names.join(" and ");

export function settlePlugins(page: Page<PluginsLive>): SettleItem[] {
  const { list, facts, toggles, allow, setSense, working, latest } = page.extra;
  const on = list.filter((plugin) => plugin.enabled);
  const silent = on.filter((plugin) => plugin.needsGrant);
  const waiting: SettleItem[] =
    silent.length > ONE_BY_ONE
      ? [
          {
            id: "grant:all",
            text: `${silent.length} plugins are on but silent: you have not allowed what they ask for`,
            detail: silent.map((plugin) => plugin.name).join("\n"),
            tone: "warning",
            action: { label: "See what they ask", run: () => page.extra.showEvents("yes") },
          },
        ]
      : silent.map((plugin) => ({
          id: `grant:${plugin.id}`,
          text: `${plugin.name} is on but silent: you have not allowed what it asks for`,
          detail: (plugin.permissionInfo ?? [])
            .map((p) => `${p.label}: it ${p.meaning}`)
            .join("\n"),
          tone: "warning" as const,
          action: {
            label: "Allow…",
            busy: working(`grant:${plugin.id}`),
            run: () => void allow(plugin.id, true),
          },
          why: () => page.openItem(plugin.id),
        }));
  // One switch often serves several plugins, so it is one line.
  const bySense = new Map<string, string[]>();
  for (const plugin of on)
    if (!plugin.needsGrant)
      for (const sense of missingSenses(plugin, facts, toggles))
        bySense.set(sense, [...(bySense.get(sense) ?? []), plugin.name]);
  const senses = [...bySense].map(([sense, names]) => ({
    id: `sense:${sense}`,
    text: `${named(names)} ${names.length === 1 ? "needs" : "need"} the ${senseSwitch(sense)?.label ?? sense} switch`,
    detail: senseSwitch(sense)?.hint ?? "",
    tone: "warning" as const,
    action: { label: "Turn on", run: () => setSense(sense, true) },
    why: () => page.extra.showEvents("events"),
  }));
  const paused = on
    .filter((plugin) => plugin.paused)
    .map((plugin) => ({
      id: `rest:${plugin.id}`,
      text: `${plugin.name} failed again and again, so its events rest for half an hour`,
      detail: plugin.error ?? "",
      tone: "warning" as const,
      action: { label: "See runs", run: () => page.openItem(plugin.id, "runs") },
    }));
  const updates = Object.entries(latest).flatMap(([id, version]) => {
    const row = page.byId.get(id);
    return row
      ? [
          {
            id: `update:${id}`,
            text: `${row.name} v${version} is at its source`,
            tone: "warning" as const,
            action: { label: "See the update", run: () => page.openItem(id, "versions") },
          },
        ]
      : [];
  });
  return [...waiting, ...senses, ...paused, ...updates];
}
