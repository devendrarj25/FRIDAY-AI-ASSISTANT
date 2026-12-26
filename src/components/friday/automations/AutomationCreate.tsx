/**
 * New automation: one sentence, or the short form, or a ready-made one. All three end in the same plan, which says what
 * starts it, what happens and where it will live; nothing is made before the owner's "Set it up".
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { FlaskConical, Loader2, Plus, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FilterTabs, HudPanel } from "@/components/friday/ui";
import {
  AUTOMATION_TEMPLATES,
  TEMPLATE_GROUPS,
  type AutomationTemplate,
} from "@/lib/friday/automation-templates";
import {
  buildAutomation,
  planAutomation,
  planFromForm,
  planOf,
  readCatalog,
  tryPlan,
  type AutomationPlan,
  type FormInput,
  type PlanAnswer,
  type PlanCatalog,
} from "@/lib/friday/automations-plan";
import type { Change } from "@/lib/friday/automations-host";
import type { WorkflowTrigger } from "@/lib/friday/brain/workflow-model";
import { SELECT_CLASS } from "../tools/tool-args";
import { SMALL_BUTTON } from "../tools/tool-button";
import { checkTriggers, freshTrigger } from "../workflows/step-edit";
import { TriggersEditor } from "../workflows/TriggersEditor";
import type { AutomationsState } from "./use-automations";

const EXAMPLES = [
  "Every day at 7 am tell me the weather",
  "Jab Downloads me PDF aaye to mujhe batao",
  "Har somvar 9 baje GST ka kaam yaad dilana",
  "बैटरी 20 प्रतिशत से कम हो तो मुझे बताना",
  "Every Monday 8 am open my Office setup",
];

const WHAT: { key: FormInput["what"]; label: string }[] = [
  { key: "remind", label: "Remind or tell me" },
  { key: "workflow", label: "Run a workflow" },
  { key: "agent", label: "Run an agent" },
  { key: "setup", label: "Open a work setup" },
  { key: "goal", label: "Something else, in my words" },
];

/** Read when it is pressed: a time ahead is counted from now. */
const planOfTemplate = (row: AutomationTemplate): PlanAnswer => ({
  ok: true,
  plan: planOf(row.make(Date.now())),
});

