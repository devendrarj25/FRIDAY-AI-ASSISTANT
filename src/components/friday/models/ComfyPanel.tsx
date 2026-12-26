import { HudPanel } from "@/components/friday/ui";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { desktopApi } from "@/lib/friday/desktop";
import { useLivePoll } from "@/lib/friday/use-live-poll";

/** ComfyUI stays a separate local program. FRIDAY queues an API-format workflow and saves the images. */
export function ComfyPanel() {
  const [line, setLine] = useState(() =>
    desktopApi()?.comfyuiStatus
      ? "Checking ComfyUI…"
      : "ComfyUI runs in the desktop app on this PC.",
  );
  const [graph, setGraph] = useState("");
  const [files, setFiles] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const check = async () => {
    const row = await desktopApi()?.comfyuiStatus?.();
    if (!row) return;
    setLine(
      row.online
        ? `ComfyUI ${row.version || ""} is running at ${row.endpoint}${row.device ? ` on ${row.device}` : ""}.`
        : row.reason,
    );
  };
  // ComfyUI is a separate program: follow it starting and stopping.
  useLivePoll("models.comfyui", check, 20_000, Boolean(desktopApi()?.comfyuiStatus));
  return (
    <HudPanel title="ComfyUI" hint="image graphs on this PC, through its local API">
      <p className="text-note text-muted-foreground">{line}</p>
      <textarea
        aria-label="ComfyUI workflow in API format"
        value={graph}
        onChange={(event) => setGraph(event.target.value)}
        placeholder="Paste a workflow saved with ComfyUI's Save (API)."
        className="hud-tile mt-2 h-24 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 text-meta text-foreground"
      />
      <div className="mt-2 flex flex-wrap gap-1">
        <Button size="sm" variant="outline" onClick={check}>
          Check ComfyUI
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={running || !graph.trim()}
          title={
            running
              ? "The workflow is running"
              : graph.trim()
                ? "Send this workflow to ComfyUI on this PC"
                : "Paste a workflow in API format first"
          }
          onClick={() => {
            const api = desktopApi();
            let workflow: unknown;
            try {
              workflow = JSON.parse(graph);
            } catch {
              setLine("That is not valid JSON. Export the workflow with Save (API).");
              return;
            }
            if (!api?.comfyuiRun) {
              setLine("ComfyUI runs in the desktop app on this PC.");
              return;
            }
            setRunning(true);
            setLine("Queued in ComfyUI…");
            void api
              .comfyuiRun(workflow)
              .then((row) => {
                setFiles(row.files);
                setLine(row.ok ? `Saved ${row.files.length} file(s).` : row.reason);
              })
              .finally(() => setRunning(false));
          }}
        >
          {running ? "Running…" : "Run workflow"}
        </Button>
      </div>
      {files.length ? (
        <ul className="mt-2 space-y-1" aria-label="ComfyUI outputs">
          {files.map((file) => (
            <li key={file} className="truncate text-meta-sm text-muted-foreground" title={file}>
              {file}
            </li>
          ))}
        </ul>
      ) : null}
    </HudPanel>
  );
}
