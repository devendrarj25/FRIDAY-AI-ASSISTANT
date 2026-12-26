/** The Terminal page: the console, ready and saved commands, what ran, and the shells of this PC. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { History, MonitorDown, Star, SquareTerminal, SwatchBook } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { ErrorState } from "@/components/friday/PageStates";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { SummaryTiles } from "@/components/friday/capability/SummaryTiles";
import { useNow } from "@/components/friday/tasks/use-desk";
import { EmptyState, LoadingState } from "@/components/friday/ui";
import { usePageAsk } from "@/components/friday/use-page-ask";
import { deferEffect } from "@/lib/friday/defer-effect";
import { askText } from "@/lib/friday/ask-owner";
import { copyText } from "@/lib/friday/clipboard";
import { ops } from "@/lib/friday/ops-engine";
import { useAutonomy } from "@/lib/friday/self/use-self";
import { terminalAvailable } from "@/lib/friday/terminal";
import { formatTerminalExtra, registerTerminalAsk } from "@/lib/friday/terminal-awareness";
import {
  READY_COMMANDS,
  consoleLine,
  savedCommands,
  shellFor,
  type SavedCommand,
} from "@/lib/friday/terminal-commands";
import { TERMINAL_ADDRESS } from "@/lib/friday/terminal-sections";
import { useOps } from "@/lib/friday/use-ops";
import { usePageSection } from "@/lib/friday/use-page-section";
import { CommandsSection } from "./CommandsSection";
import { ConsoleSection } from "./ConsoleSection";
import { HistorySection } from "./HistorySection";
import { PendingCommandCard } from "./PendingCommandCard";
import { ShellsSection } from "./ShellsSection";
import type { RunFilter } from "./run-filter";

const ICONS = { console: SquareTerminal, commands: Star, history: History, shells: SwatchBook };

export function TerminalPage() {
  const state = useOps();
  const { pendingCommand, runningCommand, shells, shell, runs, cwd } = state;
  const { halted } = useAutonomy();
  const saved = useSyncExternalStore(savedCommands.subscribe, savedCommands.get, savedCommands.get);
  const [section, setSection] = usePageSection(TERMINAL_ADDRESS);
  const now = useNow();
  const desktop = terminalAvailable();
  const [text, setText] = useState("");
  const [filter, setFilter] = useState<RunFilter>("all");
  const [ready, setReady] = useState(!desktop);
  const [failure, setFailure] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const { ask, place, asked } = usePageAsk("terminal", formatTerminalExtra);

  const start = useCallback(async () => {
    setFailure("");
    try {
      await ops.initTerminal();
      setReady(true);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "The terminal did not answer.");
    }
  }, []);
  useEffect(() => deferEffect(() => void start()), [start]);
  useEffect(() => {
    registerTerminalAsk(ask);
    return () => registerTerminalAsk(null);
  }, [ask]);

  const copy = async (what: string, name: string) => {
    if (await copyText(what)) toast.success(`${name} copied.`);
    else toast.error("Copying was blocked. Click in the window and try again.");
  };
  const toConsole = () => {
    setSection("console");
    // The line is drawn with the section; the cursor goes in it once it is there.
    setTimeout(() => inputRef.current?.focus(), 0);
  };
  const useLine = (command: string, inShell: string) => {
    if (inShell && inShell !== shell) ops.setShell(inShell);
    setText(consoleLine(command));
    toConsole();
  };
  const runLine = (command: string, inShell: string) => {
    ops.submitCommand(`!${command}`, inShell ? { shell: inShell } : {});
    toConsole();
  };
  const save = async (command: string, old?: SavedCommand) => {
    const line =
      command.replace(/^[!?]\s*/, "") ||
      (await askText({
        title: "Add your own command",
        label: "Command",
        lines: [`It runs in ${shell}, the shell the console uses now.`],
        placeholder: "ipconfig /all",
        confirmLabel: "Next",
      }));
    if (!line) return;
    const label = await askText({
      title: old ? "Change the name" : "Name this command",
      label: "Name",
      lines: [line],
      value: old?.label ?? "",
      placeholder: "What it does, in a few words",
      confirmLabel: "Save",
    });
    if (label === null) return;
    const answer = savedCommands.save({
      label,
      command: line,
      shell: old?.shell ?? shell,
      ...(old ? { id: old.id } : {}),
    });
    if (answer.ok)
      toast.success(`Saved as "${label.trim()}".`, {
        action: { label: "Show", onClick: () => setSection("commands") },
      });
    else toast.error(answer.error);
  };
  const edit = async (row: SavedCommand) => {
    const command = await askText({
      title: `Change "${row.label}"`,
      label: "Command",
      value: row.command,
      confirmLabel: "Next",
    });
    if (command !== null) await save(command, row);
  };
  const remove = (row: SavedCommand) => {
    savedCommands.remove(row.id);
    toast.success(`"${row.label}" is removed.`, {
      action: { label: "Undo", onClick: () => savedCommands.putBack(row) },
    });
  };

  const held = halted
    ? "Stop everything is on"
    : runningCommand
      ? "A command runs now"
      : pendingCommand
        ? "A command waits for your answer"
        : "";
  const available = shells.filter((one) => one.available).length;
  const last = runs[0];
  const failed = runs.filter((run) => !run.ok).length;
  const readyHere = READY_COMMANDS.filter(
    (one) => "shell" in shellFor(one.shell, shells, shell),
  ).length;

  return (
    <AppShell title="Terminal" subtitle="cmd · PowerShell · WSL · Git Bash · FRIDAY venv">
      <div className="mb-3">
        <SummaryTiles
          label="Terminal at a glance"
          tiles={[
            {
              key: "last",
              label: "Now",
              value: runningCommand ? "Running" : pendingCommand ? "Asks" : "Ready",
              state: runningCommand
                ? "a command works"
                : pendingCommand
                  ? "for your yes"
                  : last
                    ? `last one ${last.ok ? "worked" : "failed"}`
                    : "nothing ran yet",
              tone: pendingCommand ? "warning" : runningCommand ? "primary" : "accent",
              on: section === "console",
              does: "Show the console",
              onPress: () => setSection("console"),
            },
            {
              key: "ran",
              label: "Commands",
              value: runs.length,
              state: failed ? `${failed} failed` : "since FRIDAY opened",
              tone: failed ? "warning" : "muted",
              on: section === "history",
              does: "Show what ran",
              onPress: () => {
                setFilter("all");
                setSection("history");
              },
            },
            {
              key: "ready",
              label: "Ready commands",
              value: ready && desktop ? readyHere + saved.length : null,
              state: `${saved.length} yours`,
              tone: "primary",
              on: section === "commands",
              does: "Show the ready commands",
              onPress: () => setSection("commands"),
            },
            {
              key: "shells",
              label: "Shells",
              value: ready && desktop ? available : null,
              state: `${shell} in use`,
              tone: "accent",
              on: section === "shells",
              does: "Show the shells of this PC",
              onPress: () => setSection("shells"),
            },
          ]}
        />
      </div>
      {pendingCommand ? (
        <PendingCommandCard
          pending={pendingCommand}
          onAnswer={(allowed) => {
            if (allowed) toConsole();
            else toast.message("Denied. The command did not run.");
          }}
        />
      ) : null}
      <SectionPageTabs
        address={TERMINAL_ADDRESS}
        icons={ICONS}
        value={section}
        onChange={setSection}
        badges={{
          ...(pendingCommand ? { console: { warning: "a command waits for your answer" } } : {}),
          ...(ready && desktop ? { commands: { count: readyHere + saved.length } } : {}),
          history: { count: runs.length },
        }}
        label="Sections of Terminal"
      />
      <SectionPanel address={TERMINAL_ADDRESS} value={section} className="mt-3 space-y-4">
        {!desktop ? (
          <EmptyState
            icon={MonitorDown}
            title="This is only a preview of the terminal"
            hint="A browser cannot run commands on your PC. Open the FRIDAY desktop app for the real one."
          />
        ) : null}
        {failure ? (
          <ErrorState
            title="The terminal could not start"
            error={failure}
            onRetry={() => void start()}
          />
        ) : null}
        {!ready && section !== "console" ? (
          failure ? null : (
            <LoadingState label="Reading the shells of this PC…" rows={4} />
          )
        ) : section === "console" ? (
          <ConsoleSection
            state={state}
            text={text}
            onText={setText}
            inputRef={inputRef}
            onCopy={(what, name) => void copy(what, name)}
            onSave={(command) => void save(command)}
          />
        ) : section === "commands" ? (
          <CommandsSection
            state={state}
            held={held}
            onUse={useLine}
            onRun={runLine}
            onCopy={(what, name) => void copy(what, name)}
            onSave={() => void save("")}
            onEdit={(row) => void edit(row)}
            onRemove={remove}
          />
        ) : section === "history" ? (
          <HistorySection
            runs={runs}
            now={now}
            filter={filter}
            onFilter={setFilter}
            held={held}
            onAgain={(run) => runLine(run.command, run.shell)}
            onSave={(command) => void save(command)}
            onCopy={(what, name) => void copy(what, name)}
            onAsk={(run) =>
              ask(
                `Why did that fail in the terminal? ${run.command} (in ${run.cwd}, ${run.error || (run.code === null ? "it was stopped" : `exit ${run.code}`)})`,
              )
            }
          />
        ) : (
          <ShellsSection
            shells={shells}
            current={shell}
            onUse={(one) => {
              ops.setShell(one.id);
              toast.success(`The console uses ${one.label} now.`);
            }}
          />
        )}
        <div ref={place}>
          <AskFridayPanel
            key={asked}
            open={asked > 0}
            page="terminal"
            about={`FRIDAY can see this console: the folder (${cwd}), the shell, the last command and the live output. Ask what a line means, why it failed, or what to run next. Commands she runs still wait for approval.`}
            placeholder="Why did that fail? · what should I run next?"
            extra={formatTerminalExtra}
          />
        </div>
      </SectionPanel>
    </AppShell>
  );
}