/** What would be made, and the owner's yes to exactly that. */
function PlanCard({
  plan,
  state,
  onDone,
  onCancel,
}: {
  plan: AutomationPlan;
  state: AutomationsState;
  onDone: (id?: string) => void;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState("");
  const [tried, setTried] = useState<Change | null>(null);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    void box.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const canTry = plan.task.kind === "tool" && plan.task.risk === "safe";
  const build = async () => {
    setBusy("build");
    try {
      const made = await buildAutomation(plan);
      toast[made.ok ? "success" : "error"](made.text);
      await state.reload();
      if (made.id) onDone(made.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "It could not be set up.");
    } finally {
      setBusy("");
    }
  };
  const attempt = async () => {
    setBusy("try");
    try {
      setTried(await tryPlan(plan));
    } finally {
      setBusy("");
    }
  };
  return (
    <section
      ref={box}
      aria-label="The plan"
      className="space-y-2 rounded-ctl border border-primary/40 bg-primary/5 p-3"
    >
      <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-meta">
        <dt className="text-muted-foreground">Starts</dt>
        <dd className="text-foreground">{plan.starts}</dd>
        <dt className="text-muted-foreground">Then</dt>
        <dd className="break-words text-foreground">{plan.does}</dd>
        <dt className="text-muted-foreground">Kept in</dt>
        <dd className="text-foreground">{plan.lives}</dd>
      </dl>
      {plan.notes.map((note) => (
        <p key={note} className="text-note text-warning">
          {note}
        </p>
      ))}
      {tried ? (
        <p
          role="status"
          className={`max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-note ${tried.ok ? "text-foreground" : "text-destructive"}`}
        >
          {tried.ok ? "It says now: " : "It did not work now: "}
          {tried.text}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy !== "" || !state.supported} onClick={() => build()}>
          {busy === "build" ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Plus className="size-3.5" />
          )}
          {plan.task.kind === "write"
            ? "Write it"
            : plan.sense
              ? "Set it up and watch"
              : "Set it up"}
        </Button>
        {canTry ? (
          <Button size="sm" variant="outline" disabled={busy !== ""} onClick={() => attempt()}>
            {busy === "try" ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <FlaskConical className="size-3.5" />
            )}
            Try it now
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" disabled={busy === "build"} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </section>
  );
}

function ShortForm({ event, onAnswer }: { event: string; onAnswer: (answer: PlanAnswer) => void }) {
  const [catalog, setCatalog] = useState<PlanCatalog | null>(null);
  const [when, setWhen] = useState<WorkflowTrigger>(() =>
    event
      ? freshTrigger(event as WorkflowTrigger["kind"])
      : { ...freshTrigger("schedule"), when: "daily 9am" },
  );
  const [what, setWhat] = useState<FormInput["what"]>("remind");
  const [value, setValue] = useState("");
  useEffect(() => {
    let live = true;
    void readCatalog().then((found) => live && setCatalog(found));
    return () => {
      live = false;
    };
  }, []);
  const byName = <T extends { name: string }>(rows: readonly T[] = []) =>
    [...rows].sort((a, b) => a.name.localeCompare(b.name));
  const options =
    what === "workflow"
      ? byName(catalog?.workflows).map((row) => ({ key: row.id, label: row.name }))
      : what === "agent"
        ? byName(catalog?.agents).map((row) => ({ key: row.id, label: row.name }))
        : what === "setup"
          ? byName(catalog?.setups).map((row) => ({ key: row.name, label: row.name }))
          : null;
  return (
    <form
      className="space-y-3"
      onSubmit={(submit) => {
        submit.preventDefault();
        const wrong = checkTriggers([when])[0];
        if (wrong) onAnswer({ ok: false, ask: wrong.problem });
        else void planFromForm({ when, what, value }).then(onAnswer);
      }}
    >
      <div>
        <p className="mb-1 text-note text-muted-foreground">When</p>
        <TriggersEditor
          value={[when]}
          workflows={catalog?.workflows ?? []}
          // One start for one automation: another kind takes the place of this one.
          onChange={(next) =>
            setWhen(next.at(-1) ?? { ...freshTrigger("schedule"), when: "daily 9am" })
          }
        />
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-note text-muted-foreground">
          Then
          <select
            value={what}
            className={`${SELECT_CLASS} mt-1 block`}
            onChange={(change) => {
              setWhat(change.target.value as FormInput["what"]);
              setValue("");
            }}
          >
            {WHAT.map((row) => (
              <option key={row.key} value={row.key}>
                {row.label}
              </option>
            ))}
          </select>
        </label>
        {options ? (
          <label className="text-note text-muted-foreground">
            Which
            <select
              value={value}
              className={`${SELECT_CLASS} mt-1 block max-w-xs`}
              onChange={(change) => setValue(change.target.value)}
            >
              <option value="">
                {catalog ? (options.length ? "Choose one" : "You have none yet") : "Reading…"}
              </option>
              {options.map((row) => (
                <option key={row.key} value={row.key}>
                  {row.label}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="min-w-[16rem] flex-1 text-note text-muted-foreground">
            {what === "remind" ? "What to tell you (empty: what happened)" : "What to do"}
            <Input
              value={value}
              onChange={(change) => setValue(change.target.value)}
              className="mt-1 h-8 text-xs"
              placeholder={what === "remind" ? "Take the medicine" : "Tell me the gold price"}
            />
          </label>
        )}
        <Button type="submit" size="sm" variant="outline" className="h-8">
          Show the plan
        </Button>
      </div>
    </form>
  );
}

export function AutomationCreate({
  state,
  event,
  onMade,
  onReady,
}: {
  state: AutomationsState;
  /** The event the owner came from ("New automation on this"). */
  event: string;
  onMade: (id: string) => void;
  onReady: () => void;
}) {
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState<PlanAnswer | null>(null);
  const [asked, setAsked] = useState(0);
  const [thinking, setThinking] = useState(false);
  const [part, setPart] = useState(event ? "form" : "ready");
  const [group, setGroup] = useState("all");
  const [query, setQuery] = useState("");
  const ready = state.list?.rows.filter((row) => row.state === "ready").length ?? 0;
  const show = (next: PlanAnswer | null) => {
    setAnswer(next);
    setAsked((count) => count + 1);
  };
  const plan = async (words: string) => {
    if (!words.trim()) return;
    setThinking(true);
    // The plan of the sentence before is not on offer any more.
    setAnswer(null);
    try {
      show(await planAutomation(words));
    } catch (error) {
      show({ ok: false, ask: error instanceof Error ? error.message : "I could not read that." });
    } finally {
      setThinking(false);
    }
  };
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const templates = AUTOMATION_TEMPLATES.filter(
    (row) =>
      (group === "all" || row.group === group) &&
      words.every((word) => `${row.title} ${row.about} ${row.words}`.toLowerCase().includes(word)),
  );
  const take = (row: AutomationTemplate) => show(planOfTemplate(row));

  return (
    <>
      <HudPanel title="Say it in one sentence" icon={Sparkles} hint="Hindi, Hinglish or English">
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(submit: FormEvent) => {
            submit.preventDefault();
            void plan(text);
          }}
        >
          <Input
            value={text}
            onChange={(change) => setText(change.target.value)}
            aria-label="Your automation in one sentence"
            placeholder="When or how often, and what should happen…"
            className="h-9 min-w-[16rem] flex-1"
          />
          <Button
            type="submit"
            size="sm"
            className="h-9"
            disabled={thinking || !text.trim()}
            title={text.trim() ? undefined : "Say when and what first"}
          >
            {thinking ? <Loader2 className="size-3.5 animate-spin" /> : null}
            Show the plan
          </Button>
        </form>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {EXAMPLES.map((line) => (
            <button
              key={line}
              type="button"
              className="friday-btn rounded-ctl border border-primary/25 px-2 py-0.5 text-note text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onClick={() => {
                setText(line);
                void plan(line);
              }}
            >
              {line}
            </button>
          ))}
        </div>
        {answer ? (
          <div className="mt-3">
            {answer.ok ? (
              <PlanCard
                key={asked}
                plan={answer.plan}
                state={state}
                onDone={(id) => {
                  setText("");
                  setAnswer(null);
                  if (id) onMade(id);
                }}
                onCancel={() => setAnswer(null)}
              />
            ) : (
              <p
                role="status"
                className="rounded-ctl border border-warning/40 bg-warning/10 px-3 py-2 text-meta text-warning"
              >
                {answer.ask}
              </p>
            )}
          </div>
        ) : null}
      </HudPanel>
      <HudPanel
        title={part === "ready" ? "Ready-made" : "The short form"}
        icon={Plus}
        hint={part === "ready" ? "a press shows the plan first" : "pick when and what"}
        actions={
          <FilterTabs
            label="How to make one"
            value={part}
            onChange={setPart}
            tabs={[
              { key: "ready", label: `Ready-made (${AUTOMATION_TEMPLATES.length})` },
              { key: "form", label: "Short form" },
            ]}
          />
        }
      >
        {part === "form" ? (
          <ShortForm key={event} event={event} onAnswer={show} />
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Input
                value={query}
                onChange={(change) => setQuery(change.target.value)}
                aria-label="Search ready-made automations"
                placeholder="Search…"
                className="h-8 max-w-[14rem] text-xs"
              />
              <FilterTabs
                label="Subject"
                value={group}
                onChange={setGroup}
                wrap
                tabs={[{ key: "all", label: "All" }, ...TEMPLATE_GROUPS]}
              />
              {ready ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto h-7 px-2 text-note"
                  onClick={onReady}
                >
                  {ready} more ship with FRIDAY, ready to turn on
                </Button>
              ) : null}
            </div>
            {templates.length ? (
              <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                {templates.map((row) => (
                  <li
                    key={row.key}
                    className="hud-tile flex items-start justify-between gap-2 rounded-surface px-3 py-2"
                  >
                    <span className="min-w-0">
                      <span className="block text-meta text-foreground">{row.title}</span>
                      <span className="block text-note text-muted-foreground">{row.about}</span>
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className={SMALL_BUTTON}
                      disabled={!state.supported}
                      aria-label={`Use ${row.title}`}
                      onClick={() => take(row)}
                    >
                      Use
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-meta text-muted-foreground">
                None match. Say it in your own words above.
              </p>
            )}
          </>
        )}
      </HudPanel>
    </>
  );
}
