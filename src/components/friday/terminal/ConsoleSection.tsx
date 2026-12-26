/** The console: the live output filling the page, one line to type in, and the shell it runs with. */
import { useEffect, useRef, type RefObject } from "react";
import { BookmarkPlus, Copy, Home, Play, Square, SquareTerminal, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HudPanel } from "@/components/friday/ui";
import { SELECT_CLASS } from "@/components/friday/tools/tool-args";
import { toneText, type Tone } from "@/components/friday/tones";
import { ops, type OpsState, type TerminalLine } from "@/lib/friday/ops-engine";
import { cn } from "@/lib/utils";

const LINE_TONE: Record<TerminalLine["kind"], Tone> = {
  cmd: "primary",
  out: "muted",
  ok: "accent",
  warn: "warning",
  err: "destructive",
};

export function ConsoleSection({
  state,
  text,
  onText,
  inputRef,
  onCopy,
  onSave,
}: {
  state: OpsState;
  text: string;
  onText: (text: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  onCopy: (text: string, what: string) => void;
  onSave: (command: string) => void;
}) {
  const { terminal, cwd, shell, shells, runningCommand, history } = state;
  const view = useRef<HTMLPreElement>(null);
  /** Where the arrow keys are in the history; -1 is the line being typed. */
  const cursor = useRef(-1);
  const running = runningCommand !== null;
  useEffect(() => {
    const el = view.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [terminal]);

  const run = () => {
    if (!text.trim()) return;
    ops.submitCommand(text);
    cursor.current = -1;
    onText("");
  };
  const recall = (step: number) => {
    cursor.current = Math.max(-1, Math.min(cursor.current + step, history.length - 1));
    onText(cursor.current < 0 ? "" : (history[cursor.current] ?? ""));
  };
  const profiles = shells.length ? shells : [{ id: shell, label: shell, available: true }];
  return (
    <HudPanel
      title="Console"
      icon={SquareTerminal}
      hint={`${cwd}${running ? " · running" : ""}`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={shell}
            onChange={(event) => ops.setShell(event.target.value)}
            className={SELECT_CLASS}
            aria-label="Shell profile"
          >
            {profiles.map((one) => (
              <option
                key={one.id}
                value={one.id}
                disabled={!one.available}
                title={"reason" in one ? one.reason : undefined}
              >
                {one.label}
                {one.available ? "" : " (missing)"}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            variant="ghost"
            disabled={running}
            title={running ? "A command runs now" : "Back to the FRIDAY folder"}
            onClick={() => ops.submitCommand("home")}
          >
            <Home className="size-3.5" /> Home
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!terminal.length}
            title={terminal.length ? "Copy everything in the console" : "The console is empty"}
            onClick={() => onCopy(terminal.map((line) => line.text).join("\n"), "The console")}
          >
            <Copy className="size-3.5" /> Copy
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!running}
            title={running ? "End the command that runs" : "No command runs now"}
            onClick={() => ops.cancelCommand()}
          >
            <Square className="size-3.5" /> Stop
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!terminal.length}
            title={!terminal.length ? "Nothing to copy" : undefined}
            onClick={() => ops.clearTerminal()}
          >
            <Trash2 className="size-3.5" /> Clear
          </Button>
        </div>
      }
    >
      <pre
        ref={view}
        tabIndex={0}
        aria-label="Console output"
        className={cn(
          "overflow-auto whitespace-pre-wrap break-words rounded-ctl bg-background p-3 font-mono text-xs leading-relaxed",
          // A question above takes some of the height, so the line to type in stays in view.
          state.pendingCommand
            ? "h-[max(12rem,calc(100vh-36rem))]"
            : "h-[max(14rem,calc(100vh-27rem))]",
        )}
      >
        {terminal.length ? (
          terminal.map((line) => (
            <div key={line.id} className={toneText(LINE_TONE[line.kind])}>
              {line.text}
            </div>
          ))
        ) : (
          <div className="text-muted-foreground">
            The console is empty. Type a command below, or pick one under Ready commands.
          </div>
        )}
      </pre>
      <form
        className="mt-3 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          run();
        }}
      >
        <Input
          ref={inputRef}
          value={text}
          onChange={(event) => onText(event.target.value)}
          onKeyDown={(event) => {
            const selected =
              event.currentTarget.selectionStart !== event.currentTarget.selectionEnd;
            if (event.key === "c" && event.ctrlKey && running && !selected) {
              event.preventDefault();
              ops.cancelCommand();
            } else if (event.key === "ArrowUp" && history.length) {
              event.preventDefault();
              recall(1);
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              recall(-1);
            }
          }}
          aria-label={running ? "Input for the running command" : "Command"}
          placeholder={
            running ? "Send input to the running command…" : "Command, or ? ask FRIDAY…  (help)"
          }
          className="bg-surface font-mono text-sm"
        />
        <Button type="submit" disabled={!text.trim()}>
          <Play className="size-4" /> {running ? "Send" : "Run"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={!text.trim() || running}
          title="Keep this line under Ready commands"
          onClick={() => onSave(text)}
        >
          <BookmarkPlus className="size-4" /> Save
        </Button>
      </form>
    </HudPanel>
  );
}
