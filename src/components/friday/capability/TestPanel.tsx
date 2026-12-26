/**
 * The Test box: pick an action, fill its parameters as a form or as JSON (both show the same thing), run it through the
 * same approval gate as chat and voice, and read the answer with its result, time and size. It is mounted once: inside
 * an open item's Details, else under "Create and test" with a picker.
 */
import { Copy, FlaskConical, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { StatusPill, toneForStatus } from "@/components/friday/ui";
import { copyText } from "@/lib/friday/clipboard";
import { ArgsForm } from "./ArgsForm";
import { SELECT_CLASS } from "../tools/tool-args";
import type { CapabilityView } from "./capability-model";
import { OUTPUT_SHOWN, type TestBox, type TestResult } from "./use-test-box";
import { aWord, useWords } from "./words";

/** What a run gave, with its result, time and size. A run that only lacks an input is no failure: it says which. */
export function TestAnswer({ result, onClear }: { result: TestResult; onClear: () => void }) {
  const cut = result.output.length > OUTPUT_SHOWN;
  const copy = async () => {
    if (await copyText(result.output)) toast.success("Output copied.");
    else toast.error("The output could not be copied.");
  };
  return (
    <div className="space-y-1.5" role="region" aria-label="Test output">
      <div className="flex flex-wrap items-center gap-2 text-note text-muted-foreground">
        <StatusPill
          label={result.ok ? "ok" : result.needs ? "needs input" : "failed"}
          tone={result.ok ? "accent" : result.needs ? "warning" : "destructive"}
        />
        {result.onlyYou ? (
          <span title="This answer stays on this screen. No model, voice or log gets it.">
            <StatusPill label="private" tone="muted" />
          </span>
        ) : null}
        <span className="text-foreground">{result.label}</span>
        {result.ms !== null ? <span className="font-mono">{result.ms} ms</span> : null}
        <span>{new Date(result.at).toLocaleTimeString()}</span>
        <span className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="outline" className="h-7 px-2 text-note" onClick={() => copy()}>
            <Copy className="size-3" />
            Copy output
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-note"
            onClick={() => onClear()}
          >
            <X className="size-3" />
            Clear output
          </Button>
        </span>
      </div>
      <pre
        tabIndex={0}
        aria-label="Output text"
        className={`max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-ctl border border-border/60 bg-background p-2 text-data-sm leading-relaxed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${result.ok ? "" : result.needs ? "text-warning" : "text-destructive"}`}
      >
        {cut ? result.output.slice(0, OUTPUT_SHOWN) : result.output}
      </pre>
      {cut ? (
        <p className="text-note text-warning">
          Cut here: the first {OUTPUT_SHOWN.toLocaleString()} of{" "}
          {result.output.length.toLocaleString()} characters are shown. Copy output takes all of it.
        </p>
      ) : null}
    </div>
  );
}

export function TestPanel({
  test,
  supported,
  rows,
}: {
  test: TestBox;
  supported: boolean;
  /** With a list the box has its own picker (no Details is open). */
  rows?: CapabilityView[];
}) {
  const words = useWords();
  const { row: testRow, action, text } = test;
  const busy = test.running !== null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-meta">
        <span className="label-xs text-muted-foreground">Testing</span>
        {rows ? (
          <select
            aria-label={`${words.One} to test`}
            value={testRow?.id ?? ""}
            onChange={(event) => test.pick(event.target.value)}
            disabled={!supported || busy}
            className={`${SELECT_CLASS} max-w-[18rem]`}
          >
            <option value="">Pick {aWord(words.one)}</option>
            {rows.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-foreground">{testRow ? testRow.name : `no ${words.one} open`}</span>
        )}
        {testRow && !testRow.single ? (
          <select
            aria-label="Action to test"
            value={action?.name ?? ""}
            onChange={(event) => test.pick(testRow.id, event.target.value)}
            disabled={busy}
            className={`${SELECT_CLASS} max-w-[18rem]`}
          >
            {testRow.actions.map((a) => (
              <option key={a.name} value={a.name}>
                {a.name} ({a.risk}
                {a.enabled ? "" : ", off"})
              </option>
            ))}
          </select>
        ) : null}
        {action && action.risk !== "safe" ? (
          <StatusPill label={`${action.risk}: asks first`} tone={toneForStatus("ask")} />
        ) : null}
        <Button
          size="sm"
          variant="outline"
          className="ml-auto h-8"
          disabled={!supported || busy || !testRow || !action}
          title={testRow ? undefined : `Pick ${aWord(words.one)} first`}
          onClick={() => test.run()}
        >
          {busy ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <FlaskConical className="size-3.5" />
          )}
          Test selected
        </Button>
      </div>
      {action?.summary ? <p className="text-note text-muted-foreground">{action.summary}</p> : null}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="min-w-0 space-y-1.5">
          <p className="label-xs text-muted-foreground">Form</p>
          {action ? (
            <ArgsForm
              key={action.key}
              action={action}
              text={text}
              onText={test.setText}
              disabled={busy}
            />
          ) : (
            <p className="text-note text-muted-foreground">
              Pick {aWord(words.one)} to see a field for each of its parameters.
            </p>
          )}
        </div>
        <div className="min-w-0 space-y-1.5">
          <p className="label-xs text-muted-foreground">JSON</p>
          <Textarea
            id="tool-test-input"
            value={testRow ? text : ""}
            onChange={(event) => test.setText(event.target.value)}
            placeholder={
              testRow
                ? 'Arguments as JSON, e.g. {"path":"README.md"}'
                : `Pick the ${words.one} to test above`
            }
            aria-label="Test arguments (JSON)"
            spellCheck={false}
            className="h-36 font-mono text-xs"
            disabled={busy || !testRow}
          />
        </div>
      </div>
      {test.result ? (
        <TestAnswer result={test.result} onClear={test.clearResult} />
      ) : (
        <p className="text-note text-muted-foreground">
          {busy
            ? "Running… a write or exec action waits for your yes first."
            : "A test runs the action through the same approval gate as chat and voice; a write or exec action asks you first. The answer shows here, and the run is added to Recent runs without its input."}
        </p>
      )}
    </div>
  );
}
