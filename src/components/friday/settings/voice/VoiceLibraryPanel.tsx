/** Installed voices and imported voice models. */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { HardDriveDownload, Save } from "lucide-react";
import { ErrorState } from "@/components/friday/PageStates";
import { EditField, TuneRow } from "@/components/friday/settings/fields";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { askConfirm } from "@/lib/friday/ask-owner";
import { OWN_VOICE_ACCEPT } from "@/lib/friday/own-voices";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import {
  addNeuralVoice,
  addSystemVoice,
  importVoiceFile,
  installNeuralVoice,
  listNeuralVoices,
  type NeuralVoice,
  neuralVoiceStatus,
  onSystemVoices,
  removeVoiceModel,
  selectVoiceModel,
  speakSample,
  speechBlockedReason,
  updateVoiceModel,
} from "@/lib/friday/voice-library";
import { cn } from "@/lib/utils";

export function VoiceLibraryPanel() {
  const prefs = usePreferences();
  const [installed, setInstalled] = useState<SpeechSynthesisVoice[]>([]);
  const [picked, setPicked] = useState("");
  const [importing, setImporting] = useState(false);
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
  const activeId = prefs.voice.activeId;

  const onImport = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const agreed = await askConfirm({
      title: "Make a voice from this recording?",
      lines: [
        "It must be your own voice, or you must have the person's permission.",
        "The voice is made and kept on this PC.",
      ],
      confirmLabel: "Yes, I may use it",
    });
    if (!agreed) return;
    setImporting(true);
    try {
      const model = await importVoiceFile(file, "permission");
      toast.success(`Imported voice "${model.label}"`);
    } catch (error) {
      toast.error(`Voice import failed — ${String((error as Error).message ?? error)}`);
    } finally {
      setImporting(false);
    }
  };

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
        <label className="inline-flex">
          <input
            type="file"
            className="hidden"
            accept={OWN_VOICE_ACCEPT}
            onChange={(e) => {
              void onImport(e.target.files);
              e.currentTarget.value = "";
            }}
          />
          <Button size="sm" variant="outline" asChild disabled={importing}>
            <span>
              <HardDriveDownload className="size-4" />{" "}
              {importing ? "Importing…" : "Import voice file"}
            </span>
          </Button>
        </label>
      </div>

      <div className="mt-4 space-y-3">
        {models.length === 0 ? (
          <p className="font-mono text-xs text-muted-foreground">
            No voices saved yet — add an installed voice or import a recording of a voice.
          </p>
        ) : null}
        {models.map((model) => (
          <div
            key={model.id}
            className={cn(
              "hud-tile rounded-ctl border p-3",
              model.id === activeId ? "border-primary/60" : "border-primary/20",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate font-mono text-xs text-foreground">{model.label}</p>
                <p className="truncate text-meta text-muted-foreground">
                  {model.kind === "file"
                    ? model.style
                      ? "made from a recording"
                      : "old voice file, import it again to use it"
                    : model.kind === "neural"
                      ? "neural"
                      : "system voice"}{" "}
                  · {model.lang}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <StatusPill
                  label={model.id === activeId ? "ACTIVE" : "SAVED"}
                  tone={model.id === activeId ? "primary" : "muted"}
                />
                <Button size="sm" variant="outline" onClick={() => selectVoiceModel(model.id)}>
                  Use
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const blocked = speechBlockedReason();
                    if (blocked) {
                      toast.error(blocked);
                      return;
                    }
                    if (
                      !speakSample("Namaste, main FRIDAY hoon.", {
                        voiceName: model.voiceName,
                        lang: model.lang,
                        rate: model.rate,
                        pitch: model.pitch,
                        volume: model.volume,
                        kind: model.kind,
                        ...(model.style ? { previewStyle: model.style } : {}),
                      })
                    ) {
                      toast.error("Speech synthesis is unavailable on this machine");
                    }
                  }}
                >
                  Test
                </Button>
                <Button size="sm" variant="outline" onClick={() => removeVoiceModel(model.id)}>
                  Remove
                </Button>
              </div>
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <EditField
                label="Display name"
                value={model.label}
                onChange={(label) => updateVoiceModel(model.id, { label })}
              />
              <EditField
                label="Language"
                value={model.lang}
                onChange={(lang) => updateVoiceModel(model.id, { lang })}
              />
            </div>
            <div className="mt-3 space-y-2">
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
                value={model.pitch}
                min={0}
                max={2}
                detail={model.pitch.toFixed(2)}
                onChange={(pitch) => updateVoiceModel(model.id, { pitch })}
              />
              <TuneRow
                label="Volume"
                value={model.volume}
                min={0}
                max={1}
                detail={`${Math.round(model.volume * 100)}%`}
                onChange={(volume) => updateVoiceModel(model.id, { volume })}
              />
            </div>
            <div className="mt-3">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  if (model.id === activeId) selectVoiceModel(model.id);
                  void preferences.flush();
                  toast.success(`Saved "${model.label}"`);
                }}
              >
                <Save className="size-4" /> Save this voice
              </Button>
            </div>
          </div>
        ))}
      </div>
    </HudPanel>
  );
}
