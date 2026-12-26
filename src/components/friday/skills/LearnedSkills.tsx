/**
 * What FRIDAY learned: each lesson with its steps, its versions and how it did. A candidate is tried here on real
 * requests; one that works can be kept as a skill of its own. The Skills page and Self-management show this same panel.
 */
import { useMemo, useState } from "react";
import { BookOpen, Copy, GraduationCap, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, FilterTabs, HudPanel, StatusPill } from "@/components/friday/ui";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { toneText } from "@/components/friday/tones";
import { copyText } from "@/lib/friday/clipboard";
import { keepLearnedSkill, type KeptSkill } from "@/lib/friday/self/skill-keep";
import {
  MIN_HELD_OUT,
  allSkills,
  recordTrial,
  rollbackSkill,
  trialsOf,
  type Skill,
  type SkillStatus,
} from "@/lib/friday/self/skill-loop";
import { exportSkillMd, importSkillMd } from "@/lib/friday/self/skills-standard";
import { useMemory } from "@/lib/friday/self/use-self";
import { cn } from "@/lib/utils";
import { KeepChoice } from "./KeepChoice";
import { keptWords, shortName, slugOf } from "./kept-skill";
import {
  LEARNED_LABEL,
  LEARNED_TONE,
  ORIGIN_LABEL,
  learnedLines,
  type LearnedLine,
} from "./skill-model";

const FIRST = 12;
const STATUSES: SkillStatus[] = ["active", "candidate", "quarantined", "retired"];

