/** A skill of that name is there already: replace it (its version is kept), keep both, or leave it. */
import { Button } from "@/components/ui/button";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import type { KeptSkill } from "@/lib/friday/self/skill-keep";
import { slugOf } from "./kept-skill";

export function KeepChoice({
  kept,
  busy,
  onReplace,
  onBoth,
  onCancel,
}: {
  kept: KeptSkill;
  busy: boolean;
  onReplace: () => void;
  onBoth: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-ctl border border-warning/40 bg-warning/10 px-3 py-2 text-xs"
    >
      <span className="min-w-0 flex-1 basis-60 break-words text-foreground">
        You already have a skill named {kept.name || slugOf(kept.id)}. Replace keeps the version you
        have, so you can go back.
      </span>
      <Button
        size="sm"
        variant="outline"
        className={SMALL_BUTTON}
        disabled={busy}
        onClick={onReplace}
      >
        Replace
      </Button>
      <Button size="sm" variant="outline" className={SMALL_BUTTON} disabled={busy} onClick={onBoth}>
        Keep both
      </Button>
      <Button size="sm" variant="ghost" className={SMALL_BUTTON} disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}
