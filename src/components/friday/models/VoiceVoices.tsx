import { useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState, FilterTabs, HudPanel } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { herVoiceRows, ownVoiceList } from "@/lib/friday/her-voice";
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
import { useModelsJump } from "./use-models-jump";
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
export function VoiceList({ show }: { show: "use" | "get" }) {
  const { facts, phase, error, refresh } = useVoiceFacts();
  const voice = usePreferences().voice;
  const openSettings = useOpenVoiceSettings();
  const openCloud = useOpenVoiceSettings("cloud");
  const jump = useModelsJump();
  const preview = useVoicePreview();
  const [filter, setFilter] = useState<VoiceFilter>("any");
  const all = useMemo(() => voiceRows(facts, filter), [facts, filter]);
  // What still has to be fetched stands in Get models; this list is what can be used or switched on.
  const toGet = all.filter((row) => row.action.kind === "download");
  const rows = show === "get" ? toGet : all.filter((row) => row.action.kind !== "download");
  const order = useMemo(() => voiceFallback(facts, null), [facts]);
  const filterLabel = VOICE_LANG_TABS.find((t) => t.key === filter)?.label ?? "All";
  const own = useSyncExternalStore(
    ownVoiceList.subscribe,
    ownVoiceList.getSnapshot,
    ownVoiceList.getSnapshot,
  );
  const hers = herVoiceRows([], own);
  const mine = hers.filter((row) => row.group === "mine").length;
  const gate = preview.stateOf({ previewLang: "en", reason: "" });

  return (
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
        <p data-voice-preview-gate="" role="status" className="text-meta-sm text-muted-foreground">
          {gate.reason}. Preview voice speaks a short sample and never opens the microphone.
        </p>
      ) : null}
      {rows.length === 0 ? (
        <EmptyState
          title={
            show === "get" && facts.installed === null
              ? "What is on this PC has not been read yet."
              : show === "get" && all.length > 0
                ? "Every voice FRIDAY can fetch is on this PC."
                : "No voice for this language"
          }
          hint={
            show !== "get"
              ? "Pick another language above."
              : facts.installed === null
                ? "Press Detect models at the top of the page."
                : "Use them in Voice, Voices."
          }
        />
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
              onSettings={openCloud}
              preview={preview}
            />
          )}
        />
      )}
      {show === "use" ? (
        <>
          <p data-voice-order="" className="text-meta-sm text-muted-foreground">
            <span className="font-medium text-foreground">If a voice fails (read-only): </span>
            {order.length ? `${order.join(" > ")}. ` : ""}Cloud voices only after you allow them.
          </p>
          <p data-voice-own-count="" className="text-meta-sm text-muted-foreground">
            <span className="font-medium text-foreground">FRIDAY's own engine </span>
            has {hers.length} voices{mine ? `, ${mine} of them yours` : ""}. Which one speaks, a new
            one and your uploads are in Settings &gt; Voice.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => jump({ section: "local", open: "get", kind: "voices" })}
            >
              Get more voices{toGet.length ? ` (${toGet.length})` : ""}
            </Button>
            <Button size="sm" variant="ghost" onClick={openSettings}>
              Open Settings &gt; Voice
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

/** The voices she can use now, in the Voice tab. */
export function VoiceVoices() {
  return (
    <HudPanel title="Voices (speak)" hint="what can speak">
      <VoiceList show="use" />
    </HudPanel>
  );
}
