/** "Which rules hold for this sentence, and why": the same comparison a real turn makes. Nothing is sent. */
import { useMemo, useState } from "react";
import { FlaskConical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  DataTable,
  EmptyState,
  FilterTabs,
  LoadingState,
  StatusPill,
} from "@/components/friday/ui";
import { SELECT_CLASS } from "@/components/friday/tools/tool-args";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { identity, type IdentityRule } from "@/lib/friday/brain/identity";
import { RULE_APPS } from "@/lib/friday/brain/rule-match";
import type { RuleMoment } from "@/lib/friday/brain/rule-scope";
import { useIdentity, useOpenProjects, useRulesReady } from "./use-rules";

const isPlaced = (rule: IdentityRule) => rule.scope !== undefined || rule.when === "relevant";

const EXAMPLES = [
  "Fix the bug in this script",
  "Rahul ko ek mail likho",
  "इस महीने के खर्च का हिसाब करो",
  "Compare two laptops for me",
];

export function RuleTest({
  only,
  onOpen,
}: {
  /** Test one rule alone (in its sheet). */
  only?: string;
  onOpen?: (rule: IdentityRule) => void;
}) {
  const state = useIdentity();
  const ready = useRulesReady();
  const projects = useOpenProjects();
  const [line, setLine] = useState("");
  const [spoken, setSpoken] = useState(false);
  const [app, setApp] = useState("");
  const [project, setProject] = useState<string | null>(null);
  const [shown, setShown] = useState<"yes" | "no">("yes");
  const openProject = project ?? projects.active;
  const rows = useMemo(() => {
    // The store is read through `judge`; its snapshot says when to read again.
    void state;
    if (!ready || !line.trim()) return [];
    const picked = projects.all.find((row) => row.id === openProject);
    const moment: RuleMoment = {
      line,
      spoken,
      project: picked ?? null,
      ...(app ? { window: app } : {}),
    };
    return (
      identity
        .judge(moment)
        .map((row, index) => ({ ...row, number: index + 1 }))
        .filter((row) => !only || row.rule.id === only)
        // What a sentence decides comes first; the rules that always hold follow in their order.
        .sort((a, b) => Number(isPlaced(b.rule)) - Number(isPlaced(a.rule)))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the project list is a fresh array on every render
  }, [state, ready, line, spoken, app, openProject, only]);
  const yes = rows.filter((row) => row.verdict.applies);
  const no = rows.filter((row) => !row.verdict.applies);
  const list = only ? rows : shown === "yes" ? yes : no;

  return (
    <div className="space-y-3">
      <Input
        value={line}
        onChange={(event) => setLine(event.target.value)}
        placeholder="Type a sentence as you would say it to FRIDAY…"
        aria-label="Sentence to test"
        className="h-9 text-sm"
      />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-note text-muted-foreground">
        <label className="flex items-center gap-2">
          <Checkbox checked={spoken} onCheckedChange={(next) => setSpoken(next === true)} />
          Spoken in Auto mode
        </label>
        <label className="flex items-center gap-1.5">
          App in front
          <select
            value={app}
            onChange={(event) => setApp(event.target.value)}
            className={SELECT_CLASS}
          >
            <option value="">None known</option>
            {RULE_APPS.map((row) => (
              <option key={row.name}>{row.name}</option>
            ))}
          </select>
        </label>
        {projects.all.length ? (
          <label className="flex items-center gap-1.5">
            Open project
            <select
              value={openProject}
              onChange={(event) => setProject(event.target.value)}
              className={SELECT_CLASS}
            >
              <option value="">None</option>
              {projects.all.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {!line.trim() ? (
        <EmptyState
          icon={FlaskConical}
          title="Which rules hold for a sentence?"
          hint="Type one above, or try an example. Every rule answers with yes or no and its reason. Nothing is sent to a model."
          action={
            <div className="flex flex-wrap justify-center gap-1.5">
              {EXAMPLES.map((example) => (
                <Button
                  key={example}
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  onClick={() => setLine(example)}
                >
                  {example}
                </Button>
              ))}
            </div>
          }
        />
      ) : !ready ? (
        <LoadingState label="Reading the rules…" rows={2} />
      ) : (
        <>
          {only ? null : (
            <FilterTabs
              label="Result"
              value={shown}
              onChange={(key) => setShown(key as "yes" | "no")}
              tabs={[
                { key: "yes", label: `Hold (${yes.length})` },
                { key: "no", label: `Do not hold (${no.length})` },
              ]}
            />
          )}
          {list.length ? (
            <DataTable
              columns={["No.", "Rule", "Holds", "Why"]}
              rowKey={(index) => list[index]!.rule.id}
              rows={list.map(({ rule, verdict, number }) => [
                <span key="n" className="font-mono text-xs text-muted-foreground">
                  {number}
                </span>,
                onOpen ? (
                  <button
                    key="r"
                    type="button"
                    className="block min-w-[14rem] max-w-[34rem] whitespace-normal text-left text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    onClick={() => onOpen(rule)}
                  >
                    <span className="line-clamp-2">{rule.text}</span>
                  </button>
                ) : (
                  <span
                    key="r"
                    className="line-clamp-2 min-w-[14rem] max-w-[34rem] whitespace-normal text-foreground"
                  >
                    {rule.text}
                  </span>
                ),
                <StatusPill
                  key="h"
                  label={verdict.applies ? "yes" : "no"}
                  tone={verdict.applies ? "accent" : "muted"}
                />,
                <span
                  key="w"
                  className="block min-w-[12rem] max-w-[24rem] whitespace-normal text-xs text-muted-foreground"
                >
                  {verdict.why}
                </span>,
              ])}
            />
          ) : (
            <p className="text-xs text-muted-foreground">
              {shown === "yes" ? "No rule holds for this sentence." : "Every rule holds for it."}
            </p>
          )}
        </>
      )}
    </div>
  );
}
