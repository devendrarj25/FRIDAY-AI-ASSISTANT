import { Cpu, History, PackagePlus, Wrench } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/friday/ui";
import { TOOL_SECTIONS, isToolSection, type ToolSection } from "@/lib/friday/tool-sections";

const ICONS = {
  tools: Wrench,
  create: PackagePlus,
  activity: History,
  runtimes: Cpu,
} as const;

/** What a tab shows beside its label: a count, and a warning dot with the reason read out. */
export type ToolsTabBadge = { count?: number; warning?: string };

/** The one tab row of the Tools page: Tools, Add & create, Activity, Runtimes. */
export function ToolsTabs({
  value,
  onChange,
  badges = {},
}: {
  value: ToolSection;
  onChange: (section: ToolSection) => void;
  badges?: Partial<Record<ToolSection, ToolsTabBadge>>;
}) {
  const tabs: SectionTab[] = TOOL_SECTIONS.map(({ key, label }) => {
    const badge = badges[key];
    return {
      key,
      label,
      icon: ICONS[key],
      ...(badge?.count !== undefined ? { count: badge.count } : {}),
      ...(badge?.warning ? { dot: badge.warning } : {}),
    };
  });
  return (
    <SectionTabs
      label="Tools page sections"
      idPrefix="tools"
      tabs={tabs}
      value={value}
      onChange={(key) => {
        if (isToolSection(key)) onChange(key);
      }}
    />
  );
}
