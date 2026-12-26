/**
 * The Test box of a skill: say it as in chat, fill its fields, or pick one of its own examples. It runs through the same
 * gate as chat; a skill that lacks an input says which one, and that is not a failure.
 */
import { useState } from "react";
import { FlaskConical, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusPill } from "@/components/friday/ui";
import { ArgsForm } from "@/components/friday/capability/ArgsForm";
import type { Page } from "@/components/friday/capability/capability-config";
import type { CapabilityView } from "@/components/friday/capability/capability-model";
import { TestAnswer } from "@/components/friday/capability/TestPanel";
import type { TestResult } from "@/components/friday/capability/use-test-box";
import { SELECT_CLASS } from "@/components/friday/tools/tool-args";
import { TIER_TONE, parseArgs, type ToolActionView } from "@/components/friday/tools/tool-model";
import { fieldsOf, triesOf } from "./skill-model";
import { runSkillTest } from "./skill-test";
import type { SkillsLive } from "./use-skills-live";

/** More fields than this start folded: the words of a request fill most of them. */
const FEW_FIELDS = 4;

const NOTHING = { id: "", words: "", fields: "{}" };

export function SkillTestBox({
  page,
  row: opened,
}: {
  page: Page<SkillsLive>;
  /** The open skill; null under "Create and test", where one is picked. */
  row: CapabilityView | null;
}) {
  const { extra: live, supported, rows } = page;
  const [picked, setPicked] = useState("");
  const row = opened ?? rows.find((one) => one.id === picked) ?? null;
  const skill = row ? live.skillOf(row.id) : undefined;
  const tries = triesOf(skill);
  const first = tries[0];
  const [typed, setTyped] = useState(NOTHING);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  // Until something is typed the box holds the skill's first example.
  const now =
    row && typed.id === row.id
      ? typed
      : {
          id: row?.id ?? "",
          words: first?.prompt ?? "",
          fields: JSON.stringify(first?.fields ?? {}, null, 2),
        };
  const fields = fieldsOf(skill);
  const base = row?.actions[0];
  const action: ToolActionView | null =
    base && Object.keys(fields).length
      ? {
          ...base,
          params: {
            type: "object",
            properties: fields,
            required: (skill?.params?.required ?? []).filter((name) => name !== "prompt"),
          } as ToolActionView["params"],
          example: null,
        }
      : null;

  const run = async (words: string, fieldText: string) => {
    if (!row || running) return;
    const parsed = parseArgs(fieldText);
    if (!parsed.ok) {
      toast.error(parsed.error);
      return;
    }
    setRunning(true);
    try {
      const answer = await runSkillTest(row, parsed.args, words, skill?.private === true);
      setResult(answer);
      if (answer.ok) toast.success(`${row.name} ran.`);
      else if (answer.needs) toast.message(`${row.name} needs ${answer.needs.join(", ")}.`);
      else if (answer.refused) toast.message(`${row.name}: ${answer.output.slice(0, 200)}`);
      else toast.error(answer.output.slice(0, 200));
    } finally {
      setRunning(false);
      page.runsChanged();
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-meta">
        <span className="label-xs text-muted-foreground">Testing</span>
        {opened ? (
          <span className="text-foreground">{opened.name}</span>
        ) : (
          <select
            aria-label="Skill to test"
            value={picked}
            onChange={(event) => setPicked(event.target.value)}
            disabled={!supported || running}
            className={`${SELECT_CLASS} max-w-[18rem]`}
          >
            <option value="">Pick a skill</option>
            {rows.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
        )}
        {base && base.risk !== "safe" ? (
          <StatusPill label={`${base.risk}: asks first`} tone={TIER_TONE[base.risk]} />
        ) : null}
        <Button
          size="sm"
          variant="outline"
          className="ml-auto h-8"
          disabled={!supported || running || !row}
          onClick={() => run(now.words, now.fields)}
        >
          {running ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <FlaskConical className="size-3.5" />
          )}
          Test selected
        </Button>
      </div>
      {row ? (
        <>
          <label className="block space-y-1.5">
            <span className="label-xs text-muted-foreground">Say it as you would in chat</span>
            <Input
              id="tool-test-input"
              value={now.words}
              placeholder="In English, Hinglish or Hindi, with the values in it"
              disabled={running}
              className="h-8 text-xs"
              onChange={(event) => setTyped({ ...now, words: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Enter") void run(now.words, now.fields);
              }}
            />
          </label>
          {tries.length ? (
            <div className="flex flex-wrap items-center gap-1.5 text-note text-muted-foreground">
              Try
              {tries.map((one) => (
                <button
                  key={one.label}
                  type="button"
                  disabled={running}
                  className="friday-btn max-w-full truncate rounded-ctl border border-primary/25 px-1.5 py-0.5 text-note text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                  title={one.label}
                  onClick={() => {
                    const text = JSON.stringify(one.fields, null, 2);
                    setTyped({ id: row.id, words: one.prompt, fields: text });
                    void run(one.prompt, text);
                  }}
                >
                  {one.label}
                </button>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
      {result && result.toolId === row?.id ? (
        <TestAnswer result={result} onClear={() => setResult(null)} />
      ) : (
        <p className="text-note text-muted-foreground">
          {running
            ? "Running… a skill that changes something waits for your yes first."
            : "A test counts in the run log and teaches FRIDAY nothing. Clear answers only: a skill that lacks a value asks for it."}
        </p>
      )}
      {action ? (
        <details open={Object.keys(fields).length <= FEW_FIELDS} className="text-meta">
          <summary className="label-xs cursor-pointer rounded-ctl text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
            Or fill its fields ({Object.keys(fields).length})
          </summary>
          <div className="mt-2">
            <ArgsForm
              key={action.key}
              action={action}
              text={now.fields}
              onText={(next) => setTyped({ ...now, fields: next })}
              disabled={running}
            />
          </div>
        </details>
      ) : null}
    </div>
  );
}
