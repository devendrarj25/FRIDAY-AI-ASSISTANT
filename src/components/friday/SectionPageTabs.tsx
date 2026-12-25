/**
 * The one tab row of a page: its sections, each with an icon, an optional live count and a warning dot whose reason is
 * read out. `SectionPanel` is the panel the tabs point at, and `usePageSection` keeps the open section in the address
 * (`?section=`), so Back works and a notice can open it.
 */
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/friday/ui";
import type { SectionAddress } from "@/lib/friday/section-link";

/** What a tab shows beside its label: a live count, and a warning dot with the reason read out. */
export type SectionBadge = { count?: number; warning?: string };

type Sections<S extends string> = Pick<SectionAddress<S>, "path" | "sections" | "isSection">;

const prefixOf = (path: string) => path.slice(1).replace(/[^a-z0-9]+/gi, "-") || "home";

export function SectionPageTabs<S extends string>({
  address,
  value,
  onChange,
  icons = {},
  badges = {},
  label,
  hidden = [],
}: {
  address: Sections<S>;
  value: S;
  onChange: (section: S) => void;
  icons?: Partial<Record<S, LucideIcon>>;
  badges?: Partial<Record<S, SectionBadge>>;
  /** What the row is, for a screen reader ("Doctor sections"). */
  label: string;
  /** Sections this PC has nothing for: their tab is left out. */
  hidden?: readonly S[];
}) {
  const tabs: SectionTab[] = address.sections
    .filter((section) => !hidden.includes(section.key))
    .map((section) => {
      const badge = badges[section.key];
      const icon = icons[section.key];
      return {
        key: section.key,
        label: section.label,
        ...(icon ? { icon } : {}),
        ...(badge?.count !== undefined ? { count: badge.count } : {}),
        ...(badge?.warning ? { dot: badge.warning } : {}),
      };
    });
  return (
    <SectionTabs
      label={label}
      idPrefix={prefixOf(address.path)}
      tabs={tabs}
      value={value}
      onChange={(key) => {
        if (address.isSection(key)) onChange(key);
      }}
    />
  );
}

export function SectionPanel<S extends string>({
  address,
  value,
  children,
  className = "space-y-4",
}: {
  address: Pick<SectionAddress<S>, "path">;
  value: S;
  children: ReactNode;
  className?: string;
}) {
  const prefix = prefixOf(address.path);
  return (
    <div
      role="tabpanel"
      id={`${prefix}-panel`}
      aria-labelledby={`${prefix}-tab-${value}`}
      className={className}
    >
      {children}
    </div>
  );
}
