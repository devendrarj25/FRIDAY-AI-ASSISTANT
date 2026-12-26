/**
 * The Test box of a plugin: one of its events with a made-up payload (run apart, so nothing real changes), or one of its
 * tools and commands, through the same approval gate as chat and voice.
 */
import { useState } from "react";
import { FlaskConical, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { LoadingState, StatusPill } from "@/components/friday/ui";
import { ArgsForm } from "@/components/friday/capability/ArgsForm";
import type { Page } from "@/components/friday/capability/capability-config";
import type { CapabilityView } from "@/components/friday/capability/capability-model";
import { TestAnswer } from "@/components/friday/capability/TestPanel";
import type { TestResult } from "@/components/friday/capability/use-test-box";
import { SELECT_CLASS } from "@/components/friday/tools/tool-args";
import { TIER_TONE, parseArgs, sampleArgs } from "@/components/friday/tools/tool-model";
import { runTry, triesOf } from "./plugin-test";
import type { PluginsLive } from "./use-plugins-live";

export function PluginTestBox({
  page,
  row: opened,
}: {
  page: Page<PluginsLive>;
  /** The open plugin; null under "Create and test", where one is picked. */
  row: CapabilityView | null;
}) {
  const { extra: live, supported, rows } = page;
  const [picked, setPicked] = useState("");
  const row = opened ?? rows.find((one) => one.id === picked) ?? null;
  const plugin = row ? live.plugins?.get(row.id) : undefined;
  const tries = row && plugin ? triesOf(row, plugin, live.facts) : [];
  // The one a link or a Test button pointed at, until another is picked here.
  const pointed = (opened && page.open?.highlight) || "";
  const [chosen, setChosen] = useState<{ from: string; key: string } | null>(null);
  const wanted = chosen && chosen.from === `${row?.id}:${pointed}` ? chosen.key : pointed;
  const what = tries.find((one) => one.key === wanted) ?? tries[0];
  const [typed, setTyped] = useState<{ key: string; text: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<(TestResult & { key: string }) | null>(null);
  const text =
    typed && what && typed.key === what.action.key ? typed.text : sampleArgs(what?.action);

  const run = async () => {
    if (!row || !what || running) return;
    const parsed = parseArgs(text);
    if (!parsed.ok) {
      toast.error(parsed.error);
      return;
    }
    setRunning(true);
    try {
      const answer = await runTry(row, what, parsed.args);
      setResult({ key: what.action.key, ...answer });
      if (answer.ok) toast.success(`${answer.label} ran.`);
      else toast.error(answer.output.slice(0, 200));
    } finally {
      setRunning(false);
      page.runsChanged();
    }
  };

  const doors = tries.filter((one) => !one.event);
  const events = tries.filter((one) => one.event);
  const shownResult = result && what && result.key === what.action.key ? result : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-meta">
        <span className="label-xs text-muted-foreground">Testing</span>
        {opened ? (
          <span className="text-foreground">{opened.name}</span>
        ) : (
          <select
            aria-label="Plugin to test"
            value={picked}
            onChange={(event) => setPicked(event.target.value)}
            disabled={!supported || running}
            className={`${SELECT_CLASS} max-w-[18rem]`}
          >
            <option value="">Pick a plugin</option>
            {rows.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
        )}
        {tries.length ? (
          <select
            aria-label="What to test"
            value={what?.key ?? ""}
            onChange={(event) =>
              setChosen({ from: `${row?.id}:${pointed}`, key: event.target.value })
            }
            disabled={running}
            className={`${SELECT_CLASS} max-w-[20rem]`}
          >
            {doors.length ? (
              <optgroup label="Tools and commands">
                {doors.map((one) => (
                  <option key={one.key} value={one.key}>
                    {one.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {events.length ? (
              <optgroup label="Events">
                {events.map((one) => (
                  <option key={one.key} value={one.key}>
                    {one.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
        ) : null}
        {what && what.risk !== "safe" ? (
          <StatusPill label={`${what.risk}: asks first`} tone={TIER_TONE[what.risk]} />
        ) : null}
        <Button
          size="sm"
          variant="outline"
          className="ml-auto h-8"
          disabled={!supported || running || !what}
          title={row ? undefined : "Pick a plugin first"}
          onClick={() => run()}
        >
          {running ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <FlaskConical className="size-3.5" />
          )}
          Test selected
        </Button>
      </div>
      {row && !plugin && !live.error ? <LoadingState label="Reading the plugin…" rows={2} /> : null}
      {plugin && !tries.length ? (
        <p className="text-note text-warning">
          This plugin hears no event and offers nothing to run, so there is nothing to test.
        </p>
      ) : null}
      {what ? (
        <>
          <p className="text-note text-muted-foreground">{what.summary}</p>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <p className="label-xs text-muted-foreground">Form</p>
              <ArgsForm
                key={what.action.key}
                action={what.action}
                text={text}
                onText={(next) => setTyped({ key: what.action.key, text: next })}
                disabled={running}
              />
            </div>
            <div className="min-w-0 space-y-1.5">
              <p className="label-xs text-muted-foreground">JSON</p>
              <Textarea
                id="tool-test-input"
                value={text}
                onChange={(event) => setTyped({ key: what.action.key, text: event.target.value })}
                aria-label="Test arguments (JSON)"
                spellCheck={false}
                className="h-36 font-mono text-xs"
                disabled={running}
              />
            </div>
          </div>
        </>
      ) : null}
      {shownResult ? (
        <TestAnswer result={shownResult} onClear={() => setResult(null)} />
      ) : (
        <p className="text-note text-muted-foreground">
          {running
            ? "Running…"
            : "An event runs apart and changes nothing real. A tool or command runs for real, and one that changes something asks you first."}
        </p>
      )}
    </div>
  );
}