function LearnedRow({
  line,
  now,
  supported,
  onKept,
}: {
  line: LearnedLine;
  now: number;
  supported: boolean;
  onKept: (id: string) => unknown;
}) {
  const { head, versions } = line;
  const { meta } = head;
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState("");
  const [busy, setBusy] = useState(false);
  const [taken, setTaken] = useState<KeptSkill | null>(null);
  /** What the last press came to. It stands here because a popup may stay out of the corner when there are many. */
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const name = shortName(head.goal);
  const trials = trialsOf(head.id);
  const older = versions.find((skill) => skill.id === meta.parent);

  const keep = async (options: { replace?: boolean; keepBothAs?: string } = {}) => {
    setBusy(true);
    setSaid(null);
    try {
      const kept = await keepLearnedSkill(head.id, {
        ...(name ? { keepBothAs: name } : {}),
        ...options,
      });
      if (kept.exists) {
        setTaken(kept);
        return;
      }
      setTaken(null);
      if (!kept.ok) {
        setSaid({ ok: false, text: kept.error || "It could not be kept." });
        return;
      }
      setSaid({ ok: true, text: keptWords(kept) });
      await onKept(kept.id ?? "");
    } finally {
      setBusy(false);
    }
  };
  const share = async () => {
    if (await copyText(exportSkillMd(head))) toast.success("SKILL.md copied.");
    else toast.error("The clipboard is not available here.");
  };
  const tried = (passed: boolean) => {
    const goal = request.trim();
    if (!goal) return;
    const result = recordTrial(head.id, { goal, passed });
    setRequest("");
    setSaid({
      ok: true,
      text: result.promoted
        ? `In use now: ${result.reason}.`
        : `Noted, ${result.cases} tried so far: ${result.reason}.`,
    });
  };
  const goBack = () => {
    const done = rollbackSkill(head.id);
    setSaid({
      ok: Boolean(done.restored),
      text: done.restored ? `Back: ${done.reason}.` : `Nothing changed: ${done.reason}.`,
    });
  };

  return (
    <li className="space-y-2 py-3 text-meta">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-72">
          <p className="flex flex-wrap items-center gap-2 text-foreground">
            <span className="min-w-0 break-words font-medium">{head.goal}</span>
            <StatusPill label={LEARNED_LABEL[meta.status]} tone={LEARNED_TONE[meta.status]} />
          </p>
          <p className="text-note text-muted-foreground">
            v{meta.version} · worked {meta.wins}, failed {meta.losses} · from{" "}
            {ORIGIN_LABEL[meta.origin]} · trust {Math.round(head.utility * 100)}% · used{" "}
            {relativeTime(head.uses ? head.lastUsedAt : null, now)}
          </p>
        </div>
        <span className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            aria-expanded={open}
            aria-label={`${open ? "Hide" : "Steps"}: ${head.goal}`}
            onClick={() => setOpen(!open)}
          >
            {open ? "Hide" : "Steps"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={!supported || busy || meta.status !== "active"}
            title={
              meta.status === "active"
                ? "Make it a skill of its own on the Skills page"
                : "Only one that works can be kept"
            }
            aria-label={`Keep ${head.goal}`}
            onClick={() => keep()}
          >
            <GraduationCap className="size-3" />
            Keep
          </Button>
          <Button size="sm" variant="ghost" className={SMALL_BUTTON} onClick={() => share()}>
            <Copy className="size-3" />
            Copy SKILL.md
          </Button>
          {older ? (
            <Button
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              title={`Version ${older.meta.version} comes back; this one is set aside`}
              aria-label={`Roll back ${head.goal}`}
              onClick={goBack}
            >
              <Undo2 className="size-3" />
              Roll back
            </Button>
          ) : null}
        </span>
      </div>
      {said ? (
        <p
          role="status"
          className={cn(toneText(said.ok ? "accent" : "destructive"), "break-words")}
        >
          {said.text}
        </p>
      ) : null}
      {taken ? (
        <KeepChoice
          kept={taken}
          busy={busy}
          onReplace={() => void keep({ replace: true })}
          onBoth={() => void keep({ keepBothAs: slugOf(taken.suggestedId) })}
          onCancel={() => setTaken(null)}
        />
      ) : null}
      {meta.status === "candidate" ? (
        <div className="space-y-1.5 rounded-ctl border border-primary/20 p-2">
          <p className="text-note text-muted-foreground">
            She uses it once it worked on {MIN_HELD_OUT} other things you needed. Say what you tried
            it on.
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <Input
              aria-label={`What you tried “${head.goal}” on`}
              placeholder="What you asked her to do"
              value={request}
              onChange={(event) => setRequest(event.target.value)}
              className="h-8 min-w-[14rem] flex-1 text-xs"
            />
            <Button
              size="sm"
              variant="outline"
              className="h-8"
              disabled={!request.trim()}
              onClick={() => tried(true)}
            >
              It worked
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-8"
              disabled={!request.trim()}
              onClick={() => tried(false)}
            >
              It did not
            </Button>
          </div>
          {trials.length ? (
            <ul aria-label="Tried on" className="flex flex-wrap gap-x-3 gap-y-0.5 text-note">
              {trials.map((trial) => (
                <li key={trial.goal} className={trial.passed ? "text-accent" : "text-destructive"}>
                  {trial.passed ? "worked" : "did not"}: {trial.goal}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {open ? (
        <div className="space-y-2 rounded-ctl bg-background/60 p-2">
          <ol className="list-decimal space-y-0.5 pl-5 text-foreground">
            {head.steps.map((step, i) => (
              <li key={`${i}-${step.title}`} className="break-words">
                {step.instruction}
              </li>
            ))}
          </ol>
          {versions.length > 1 ? (
            <ul aria-label="Versions" className="space-y-0.5 text-note text-muted-foreground">
              {versions.map((skill: Skill) => (
                <li key={skill.id}>
                  v{skill.meta.version}: {LEARNED_LABEL[skill.meta.status].toLowerCase()}, worked{" "}
                  {skill.meta.wins}, failed {skill.meta.losses}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function LearnedSkills({
  supported,
  now,
  onKept,
}: {
  /** False in the browser preview, where nothing can be kept. */
  supported: boolean;
  now: number;
  /** A learned skill became one of the Skills page: its id. */
  onKept: (id: string) => unknown;
}) {
  const { items } = useMemory();
  const lines = useMemo(() => (items ? learnedLines(allSkills()) : []), [items]);
  const [filter, setFilter] = useState("all");
  const [all, setAll] = useState(false);
  const [teach, setTeach] = useState(false);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState("");
  const count = (status: SkillStatus) => lines.filter((l) => l.head.meta.status === status).length;
  const matching = lines.filter((l) => filter === "all" || l.head.meta.status === filter);
  const shown = all ? matching : matching.slice(0, FIRST);

  const takeIn = () => {
    const done = importSkillMd(text);
    const reason = !done.parsed.ok
      ? done.parsed.errors.join("; ")
      : done.written?.written
        ? ""
        : done.written?.reason || "refused";
    setProblem(reason ? `Not taken in: ${reason}.` : "");
    if (reason) return;
    setText("");
    setTeach(false);
    toast.success("Taken in to be tried. She uses it once it worked for you.");
  };

  return (
    <HudPanel
      title="What FRIDAY learned"
      icon={GraduationCap}
      hint="from runs that worked and from your corrections"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {lines.length ? (
            <FilterTabs
              label="Which lessons"
              value={filter}
              onChange={setFilter}
              tabs={[
                { key: "all", label: `All (${lines.length})` },
                ...STATUSES.filter((status) => count(status)).map((status) => ({
                  key: status,
                  label: `${LEARNED_LABEL[status]} (${count(status)})`,
                })),
              ]}
            />
          ) : null}
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            aria-expanded={teach}
            onClick={() => setTeach(!teach)}
          >
            <BookOpen className="size-3" />
            Teach a procedure
          </Button>
        </div>
      }
    >
      {teach ? (
        <div className="mb-3 space-y-2 border-b border-primary/15 pb-3">
          <label className="block space-y-1.5 text-meta text-muted-foreground">
            <span className="block">
              A short SKILL.md with its steps in a list. It waits to be tried, and its scripts are
              never run.
            </span>
            <Textarea
              aria-label="SKILL.md to import"
              value={text}
              spellCheck={false}
              onChange={(event) => {
                setText(event.target.value);
                setProblem("");
              }}
              className="h-32 font-mono text-xs"
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={!text.trim()} onClick={takeIn}>
              Take in
            </Button>
            {problem ? (
              <p role="alert" className="text-xs text-destructive">
                {problem}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
      {shown.length ? (
        <>
          <ul aria-label="Learned skills" className="divide-y divide-border/60">
            {shown.map((line) => (
              <LearnedRow
                // A rolled back or tried lesson keeps its row, and with it what was said about it.
                key={line.versions.at(-1)!.id}
                line={line}
                now={now}
                supported={supported}
                onKept={onKept}
              />
            ))}
          </ul>
          {matching.length > shown.length ? (
            <Button size="sm" variant="outline" className="mt-2" onClick={() => setAll(true)}>
              Show all {matching.length}
            </Button>
          ) : null}
        </>
      ) : (
        <EmptyState
          icon={GraduationCap}
          title={lines.length ? "No lesson matches this" : "Nothing learned yet"}
          hint={
            lines.length
              ? "Pick All to see every lesson."
              : "She learns from a run that was checked and worked, or from your correction. Text from the web, a file or a model is never a lesson."
          }
        />
      )}
    </HudPanel>
  );
}
