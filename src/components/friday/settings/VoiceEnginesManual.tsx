import { useId } from "react";
import { useRouter } from "@tanstack/react-router";
import { RefreshCw, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HudPanel, LoadingState, StatusPill, ToggleRow } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { SELECT_CLASS } from "@/components/friday/settings/fields";
import { SettingLinks } from "@/components/friday/settings/SettingLinks";
import {
  CHOICE_STATE_LABEL,
  ENGINE_TAB_ROWS,
  manualAutoPatch,
  manualEngineRows,
  manualPatch,
  PENDING_READER_NOTE,
  ROWS_ELSEWHERE,
  type ChoiceState,
  type ManualOption,
  type ManualRow,
  type ManualVoice,
} from "@/components/friday/settings/voice-engines-model";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { preferences, type VoicePreferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useManualEngineFacts } from "@/lib/friday/use-manual-engine-facts";

const TONE: Record<ChoiceState, "accent" | "primary" | "warning" | "muted"> = {
  ready: "accent",
  "needs-download": "primary",
  "blocked-privacy": "warning",
  "needs-paid": "warning",
  "not-on-this-pc": "muted",
};

/** The option text of a select: the label, and the state when it is not ready. */
const optionText = (option: ManualOption): string =>
  option.state === "ready" ? option.label : `${option.label} (${CHOICE_STATE_LABEL[option.state]})`;

/** One link for each other tab that owns a row. */
const ELSEWHERE = [...new Map(Object.values(ROWS_ELSEWHERE).map((row) => [row.tab, row])).values()];

