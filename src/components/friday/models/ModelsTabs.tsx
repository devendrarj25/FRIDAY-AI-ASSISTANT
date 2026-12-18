import { Cloud, HardDrive, MessageSquare, Scale, Volume2 } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/friday/ui";
import { MODEL_SECTIONS, isModelSection, type ModelSection } from "@/lib/friday/model-sections";

const ICONS = {
  chat: MessageSquare,
  voice: Volume2,
  local: HardDrive,
  cloud: Cloud,
  limits: Scale,
} as const;

/** What a tab shows beside its label: a count, and a warning dot with the reason read out. */
export type ModelsTabBadge = { count?: number; warning?: string };

/** The one tab row of the Models page: Chat, Voice, Local, Cloud, Limits. */
export function ModelsTabs({
  value,
  onChange,
  badges = {},
}: {
  value: ModelSection;
  onChange: (section: ModelSection) => void;
  badges?: Partial<Record<ModelSection, ModelsTabBadge>>;
}) {
  const tabs: SectionTab[] = MODEL_SECTIONS.map((section) => {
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
      label="Models"
      idPrefix="models"
      tabs={tabs}
      value={value}
      onChange={(key) => {
        if (isModelSection(key)) onChange(key);
      }}
    />
  );
}
