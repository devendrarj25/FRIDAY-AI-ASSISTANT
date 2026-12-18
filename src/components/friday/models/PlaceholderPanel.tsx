import { EmptyState } from "@/components/friday/ui";
import { ModelPanel } from "./ModelPanel";

/**
 * The home of a block whose content is still being added. It carries the block's title (the same
 * text as its registry entry in model-sections.ts) and one honest line, so a tab never shows an
 * empty hole and never pretends a control exists. The component that replaces it owns the same
 * file name and block id.
 */
export function PlaceholderPanel({ id, title, note }: { id: string; title: string; note: string }) {
  return (
    <div data-block-placeholder={id}>
      <ModelPanel title={title}>
        <EmptyState title={note} />
      </ModelPanel>
    </div>
  );
}
