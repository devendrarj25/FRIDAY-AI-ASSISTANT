/** His voices: made, uploaded, and the Windows and online ones he added. */
import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Save } from "lucide-react";
import { ErrorState } from "@/components/friday/PageStates";
import { EditField, TuneRow } from "@/components/friday/settings/fields";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { askConfirm } from "@/lib/friday/ask-owner";
import {
  hearHerVoice,
  herVoiceRows,
  herVoiceValue,
  ownVoiceList,
  pickHerVoice,
  type HerVoice,
} from "@/lib/friday/her-voice";
import { exportOwnVoice, removeOwnVoice, renameOwnVoice } from "@/lib/friday/own-voices";
import { preferences, type VoiceModel } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import {
  addNeuralVoice,
  addSystemVoice,
  installNeuralVoice,
  listNeuralVoices,
  type NeuralVoice,
  neuralVoiceStatus,
  onSystemVoices,
  removeVoiceModel,
  selectVoiceModel,
  updateVoiceModel,
} from "@/lib/friday/voice-library";
import { PITCH_LIMIT_ST, pitchFactor, pitchLine, pitchSemitones } from "@/lib/friday/voice-presets";
import { cn } from "@/lib/utils";
import { UploadVoiceDialog } from "./UploadVoiceDialog";

