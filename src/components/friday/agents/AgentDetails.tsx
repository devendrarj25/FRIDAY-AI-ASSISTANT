/** The tabs of an open agent that only agents have: what it is for and how it works, running and checking it, what it remembers, and the owner's own choices for it. */
import { useId, useState } from "react";
import { FolderOpen, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, StatusPill } from "@/components/friday/ui";
import type { CapabilityView } from "@/components/friday/capability/capability-model";
import { CheckPanel } from "@/components/friday/capability/CheckPanel";
import type { CheckLine } from "@/components/friday/capability/check-item";
import { OverviewPanel } from "@/components/friday/capability/OverviewPanel";
import { PackSettingsFields } from "@/components/friday/capability/PackSettingsFields";
import type { AgentSpec } from "@/lib/friday/agent-runtime";
import { pickFolder } from "@/lib/friday/desktop";
import { agentMemory } from "@/lib/friday/self/agent-memory";
import { describeSchedule } from "@/lib/friday/self/workflow-schedule";
import { relativeTime } from "../tools/tool-model";
import { KIND_LABEL, mayBeCopied, memorySpace, partLabel, partTree } from "./agent-view";
import { RunCard } from "./RunCard";
import { StartBox } from "./StartBox";
import type { AgentsPage } from "./use-agent-work";

type Part = { row: CapabilityView; page: AgentsPage };

const Head = ({ children }: { children: string }) => (
  <h3 className="label-xs text-primary">{children}</h3>
);

function Uses({ spec, page }: { spec: AgentSpec; page: AgentsPage }) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {spec.uses.map(({ use }) => (
        <li
          key={use}
          title={use}
          className="rounded-ctl border border-border px-2 py-0.5 text-note text-foreground"
        >
          {partTree(use) === "agents" && page.byId.has(use) ? (
            <button
              type="button"
              className="rounded-ctl hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onClick={() => page.openItem(use)}
            >
              {page.nameOf(use)}
            </button>
          ) : (
            partLabel(use)
          )}{" "}
          <span className="text-muted-foreground">{partTree(use).replace(/s$/, "")}</span>
        </li>
      ))}
    </ul>
  );
}

const conditionOf = (step: AgentSpec["plan"][number]): string =>
  [
    step.when.length ? `when you say ${step.when.slice(0, 4).join(", ")}` : "",
    step.unless.length ? `not when you say ${step.unless.slice(0, 4).join(", ")}` : "",
    step.if ? "only when the step before it found something" : "",
    step.optional ? "may be left out" : "",
  ]
    .filter(Boolean)
    .join("; ");

