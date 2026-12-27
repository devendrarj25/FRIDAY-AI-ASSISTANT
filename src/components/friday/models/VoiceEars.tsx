import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState, FilterTabs, HudPanel, LoadingState } from "@/components/friday/ui";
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
import { useModelsJump } from "./use-models-jump";
import { useOpenVoiceSettings } from "./voice/use-open-voice-settings";
import { useVoiceFacts } from "./voice/use-voice-facts";
import { OwnEarLine } from "./voice/OwnEar";
import { VoiceRowGroups, VoiceRowItem } from "./voice/VoiceRows";

/**
 * Voice > Ears (hear you): every ear the registry lists, filtered by language, with where it runs, what it costs, what
 * state it is in and where the audio goes. `Use as ear` is the same manual pick as Settings > Voice > Engines (one
 * stored pick per language; Automatic hands the language back). An online ear is switched on by Listening mode and
 * Cloud voice behind both firewalls, so its row says why and opens Settings. A row no request is built for says "Not
 * wired yet" and has no button. The order FRIDAY walks the ears in is shown read-only: there is no store for a custom order.
 */
export function EarList({ show }: { show: "use" | "get" }) {
  const { facts, phase, error, refresh } = useVoiceFacts();
  const voice = usePreferences().voice;
  const openSettings = useOpenVoiceSettings("hearing");
  const openCloud = useOpenVoiceSettings("cloud");
  const jump = useModelsJump();
  const [filter, setFilter] = useState<VoiceFilter>("any");
  const all = useMemo(() => earRows(facts, filter), [facts, filter]);
  // What still has to be fetched stands in Get models; this list is what can be used or switched on.
  const toGet = all.filter((row) => row.action.kind === "download");
  const rows = show === "get" ? toGet : all.filter((row) => row.action.kind !== "download");
  const order = useMemo(() => earOrder(facts, filter), [facts, filter]);
  const filterLabel = EAR_LANG_TABS.find((t) => t.key === filter)?.label ?? "Any";

  return (
    <div className="space-y-3" data-voice-ears="" data-voice-phase={phase}>
      {show === "use" ? <OwnEarLine /> : null}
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
        <EmptyState
          title={
            show === "get" && facts.installed === null
              ? "What is on this PC has not been read yet."
              : show === "get" && all.length > 0
                ? "Every ear FRIDAY can fetch is on this PC."
                : "No ear for this language"
          }
          hint={
            show !== "get"
              ? "Pick another language above."
              : facts.installed === null
                ? "Press Detect models at the top of the page."
                : "Use them in Voice, Ears."
          }
        />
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
              onSettings={openCloud}
            />
          )}
        />
      )}
      {show === "use" ? (
        <>
          <p data-voice-order="" className="text-meta-sm text-muted-foreground">
            <span className="font-medium text-foreground">Order on this PC (read-only): </span>
            {order.length ? `${order.join(" > ")}.` : "Nothing is ready yet."} The first ear that
            can listen answers; the last rung is always on this PC.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => jump({ section: "local", open: "get", kind: "ears" })}
            >
              Get more ears{toGet.length ? ` (${toGet.length})` : ""}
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

/** The ears she can use now, in the Voice tab. */
export function VoiceEars() {
  return (
    <HudPanel title="Ears (hear you)" hint="what can hear you">
      <EarList show="use" />
    </HudPanel>
  );
}
