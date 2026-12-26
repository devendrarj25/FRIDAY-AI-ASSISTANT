/** What is wrong with the draft now: read live from the steps, and checked against what is installed on this PC. */
import { CheckCircle2, CircleAlert, Loader2 } from "lucide-react";
import type { StepProblem } from "@/lib/friday/brain/workflow-model";
import type { useInstalledCheck } from "./use-installed-check";

export function ProblemsPanel({
  problems,
  triggers,
  installed,
  canCheck,
  onOpen,
}: {
  problems: readonly StepProblem[];
  triggers: readonly string[];
  installed: ReturnType<typeof useInstalledCheck>;
  /** The desktop app can compare the steps with what is installed. */
  canCheck: boolean;
  onOpen: (id: string) => void;
}) {
  const own = problems.length + triggers.length;
  if (own)
    return (
      <section
        aria-label="Problems"
        className="space-y-1 rounded-ctl border border-destructive/40 bg-destructive/5 px-3 py-2"
      >
        <h3 className="label-xs text-destructive">
          {own} thing{own === 1 ? "" : "s"} to settle before it can be saved
        </h3>
        <ul className="space-y-0.5 text-meta text-foreground">
          {triggers.map((line) => (
            <li key={line}>{line}</li>
          ))}
          {problems.map((item) => (
            <li key={`${item.id}:${item.problem}`}>
              <button
                type="button"
                className="friday-btn rounded-ctl text-left hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                onClick={() => onOpen(item.id)}
              >
                <span className="text-primary">{item.label}</span>: {item.problem}
              </button>
            </li>
          ))}
        </ul>
      </section>
    );
  if (installed.failed.length)
    return (
      <section
        aria-label="Problems"
        className="space-y-1 rounded-ctl border border-warning/40 bg-warning/5 px-3 py-2"
      >
        <h3 className="label-xs flex items-center gap-1.5 text-warning">
          <CircleAlert className="size-3.5" aria-hidden="true" />
          Checked against this PC
        </h3>
        <ul className="space-y-0.5 text-meta text-foreground">
          {installed.failed.map((row) => (
            <li key={row.name} className="break-words">
              {row.name}: {row.detail}
            </li>
          ))}
        </ul>
      </section>
    );
  return (
    <p role="status" className="flex items-center gap-1.5 text-note text-muted-foreground">
      {canCheck && !installed.checked ? (
        <>
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          Checking it against this PC…
        </>
      ) : (
        <>
          <CheckCircle2 className="size-3.5 text-accent" aria-hidden="true" />
          {canCheck
            ? "No problem found, and everything it uses is on this PC."
            : "No problem found in the steps."}
        </>
      )}
    </p>
  );
}
