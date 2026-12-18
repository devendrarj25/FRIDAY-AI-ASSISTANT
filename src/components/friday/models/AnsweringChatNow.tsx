import { HudPanel } from "@/components/friday/ui";
import { LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { modeWord } from "@/lib/friday/models-chat";
import { modelRegistry } from "@/lib/friday/model-registry";
import { BrainRow } from "./chat/BrainRow";
import { FieldRow } from "./chat/chat-bits";
import { JobChips } from "./chat/JobChips";
import { ModeRow } from "./chat/ModeRow";
import { useChatRows } from "./chat/use-chat-rows";
import { useChatSelection } from "./chat/use-chat-selection";
import { useModelsPage } from "./use-models-page";

/**
 * Block "now" (Chat > Daily): which model answers chat now and how it is chosen. The mode picker, the one-line
 * explanation and what will really happen come from the selection registry and the router's preview; the Brain row, the
 * quick job selects and the fallback order read the same registry the chat dock menu and Settings > AI write. Loading,
 * error with Retry and the offline note are shown for the model list; the mode picker itself always works, because a
 * mode is stored here and pushed to the router whenever it is reachable.
 */
export function AnsweringChatNow() {
  const { registry, state } = useModelsPage();
  const selection = useChatSelection();
  const chat = useChatRows(selection);
  const read = registry.at > 0;
  const desktop = state.bridge === "desktop";

  return (
    <HudPanel
      title="Answering chat now"
      hint={`Routing: ${modeWord(registry.routeMode)}`}
      bodyClassName="@container"
    >
      <div data-chat-now="">
        <ModeRow selection={selection} />
        {read ? (
          <>
            <BrainRow selection={selection} chat={chat} />
            <FieldRow label="Jobs">
              <JobChips />
              <p className="text-meta-sm text-muted-foreground">
                A job leads the Auto order for its kind of request. Only a model on this PC or a
                proven-free cloud model is offered; privacy and billing rules still apply.
              </p>
            </FieldRow>
          </>
        ) : registry.error ? (
          <ErrorState
            title="The model list could not be read"
            error={registry.error}
            onRetry={() => void modelRegistry.refresh(true)}
            className="mt-3"
          />
        ) : registry.loading ? (
          <LoadingState label="Reading your models..." rows={2} className="mt-3" />
        ) : (
          <p data-chat-offline="" className="pt-3 text-meta text-muted-foreground">
            {desktop
              ? "No chat model list has been read yet."
              : "The desktop app is not connected, so no model list can be read. Your choice is saved here and applied when it connects."}
          </p>
        )}
      </div>
    </HudPanel>
  );
}
