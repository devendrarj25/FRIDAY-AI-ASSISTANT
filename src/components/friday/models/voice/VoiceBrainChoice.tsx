import { Checkbox } from "@/components/ui/checkbox";
import { SegmentedControl } from "@/components/friday/ui";
import { modelRegistry } from "@/lib/friday/model-registry";
import { toggleMultiPick } from "@/lib/friday/model-modes";
import { preferences } from "@/lib/friday/preferences";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { usePreferences } from "@/lib/friday/use-preferences";
import { ENGINE_MODE_PICKS, type EngineMode } from "@/lib/friday/voice-engine/voice-mode";
import { voicePartsOf } from "@/lib/friday/voice-engine/voice-setup";
import { ChangeModelMenu } from "../chat/ChangeModelMenu";
import { FieldRow } from "../chat/chat-bits";
import { ModeRow } from "../chat/ModeRow";
import { useChatRows } from "../chat/use-chat-rows";
import type { ChatSelection } from "../chat/use-chat-selection";

const PLACE_LABEL: Record<EngineMode, string> = {
  auto: "Auto",
  local: "Local",
  cloud: "Cloud",
  hybrid: "Hybrid",
};

/**
 * Where the brain of a spoken turn runs (the same stored part as Settings > Voice), and which model answers when he
 * speaks: the same as chat (the shipped state), or a choice of its own with the same six
 * modes, picks and fallback chat has. One stored choice (`voiceRoute`) through the one write path; both firewalls still
 * run after it.
 */
export function VoiceBrainChoice({
  selection,
  onChanged,
}: {
  selection: ChatSelection;
  onChanged: () => void;
}) {
  const voice = usePreferences().voice;
  const { voiceRoute } = useModelRegistry();
  const chat = useChatRows(selection);
  const own = !voiceRoute.follow;
  const usable = chat.rows.filter((row) => row.entry.usable);
  return (
    <div className="@container space-y-2" data-voice-brain={own ? "own" : "follow"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="label-xs text-muted-foreground">Brain for voice mode</span>
        <SegmentedControl
          label="Brain for voice mode"
          value={voicePartsOf(voice).brain}
          options={ENGINE_MODE_PICKS.map((id) => ({ id, label: PLACE_LABEL[id] }))}
          onChange={(brain) => {
            preferences.setVoice({ stageModes: { brain } });
            onChanged();
          }}
        />
      </div>
      <SegmentedControl
        label="Which model answers in voice"
        value={own ? "own" : "chat"}
        options={[
          { id: "chat", label: "Same as Chat" },
          { id: "own", label: "Own choice" },
        ]}
        onChange={(next) => void modelRegistry.setVoiceRoute({ follow: next === "chat" })}
      />
      {own ? (
        <>
          <ModeRow selection={selection} />
          <FieldRow label="Model">
            {voiceRoute.mode === "multi" ? (
              usable.length ? (
                <ul aria-label="Models for voice" className="max-h-56 space-y-1 overflow-y-auto">
                  {usable.map(({ row }) => (
                    <li key={row.id}>
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={voiceRoute.ids.includes(row.id)}
                          onCheckedChange={() => void toggleMultiPick(row.id, { surface: "voice" })}
                          aria-label={`Use ${row.name} in voice`}
                        />
                        <span className="min-w-0 truncate">{row.name}</span>
                        <span className="ml-auto shrink-0 text-meta-sm text-muted-foreground">
                          {row.chips.place.label}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-meta text-muted-foreground">No model is ready to pick yet.</p>
              )
            ) : (
              <ChangeModelMenu chat={chat} surface="voice" />
            )}
          </FieldRow>
        </>
      ) : null}
    </div>
  );
}
