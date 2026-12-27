import { Pause, Play, RefreshCw, Trash2, X } from "lucide-react";
import { StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { askConfirm } from "@/lib/friday/ask-owner";
import { registryRowMatches } from "@/lib/friday/model-catalog";
import {
  formatGb,
  models as engine,
  type ImportedModel,
  type ModelsState,
} from "@/lib/friday/models-engine";
import { ownEarName } from "@/lib/friday/models-voice";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { pinChatModel, pinVoiceModel } from "../chat/chat-actions";
import { useModelsJump } from "../use-models-jump";
import { OwnEarButtons } from "../voice/OwnEar";

const TONE = {
  ready: "accent",
  importing: "primary",
  failed: "destructive",
  "not-responding": "destructive",
  stored: "muted",
  cancelled: "muted",
} as const;

/** One model the owner added: how far it is, why it does not run yet, and once it answers, where to use it. */
export function ImportedRow({ row, own }: { row: ImportedModel; own: ModelsState["ownSpecs"] }) {
  const registry = useModelRegistry();
  const jump = useModelsJump();
  const running = row.state === "importing";
  // The router lists the model once its engine answers; before that there is nothing to pick.
  const spec = row.registeredAs
    ? own.find((one) => one.engineTag?.replace(/:latest$/, "") === row.registeredAs)
    : undefined;
  const live = spec ? registry.models.find((model) => registryRowMatches(spec, model)) : undefined;
  const talks = row.state === "ready" && (row.kind ?? "chat") !== "embedding" && row.kind !== "ear";
  // A model added by an older FRIDAY kept no note of its source, so nothing says that the path is only a copy.
  const hasCopy = Boolean(row.sourcePath) && row.path !== row.sourcePath;

  const remove = async () => {
    const yes = await askConfirm({
      title: `Take ${row.name} off your models?`,
      lines: ["FRIDAY takes it out of its engine and stops listing it. The file stays on this PC."],
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!yes) return;
    const deleteCopy =
      hasCopy &&
      (await askConfirm({
        title: "Delete FRIDAY's copy too?",
        lines: [
          `She keeps her own copy in the FRIDAY folder: ${row.path}`,
          "What you added it from is never touched. No keeps the copy.",
        ],
        confirmLabel: "Delete the copy",
        destructive: true,
      }));
    await engine.removeImport(row.id, { deleteCopy });
  };

  return (
    <li data-imported={row.id} className="rounded-surface border border-border/60 p-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <p className="truncate text-sm">{row.name}</p>
            <StatusPill
              label={row.paused ? "paused" : (row.state ?? "stored")}
              tone={TONE[row.state ?? "stored"]}
            />
          </div>
          <p className="truncate text-meta-sm text-muted-foreground" title={row.path}>
            {row.format} · {row.sizeGb ? formatGb(row.sizeGb) : "size unknown"} · {row.path}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {running ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`${row.paused ? "Go on with" : "Pause"} ${row.name}`}
                title={row.paused ? "Go on" : "Pause"}
                onClick={() => engine.controlImport(row.id, row.paused ? "resume" : "pause")}
              >
                {row.paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Cancel adding ${row.name}`}
                title="Cancel"
                onClick={() => engine.controlImport(row.id, "cancel")}
              >
                <X className="size-3.5" />
              </Button>
            </>
          ) : (
            <>
              {row.state && row.state !== "ready" ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Try ${row.name} again`}
                  title="Try again"
                  onClick={() => engine.retryImport(row.id)}
                >
                  <RefreshCw className="size-3.5" />
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                aria-label="Remove imported model"
                title="Remove imported model"
                onClick={() => remove()}
              >
                <Trash2 className="size-3.5 text-destructive" />
              </Button>
            </>
          )}
        </div>
      </div>

      {running ? (
        <div className="mt-1.5">
          <div
            role="progressbar"
            aria-label={`Adding ${row.name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(row.progress ?? 0)}
            className="h-1.5 overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${row.progress ?? 0}%` }}
            />
          </div>
          <p className="mt-1 truncate text-meta-sm text-muted-foreground">{row.status}</p>
        </div>
      ) : row.note ? (
        <p className="mt-1 text-note text-muted-foreground">{row.note}</p>
      ) : null}

      {row.state === "ready" ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {talks ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={!live}
                title={live ? undefined : "The router has not listed it yet. Press Detect models."}
                onClick={() => live && pinChatModel(live.id, row.name)}
              >
                Use in Chat
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!live}
                title={live ? undefined : "The router has not listed it yet. Press Detect models."}
                onClick={() => live && pinVoiceModel(live.id, row.name)}
              >
                Use in Voice
              </Button>
            </>
          ) : null}
          {row.kind === "ear" && row.engine === "speech" ? (
            <OwnEarButtons name={ownEarName(row.registeredAs)} label={row.name} />
          ) : null}
          {row.kind === "ear" ? null : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => jump({ section: "chat", open: "jobs" })}
            >
              Give it a job
            </Button>
          )}
        </div>
      ) : null}
    </li>
  );
}