export function VoiceLibraryPanel() {
  const prefs = usePreferences();
  const [installed, setInstalled] = useState<SpeechSynthesisVoice[]>([]);
  const [picked, setPicked] = useState("");
  const [neural, setNeural] = useState<NeuralVoice[]>([]);
  const [neuralReason, setNeuralReason] = useState("");
  const [neuralError, setNeuralError] = useState("");
  const [installingNeural, setInstallingNeural] = useState(false);

  useEffect(() => onSystemVoices(setInstalled), []);
  const readNeural = () =>
    neuralVoiceStatus()
      .then(async (status) => {
        setNeuralReason(status.available ? "" : (status.reason ?? "unavailable"));
        setNeural(status.available ? await listNeuralVoices() : []);
      })
      .catch((error: unknown) => {
        setNeural([]);
        setNeuralError(String((error as Error)?.message ?? error) || "the voice list did not load");
      });
  const loadNeural = () => {
    setNeuralError("");
    void readNeural();
  };
  useEffect(() => {
    void readNeural();
    // Read once when the library opens; Retry reads again.
  }, []);
  if (!picked && installed[0]?.name) setPicked(installed[0].name);

  const models = prefs.voice.models ?? [];

  const own = useSyncExternalStore(
    ownVoiceList.subscribe,
    ownVoiceList.getSnapshot,
    ownVoiceList.getSnapshot,
  );
  // His own voices as they lie on the disk, then the Windows and online ones he added. An old voice file that no engine
  // can speak with stays listed, so he can remove it.
  const rows = herVoiceRows(models, own).filter((row) => row.own || row.model);
  const old = models.filter((model) => model.kind === "file" && !model.style);

  return (
    <HudPanel title="Voice Library" hint="installed voices + imported voice models">
      {neuralError ? (
        <ErrorState
          title="The neural voice list did not load"
          error={neuralError}
          onRetry={loadNeural}
          className="py-2"
        />
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[220px] flex-1">
          <p className="label-xs text-muted-foreground">Installed system voices</p>
          <select
            aria-label="Installed system voices"
            value={picked}
            onChange={(e) => setPicked(e.target.value)}
            className="hud-tile mt-1 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 font-mono text-xs text-foreground"
          >
            {neural.length ? (
              <optgroup label="Neural (free · natural)">
                {neural.map((v) => (
                  <option key={v.id} value={`neural:${v.id}`} className="bg-background">
                    {v.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {installed.length ? (
              installed.map((v) => (
                <option key={`${v.name}-${v.lang}`} value={v.name} className="bg-background">
                  {v.name} · {v.lang}
                </option>
              ))
            ) : (
              <option value="">no system voices detected</option>
            )}
          </select>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={!picked && !prefs.voice.voiceName.trim()}
          title={!picked && !prefs.voice.voiceName.trim() ? "Choose a voice first" : undefined}
          onClick={() => {
            const name = picked || prefs.voice.voiceName.trim();
            if (name.startsWith("neural:")) {
              const id = name.slice("neural:".length);
              const found = neural.find((v) => v.id === id);
              const model = addNeuralVoice(found ?? { id, label: id, lang: id.slice(0, 5) });
              toast.success(`Added "${model.label}" to the library`);
              return;
            }
            const voice = installed.find((v) => v.name === name);
            const model = addSystemVoice(name, voice?.lang ?? prefs.voice.speechLang);
            toast.success(`Added "${model.label}" to the library`);
          }}
        >
          Add voice
        </Button>
        {neuralReason ? (
          <Button
            size="sm"
            variant="outline"
            disabled={installingNeural}
            onClick={() => {
              setInstallingNeural(true);
              void installNeuralVoice()
                .then((result) => {
                  if (result.ok) {
                    toast.success(
                      "Cloud neural voices installed. They speak only after you add that voice, and not for sensitive text.",
                    );
                    loadNeural();
                  } else {
                    toast.error(`Neural voices unavailable — ${result.error ?? neuralReason}`);
                  }
                })
                .finally(() => setInstallingNeural(false));
            }}
          >
            {installingNeural ? "Installing…" : "Enable neural voices"}
          </Button>
        ) : null}
        <UploadVoiceDialog label="Import voice file" onMade={() => void ownVoiceList.refresh()} />
      </div>

      <div className="mt-4 space-y-3">
        {rows.length === 0 && old.length === 0 ? (
          <p className="font-mono text-xs text-muted-foreground">
            No voices saved yet — add an installed voice or import a recording of a voice.
          </p>
        ) : null}
        {rows.map((row) => (
          <VoiceCard key={row.value} row={row} active={herVoiceValue(prefs.voice) === row.value} />
        ))}
        {old.map((model) => (
          <div
            key={model.id}
            className="hud-tile flex flex-wrap items-center justify-between gap-2 rounded-ctl border border-primary/20 p-3"
          >
            <span className="min-w-0">
              <span className="block truncate font-mono text-xs text-foreground">
                {model.label}
              </span>
              <span className="block text-meta text-muted-foreground">
                old voice file, import it again to use it
              </span>
            </span>
            <Button size="sm" variant="outline" onClick={() => void removeVoiceModel(model.id)}>
              Remove
            </Button>
          </div>
        ))}
      </div>
    </HudPanel>
  );
}

/** One saved voice: what it is, Use, Test, its name, and the tuning that goes with it. */
function VoiceCard({ row, active }: { row: HerVoice; active: boolean }) {
  const [saved, setSaved] = useState<VoiceModel | null>(null);
  const { model, own } = row;

  const remove = async () => {
    if (
      own &&
      !(await askConfirm({
        title: `Remove "${row.label}"?`,
        lines: ["The voice and the clip it was made from are deleted from this PC."],
        confirmLabel: "Remove",
        destructive: true,
      }))
    )
      return;
    if (model) {
      const kept = await removeVoiceModel(model.id);
      if (kept) toast.error(kept);
    } else if (own) {
      const gone = await removeOwnVoice(own.id);
      if (!gone.ok) {
        toast.error(gone.reason || "The voice could not be removed");
        return;
      }
    }
    if (own) await ownVoiceList.refresh();
  };
  // The name is written when he leaves the field, not with every letter.
  const [name, setName] = useState<string | null>(null);
  const rename = async () => {
    const label = name?.trim();
    setName(null);
    if (!label || label === row.label) return;
    if (own) {
      const done = await renameOwnVoice(own.id, label);
      if (!done.ok) {
        toast.error(done.reason);
        return;
      }
    }
    if (model) updateVoiceModel(model.id, { label });
    if (own) await ownVoiceList.refresh();
  };
  const save = async () => {
    if (!own) return;
    const out = await exportOwnVoice(own.id);
    if (out.ok) toast.success(`Saved as ${out.name}`);
    else if (out.reason) toast.error(out.reason);
  };

  return (
    <div
      className={cn(
        "hud-tile rounded-ctl border p-3",
        active ? "border-primary/60" : "border-primary/20",
      )}
      data-voice-card={row.value}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-mono text-xs text-foreground">{row.label}</p>
          <p className="truncate text-meta text-muted-foreground">
            {row.hint}
            {model && !own ? ` · ${model.lang}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill label={row.origin} tone="muted" />
          <StatusPill label={active ? "ACTIVE" : "SAVED"} tone={active ? "primary" : "muted"} />
          <Button
            size="sm"
            variant="outline"
            disabled={active}
            title={active ? "This voice speaks now" : undefined}
            onClick={() => pickHerVoice(row)}
          >
            Use
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const why = hearHerVoice(row, "Namaste, main FRIDAY hoon.", "hi-IN");
              if (why) toast.error(why);
            }}
          >
            Test
          </Button>
          {own ? (
            <Button size="sm" variant="outline" onClick={() => void save()}>
              Export
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={() => void remove()}>
            Remove
          </Button>
        </div>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <EditField
          label="Display name"
          value={name ?? row.label}
          onChange={setName}
          onBlur={() => void rename()}
        />
        {model && !own ? (
          <EditField
            label="Language"
            value={model.lang}
            onChange={(lang) => updateVoiceModel(model.id, { lang })}
          />
        ) : null}
      </div>
      {model ? (
        <details className="mt-3">
          <summary className="cursor-pointer text-meta-sm text-muted-foreground">
            Tune this voice
          </summary>
          <div className="mt-2 space-y-2">
            <TuneRow
              label="Rate"
              value={model.rate}
              min={0.5}
              max={2}
              detail={`${model.rate.toFixed(2)}x`}
              onChange={(rate) => updateVoiceModel(model.id, { rate })}
            />
            <TuneRow
              label="Pitch"
              value={pitchSemitones(model.pitch)}
              min={-PITCH_LIMIT_ST}
              max={PITCH_LIMIT_ST}
              step={0.25}
              detail={pitchLine(model.pitch)}
              onChange={(semitones) =>
                updateVoiceModel(model.id, { pitch: pitchFactor(semitones) })
              }
            />
            <TuneRow
              label="Volume"
              value={model.volume}
              min={0}
              max={1}
              detail={`${Math.round(model.volume * 100)}%`}
              onChange={(volume) => updateVoiceModel(model.id, { volume })}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={saved === model}
              onClick={() => {
                if (active) selectVoiceModel(model.id);
                void preferences.flush().then(() => setSaved(model));
              }}
            >
              <Save className="size-4" /> {saved === model ? "Saved" : "Save this voice"}
            </Button>
          </div>
        </details>
      ) : null}
    </div>
  );
}
