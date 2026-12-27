import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { useModelLive } from "@/lib/friday/model-live";
import { agoWord, lastAnsweredBy, latencyWord } from "@/lib/friday/models-chat";
import { modelNameOf } from "@/lib/friday/model-row-data";
import { ModelChipPill } from "../ModelChipPill";
import { useModelsJump } from "../use-models-jump";
import { useModelsPage } from "../use-models-page";
import { ChangeModelMenu } from "./ChangeModelMenu";
import { FieldRow } from "./chat-bits";
import { FallbackOrder } from "./FallbackOrder";
import type { ChatRows } from "./use-chat-rows";
import type { ChatSelection } from "./use-chat-selection";

/**
 * Brain row: what answers chat now, from the router's own preview. One model shows its words and chips; Multi shows
 * every model it would run together; nothing ready says so and points at the two places that fix it. Under it, the last
 * model that really answered (from the live router state) and the fallback order.
 */
export function BrainRow({ selection, chat }: { selection: ChatSelection; chat: ChatRows }) {
  const { registry } = useModelsPage();
  const jump = useModelsJump();
  const live = useModelLive();
  const { resolution } = selection;
  const order = resolution?.order ?? [];
  const lead = order[0];
  const leadRow = lead ? chat.rows.find((r) => r.row.id === lead.id)?.row : undefined;
  const nameOf = (id: string) => {
    const model = registry.models.find((m) => m.id === id);
    return model ? modelNameOf(model) : id;
  };
  const usable = chat.rows.filter((r) => r.entry.usable).length;
  const last = lastAnsweredBy(live.decisions, nameOf);

  return (
    <FieldRow label="Brain">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 space-y-1.5" data-brain-now="">
          {lead && resolution?.fansOut ? (
            <>
              <p className="font-mono text-base font-medium">{order.length} models together</p>
              <p className="text-meta text-muted-foreground">
                {order.map((step) => `${step.label} (${step.place})`).join(", ")}
              </p>
            </>
          ) : lead ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-mono text-base font-medium" title={lead.label}>
                {lead.label}
              </span>
              {(leadRow?.words ?? []).map((word) => (
                <StatusPill key={word} label={word} tone="muted" />
              ))}
              {leadRow ? (
                <>
                  <ModelChipPill chip={leadRow.chips.place} />
                  <ModelChipPill chip={leadRow.chips.cost} />
                  {leadRow.chips.fit ? <ModelChipPill chip={leadRow.chips.fit} /> : null}
                  <ModelChipPill chip={leadRow.chips.state} />
                </>
              ) : (
                <StatusPill
                  label={lead.place}
                  tone={lead.place === "Cloud" ? "magenta" : "primary"}
                />
              )}
            </div>
          ) : usable ? (
            // Models are ready; the mode or the pick leaves none of them, and no download would change that.
            <div className="space-y-1.5">
              <p className="text-sm text-foreground">
                {registry.routeMode === "multi"
                  ? "No model is picked."
                  : "No model fits this choice."}
              </p>
              <p className="text-meta text-muted-foreground">
                {usable} {usable === 1 ? "model is" : "models are"} ready. Pick among them, or
                choose Auto above.
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => jump({ section: "chat", open: "usable" })}
              >
                Models you can use
              </Button>
            </div>
          ) : (
            <div className="space-y-1.5">
              <p className="text-sm text-foreground">No chat model is ready yet.</p>
              <p className="text-meta text-muted-foreground">
                Get a model on this PC or connect a cloud provider.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => jump({ section: "local", open: "get" })}
                >
                  Get a local model
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => jump({ section: "cloud", open: "connect" })}
                >
                  Connect a provider
                </Button>
              </div>
            </div>
          )}
        </div>
        <ChangeModelMenu chat={chat} />
      </div>

      <p
        data-last-answered=""
        className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-meta text-muted-foreground"
      >
        <History className="size-3.5" aria-hidden="true" />
        {live.offline ? (
          <span>Last answered by: unknown (the desktop app is not connected)</span>
        ) : !live.loaded ? (
          <span>Last answered by: reading...</span>
        ) : last ? (
          <span>
            Last answered by: <span className="font-mono text-foreground">{last.label}</span>
            {latencyWord(last.latencyMs) ? ` - ${latencyWord(last.latencyMs)}` : ""} -{" "}
            {agoWord(last.at, live.at || last.at)}
          </span>
        ) : (
          <span>No turn has been answered yet.</span>
        )}
      </p>
      <FallbackOrder resolution={resolution} />
    </FieldRow>
  );
}
