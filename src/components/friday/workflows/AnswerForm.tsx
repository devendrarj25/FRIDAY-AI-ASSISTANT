/** The question a run waits with: a yes and a no, or the fields it asks for. */
import { useState } from "react";
import { Check, Loader2, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SMALL_BUTTON } from "../tools/tool-button";
import { InputFields } from "./InputFields";
import type { RunFacts } from "./run-model";
import type { WorkflowRuns } from "./use-workflow-runs";

export function AnswerForm({ run, runs }: { run: RunFacts; runs: WorkflowRuns }) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const { waiting } = run;
  if (!waiting) return null;
  const { fields = [] } = waiting;
  const busy = runs.busy !== null;
  const sending = runs.busy === `${run.runId}:answer`;
  const wait = sending ? <Loader2 className="size-3 animate-spin" /> : null;
  return (
    <form
      aria-label={`Answer ${run.name}`}
      className="space-y-3 rounded-ctl border border-warning/40 bg-warning/5 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (fields.length) void runs.answer(run, values);
      }}
    >
      <p className="whitespace-pre-wrap break-words text-meta text-foreground">
        {waiting.question || "It needs an answer."}
      </p>
      {fields.length ? (
        <InputFields specs={fields} values={values} onChange={setValues} disabled={busy} />
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {fields.length ? (
          <>
            <Button type="submit" size="sm" className={SMALL_BUTTON} disabled={busy}>
              {wait ?? <Send className="size-3" />}
              Answer
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={busy}
              title="Ends this run"
              onClick={() => runs.answer(run, { declined: true })}
            >
              <X className="size-3" />
              No answer, end it
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              size="sm"
              className={SMALL_BUTTON}
              disabled={busy}
              onClick={() => runs.answer(run, { answer: true })}
            >
              {wait ?? <Check className="size-3" />}
              Yes
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={busy}
              onClick={() => runs.answer(run, { answer: false })}
            >
              <X className="size-3" />
              No
            </Button>
          </>
        )}
        {waiting.expiresAt ? (
          <span className="text-note text-muted-foreground">
            until {new Date(waiting.expiresAt).toLocaleString("en-GB")}
          </span>
        ) : null}
      </div>
    </form>
  );
}
