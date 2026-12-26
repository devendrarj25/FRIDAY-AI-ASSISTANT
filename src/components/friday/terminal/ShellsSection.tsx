/** The shells of this PC: which are there, which one the console uses, and what a missing one needs. */
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, Check, SquareTerminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import type { TerminalShell } from "@/lib/friday/terminal";

/** What each one is good for, and the Install Manager row that brings it when it is missing. */
const ABOUT: Record<string, { text: string; install?: string }> = {
  cmd: { text: "Windows' own simple shell. Runs programs and the classic commands." },
  powershell: { text: "Comes with Windows. Best for asking Windows about itself." },
  pwsh: { text: "The newer PowerShell, faster and still updated.", install: "PowerShell 7" },
  wsl: { text: "A real Linux inside Windows, for Linux tools." },
  "git-bash": { text: "Linux-style commands on Windows files.", install: "Git" },
  bash: { text: "The common Linux shell." },
  sh: { text: "The plain Linux shell." },
  python: { text: "FRIDAY's own Python: a line here is Python code.", install: "Python" },
  node: { text: "JavaScript: a line here is JavaScript code.", install: "Node.js LTS" },
  termux: { text: "Only on an Android phone." },
};

export function ShellsSection({
  shells,
  current,
  onUse,
}: {
  shells: readonly TerminalShell[];
  current: string;
  onUse: (shell: TerminalShell) => void;
}) {
  const navigate = useNavigate();
  const rows = [...shells].sort((a, b) => Number(b.available) - Number(a.available));
  return (
    <HudPanel
      title="Shells"
      icon={SquareTerminal}
      hint={`${shells.filter((shell) => shell.available).length} of ${shells.length} on this PC`}
    >
      {rows.length ? (
        <ul className="grid gap-2 lg:grid-cols-2">
          {rows.map((shell) => {
            const about = ABOUT[shell.id];
            const using = shell.id === current;
            return (
              <li
                key={shell.id}
                className="flex items-center justify-between gap-3 rounded-ctl border border-border bg-surface px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
                    {shell.label}
                    <StatusPill
                      label={using ? "in use" : shell.available ? "ready" : "missing"}
                      tone={using ? "primary" : shell.available ? "accent" : "muted"}
                    />
                  </p>
                  <p className="text-xs text-muted-foreground">{about?.text}</p>
                  <p
                    className="truncate text-meta-sm text-muted-foreground"
                    title={shell.available ? (shell.path ?? shell.bin) : shell.reason}
                  >
                    {shell.available ? (shell.path ?? shell.bin) : shell.reason}
                  </p>
                </div>
                {shell.available ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    disabled={using}
                    title={using ? "The console uses it now" : "Use it for the next commands"}
                    aria-label={`Use ${shell.label}`}
                    onClick={() => onUse(shell)}
                  >
                    <Check className="size-3.5" /> Use
                  </Button>
                ) : about?.install ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-label={`Install ${shell.label}`}
                    onClick={() =>
                      navigate({
                        to: "/install-manager",
                        search: { section: "catalog", item: about.install } as never,
                      })
                    }
                  >
                    Install <ArrowRight className="size-3.5" />
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState
          icon={SquareTerminal}
          title="The shells were not read"
          hint="They are read in the FRIDAY desktop app, the first time the Terminal opens."
        />
      )}
    </HudPanel>
  );
}
