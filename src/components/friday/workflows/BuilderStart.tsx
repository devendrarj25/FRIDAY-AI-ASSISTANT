/** Where a new workflow starts: a shape, an installed one, or a sentence for FRIDAY to write it from. */
import { useState } from "react";
import { Pencil, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HudPanel, LoadingState } from "@/components/friday/ui";
import type { WorkflowDraft, WorkflowPackManifest } from "@/lib/friday/brain/workflow-forge";
import { flattenSteps } from "@/lib/friday/brain/workflow-model";
import { describeTrigger } from "@/lib/friday/self/workflow-triggers";
import { WORKFLOW_TEMPLATES } from "@/lib/friday/workflow-templates";
import { SELECT_CLASS } from "../tools/tool-args";
import { draftOf } from "./pack-of";

const about = (draft: WorkflowDraft) => {
  const steps = flattenSteps(draft.steps).length;
  const trigger = draft.triggers?.[0];
  return `${steps} step${steps === 1 ? "" : "s"}, ${trigger ? describeTrigger(trigger) : "when you run it"}`;
};

export function BuilderStart({
  packs,
  loading,
  onDraft,
  onAskFriday,
}: {
  packs: readonly WorkflowPackManifest[];
  loading: boolean;
  onDraft: (draft: WorkflowDraft, unsaved: boolean) => void;
  /** Opens "Add & create", where FRIDAY writes one from a sentence. */
  onAskFriday: () => void;
}) {
  const [picked, setPicked] = useState("");
  const pack = packs.find((row) => row.id === picked);
  const sorted = [...packs].sort((a, b) => a.name.localeCompare(b.name));
  const groups = [
    { label: "Recommended", rows: sorted.filter((row) => row.recommended) },
    { label: "All others", rows: sorted.filter((row) => !row.recommended) },
  ].filter((group) => group.rows.length);
  return (
    <HudPanel
      title="Builder"
      icon={Pencil}
      hint="nothing is saved until you press Save"
      actions={
        <Button size="sm" variant="outline" className="h-7 px-2 text-note" onClick={onAskFriday}>
          <Sparkles className="size-3.5" />
          Let FRIDAY write one
        </Button>
      }
    >
      <div className="space-y-4">
        <section className="space-y-2">
          <h3 className="label-xs text-primary">Start from a template</h3>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {WORKFLOW_TEMPLATES.map((template) => (
              <button
                key={template.id}
                type="button"
                className="friday-btn rounded-ctl border border-primary/25 bg-surface px-3 py-2 text-left transition-colors hover:border-primary/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                onClick={() => onDraft(structuredClone(template.draft), true)}
              >
                <span className="block text-meta font-medium text-foreground">{template.name}</span>
                <span className="block text-note text-muted-foreground">{template.summary}</span>
                <span className="mt-1 block text-note text-primary">{about(template.draft)}</span>
              </button>
            ))}
          </div>
        </section>
        <section className="space-y-2">
          <h3 className="label-xs text-primary">Or open one you have</h3>
          {loading ? (
            <LoadingState label="Reading your workflows…" rows={1} />
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Installed workflow"
                value={picked}
                className={`${SELECT_CLASS} min-w-[14rem] max-w-full`}
                onChange={(event) => setPicked(event.target.value)}
              >
                <option value="">
                  {packs.length ? "Pick a workflow…" : "No workflow is installed"}
                </option>
                {groups.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.rows.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <Button
                size="sm"
                className="h-8"
                disabled={!pack}
                title={pack ? undefined : "Pick a workflow first"}
                onClick={() => pack && onDraft(draftOf(pack), false)}
              >
                Edit it
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-8"
                disabled={!pack}
                title={pack ? undefined : "Pick a workflow first"}
                onClick={() => pack && onDraft(draftOf(pack, true), true)}
              >
                Use it as a template
              </Button>
              {pack ? (
                <span className="text-note text-muted-foreground">
                  {about(draftOf(pack))}
                  {pack.origin === "app"
                    ? ". It ships with FRIDAY: your changes are saved as a copy of your own."
                    : ""}
                </span>
              ) : null}
            </div>
          )}
        </section>
      </div>
    </HudPanel>
  );
}
