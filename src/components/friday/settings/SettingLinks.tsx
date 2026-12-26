/** Where a setting that is not on this page lives: one line with a link to each. */
import { Link } from "@tanstack/react-router";
import { SETTINGS_ADDRESS, settingId, type SettingsPlace } from "@/lib/friday/settings-sections";
import type { NavPath } from "@/lib/friday/navigation";

export type SettingLinkItem = { label: string } & (
  | (Omit<SettingsPlace, "find"> & {
      /** The setting's own label, when the link says something else. */ setting?: string;
    })
  | { to: NavPath; search?: Record<string, string> }
);

const target = (item: SettingLinkItem) =>
  "to" in item
    ? { to: item.to, ...(item.search ? { search: item.search } : {}) }
    : SETTINGS_ADDRESS.link({
        section: item.section,
        tab: item.tab,
        ...(item.setting ? { find: settingId(item.setting) } : {}),
      });

export function SettingLinks({ lead, items }: { lead: string; items: readonly SettingLinkItem[] }) {
  return (
    <p className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-note text-muted-foreground">
      <span>{lead}</span>
      {items.map((item) => (
        <Link
          key={item.label}
          {...(target(item) as { to: NavPath })}
          className="rounded-ctl text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {item.label}
        </Link>
      ))}
    </p>
  );
}
