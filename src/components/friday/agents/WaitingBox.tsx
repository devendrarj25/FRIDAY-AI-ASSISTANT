/**
 * What a run waits for: a yes to its change, with every file it would touch and a tick for each, or a value it cannot
 * guess, such as the folder. A yes here only lets the run go on; the main process still shows the exact list once more.
 */
import { useId, useState } from "react";
import { Check, FolderOpen, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { pickFolder } from "@/lib/friday/desktop";
import type { AgentRunRecord, AgentWaiting } from "@/lib/friday/self/agent-run-store";
import type { AgentInput } from "@/lib/friday/self/agent-words";
import type { AgentWork } from "./use-agent-work";

const BOX = "space-y-2 rounded-ctl border border-warning/40 bg-warning/5 p-3 text-meta";
/** The folders of the owner that the runtime knows by name. */
const OWN_FOLDERS = ["Downloads", "Documents", "Desktop", "Pictures"];

function Approval({
  run,
  waiting,
  work,
}: {
  run: AgentRunRecord;
  waiting: AgentWaiting;
  work: AgentWork;
}) {
  const { lines, paths } = waiting;
  const [left, setLeft] = useState<ReadonlySet<string>>(() => new Set());
  const busy = work.isBusy(run.id);
  const chosen = (paths ?? []).filter((file) => !left.has(file));
  const part = Boolean(paths && chosen.length < paths.length);
  // Every file stands in the one folder the run works in: named once above, the lines stay short enough to read.
  const root = run.input.folder ?? "";
  const inRoot =
    root !== "" &&
    Boolean(
      paths?.every((file) => /^[\\/]/.test(file.slice(root.length)) && file.startsWith(root)),
    );
  const short = (line: string) =>
    inRoot ? line.split(`${root}/`).join("").split(`${root}\\`).join("") : line;
  const toggle = (file: string, on: boolean) =>
    setLeft((now) => {
      const next = new Set(now);
      if (on) next.delete(file);
      else next.add(file);
      return next;
    });
  return (
    <div className={BOX}>
      <p className="font-medium text-foreground">{waiting.question}</p>
      {paths?.length ? (
        <>
          <div className="flex flex-wrap items-center gap-2 text-note text-muted-foreground">
            <span aria-live="polite">
              {chosen.length} of {paths.length} ticked
            </span>
            {inRoot ? <span className="min-w-0 break-all">in {root}</span> : null}
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-note"
              disabled={busy || !left.size}
              onClick={() => setLeft(new Set())}
            >
              Tick all
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-note"
              disabled={busy || !chosen.length}
              onClick={() => setLeft(new Set(paths))}
            >
              Untick all
            </Button>
          </div>
          <ul
            aria-label="What it would change"
            className="max-h-72 space-y-1 overflow-auto rounded-ctl border border-border/60 bg-background p-2"
          >
            {paths.map((file, i) => (
              <li key={file}>
                <label className="flex items-start gap-2">
                  <Checkbox
                    className="mt-0.5"
                    checked={!left.has(file)}
                    disabled={busy}
                    onCheckedChange={(next) => toggle(file, next === true)}
                  />
                  <span
                    className="min-w-0 break-all font-mono text-note text-foreground"
                    title={file}
                  >
                    {short(lines[i] ?? file)}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      ) : lines.length ? (
        <ul
          aria-label="What it would do"
          className="max-h-72 list-disc space-y-0.5 overflow-auto pl-5 text-foreground"
        >
          {lines.map((line, i) => (
            <li key={`${i}-${line}`} className="break-words">
              {line}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          className="h-8"
          disabled={busy || work.halted || Boolean(paths && !chosen.length)}
          onClick={() => void work.approve(run, part ? chosen : undefined)}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
          {part ? `Do it for ${chosen.length}` : "Do it"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-8"
          disabled={busy || work.halted}
          onClick={() => void work.decline(run)}
        >
          <X className="size-4" />
          No, change nothing
        </Button>
        <span className="text-note text-muted-foreground">
          FRIDAY shows you the exact list once more before anything changes.
        </span>
      </div>
    </div>
  );
}

/** The answer as the runtime takes it: a folder is words, everything else it asks for is a number. */
const inputOf = (field: string, value: string): AgentInput | null => {
  const text = value.trim();
  if (!text) return null;
  if (field === "folder") return { folder: text };
  const number = Number(text);
  return Number.isFinite(number) ? { [field]: number } : null;
};

function Question({
  run,
  waiting,
  work,
}: {
  run: AgentRunRecord;
  waiting: AgentWaiting;
  work: AgentWork;
}) {
  const id = useId();
  const [value, setValue] = useState("");
  const busy = work.isBusy(run.id);
  const field = waiting.field ?? "folder";
  const folder = field === "folder";
  const input = inputOf(field, value);
  return (
    <form
      className={BOX}
      onSubmit={(event) => {
        event.preventDefault();
        if (input && !busy) void work.answer(run, input);
      }}
    >
      <label htmlFor={id} className="block font-medium text-foreground">
        {waiting.question}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          value={value}
          disabled={busy}
          placeholder={folder ? "Downloads, or a full path" : "A number"}
          inputMode={folder ? undefined : "decimal"}
          className="h-8 min-w-[14rem] flex-1 text-xs"
          onChange={(event) => setValue(event.target.value)}
        />
        {folder ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8"
            disabled={busy}
            onClick={() => {
              void pickFolder().then((picked) => {
                if (picked) setValue(picked);
              });
            }}
          >
            <FolderOpen className="size-4" />
            Choose a folder
          </Button>
        ) : null}
        <Button type="submit" size="sm" className="h-8" disabled={busy || !input || work.halted}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
          Go on
        </Button>
      </div>
      {folder ? (
        <p className="flex flex-wrap items-center gap-1.5 text-note text-muted-foreground">
          Or one of yours
          {OWN_FOLDERS.map((name) => (
            <button
              key={name}
              type="button"
              disabled={busy}
              className="friday-btn rounded-ctl border border-primary/25 px-1.5 py-0.5 text-note text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
              onClick={() => setValue(name)}
            >
              {name}
            </button>
          ))}
        </p>
      ) : null}
    </form>
  );
}

export function WaitingBox({ run, work }: { run: AgentRunRecord; work: AgentWork }) {
  const { waiting } = run;
  if (run.status !== "waiting" || !waiting) return null;
  // Another list is another question: what was ticked for the old one does not count.
  const key = waiting.hash || waiting.question;
  return waiting.reason === "approval" ? (
    <Approval key={key} run={run} waiting={waiting} work={work} />
  ) : (
    <Question key={key} run={run} waiting={waiting} work={work} />
  );
}
