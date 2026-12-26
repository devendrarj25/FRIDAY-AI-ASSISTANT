/** Runs a project's commands: its checks in one press, the commands that fit its files, or any command typed here. */
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { Bug, Copy, Eraser, Loader2, MoreHorizontal, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { StatusPill } from "@/components/friday/ui";
import { brain } from "@/lib/friday/brain-engine";
import { copyText } from "@/lib/friday/clipboard";
import { formatSandboxExtra } from "@/lib/friday/sandbox-awareness";
import { summarizeSandboxOutput } from "@/lib/friday/sandbox-command";
import { useBrain } from "@/lib/friday/use-brain";
import { presetsFor } from "./sandbox-model";
import type { Sandbox } from "./use-sandbox";

const CHECK_TONE = {
  waiting: "muted",
  running: "primary",
  ok: "accent",
  failed: "destructive",
  stopped: "muted",
} as const;

export function ProjectRun({ sandbox }: { sandbox: Sandbox }) {
  const { activeRunId } = useBrain();
  const { output, runId, end, checks, files } = sandbox;
  const errors = summarizeSandboxOutput(output);
  const { fit, more } = presetsFor(files);
  const consoleRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const box = consoleRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [output]);
  const running = Boolean(runId);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" disabled={running} onClick={() => sandbox.runChecks()}>
          <Play className="size-3.5" /> Run checks
        </Button>
        {fit.map((preset) => (
          <Button
            key={preset.id}
            size="sm"
            variant="outline"
            disabled={running}
            title={preset.command}
            onClick={() => sandbox.run(preset.command)}
          >
            {preset.label}
          </Button>
        ))}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" disabled={running}>
              <MoreHorizontal className="size-3.5" /> More commands
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-72 overflow-y-auto">
            {more.map((preset) => (
              <DropdownMenuItem key={preset.id} onSelect={() => void sandbox.run(preset.command)}>
                {preset.label}
                <span className="ml-auto pl-4 font-mono text-meta-sm text-muted-foreground">
                  {preset.command}
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!running) void sandbox.run();
        }}
      >
        <Input
          value={sandbox.command}
          onChange={(event) => sandbox.setCommand(event.target.value)}
          aria-label="Command to run"
          placeholder="Command to run inside the sandbox project"
          className="h-8 min-w-0 flex-1 font-mono text-xs"
        />
        {running ? (
          <Button size="sm" type="button" variant="destructive" onClick={() => sandbox.stop()}>
            <Square className="size-3.5" /> Stop
          </Button>
        ) : (
          <Button size="sm" type="submit" disabled={!sandbox.command.trim()}>
            <Play className="size-3.5" /> Run
          </Button>
        )}
      </form>
      {checks.length ? (
        <ul aria-label="Checks" className="flex flex-wrap gap-1.5">
          {checks.map((check) => (
            <li key={check.id}>
              <StatusPill label={`${check.label}: ${check.state}`} tone={CHECK_TONE[check.state]} />
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex min-h-8 flex-wrap items-center gap-2 text-meta text-muted-foreground">
        {running ? (
          <span role="status" className="flex items-center gap-1.5 text-primary">
            <Loader2 className="size-3.5 animate-spin" /> Running {sandbox.command}
          </span>
        ) : end ? (
          <>
            <StatusPill
              label={
                end.ok
                  ? "finished"
                  : end.stopped
                    ? "stopped"
                    : `failed${end.code === null ? "" : ` (exit ${end.code})`}`
              }
              tone={end.ok ? "accent" : end.stopped ? "muted" : "destructive"}
            />
            <span className="min-w-0 truncate" title={end.command}>
              {end.command} · {(end.ms / 1000).toFixed(1)} s
              {end.isolated === false ? " · not kept apart from this PC" : ""}
            </span>
          </>
        ) : (
          <span>Nothing was run in this window yet.</span>
        )}
        <span className="ml-auto flex gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={Boolean(activeRunId) || !output}
            title={output ? "FRIDAY reads the output and names the cause" : "Run something first"}
            onClick={() => {
              // The output is tool output: it travels in the extra block, never inside the typed prompt.
              const result = brain.send("find the errors in the sandbox", {
                extra: formatSandboxExtra(),
                promptOrigin: "typed",
              });
              if (result.accepted) toast.success("FRIDAY answers in the chat.");
              else toast.error(result.message || "FRIDAY is busy.");
            }}
          >
            <Bug className="size-3.5" /> Ask about errors
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!output}
            onClick={() =>
              copyText(output).then((ok) =>
                ok ? toast.success("Output copied.") : toast.error("It could not be copied."),
              )
            }
          >
            <Copy className="size-3.5" /> Copy
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!output || running}
            onClick={sandbox.clearOutput}
          >
            <Eraser className="size-3.5" /> Clear
          </Button>
        </span>
      </div>
      <pre
        ref={consoleRef}
        tabIndex={0}
        aria-label="Output"
        className="max-h-72 min-h-24 overflow-auto whitespace-pre-wrap break-words rounded-ctl bg-background p-3 text-data leading-relaxed text-muted-foreground"
      >
        {output || "Output from the isolated run appears here."}
      </pre>
      {errors ? (
        <div>
          <p className="label-xs mb-1 text-destructive">Error lines</p>
          <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-ctl bg-background p-3 text-data leading-relaxed text-destructive">
            {errors}
          </pre>
        </div>
      ) : null}
    </div>
  );
}
