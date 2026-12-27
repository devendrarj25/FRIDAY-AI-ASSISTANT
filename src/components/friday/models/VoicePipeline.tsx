import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import { LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useVoiceProfile } from "@/lib/friday/use-voice-profile";
import { currentVoiceHealth } from "@/lib/friday/voice-health";
import { voicePartsOf } from "@/lib/friday/voice-engine/voice-setup";
import {
  MIC_RULE_LINE,
  STAGE_CAPTION,
  earCard,
  voiceCard,
  wakeSpeakerView,
  type PipelineCard,
} from "@/lib/friday/models-voice";
import { cn } from "@/lib/utils";
import { ModelChipPill } from "./ModelChipPill";
import { useModelsJump } from "./use-models-jump";
import { useModelsPage } from "./use-models-page";
import { ChangeEarPopover, ChangeVoicePopover } from "./voice/ChangePopover";
import { useChatSelection } from "./chat/use-chat-selection";
import { StageModeControl } from "./voice/StageModeControl";
import { VoiceBrainChoice } from "./voice/VoiceBrainChoice";
import { VoiceRunsOn } from "./voice/VoiceRunsOn";
import { TurnTestCard } from "@/components/friday/settings/voice/TurnTestCard";
import { useVoiceFacts } from "./voice/use-voice-facts";
import { useVoicePreview } from "./voice/use-voice-preview";

function Card({
  step,
  title,
  card,
  children,
  actions,
}: {
  step: string;
  title: string;
  card: Pick<PipelineCard, "name" | "chips" | "tags" | "dataLine" | "leaves"> &
    Partial<Pick<PipelineCard, "fallback" | "fallbackNote">>;
  children?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <section
      aria-label={title}
      data-voice-card={step}
      className="min-w-0 space-y-2 rounded-surface border border-border bg-surface p-3"
    >
      <p className="label-xs text-primary/80">{title}</p>
      <p className="truncate text-base font-medium" title={card.name}>
        {card.name}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        {card.chips.map((chip) => (
          <ModelChipPill key={`${chip.kind}-${chip.label}`} chip={chip} />
        ))}
        {card.tags.map((tag) => (
          <StatusPill key={tag} label={tag} tone="muted" />
        ))}
      </div>
      <p className={cn("text-meta-sm", card.leaves ? "text-warning" : "text-muted-foreground")}>
        {card.dataLine}
      </p>
      {children}
      {card.fallback ? (
        <p data-voice-fallback="" className="text-meta-sm text-muted-foreground">
          <span className="font-medium">If it fails: </span>
          {card.fallback.length ? `${card.fallback.join(" > ")}. ` : ""}
          {card.fallbackNote}
        </p>
      ) : null}
      {actions ? <div className="flex flex-wrap items-center gap-2 pt-1">{actions}</div> : null}
    </section>
  );
}

const Arrow = () => (
  <span aria-hidden="true" className="hidden place-items-center text-primary/60 @3xl:grid">
    <ArrowRight className="size-5" />
  </span>
);

/**
 * Voice > Voice pipeline: Ear, Brain (spoken turns), Voice, with what each is, where its audio or text goes, what comes
 * next if it fails, and the one setting of each stage (Listening mode, Speaking mode: the same stored setting as
 * Settings > Voice). The Brain card holds the model choice of spoken turns: the same as chat, or one of its own. Above
 * them one press sets all three parts. The microphone and speech run only in the title bar's Auto mode; this page never
 * opens the microphone.
 */
