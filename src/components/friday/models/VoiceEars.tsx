import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState, FilterTabs, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import {
  EAR_LANG_TABS,
  earOrder,
  earRows,
  earUseLangs,
  earPickPatch,
  isVoiceFilter,
  type VoiceFilter,
} from "@/lib/friday/models-voice";
import { ModelPanel } from "./ModelPanel";
import { useOpenVoiceSettings } from "./voice/use-open-voice-settings";
import { useVoiceFacts } from "./voice/use-voice-facts";
import { VoiceRowGroups, VoiceRowItem } from "./voice/VoiceRows";

/**
 * Voice > Ears (hear you): every ear the registry lists, filtered by language, with where it runs, what it costs, what
 * state it is in and where the audio goes. `Use as ear` is the same manual pick as Settings > Voice > Engines (one
 * stored pick per language; Automatic hands the language back). An online ear is switched on by Listening mode and
 * Cloud voice behind both firewalls, so its row says why and opens Settings. A row no request is built for says "Not
 * wired yet" and has no button. The order FRIDAY walks the ears in is shown read-only: there is no store for a custom order.
 */
export function VoiceEars() {
  const { facts, phase, error, refresh } = useVoiceFacts();
  const voice = usePreferences().voice;
  const openSettings = useOpenVoiceSettings();
  const [filter, setFilter] = useState<VoiceFilter>("any");
  const rows = useMemo(() => earRows(facts, filter), [facts, filter]);
  const order = useMemo(() => earOrder(facts, filter), [facts, filter]);
  const filterLabel = EAR_LANG_TABS.find((t) => t.key === filter)?.label ?? "Any";

  return (
    <ModelPanel
      title="Ears (hear you)"
      hint={`${rows.length} ear${rows.length === 1 ? "" : "s"} listed for ${filterLabel}`}
    >
      <div className="space-y-3" data-voice-ears="" data-voice-phase={phase}>
        <FilterTabs
          tabs={EAR_LANG_TABS.map((t) => ({ key: t.key, label: t.label }))}
          value={filter}
          onChange={(key) => isVoiceFilter(key) && setFilter(key)}
        />
        {phase === "error" ? (
          <ErrorState
            title="The live state of the ears could not be read"
            error={error}
            onRetry={refresh}
          />
        ) : null}
        {phase === "offline" ? (
          <p role="status" className="text-meta-sm text-muted-foreground">
            The FRIDAY desktop app reports whether an online ear may be used. The list below shows
            what each ear is.
          </p>
        ) : null}
        {facts.installed === null && phase === "loading" ? (
          <LoadingState label="Reading the models on this PC..." rows={1} />
        ) : null}
        {facts.installed === null && phase !== "loading" && phase !== "error" ? (
          <p role="status" data-voice-not-read="" className="text-meta-sm text-muted-foreground">
            The model store has not been read yet, so no ear is marked as ready.
          </p>
        ) : null}
        {rows.length === 0 ? (
          <EmptyState title="No ear for this language" hint="Pick another language above." />
        ) : (
          <VoiceRowGroups
            label={`Ears for ${filterLabel}`}
            rows={rows}
            render={(row) => (
              <VoiceRowItem
                key={row.id}
                row={row}
                noun="ear"
                filterLabel={filterLabel}
                onUse={() => {
                  preferences.setVoice(earPickPatch(voice, row.id, earUseLangs(row.id, filter)));
                  refresh();
                }}
                onSettings={openSettings}
              />
            )}
          />
        )}
        <p data-voice-order="" className="text-meta-sm text-muted-foreground">
          <span className="font-medium text-foreground">Order on this PC (read-only): </span>
          {order.length ? `${order.join(" > ")}.` : "Nothing is ready yet."} The first ear that can
          listen answers; the last rung is always on this PC.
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