function EngineRow({ row, onPick }: { row: ManualRow; onPick: (value: string) => void }) {
  const id = useId();
  const router = useRouter({ warn: false });
  const chosen = row.options.find((option) => option.value === row.value);
  /** The list of Models that holds the missing file. */
  const openDownloads = () =>
    void router?.navigate({
      to: "/models",
      search: {
        section: "local",
        open: "get",
        kind: row.id === "speaking" ? "voices" : "ears",
      } as never,
    });
  const reasonId = `${id}-reason`;
  return (
    <div className="space-y-1" data-testid={`engine-row-${row.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={`${id}-select`} className="label-xs text-muted-foreground">
          {row.label}
        </label>
        {chosen ? (
          <StatusPill label={CHOICE_STATE_LABEL[chosen.state]} tone={TONE[chosen.state]} />
        ) : null}
      </div>
      <select
        id={`${id}-select`}
        value={row.value}
        aria-describedby={reasonId}
        onChange={(event) => onPick(event.target.value)}
        className={SELECT_CLASS}
      >
        {row.options.map((option) => (
          <option key={option.value} value={option.value} className="bg-background">
            {optionText(option)}
          </option>
        ))}
      </select>
      <p id={reasonId} className="text-meta-sm text-muted-foreground">
        {row.hint}
        {chosen?.reason ? ` ${chosen.reason}` : ""}
      </p>
      {row.fallbackNote ? (
        <p role="status" className="text-meta-sm text-warning">
          {row.fallbackNote}
        </p>
      ) : null}
      {row.reader === "pending" && row.value !== "auto" ? (
        <p className="text-meta-sm text-muted-foreground">{PENDING_READER_NOTE}</p>
      ) : null}
      {chosen?.state === "needs-download" ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            if (row.id === "ear-size") {
              void assistantMode
                .retryEar(row.value)
                .then((report) => {
                  if (!report) openDownloads();
                })
                .catch(() => toast.error("The speech model could not be fetched. Try once more."));
              return;
            }
            openDownloads();
          }}
        >
          {row.id === "ear-size" ? "Download this size" : "Open Models to download it"}
        </Button>
      ) : null}
      {row.hiddenCount > 0 ? (
        <p className="text-meta-sm text-muted-foreground">
          {row.hiddenCount} option{row.hiddenCount === 1 ? "" : "s"} that cost money, or whose cost
          is unknown, stay hidden until paid access is on.
        </p>
      ) : null}
    </div>
  );
}

/**
 * Settings > Voice > Engines (manual). Auto is the default of every row; the owner may pick any engine by hand: the
 * ears for each language and their size, the speaking engine and the wake engine. The streaming ear, the echo canceller,
 * the noise suppression, the speech detector and where speech runs have their place on other tabs, linked below. Each option says whether it is ready, needs a
 * download, is blocked by privacy, needs paid access or is not on this PC, and a pick that cannot work stays chosen
 * with a visible note about what FRIDAY does instead. Nothing here opens a microphone or goes past a firewall.
 */
export function VoiceEnginesManual() {
  const prefs = usePreferences();
  const { facts, modeState, refresh } = useManualEngineFacts();
  const voice = prefs.voice;
  const manualVoice = voice as unknown as ManualVoice;
  const rows = manualEngineRows(manualVoice, facts).filter((row) =>
    ENGINE_TAB_ROWS.includes(row.id),
  );

  const write = (patch: Partial<VoicePreferences>) => preferences.setVoice(patch);

  const pick = (row: ManualRow, value: string) => {
    const patch = manualPatch(row.id, value, manualVoice);
    if (Object.keys(patch).length === 0) {
      toast.error("That pick is not one FRIDAY knows");
      return;
    }
    write(patch);
  };

  const allAuto = rows.every((row) => row.value === "auto");

  return (
    <HudPanel
      title="Engines (manual)"
      hint="pick any engine by hand; Auto is the default"
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={allAuto}
          title="Put every engine back on Auto. Your other settings stay as they are."
          onClick={() => {
            write(manualAutoPatch(manualVoice, ENGINE_TAB_ROWS));
            toast.success("Every engine is back on Auto");
          }}
        >
          <RotateCcw className="mr-1.5 size-3.5" aria-hidden="true" />
          Set all engines to Auto
        </Button>
      }
    >
      <div className="space-y-3" data-testid="voice-engines-manual">
        {modeState.phase === "loading" ? (
          <LoadingState label="Reading the engines on this PC…" rows={1} />
        ) : null}
        {modeState.phase === "error" ? (
          <ErrorState
            title="The live engine status could not be read"
            error={modeState.error}
            onRetry={() => void refresh()}
            className="py-2"
          />
        ) : null}
        {modeState.phase === "offline" ? (
          <p role="status" className="text-meta-sm text-muted-foreground">
            The live state of each engine is read by the FRIDAY desktop app. Your picks are saved
            here and apply when it runs; options that need the desktop are marked.
          </p>
        ) : null}
        <p className="text-meta-sm text-muted-foreground">
          FRIDAY's own engines and the others the registry lists are both here. A pick that cannot
          work stays chosen and shows what happens instead; none of them goes past Privacy mode,
          Local mode or the paid-access switch.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          {rows.map((row) => (
            <EngineRow key={row.id} row={row} onPick={(value) => pick(row, value)} />
          ))}
        </div>
        <ToggleRow
          label="Use the large Hinglish ear"
          hint="Large model for mixed Hindi-English. GPU only, not tried yet."
          on={prefs.voice.hinglishEar === "trelis"}
          onToggle={() =>
            preferences.setVoice({
              hinglishEar: prefs.voice.hinglishEar === "trelis" ? "off" : "trelis",
            })
          }
        />
        <SettingLinks
          lead="On other tabs:"
          items={ELSEWHERE.map((row) => ({ label: row.label, section: "voice", tab: row.tab }))}
        />
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            refresh().then((read) => {
              if (read) toast.success("Every engine was read again");
            })
          }
          title="Read the engines again"
        >
          <RefreshCw className="mr-1.5 size-3.5" aria-hidden="true" />
          Refresh engines
        </Button>
      </div>
    </HudPanel>
  );
}
