import { Power, RotateCcw, Square } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { installer, type ServiceRow } from "@/lib/friday/installer-engine";

/** Start / Stop / Restart for one service, with what is happening and what is allowed. */
export function ServiceButtons({ row, busy }: { row: ServiceRow; busy?: string | undefined }) {
  const act = (op: "start" | "stop" | "restart") => {
    void installer.serviceAction(row.id, op).then((result) => {
      if (result.ok) toast.success(`${row.id} — ${result.message}`);
      else toast.error(`${row.id} — ${result.message}`);
    });
  };
  return (
    <div className="flex items-center gap-1">
      <Button
        size="sm"
        variant="outline"
        className="h-6 px-2 text-note"
        disabled={Boolean(busy) || !row.canStart}
        title={
          row.canStart
            ? "Start it"
            : !row.installed
              ? "Install it first"
              : row.running
                ? "It is running already"
                : "It cannot be started from here"
        }
        onClick={() => act("start")}
      >
        <Power className="size-3" /> {busy === "start" ? "Starting…" : "Start"}
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="h-6 px-2 text-note"
        disabled={Boolean(busy) || !row.canStop}
        title={row.canStop ? "Stop it now" : "It is not running"}
        onClick={() => act("stop")}
      >
        <Square className="size-3" /> {busy === "stop" ? "Stopping…" : "Stop"}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="h-6 px-2 text-note"
        disabled={Boolean(busy) || !row.canStop}
        title={row.canStop ? "Stop it and start it again" : "It is not running"}
        onClick={() => act("restart")}
      >
        <RotateCcw className="size-3" /> {busy === "restart" ? "Restarting…" : "Restart"}
      </Button>
    </div>
  );
}
