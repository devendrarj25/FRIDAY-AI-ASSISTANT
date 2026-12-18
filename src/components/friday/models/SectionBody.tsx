import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { blocksFor, type ModelSection } from "@/lib/friday/model-sections";
import { ManageGroup } from "./ManageGroup";
import { useModelsPage } from "./use-models-page";

/**
 * One tab, from the block registry: its Daily blocks first and always open, then the Manage
 * blocks as closed accordions. A tab file only says which component is each block, so a new
 * block is one registry entry and one line in its tab file.
 */
export function SectionBody({
  section,
  blocks,
}: {
  section: ModelSection;
  /** The component for every block id the registry lists for this tab. */
  blocks: Readonly<Record<string, ReactNode>>;
}) {
  const page = useModelsPage();
  const daily = blocksFor(section, "daily");
  const manage = blocksFor(section, "manage");
  return (
    <div className="space-y-4">
      {daily.map((block) => (
        <div key={block.id} id={`models-block-${block.id}`} className="scroll-mt-4">
          {blocks[block.id]}
        </div>
      ))}
      {manage.length > 0 ? (
        <div className="space-y-3 border-t border-primary/15 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base text-primary">Manage</h2>
            <Badge variant="outline" className="label-xs">
              {manage.length} more
            </Badge>
            <p className="text-meta text-muted-foreground">
              Used now and then. Closed until you open one.
            </p>
          </div>
          {manage.map((block) => (
            <ManageGroup
              key={block.id}
              id={block.id}
              title={block.title}
              summary={block.summary(page.summary)}
              open={page.isBlockOpen(block)}
              onOpenChange={(open) => page.setBlockOpen(block.id, open)}
            >
              {blocks[block.id]}
            </ManageGroup>
          ))}
        </div>
      ) : null}
    </div>
  );
}
