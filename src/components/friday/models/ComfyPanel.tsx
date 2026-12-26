import { HudPanel } from "@/components/friday/ui";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { desktopApi } from "@/lib/friday/desktop";
import { useLivePoll } from "@/lib/friday/use-live-poll";
import { useModelsJump } from "./use-models-jump";

const COMFY_PAGE = "https://www.comfy.org/download";

/**
 * Local > Images: ComfyUI stays a separate program of the owner. FRIDAY shows whether it runs and what it can draw with,
 * points it at the image models she keeps, and queues an API-format workflow and saves its images.
 */
export function ComfyPanel() {
  const [line, setLine] = useState(() =>
    desktopApi()?.comfyuiStatus
      ? "Checking ComfyUI…"
      : "ComfyUI runs in the desktop app on this PC.",
  );
  const [graph, setGraph] = useState("");
  const [files, setFiles] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [checkpoints, setCheckpoints] = useState<string[]>([]);
  const [folderConfig, setFolderConfig] = useState("");
  const jump = useModelsJump();
  const check = async () => {
    const row = await desktopApi()?.comfyuiStatus?.();
    if (!row) return;
    setCheckpoints(row.checkpoints ?? []);
    setFolderConfig(row.folderConfig ?? "");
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
      {checkpoints.length ? (
        <p className="mt-1 text-note text-muted-foreground" data-comfy-checkpoints="">
          It can draw with: {checkpoints.join(", ")}.
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-1">
        <Button
          size="sm"
          variant="outline"
          onClick={() => jump({ section: "local", open: "get", kind: "images" })}
        >
          Get image models
        </Button>
        <Button size="sm" variant="ghost" onClick={() => jump({ section: "chat", open: "jobs" })}>
          Choose who draws
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => desktopApi()?.openExternalUrl?.(COMFY_PAGE)}
        >
          Get ComfyUI
        </Button>
      </div>
      {folderConfig ? (
        <div className="mt-2 space-y-1" data-comfy-folders="">
          <p className="text-note text-muted-foreground">
            So that ComfyUI finds the image models FRIDAY keeps, add these lines to its
            extra_model_paths.yaml and start it again:
          </p>
          <pre className="hud-tile overflow-x-auto rounded-ctl px-2.5 py-1.5 font-mono text-meta-sm text-foreground">
            {folderConfig}
          </pre>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void navigator.clipboard
                .writeText(folderConfig)
                .then(() => toast.success("Copied"))
                .catch(() => toast.error("It could not be copied. Select the lines instead."))
            }
          >
            Copy the lines
          </Button>
        </div>
      ) : null}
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
