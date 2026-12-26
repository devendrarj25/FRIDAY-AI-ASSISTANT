/** The first tab of a workflow: what it does, what it asks for, what starts it, and its steps as they run. */
import { Copy, Workflow as FlowIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { WorkflowPackManifest } from "@/lib/friday/brain/workflow-forge";
import { WorkflowFlow } from "../WorkflowFlow";
import type { CapabilityView } from "../capability/capability-model";
import { OverviewPanel } from "../capability/OverviewPanel";
import { SMALL_BUTTON } from "../tools/tool-button";
import { TriggerRows } from "./TriggerRows";

const POLICY = {
  skip: "A second start while it runs is left out.",
  wait: "A second start waits until the first is over.",
  restart: "A second start ends the first.",
} as const;
const NOTICE = {
  always: "You get one notice when it started by itself.",
  problems: "You hear of it only when something went wrong.",
  never: "It never tells you by itself; its runs are in Activity.",
} as const;

export function WorkflowOverview({
  row,
  pack,
  supported,
  onAsk,
  onCopy,
  onStudio,
  onChanged,
}: {
  row: CapabilityView;
  pack: WorkflowPackManifest;
  supported: boolean;
  onAsk: (phrase: string) => void;
  /** Opens it in the builder as a new workflow. */
  onCopy: () => void;
  onStudio: () => void;
  onChanged: () => unknown;
}) {
  const inputs = pack.inputs ?? [];
  return (
    <div className="space-y-4">
      <OverviewPanel row={row} onAsk={onAsk} />
      <section className="space-y-1.5">
        <h3 className="label-xs text-primary">What starts it</h3>
        <TriggerRows pack={pack} supported={supported} onChanged={onChanged} />
        <p className="text-note text-muted-foreground">
          {POLICY[pack.ifRunning ?? "skip"]} {NOTICE[pack.notify ?? "always"]}
        </p>
      </section>
      {inputs.length ? (
        <section className="space-y-1.5">
          <h3 className="label-xs text-primary">What it asks for</h3>
          <ul className="space-y-0.5 text-meta text-foreground">
            {inputs.map((input) => (
              <li key={input.name}>
                {input.label}
                <span className="text-note text-muted-foreground">
                  {" "}
                  · {input.type}
                  {input.required ? "" : " · optional"}
                  {input.default !== undefined && String(input.default)
                    ? ` · ${String(input.default)}`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <h3 className="label-xs mr-auto text-primary">Its steps</h3>
          <Button size="sm" variant="ghost" className={SMALL_BUTTON} onClick={onCopy}>
            <Copy className="size-3" />
            Use as a template
          </Button>
          <Button size="sm" variant="ghost" className={SMALL_BUTTON} onClick={onStudio}>
            <FlowIcon className="size-3" />
            Open in Flow Studio
          </Button>
        </div>
        <WorkflowFlow steps={pack.steps} />
        {pack.onFail?.length ? (
          <>
            <h3 className="label-xs text-primary">When it goes wrong</h3>
            <WorkflowFlow steps={pack.onFail} />
          </>
        ) : null}
      </section>
    </div>
  );
}