export function AgentOverview({ row, page }: Part) {
  const agent = page.extra.agentOf(row.id);
  const listed = page.itemOf(row.id);
  const spec = agent?.spec;
  const errors = agent?.specErrors ?? [];
  // `dryRun` is the runtime's own word, not something the owner fills in.
  const inputs = (listed?.inputs ?? []).filter((name) => name !== "dryRun");
  return (
    <div className="space-y-4 text-meta">
      {errors.length ? (
        <div role="alert" className="space-y-1 text-destructive">
          <p>This agent is not complete, so it cannot run:</p>
          <ul className="list-disc pl-5">
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {spec?.goal ? (
        <section className="space-y-1">
          <Head>Goal</Head>
          <p className="text-foreground">{spec.goal}</p>
        </section>
      ) : null}
      <OverviewPanel row={row} onAsk={page.askWords} />
      {spec ? (
        <>
          <section className="space-y-1.5">
            <Head>How it works</Head>
            <p className="text-foreground">
              It {KIND_LABEL[spec.kind] ?? "runs"}
              {spec.plan.length ? `, in ${spec.plan.length} fixed steps` : ""}.
              {spec.kind === "code"
                ? ""
                : ` At most ${spec.budget.steps} steps, ${spec.budget.minutes} minutes and ${spec.budget.modelCalls} model calls a run.`}
            </p>
            {spec.instructions ? (
              <p className="whitespace-pre-wrap break-words text-muted-foreground">
                {spec.instructions}
              </p>
            ) : null}
            {spec.plan.length ? (
              <ol className="list-decimal space-y-1 pl-5 text-foreground">
                {spec.plan.map((step) => (
                  <li key={step.id}>
                    {step.title || partLabel(step.use)}{" "}
                    <span className="text-note text-muted-foreground" title={step.use}>
                      {step.title ? partLabel(step.use) : ""}
                      {conditionOf(step) ? ` (${conditionOf(step)})` : ""}
                    </span>
                  </li>
                ))}
              </ol>
            ) : null}
          </section>
          {spec.uses.length ? (
            <section className="space-y-1.5">
              <Head>The only things it may use</Head>
              <Uses spec={spec} page={page} />
            </section>
          ) : null}
        </>
      ) : null}
      {inputs.length ? (
        <section className="space-y-1">
          <Head>What it takes</Head>
          <p className="text-foreground">{inputs.join(", ")}</p>
        </section>
      ) : null}
    </div>
  );
}

/** Its examples (a request, what each tool would answer, how the run should end), run without any tool. */
async function tryExamples(row: CapabilityView, spec: AgentSpec | undefined): Promise<CheckLine[]> {
  if (!spec?.evals.length) return [];
  const { runAgentEvals } = await import("@/lib/friday/self/agent-evals");
  const { results } = await runAgentEvals(spec, { id: row.id, name: row.name });
  return results.map(({ name, ok, detail }) => ({ name: `Example: ${name}`, ok, detail }));
}

export function AgentRunTab({ row, page }: Part) {
  const work = page.extra;
  const [all, setAll] = useState(false);
  const mine = work.runs.filter((run) => run.agentId === row.id);
  const shown = all ? mine : mine.slice(0, 1);
  const agent = work.agentOf(row.id);
  const spec = agent?.spec;
  return (
    <div className="space-y-4">
      <StartBox page={page} agentId={row.id} />
      {shown.map((run) => (
        <RunCard key={run.id} run={run} page={page} own />
      ))}
      {mine.length > 1 ? (
        <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>
          {all ? "Show only the last run" : `Show all ${mine.length} runs`}
        </Button>
      ) : null}
      {mayBeCopied(agent) ? (
        <div className="border-t border-primary/15 pt-3">
          <CheckPanel
            key={row.id}
            id={row.id}
            kind="agents"
            supported={page.supported}
            more={() => tryExamples(row, spec)}
          >
            {spec?.evals.length ? (
              <p className="text-note text-muted-foreground">
                It has {spec.evals.length} {spec.evals.length === 1 ? "example" : "examples"} of its
                own; each is played through with made-up answers.
              </p>
            ) : null}
          </CheckPanel>
        </div>
      ) : (
        <p className="border-t border-primary/15 pt-3 text-note text-muted-foreground">
          This agent ships with FRIDAY and has no example of its own to play. Run it above to see
          what it does: it only looks until you say yes.
        </p>
      )}
    </div>
  );
}

/** The notes of one agent, or of a group that shares them. */
export function MemoryNotes({
  space,
  name,
  sharedWith,
  keeps,
  page,
}: {
  space: string;
  name: string;
  /** The other agents that read and write the same notes. */
  sharedWith: string[];
  /** How many notes it keeps; null when the agent keeps the usual few. */
  keeps: number | null;
  page: AgentsPage;
}) {
  const [, setForgotten] = useState(0);
  const notes = agentMemory.recall(space);
  const forget = () =>
    page.ask({
      title: `Forget the notes of ${name}?`,
      lines: [
        `${notes.length} ${notes.length === 1 ? "note" : "notes"} of its last runs go. Its next run starts without them.`,
        ...(sharedWith.length ? [`${sharedWith.join(", ")} read the same notes.`] : []),
      ],
      confirmLabel: "Forget",
      destructive: true,
      run: () => {
        agentMemory.forget(space);
        setForgotten((n) => n + 1);
        toast.success(`${name}: notes forgotten.`);
      },
    });
  return (
    <section className="space-y-2 text-meta">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-note text-muted-foreground">
          Short notes of its last {keeps ?? 5} runs, kept on this PC only. A private result is never
          noted.
          {sharedWith.length ? ` Shared with ${sharedWith.join(", ")}.` : ""}
        </p>
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2 text-note"
          disabled={!notes.length}
          title={notes.length ? undefined : "It has no notes yet"}
          onClick={forget}
        >
          <Trash2 className="size-3" />
          Forget notes
        </Button>
      </div>
      {notes.length ? (
        <ul className="divide-y divide-border/60" aria-label={`Notes of ${name}`}>
          {notes.map((note, i) => (
            <li key={`${note.at}-${i}`} className="space-y-0.5 py-1.5">
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className="min-w-0 break-words text-foreground">
                  {note.goal || "Its usual work"}
                </span>
                <span className="text-note text-muted-foreground">
                  {relativeTime(note.at, page.now)}
                  {note.folder ? ` · ${note.folder}` : ""}
                </span>
              </p>
              <p className="break-words text-note text-muted-foreground">{note.line}</p>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          title="Nothing remembered yet"
          hint="After a run that worked, one line about it stands here and helps the next one."
        />
      )}
    </section>
  );
}

export function AgentMemoryTab({ row, page }: Part) {
  const agent = page.extra.agentOf(row.id);
  if (!agent) return null;
  const space = memorySpace(agent);
  const others = [...(page.extra.agents?.values() ?? [])]
    .filter(
      (item) => item.id !== row.id && space.startsWith("shared/") && memorySpace(item) === space,
    )
    .map((item) => item.name);
  return (
    <MemoryNotes
      key={space}
      space={space}
      name={row.name}
      sharedWith={others}
      keeps={agent.spec?.memory?.keep ?? null}
      page={page}
    />
  );
}

/** The owner's folder and time for one agent; an empty field goes back to what its manifest says. */
export function AgentSettingsTab({ row, page }: Part) {
  const id = useId();
  const spec = page.extra.agentOf(row.id)?.spec;
  const [stored, setStored] = useState(() => agentMemory.choice(row.id));
  const [folder, setFolder] = useState(stored.folder ?? "");
  const [schedule, setSchedule] = useState(stored.schedule ?? "");
  const wanted = schedule.trim() || spec?.schedule || "";
  const when = describeSchedule(wanted, page.now);
  const dirty =
    folder.trim() !== (stored.folder ?? "") || schedule.trim() !== (stored.schedule ?? "");
  const save = (patch: { folder: string; schedule: string }, said: string) => {
    setStored(agentMemory.choose(row.id, patch));
    setFolder(patch.folder);
    setSchedule(patch.schedule);
    toast.success(`${row.name}: ${said}`);
  };
  const on = row.actions.some((a) => a.enabled);
  return (
    <div className="space-y-5 text-meta">
      <form
        className="space-y-4"
        aria-label={`Settings of ${row.name}`}
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty && when.ok)
            save({ folder: folder.trim(), schedule: schedule.trim() }, "settings saved.");
        }}
      >
        <div className="space-y-1">
          <label htmlFor={`${id}-folder`} className="block text-sm">
            Its folder
          </label>
          <div className="flex items-center gap-2">
            <Input
              id={`${id}-folder`}
              value={folder}
              placeholder={
                spec?.folder.default ||
                (spec?.folder.ask ? "It asks each time" : "The one you name in the request")
              }
              className="h-8 text-xs"
              onChange={(event) => setFolder(event.target.value)}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8"
              disabled={!page.supported}
              onClick={() => {
                void pickFolder().then((path) => {
                  if (path) setFolder(path);
                });
              }}
            >
              <FolderOpen className="size-4" />
              Choose a folder
            </Button>
          </div>
          <p className="text-note text-muted-foreground">
            Used when your request names no folder of its own.
          </p>
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-time`} className="block text-sm">
            Runs by itself
          </label>
          <Input
            id={`${id}-time`}
            value={schedule}
            placeholder={spec?.schedule || "daily 9am, every monday 8am…"}
            className="h-8 text-xs"
            aria-invalid={!when.ok || undefined}
            onChange={(event) => setSchedule(event.target.value)}
          />
          {when.ok ? (
            <p className="flex flex-wrap items-center gap-2 text-note text-muted-foreground">
              {when.meaning}
              {when.next ? `, next ${new Date(when.next).toLocaleString()}` : ""}
              {when.next && !on ? (
                <StatusPill label="off: it will not start" tone="warning" />
              ) : null}
            </p>
          ) : (
            <p role="alert" className="text-note text-warning">
              {when.error}
            </p>
          )}
          <p className="text-note text-muted-foreground">
            A run on its schedule only looks. What it would change waits for you in Work.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            disabled={!dirty || !when.ok}
            title={dirty ? undefined : "Nothing was changed yet"}
          >
            <Save className="size-3.5" />
            Save
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!stored.folder && !stored.schedule}
            title={
              stored.folder || stored.schedule
                ? "Takes back the folder and the time you set"
                : "It works as it came: nothing to take back"
            }
            onClick={() => save({ folder: "", schedule: "" }, "back to its own settings.")}
          >
            Back to its own
          </Button>
        </div>
      </form>
      {row.origin === "workspace" ? (
        <div className="border-t border-primary/15 pt-3">
          <PackSettingsFields key={row.id} id={row.id} name={row.name} />
        </div>
      ) : null}
    </div>
  );
}
