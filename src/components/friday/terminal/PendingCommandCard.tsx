/** A command that waits for a yes: what, where, in which shell. It stands above the console on every section. */
import { ShieldAlert } from "lucide-react";
import { HudPanel } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { ops, type PendingCommand } from "@/lib/friday/ops-engine";

export function PendingCommandCard({
  pending,
  onAnswer,
}: {
  pending: PendingCommand;
  /** After a yes, the console is where the result shows. */
  onAnswer: (allowed: boolean) => void;
}) {
  const say = (allowed: boolean) => {
    ops.resolveCommand(allowed);
    onAnswer(allowed);
  };
  return (
    <HudPanel title="Pending approval" icon={ShieldAlert} className="mb-3">
      <div className="flex flex-wrap items-start gap-2.5" role="alert">
        <div className="min-w-0 flex-1 basis-72">
          <p className="break-words text-sm">
            Run <span className="font-mono">{pending.command}</span> in{" "}
            <span className="break-all font-mono">{pending.cwd}</span>
            {pending.shell ? ` with ${pending.shell}` : ""}?
          </p>
          <p className="mt-1 text-meta text-muted-foreground">
            It can change this PC, so it runs only after your yes, once.
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => say(false)}>
            Deny
          </Button>
          <Button size="sm" onClick={() => say(true)}>
            Allow once
          </Button>
        </div>
      </div>
    </HudPanel>
  );
}
