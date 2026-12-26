/** The Run tab of a workflow: its inputs, a preview that changes nothing, the real run, and how it went. */
import { useState } from "react";
import { Eye, Loader2, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { WorkflowPackManifest } from "@/lib/friday/brain/workflow-forge";
import { flattenSteps, workSteps } from "@/lib/friday/brain/workflow-model";
import { InputFields } from "./InputFields";
import { RunView, type RunLinks } from "./RunView";
import type { WorkflowRuns } from "./use-workflow-runs";

const filled = (value: unknown) =>
  Array.isArray(value) ? value.length > 0 : value !== undefined && String(value).trim() !== "";

export function RunPanel({
  pack,
  runs,
  supported,
  links,
  draft = false,
}: {
  pack: WorkflowPackManifest;
  runs: WorkflowRuns;
  supported: boolean;
  links?: RunLinks;
  /** Not saved yet: it can be looked at, not run. */
  draft?: boolean;
}) {
  const specs = pack.inputs ?? [];
  const [values, setValues] = useState<Record<string, unknown>>({});
  const own = runs.started[pack.id];
  const run = runs.startedRun(pack.id);
  const going = [...runs.running, ...runs.waiting].find((row) => row.id === pack.id);
  const busy = own?.busy === true;
  const missing = specs.filter(
    (spec) => spec.required && !filled(values[spec.name] ?? spec.default),
  );
  const changes = flattenSteps(pack.steps).filter((step) => step.risk !== "safe").length;
  const nothing = !workSteps(pack.steps).length;
  const locked = !supported || busy || nothing;
  return (
    <div className="space-y-4">
      {specs.length ? (
        <InputFields specs={specs} values={values} onChange={setValues} disabled={busy} />
      ) : (
        <p className="text-note text-muted-foreground">It needs no values from you.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {draft ? null : (
          <Button
            id="tool-test-input"
            size="sm"
            disabled={locked || missing.length > 0}
            onClick={() => runs.start(pack, "real", values)}
          >
            {busy && own?.mode === "real" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Play className="size-4" />
            )}
            Run
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={locked}
          onClick={() => runs.start(pack, "preview", values, draft ? pack : undefined)}
        >
          {busy && own?.mode === "preview" ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Eye className="size-4" />
          )}
          Preview
        </Button>
        <span className="text-note text-muted-foreground">
          {nothing
            ? "It has only notes, so there is nothing to run."
            : missing.length
              ? `Fill in ${missing.map((spec) => spec.label).join(", ")} to run it.`
              : changes
                ? `Preview changes nothing. Run asks you once, with the exact list, before ${changes === 1 ? "its change" : `its ${changes} steps that change something`}.`
                : "It only reads. Preview changes nothing and tells nobody."}
        </span>
      </div>
      {run ? (
        <div className="rounded-ctl border border-primary/20 p-3">
          <RunView
            run={run}
            runs={runs}
            named={false}
            {...(links ? { links } : {})}
            actions={
              busy ? null : (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-note"
                  onClick={() => runs.forget(pack.id)}
                >
                  Clear
                </Button>
              )
            }
          />
        </div>
      ) : going ? (
        <div className="rounded-ctl border border-primary/20 p-3">
          <RunView run={going} runs={runs} named={false} {...(links ? { links } : {})} />
        </div>
      ) : busy ? (
        <p role="status" className="text-meta text-muted-foreground">
          Starting…
        </p>
      ) : null}
    </div>
  );
}
