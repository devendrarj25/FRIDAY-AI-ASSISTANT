import type { ReactNode } from "react";
import { SegmentedControl } from "@/components/friday/ui";
import {
  blocksFor,
  MODEL_SECTIONS,
  MODEL_VIEWS,
  type ModelSection,
} from "@/lib/friday/model-sections";
import { useModelsPage } from "./use-models-page";

/**
 * One tab, from the block registry: its sub-tabs, then the blocks of the open one. A tab file only says which
 * component is each block, so a new block is one registry entry and one line in its tab file.
 */
export function SectionBody({
  section,
  blocks,
}: {
  section: ModelSection;
  /** The component for every block id the registry lists for this tab. */
  blocks: Readonly<Record<string, ReactNode>>;
}) {
  const { view, setView } = useModelsPage();
  const tab = MODEL_SECTIONS.find((entry) => entry.key === section)!.label;
  return (
    <div className="space-y-3">
      <SegmentedControl
        label={`${tab}: what to show`}
        value={view}
        options={MODEL_VIEWS[section].map(({ key, label }) => ({ id: key, label }))}
        onChange={setView}
        className="flex flex-wrap"
      />
      {blocksFor(section, view).map((block) => (
        <div
          key={block.id}
          id={`models-block-${block.id}`}
          className="scroll-mt-4 focus-visible:outline-none"
        >
          {blocks[block.id]}
        </div>
      ))}
    </div>
  );
}
