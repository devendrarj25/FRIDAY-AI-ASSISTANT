import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState, FilterTabs } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import {
  VOICE_LANG_TABS,
  isVoiceFilter,
  voiceFallback,
  voicePickPatch,
  voiceRows,
  type VoiceFilter,
} from "@/lib/friday/models-voice";
import { ModelPanel } from "./ModelPanel";
import { useOpenVoiceSettings } from "./voice/use-open-voice-settings";
import { useVoiceFacts } from "./voice/use-voice-facts";
import { VoiceRowGroups, VoiceRowItem } from "./voice/VoiceRows";
import { useVoicePreview } from "./voice/use-voice-preview";

/**
 * Voice > Voices (speak): every voice the registry lists, filtered by language, with where it runs, its licence, what
 * it costs and where the text goes. `Use` is the same manual pick as Settings > Voice > Engines. A hosted voice says
 * who hosts it and that the text leaves this PC; it speaks only after cloud voice is allowed, never in privacy mode,
 * and never when its cost has no proof and paid access is off. `Preview voice` speaks a short sample through the
 * normal speaker path and is available only while the title bar is in Auto mode: this page never opens the microphone.
 */
export function VoiceVoices() {
  const { facts, phase, error, refresh } = useVoiceFacts();
  const voice = usePreferences().voice;
  const openSettings = useOpenVoiceSettings();
  const preview = useVoicePreview();
  const [filter, setFilter] = useState<VoiceFilter>("any");
  const rows = useMemo(() => voiceRows(facts, filter), [facts, filter]);
  const order = useMemo(() => voiceFallback(facts, null), [facts]);
  const filterLabel = VOICE_LANG_TABS.find((t) => t.key === filter)?.label ?? "All";
  const gate = preview.stateOf({ previewLang: "en", reason: "" });

  return (
    <ModelPanel
      title="Voices (speak)"
      hint={`${rows.length} voice${rows.length === 1 ? "" : "s"} listed for ${filterLabel}`}
    >
      <div className="space-y-3" data-voice-voices="" data-voice-phase={phase}>
        <FilterTabs
          tabs={VOICE_LANG_TABS.map((t) => ({ key: t.key, label: t.label }))}
          value={filter}
          onChange={(key) => isVoiceFilter(key) && setFilter(key)}
        />
        {phase === "error" ? (
          <ErrorState
            title="The live state of the voices could not be read"
            error={error}
            onRetry={refresh}
          />
        ) : null}
        {phase === "offline" ? (
          <p role="status" className="text-meta-sm text-muted-foreground">
            The FRIDAY desktop app makes the hosted voices and reports the Kokoro state. The list
            below shows what each voice is.
          </p>
        ) : null}
        {!gate.enabled ? (
          <p
            data-voice-preview-gate=""
            role="status"
            className="text-meta-sm text-muted-foreground"
          >
            {gate.reason}. Preview voice speaks a short sample and never opens the microphone.
          </p>
        ) : null}
        {rows.length === 0 ? (
          <EmptyState title="No voice for this language" hint="Pick another language above." />
        ) : (
          <VoiceRowGroups
            label={`Voices for ${filterLabel}`}
            rows={rows}
            render={(row) => (
              <VoiceRowItem
                key={row.id}
                row={row}
                noun="voice"
                onUse={() => {
                  if (!row.engineKey) return;
                  preferences.setVoice(voicePickPatch(voice, row.engineKey));
                  refresh();
                }}
                onSettings={openSettings}
                preview={preview}
              />
            )}
          />
        )}
        <p data-voice-order="" className="text-meta-sm text-muted-foreground">
          <span className="font-medium text-foreground">If a voice fails (read-only): </span>
          {order.length ? `${order.join(" > ")}. ` : ""}Cloud voices only after you allow them.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={openSettings}>
            Open Settings &gt; Voice
          </Button>
        </div>
      </div>
    </ModelPanel>
  );
}
