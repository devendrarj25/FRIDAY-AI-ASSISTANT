/** Adds a step of any kind, with one line about what each kind does. */
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { STEP_FORMS, STEP_KINDS, type WorkflowStepKind } from "@/lib/friday/brain/workflow-model";
import { KIND_ICON } from "@/lib/friday/workflow-visual-model";
import { SMALL_BUTTON } from "../tools/tool-button";

export function AddStep({
  label,
  name = label,
  onAdd,
  disabled = false,
  main = false,
}: {
  label: string;
  /** What it adds to, for a screen reader. */
  name?: string;
  onAdd: (kind: WorkflowStepKind) => void;
  disabled?: boolean;
  main?: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant={main ? "outline" : "ghost"}
          className={SMALL_BUTTON}
          disabled={disabled}
          aria-label={name}
        >
          <Plus className="size-3" />
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 w-80 overflow-y-auto">
        {STEP_KINDS.map((kind) => {
          const Icon = KIND_ICON[kind];
          return (
            <DropdownMenuItem key={kind} className="items-start gap-2" onSelect={() => onAdd(kind)}>
              <Icon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block text-meta text-foreground">{STEP_FORMS[kind].label}</span>
                <span className="block text-note text-muted-foreground">
                  {STEP_FORMS[kind].summary}
                </span>
              </span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
