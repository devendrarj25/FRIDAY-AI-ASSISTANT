import {
  ArrowUpCircle,
  HardDrive,
  LayoutGrid,
  ListOrdered,
  MessageSquare,
  Plus,
  Power,
  Sparkles,
  Wrench,
} from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/friday/ui";
import {
  INSTALL_SECTIONS,
  isInstallSection,
  type InstallSection,
} from "@/lib/friday/installer-sections";

const ICONS = {
  overview: Sparkles,
  installed: HardDrive,
  updates: ArrowUpCircle,
  catalog: LayoutGrid,
  queue: ListOrdered,
  services: Power,
  own: Plus,
  maintenance: Wrench,
  ask: MessageSquare,
} as const satisfies Record<InstallSection, unknown>;

/** What a tab shows beside its label: a live count, and a warning dot with the reason read out. */
export type InstallTabBadge = { count?: number; warning?: string };

/** The one tab row of the Install Manager, on the shared SectionTabs (the same row the Models page uses). */
export function InstallTabs({
  value,
  onChange,
  badges = {},
}: {
  value: InstallSection;
  onChange: (section: InstallSection) => void;
  badges?: Partial<Record<InstallSection, InstallTabBadge>>;
}) {
  const tabs: SectionTab[] = INSTALL_SECTIONS.map((section) => {
    const badge = badges[section.key];
    return {
      key: section.key,
      label: section.label,
      icon: ICONS[section.key],
      ...(badge?.count !== undefined ? { count: badge.count } : {}),
      ...(badge?.warning ? { dot: badge.warning } : {}),
    };
  });
  return (
    <SectionTabs
      label="Install Manager sections"
      idPrefix="install"
      tabs={tabs}
      value={value}
      onChange={(key) => {
        if (isInstallSection(key)) onChange(key);
      }}
    />
  );
}