export function VoicePipeline() {
  const { facts, phase, error, refresh } = useVoiceFacts();
  const prefs = usePreferences();
  const { registry } = useModelsPage();
  const jump = useModelsJump();
  const wake = useAssistantSlice((s) => s.wakeEngine);
  const profile = useVoiceProfile();
  const preview = useVoicePreview();

  const ear = earCard(facts);
  const voice = voiceCard(facts);
  const selection = useChatSelection("voice");
  const brain = selection.resolution;
  // The voice mode can put the brain in one place; it stands above the model choice.
  const placed = voicePartsOf(prefs.voice).brain;
  const ownBrain = !registry.voiceRoute.follow;
  const view = wakeSpeakerView({
    wakeWord: prefs.voice.wakeWord,
    wake,
    enrolled: profile ? profile.profile.built : null,
    recogniseMyVoice: prefs.voice.recogniseMyVoice,
    check: profile?.profile.check ?? "",
    model: profile?.speakerModel ?? null,
  });
  const health = currentVoiceHealth();
  const heard = health?.turnLine?.trim() || "No turn heard yet in this session";
  const previewOn = preview.stateOf({
    previewLang: voice.engineKey ? "en" : null,
    reason: "No voice is ready to speak yet",
  });

  return (
    <HudPanel
      title="Voice pipeline"
      hint="Ear, Brain, Voice: who hears you, who thinks, who speaks"
    >
      <div className="space-y-3" data-voice-pipeline="" data-voice-phase={phase}>
        {phase === "loading" ? (
          <LoadingState label="Reading the ears and voices..." rows={2} />
        ) : null}
        {phase === "error" ? (
          <ErrorState title="The voice status could not be read" error={error} onRetry={refresh} />
        ) : null}
        {phase === "offline" ? (
          <p role="status" className="text-meta-sm text-muted-foreground">
            The live state of each ear and voice is read by the FRIDAY desktop app. The modes you
            pick are saved here and apply when it runs.
          </p>
        ) : null}

        <VoiceRunsOn keys={facts.keys} onChanged={refresh} />
        <p className="text-meta-sm text-muted-foreground">{STAGE_CAPTION}</p>

        <div className="@container">
          <div className="grid gap-3 @3xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)]">
            <Card
              step="ear"
              title="Ear (hear you)"
              card={ear}
              actions={<ChangeEarPopover facts={facts} onChanged={refresh} />}
            >
              <StageModeControl
                stage="ear"
                status={facts.status}
                keys={facts.keys}
                onChanged={refresh}
              />
            </Card>
            <Arrow />
            <Card
              step="brain"
              title="Brain (spoken turns)"
              card={{
                name: brain?.headline ?? "Not read yet",
                chips: [],
                tags: ownBrain ? ["Own choice"] : ["Same as Chat", "Fast job leads"],
                dataLine: `${
                  placed === "auto"
                    ? ""
                    : `Voice mode asks for ${placed === "local" ? "this PC" : placed === "cloud" ? "the cloud" : "this PC first"}. `
                }${
                  ownBrain
                    ? "Spoken turns use the models chosen here."
                    : "Spoken turns use the Fast job first, then the Brain job."
                } The router keeps both firewalls.`,
                leaves: false,
              }}
              actions={
                <Button
                  size="sm"
                  variant="outline"
                  aria-label="Edit in Chat jobs: spoken turns"
                  data-no-icon=""
                  onClick={() => jump({ section: "chat", open: "jobs" })}
                >
                  Edit in Chat jobs
                </Button>
              }
            >
              <VoiceBrainChoice selection={selection} keys={facts.keys} onChanged={refresh} />
            </Card>
            <Arrow />
            <Card
              step="voice"
              title="Voice (speak)"
              card={voice}
              actions={
                <>
                  <ChangeVoicePopover facts={facts} onChanged={refresh} />
                  <PreviewCurrent
                    enabled={previewOn.enabled}
                    reason={previewOn.reason}
                    hearing={preview.hearing === "pipeline"}
                    note={preview.note?.id === "pipeline" ? preview.note.text : ""}
                    onHear={() => preview.hearEngine("pipeline", voice.engineKey)}
                  />
                </>
              }
            >
              <StageModeControl
                stage="speaker"
                status={facts.status}
                keys={facts.keys}
                onChanged={refresh}
              />
            </Card>
          </div>
        </div>

        <ul
          aria-label="Wake word, speaker match and last turn"
          className="grid gap-x-4 gap-y-1 text-meta-sm text-muted-foreground @3xl:grid-cols-3"
          data-voice-readouts=""
        >
          <li data-readout="wake">
            <span className="font-medium text-foreground">Wake word: </span>
            {view.wake.line}
          </li>
          <li data-readout="speaker">
            <span className="font-medium text-foreground">Speaker match: </span>
            {view.speaker.line}
          </li>
          <li data-readout="heard">
            <span className="font-medium text-foreground">Last turn: </span>
            {heard}
          </li>
        </ul>
        <TurnTestCard />
        <p data-voice-mic-rule="" className="text-meta-sm text-muted-foreground">
          {MIC_RULE_LINE}
        </p>
      </div>
    </HudPanel>
  );
}

function PreviewCurrent({
  enabled,
  reason,
  hearing,
  note,
  onHear,
}: {
  enabled: boolean;
  reason: string;
  hearing: boolean;
  note: string;
  onHear: () => void;
}) {
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={!enabled || hearing}
        title={enabled ? "Hear a short sample" : reason}
        aria-label="Preview voice"
        aria-describedby="voice-pipeline-preview-reason"
        onClick={onHear}
      >
        {hearing ? "Speaking..." : "Preview voice"}
      </Button>
      <span id="voice-pipeline-preview-reason" className="sr-only">
        {enabled ? "" : reason}
      </span>
      {!enabled ? (
        <span className="basis-full text-meta-sm text-muted-foreground">{reason}</span>
      ) : null}
      {note ? (
        <span role="status" className="basis-full text-note text-primary">
          {note}
        </span>
      ) : null}
    </>
  );
}
