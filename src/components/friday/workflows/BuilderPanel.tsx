/**
 * The Builder: one draft, as a form or as a diagram. What starts it, what it asks for, its steps of every kind with the
 * lists inside them, and the steps for a run that went wrong; problems are said while it is written, a preview runs it
 * without changing anything, and undo goes back through every change.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  FilePlus2,
  GitBranch,
  ListOrdered,
  Loader2,
  Pencil,
  Redo2,
  Save,
  Undo2,
  Workflow as FlowIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState } from "@/components/friday/PageStates";
import { FilterTabs, HudPanel, StatusPill } from "@/components/friday/ui";
import {
  saveWorkflowPack,
  type WorkflowDraft,
  type WorkflowPackManifest,
} from "@/lib/friday/brain/workflow-forge";
import {
  checkSteps,
  flattenSteps,
  mapStep,
  stepsRisk,
  type WorkflowNotify,
  type WorkflowRunPolicy,
  type WorkflowStep,
} from "@/lib/friday/brain/workflow-model";
import { desktopApi } from "@/lib/friday/desktop";
import { governance, type GovItem } from "@/lib/friday/self/governance";
import { workflowBuilder, type BuilderView } from "@/lib/friday/workflow-builder-store";
import { clearTriggerSwitches } from "@/lib/friday/workflow-trigger-switches";
import { riskTone } from "@/lib/friday/workflow-visual-model";
import { useApprovals } from "../capability/use-approvals";
import { SELECT_CLASS } from "../tools/tool-args";
import { SMALL_BUTTON } from "../tools/tool-button";
import { WorkflowVisualBuilder } from "../WorkflowVisualBuilder";
import { AddStep } from "./AddStep";
import { BuilderStart } from "./BuilderStart";
import { InputsEditor } from "./InputsEditor";
import { leaveDraft } from "./leave-draft";
import { packOfDraft } from "./pack-of";
import { ProblemsPanel } from "./ProblemsPanel";
import { RunPanel } from "./RunPanel";
import type { RunLinks } from "./RunView";
import { StepForm } from "./StepForm";
import { StepList } from "./StepList";
import { StepTools } from "./StepTools";
import { checkTriggers, freshStep } from "./step-edit";
import { TriggersEditor } from "./TriggersEditor";
import { useInstalledCheck } from "./use-installed-check";
import { useStepCatalog } from "./use-step-catalog";
import type { WorkflowRuns } from "./use-workflow-runs";

const useBuilder = () =>
  useSyncExternalStore(workflowBuilder.subscribe, workflowBuilder.get, workflowBuilder.get);

const NONE: readonly WorkflowStep[] = [];
const lines = (text: string) => text.split("\n");
const joined = (list: readonly string[] | undefined) => (list ?? []).join("\n");

function Part({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-2 border-t border-primary/15 pt-3" aria-label={title}>
      <h3 className="label-xs text-primary">
        {title}
        {hint ? <span className="normal-case text-muted-foreground"> · {hint}</span> : null}
      </h3>
      {children}
    </section>
  );
}

export function BuilderPanel({
  packs,
  loading,
  supported,
  categories,
  runs,
  links,
  onSaved,
  onReview,
  onStudio,
  onAskFriday,
}: {
  packs: readonly WorkflowPackManifest[];
  loading: boolean;
  supported: boolean;
  categories: readonly string[];
  runs: WorkflowRuns;
  links: RunLinks;
  /** The list is read again, and the page says it is saved. */
  onSaved: (id: string) => Promise<unknown> | unknown;
  /** Opens the approval that waits. */
  onReview: () => void;
  onStudio: (pack: WorkflowPackManifest) => void;
  onAskFriday: () => void;
}) {
  const { draft, step, view, canUndo, canRedo, note, saved, saving, log } = useBuilder();
  const catalog = useStepCatalog(supported);
  // The save of this draft waits for the same yes as on the approvals page; it can be given here.
  const asking = useApprovals("workflows")
    .filter((item) => item.evidence.some((line) => line.startsWith("save:workflow-save-")))
    // One of an earlier session may still be listed; the newest is this one.
    .reduce<GovItem | null>((a, b) => (a && a.createdAt >= b.createdAt ? a : b), null);
  const canCheck = typeof desktopApi()?.checkWorkflow === "function";

  const steps = draft?.steps ?? NONE;
  const onFail = draft?.onFail ?? NONE;
  const inputs = useMemo(() => draft?.inputs ?? [], [draft?.inputs]);
  const problems = useMemo(
    () => [
      ...checkSteps(steps, { inputs }),
      // What went wrong is something only these steps can read.
      ...checkSteps(onFail, { inputs }).filter((row) => !/steps\.|no step/.test(row.problem)),
    ],
    [steps, onFail, inputs],
  );
  const triggers = useMemo(
    () => checkTriggers(draft?.triggers ?? []).map((row) => row.problem),
    [draft?.triggers],
  );
  const clean = !problems.length && !triggers.length;
  const installed = useInstalledCheck(draft, canCheck && clean);
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);

  // Ctrl+Z and Ctrl+Y, but never while a field has the keyboard: there they belong to the text.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const at = event.target;
      if (at instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName)) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) workflowBuilder.undo();
      else if (key === "y" || (key === "z" && event.shiftKey)) workflowBuilder.redo();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const open = (next: WorkflowDraft, unsaved: boolean) => {
    workflowBuilder.open(next, { unsaved });
  };
  if (!draft)
    return (
      <BuilderStart packs={packs} loading={loading} onDraft={open} onAskFriday={onAskFriday} />
    );

  const change = (patch: Partial<WorkflowDraft>, field?: string) =>
    workflowBuilder.change(patch, field);
  const setSteps = (next: WorkflowStep[], field?: string) => change({ steps: next }, field);
  const own = packs.find((pack) => pack.id === draft.id);
  const all = [...flattenSteps(steps), ...flattenSteps(onFail)];
  const risk = stepsRisk(all);
  const current = flattenSteps(steps).find((row) => row.id === step);

  const save = async () => {
    let said: typeof log = [];
    const say = (next: typeof log) => workflowBuilder.saving(true, (said = next));
    say([]);
    try {
      const run = await saveWorkflowPack(
        {
          ...draft,
          phrases: (draft.phrases ?? []).map((line) => line.trim()).filter(Boolean),
        },
        { onProgress: (next) => say(next.log) },
      );
      say(run.log);
      if (run.stage !== "done" || !run.workflowId) {
        toast.error(run.error || "It could not be saved.");
        return;
      }
      // The drawn triggers count from now on, not the switches that stood beside the old ones.
      clearTriggerSwitches(run.workflowId);
      workflowBuilder.savedAs(run.workflowId);
      toast.success(`${draft.name} is saved.`);
      await onSaved(run.workflowId);
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "It could not be saved.");
    } finally {
      workflowBuilder.saving(false, said);
    }
  };

  const preview = runs.started[packOfDraft(draft).id]?.result ?? null;
  const list = (
    <StepList
      steps={steps}
      inputs={inputs}
      problems={problems}
      catalog={catalog}
      open={step}
      disabled={saving}
      others={onFail}
      onOpen={workflowBuilder.pick}
      onSteps={setSteps}
    />
  );
  const diagram = (
    <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_26rem]">
      <div className="min-w-0 space-y-2">
        <WorkflowVisualBuilder
          steps={steps}
          catalog={catalog.entries}
          run={preview}
          selected={step}
          onSelect={workflowBuilder.pick}
          onSteps={setSteps}
          disabled={saving}
        />
        <div className="flex flex-wrap items-center gap-2">
          <AddStep
            label={current ? "Add a step after it" : "Add step"}
            main
            disabled={saving}
            onAdd={(kind) => {
              const next = freshStep(all, kind);
              setSteps(
                current ? mapStep(steps, current.id, (row) => [row, next]) : [...steps, next],
              );
              workflowBuilder.pick(next.id);
            }}
          />
          <span className="text-note text-muted-foreground">
            Drag a step up or down, or draw a line, to change the order. Delete takes one out.
          </span>
        </div>
      </div>
      {current ? (
        <div className="min-w-0 space-y-2 rounded-ctl border border-primary/30 p-3">
          <StepTools
            step={current}
            steps={steps}
            first={steps[0]?.id === current.id}
            last={steps.at(-1)?.id === current.id}
            only={flattenSteps(steps).length === 1}
            places
            disabled={saving}
            onSteps={(next) => setSteps(next)}
          />
          {problems
            .filter((row) => row.id === current.id)
            .map((row) => (
              <p key={row.problem} role="status" className="text-note text-destructive">
                {row.problem}
              </p>
            ))}
          <StepForm
            key={current.id}
            step={current}
            steps={steps}
            inputs={inputs}
            catalog={catalog}
            disabled={saving}
            onChange={(next, field) =>
              setSteps(
                mapStep(steps, current.id, () => next),
                field && `${current.id}:${field}`,
              )
            }
          />
        </div>
      ) : (
        <p className="self-start rounded-ctl border border-border/60 p-3 text-meta text-muted-foreground">
          Press a step to see and change what it does.
        </p>
      )}
    </div>
  );

  return (
    <HudPanel
      title="Builder"
      icon={Pencil}
      hint={
        saving ? "saving…" : dirty ? (draft.id ? "changed, not saved" : "new, not saved") : "saved"
      }
      // The buttons stay in reach while a long workflow scrolls; a clipped panel would hold them.
      className="overflow-visible"
      actions={
        <Button
          size="sm"
          variant="ghost"
          className={SMALL_BUTTON}
          disabled={saving}
          onClick={() =>
            leaveDraft().then((yes) => {
              if (yes) workflowBuilder.close();
            })
          }
        >
          <FilePlus2 className="size-3.5" />
          New or open…
        </Button>
      }
    >
      <div className="space-y-4">
        <div className="sticky -top-3 z-20 flex flex-wrap items-center gap-2 rounded-surface border border-primary/20 bg-card p-2">
          <FilterTabs
            value={view}
            onChange={(next) => workflowBuilder.show(next as BuilderView)}
            tabs={[
              { key: "form", label: "Form" },
              { key: "diagram", label: "Diagram" },
            ]}
          />
          <Button
            size="sm"
            variant="ghost"
            className={SMALL_BUTTON}
            disabled={!canUndo || saving}
            title="Ctrl+Z"
            onClick={() => workflowBuilder.undo()}
          >
            <Undo2 className="size-3.5" />
            Undo
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={SMALL_BUTTON}
            disabled={!canRedo || saving}
            title="Ctrl+Y"
            onClick={() => workflowBuilder.redo()}
          >
            <Redo2 className="size-3.5" />
            Redo
          </Button>
          <span className="flex items-center gap-1.5 text-note text-muted-foreground">
            {view === "form" ? (
              <ListOrdered className="size-3.5" aria-hidden="true" />
            ) : (
              <GitBranch className="size-3.5" aria-hidden="true" />
            )}
            {all.length} step{all.length === 1 ? "" : "s"}
            <StatusPill label={risk} tone={riskTone(risk)} />
          </span>
          <span className="ml-auto flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              className="h-8"
              onClick={() => onStudio(packOfDraft(draft))}
            >
              <FlowIcon className="size-3.5" />
              Flow Studio
            </Button>
            <Button
              size="sm"
              className="h-8"
              disabled={saving || !supported || !clean || !draft.name.trim() || !dirty}
              title={
                !supported
                  ? "Saving needs the FRIDAY desktop app"
                  : !clean
                    ? "Settle the problems first"
                    : undefined
              }
              onClick={() => save()}
            >
              {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-3.5" />}
              Save
            </Button>
          </span>
        </div>

        {note ? (
          <p role="status" className="text-meta text-warning">
            {note}
          </p>
        ) : null}
        {own?.origin === "app" ? (
          <p className="text-note text-muted-foreground">
            It ships with FRIDAY, so Save keeps your changes as a copy of your own beside it.
          </p>
        ) : null}
        {catalog.error ? (
          <ErrorState
            title="What is installed could not be read"
            error={catalog.error}
            onRetry={catalog.reload}
          />
        ) : null}
        {log.length ? (
          <div role="status" className="space-y-1 rounded-ctl border border-primary/20 p-2">
            <ul className="space-y-0.5 text-note text-muted-foreground" aria-label="Saving">
              {log.map((line, index) => (
                <li key={index} className={line.ok ? "" : "text-destructive"}>
                  {line.text}
                </li>
              ))}
            </ul>
            {saving && asking ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  className={SMALL_BUTTON}
                  onClick={() => governance.approve(asking.id)}
                >
                  Yes, save it
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  onClick={() => governance.reject(asking.id)}
                >
                  Do not save
                </Button>
                <Button size="sm" variant="ghost" className={SMALL_BUTTON} onClick={onReview}>
                  Read the approval
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
        <ProblemsPanel
          problems={problems}
          triggers={triggers}
          installed={installed}
          canCheck={canCheck}
          onOpen={workflowBuilder.pick}
        />

        <section className="grid gap-3 sm:grid-cols-2" aria-label="About it">
          <label className="block text-note text-foreground">
            Name
            <Input
              value={draft.name}
              disabled={saving}
              className="mt-1 h-8 text-xs"
              onChange={(event) => change({ name: event.target.value }, "name")}
            />
          </label>
          <label className="block text-note text-foreground">
            Category
            <Input
              value={draft.category}
              disabled={saving}
              list="workflow-categories"
              className="mt-1 h-8 text-xs"
              onChange={(event) => change({ category: event.target.value }, "category")}
            />
            <datalist id="workflow-categories">
              {categories.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>
          <label className="block text-note text-foreground sm:col-span-2">
            What it does
            <Input
              value={draft.description}
              disabled={saving}
              className="mt-1 h-8 text-xs"
              onChange={(event) =>
                change(
                  { description: event.target.value, summary: event.target.value },
                  "description",
                )
              }
            />
          </label>
        </section>

        <Part title="Starts" hint="one that changes something still waits for your yes">
          <TriggersEditor
            value={draft.triggers ?? []}
            workflows={packs.filter((pack) => pack.id !== draft.id)}
            onChange={(next, field) => change({ triggers: next }, field)}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-note text-foreground sm:col-span-2">
              Words that start it in chat
              <span className="text-muted-foreground"> · one per line, in any language</span>
              <Textarea
                value={joined(draft.phrases)}
                disabled={saving}
                rows={2}
                className="mt-1 min-h-14 text-xs"
                onChange={(event) => change({ phrases: lines(event.target.value) }, "phrases")}
              />
            </label>
            <label className="block text-note text-foreground">
              Started again while it runs
              <select
                value={draft.ifRunning ?? "skip"}
                disabled={saving}
                className={`${SELECT_CLASS} mt-1 block w-full`}
                onChange={(event) => change({ ifRunning: event.target.value as WorkflowRunPolicy })}
              >
                <option value="skip">leave the second one out</option>
                <option value="wait">do it after the first</option>
                <option value="restart">end the first and start over</option>
              </select>
            </label>
            <label className="block text-note text-foreground">
              When it started by itself, tell me
              <select
                value={draft.notify ?? "always"}
                disabled={saving}
                className={`${SELECT_CLASS} mt-1 block w-full`}
                onChange={(event) => change({ notify: event.target.value as WorkflowNotify })}
              >
                <option value="always">how it went</option>
                <option value="problems">only when something went wrong</option>
                <option value="never">nothing</option>
              </select>
            </label>
          </div>
        </Part>

        <Part title="Asks for" hint="values you give before it runs">
          <InputsEditor
            value={inputs}
            addLabel="Add a value"
            empty="Nothing. It runs as it is."
            disabled={saving}
            onChange={(next, field) => change({ inputs: next }, field && `input:${field}`)}
          />
        </Part>

        <Part title="Steps">{view === "form" ? list : diagram}</Part>

        <Part title="When it goes wrong" hint="steps that tell you or tidy up after a failure">
          <StepList
            steps={onFail}
            inputs={inputs}
            problems={problems}
            catalog={catalog}
            open={step}
            disabled={saving}
            rescue
            mayBeEmpty
            others={steps}
            onOpen={workflowBuilder.pick}
            onSteps={(next, field) => change({ onFail: next }, field && `fail:${field}`)}
          />
        </Part>

        <Part
          title="Try it"
          hint={
            dirty || !draft.id
              ? "a preview of the draft as it stands"
              : "it is saved, so it can run for real too"
          }
        >
          {clean ? (
            <RunPanel
              key={dirty || !draft.id ? "draft" : draft.id}
              pack={dirty || !draft.id ? packOfDraft(draft) : (own ?? packOfDraft(draft))}
              draft={dirty || !draft.id}
              runs={runs}
              supported={supported}
              // A draft has no Details and no kept run to look at.
              {...(dirty || !draft.id ? {} : { links })}
            />
          ) : (
            <p className="text-meta text-muted-foreground">
              Settle the problems above, then look at what it would do.
            </p>
          )}
        </Part>
      </div>
    </HudPanel>
  );
}
