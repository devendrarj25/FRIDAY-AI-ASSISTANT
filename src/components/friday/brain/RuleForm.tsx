/** The fields of one rule: its words, where it holds, when it is read, and what FRIDAY is told because of it. */
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SELECT_CLASS } from "@/components/friday/tools/tool-args";
import { RULE_CHARS, VOICE_RULE_CHARS } from "@/lib/friday/brain/identity";
import { RULE_APPS, RULE_WORK } from "@/lib/friday/brain/rule-match";
import {
  scopePhrase,
  workLabel,
  type RuleScope,
  type RuleWork,
} from "@/lib/friday/brain/rule-scope";
import { preferences } from "@/lib/friday/preferences";
import { SENSE_LABEL, SENSE_TOGGLE } from "@/lib/friday/senses";
import { usePreferences } from "@/lib/friday/use-preferences";
import { readDraft, type RuleDraft } from "./rule-view";

const FIELD = "label-xs text-muted-foreground";

export function RuleForm({
  draft,
  onChange,
  projects,
}: {
  draft: RuleDraft;
  onChange: (next: RuleDraft) => void;
  projects: readonly { id: string; name: string }[];
}) {
  const id = useId();
  const senses = usePreferences().toggles;
  const set = (patch: Partial<RuleDraft>) => onChange({ ...draft, ...patch });
  const read = readDraft(draft, projects);
  const hint = RULE_WORK.find((row) => row.key === draft.work)?.hint;
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <label htmlFor={`${id}-text`} className={FIELD}>
          What FRIDAY should do
        </label>
        <Textarea
          id={`${id}-text`}
          data-rule-text
          value={draft.text}
          maxLength={RULE_CHARS}
          onChange={(event) => set({ text: event.target.value })}
          placeholder="Write the test together with the change, run it, and say its real result."
          className="min-h-24 bg-surface text-sm"
        />
        <p className="text-note text-muted-foreground">
          {draft.text.length} of {RULE_CHARS} characters
          {draft.text.length > VOICE_RULE_CHARS
            ? `. In Auto mode she reads the first ${VOICE_RULE_CHARS}.`
            : ""}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className={FIELD}>Applies to</span>
          <select
            value={draft.place}
            onChange={(event) => set({ place: event.target.value as RuleScope["kind"] })}
            className={`${SELECT_CLASS} block w-full`}
          >
            <option value="everywhere">Everywhere</option>
            <option value="work">One kind of work</option>
            <option value="app">One app</option>
            <option value="project" disabled={!projects.length}>
              {projects.length ? "One project" : "One project (no project yet)"}
            </option>
          </select>
        </label>
        {draft.place === "work" ? (
          <label className="space-y-1">
            <span className={FIELD}>Kind of work</span>
            <select
              value={draft.work}
              onChange={(event) => set({ work: event.target.value as RuleWork })}
              className={`${SELECT_CLASS} block w-full`}
            >
              {RULE_WORK.map((row) => (
                <option key={row.key} value={row.key}>
                  {workLabel(row.key)}
                </option>
              ))}
            </select>
            <span className="block text-note text-muted-foreground">{hint}</span>
          </label>
        ) : draft.place === "app" ? (
          <label className="space-y-1">
            <span className={FIELD}>App</span>
            <Input
              list={`${id}-apps`}
              value={draft.app}
              onChange={(event) => set({ app: event.target.value })}
              placeholder="Excel"
              className="h-8 bg-surface text-sm"
            />
            <datalist id={`${id}-apps`}>
              {RULE_APPS.map((row) => (
                <option key={row.name} value={row.name} />
              ))}
            </datalist>
          </label>
        ) : draft.place === "project" ? (
          <label className="space-y-1">
            <span className={FIELD}>Project</span>
            <select
              value={draft.project}
              onChange={(event) => set({ project: event.target.value })}
              className={`${SELECT_CLASS} block w-full`}
            >
              <option value="">Pick one…</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {draft.place === "app" && senses[SENSE_TOGGLE.foreground] !== true ? (
        <p className="flex flex-wrap items-center gap-2 text-note text-muted-foreground">
          FRIDAY sees which app is in front only while the sense “{SENSE_LABEL.foreground}” is on.
          Until then the rule holds when you name the app.
          <Button
            size="sm"
            variant="outline"
            className="h-6 px-2 text-note"
            onClick={() => preferences.setToggle(SENSE_TOGGLE.foreground, true)}
          >
            Turn it on
          </Button>
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className={FIELD}>Read it</span>
          <select
            value={draft.when}
            onChange={(event) => set({ when: event.target.value as RuleDraft["when"] })}
            className={`${SELECT_CLASS} block w-full`}
          >
            <option value="always">Always, where it applies</option>
            <option value="relevant">Only when the request is about it</option>
          </select>
        </label>
        {draft.when === "relevant" ? (
          <label className="space-y-1">
            <span className={FIELD}>Words that bring it in</span>
            <Input
              value={draft.topics}
              onChange={(event) => set({ topics: event.target.value })}
              placeholder="compare, tulna, which is better"
              className="h-8 bg-surface text-sm"
            />
            <span className="block text-note text-muted-foreground">
              Empty: the words of the rule itself.
            </span>
          </label>
        ) : null}
      </div>

      <div className="rounded-ctl border border-border/60 bg-background/60 p-2">
        <p className={FIELD}>She is told</p>
        <p className="mt-1 break-words text-data text-foreground">
          {read.ok
            ? read.rule.text
              ? `${scopePhrase(read.rule)}${read.rule.text}`
              : "Write the rule above."
            : read.why}
        </p>
      </div>
    </div>
  );
}
