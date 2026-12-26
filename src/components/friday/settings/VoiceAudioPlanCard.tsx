import { useId, useState } from "react";
import { Download, RefreshCw, RotateCcw, Route } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { SELECT_CLASS } from "@/components/friday/settings/fields";
import {
  ECHO_OPTIONS,
  installIdFor,
  listeningAutoPatch,
  noiseOptions,
  NOISE_STATE_LABEL,
  pickPatch,
  picksOf,
  sourceLabel,
  summaryRows,
  TUNING_OPTIONS,
} from "@/components/friday/settings/voice-audio-plan-model";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { models } from "@/lib/friday/models-engine";
import { preferences, type VoicePreferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useAudioPlan } from "@/lib/friday/use-audio-plan";
import { audioPlan } from "@/lib/friday/voice-engine/audio-plan-live";
import { isCleanupEngine } from "@/lib/friday/voice-engine/audio-pins";

const TONE = { owner: "primary", auto: "accent" } as const;

function PickSelect({
  label,
  hint,
  value,
  options,
  onPick,
}: {
  label: string;
  hint: string;
  value: string;
  options: ReadonlyArray<{ value: string; text: string }>;
  onPick: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={`${id}-select`} className="label-xs text-muted-foreground">
        {label}
      </label>
      <select
        id={`${id}-select`}
        value={value}
        aria-describedby={`${id}-hint`}
        onChange={(event) => onPick(event.target.value)}
        className={SELECT_CLASS}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} className="bg-background">
            {option.text}
          </option>
        ))}
      </select>
      <p id={`${id}-hint`} className="text-meta-sm text-muted-foreground">
        {hint}
      </p>
    </div>
  );
}

/**
 * Settings > Voice > Listening plan. FRIDAY plans the echo handling, the noise suppression and the tuning for this PC
 * from what she can read about it; each choice is shown with its reason, and every one can be pinned by hand (Auto is
 * the default). Nothing here opens a microphone or goes past a firewall: the clean-up engines are downloaded through
 * the Install Manager, and the plan only ever raises the bar for a voice to cut in while she speaks.
 */
export function VoiceAudioPlanCard() {
  const prefs = usePreferences();
  const read = useAudioPlan();
  const [busy, setBusy] = useState(false);
  const voice = prefs.voice;
  const { plan, facts, probe, problems, record, measured } = read;
  const picks = picksOf(voice);
  const noise = noiseOptions(facts);
  const chosenNoise = noise.find((option) => option.value === picks.noise);
  const desktop = facts.desktop;

  /** A pick patch holds a partial `ears`; the store merges it into the stored shape and clamps it. */
  const write = (patch: object) => {
    preferences.setVoice(patch as Partial<VoicePreferences>);
    // The echo and the noise pick change what the microphone opens with; the same reopen the other pickers use.
    void assistantMode.applyInputChoice();
  };

  const pick = (row: "echo" | "noise" | "tuning", value: string) => {
    const patch = pickPatch(row, value, voice);
    if (!patch) {
      toast.error("That pick is not one FRIDAY knows");
      return;
    }
    if (row === "tuning") preferences.setVoice(patch as Partial<VoicePreferences>);
    else write(patch);
  };

  const download = (value: string) => {
    if (!isCleanupEngine(value)) return;
    const id = installIdFor(value);
    if (!id) return;
    setBusy(true);
    try {
      models.install(id);
      toast.success("The download started. It continues on the Models page.");
    } catch {
      toast.error("The download could not start. Open the Models page and try there.");
    } finally {
      setBusy(false);
    }
  };

  const allAuto = picks.echo === "auto" && picks.noise === "auto" && picks.tuning === "auto";

  return (
    <HudPanel
      title="Listening plan"
      icon={Route}
      hint="FRIDAY chooses echo, noise and turn tuning for this PC; pin any of them by hand"
      actions={
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              read.reread().then(() => {
                if (audioPlan.state().probe !== "partial") toast.success("This PC was read again");
              })
            }
            disabled={probe === "reading"}
            title="Read this PC again: the processor, the memory, the devices and what is installed"
          >
            <RefreshCw className="mr-1.5 size-3.5" aria-hidden="true" />
            Re-read this PC
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={allAuto}
            title="Put echo, noise and tuning back on Auto. Your other settings stay as they are."
            onClick={() => {
              write(listeningAutoPatch(voice));
              toast.success("Echo, noise and tuning are back on Auto");
            }}
          >
            <RotateCcw className="mr-1.5 size-3.5" aria-hidden="true" />
            Set listening plan to Auto
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="voice-audio-plan">
        {probe === "reading" && !facts.probed ? (
          <LoadingState label="Reading this PC…" rows={1} />
        ) : null}
        {probe === "partial" ? (
          <ErrorState
            title="Part of this PC could not be read"
            error={new Error(problems.join("; "))}
            onRetry={() => void read.reread()}
            className="py-2"
          />
        ) : null}
        {!desktop && facts.probed ? (
          <p role="status" className="text-meta-sm text-muted-foreground">
            This is the browser preview. The processor, the memory and the downloads are read by the
            FRIDAY desktop app, so the plan here uses what the browser can say and keeps heavy
            options off. Your picks are saved and apply when the desktop app runs.
          </p>
        ) : null}

        <div className="grid gap-2 sm:grid-cols-2">
          <p className="text-meta-sm text-muted-foreground" data-testid="plan-pc">
            <span className="label-xs">This PC: </span>
            {plan.pc.class}. {plan.pc.reason}
          </p>
          <p className="text-meta-sm text-muted-foreground" data-testid="plan-route">
            <span className="label-xs">Sound route: </span>
            {plan.route.kind}. {plan.route.reason}
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <PickSelect
            label="Echo handling"
            hint={ECHO_OPTIONS.find((o) => o.value === picks.echo)?.hint ?? ""}
            value={picks.echo}
            options={ECHO_OPTIONS.map((o) => ({ value: o.value, text: o.label }))}
            onPick={(value) => pick("echo", value)}
          />
          <div className="space-y-1">
            <PickSelect
              label="Noise suppression"
              hint={chosenNoise?.reason ?? ""}
              value={chosenNoise ? picks.noise : "auto"}
              options={noise.map((o) => ({
                value: o.value,
                text: o.state === "ready" ? o.label : `${o.label} (${NOISE_STATE_LABEL[o.state]})`,
              }))}
              onPick={(value) => pick("noise", value)}
            />
            {chosenNoise?.state === "needs-download" ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => download(String(chosenNoise.value))}
              >
                <Download className="mr-1.5 size-3.5" aria-hidden="true" />
                Download this engine
              </Button>
            ) : null}
            {plan.suggest && picks.noise === "auto" ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => download(plan.suggest ?? "")}
              >
                <Download className="mr-1.5 size-3.5" aria-hidden="true" />
                Download the clean-up engine for a loud room
              </Button>
            ) : null}
          </div>
          <PickSelect
            label="Measured tuning"
            hint="The ear size (only when it is on Auto) and the end-of-speech wait follow what is measured, with a cool-down so they never flap."
            value={picks.tuning}
            options={TUNING_OPTIONS.map((o) => ({ value: o.value, text: o.label }))}
            onPick={(value) => pick("tuning", value)}
          />
        </div>

        {facts.thirdPartyInputs.length > 0 ? (
          <p className="text-meta-sm text-muted-foreground" data-testid="plan-third-party">
            Third-party noise suppression found on this PC: {facts.thirdPartyInputs.join(", ")}.
            Choose it as your microphone under Voice devices to use it; FRIDAY then does not stack a
            second filter on it.
          </p>
        ) : null}

        <div className="space-y-2" data-testid="plan-rows">
          <p className="label-xs text-muted-foreground">In force now, and why</p>
          {summaryRows(plan).map((row) => (
            <div key={row.id} className="space-y-0.5" data-testid={`plan-row-${row.id}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-meta text-foreground">
                  {row.label}: {row.value}
                </span>
                <StatusPill label={sourceLabel(row)} tone={TONE[row.source]} />
              </div>
              <p className="text-meta-sm text-muted-foreground">{row.reason}</p>
              {row.note ? (
                <p role="status" className="text-meta-sm text-warning">
                  {row.note}
                </p>
              ) : null}
            </div>
          ))}
          <div className="space-y-0.5" data-testid="plan-row-gate">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-meta text-foreground">
                Gate while she speaks: {plan.posture.level}
              </span>
              <StatusPill
                label={plan.posture.level === "normal" ? "Normal" : "Raised"}
                tone={plan.posture.level === "strict" ? "warning" : "muted"}
              />
            </div>
            <p className="text-meta-sm text-muted-foreground">{plan.posture.reason}</p>
          </div>
        </div>

        {plan.advice.length > 0 ? (
          <ul role="status" className="list-disc space-y-1 pl-5 text-meta-sm text-warning">
            {plan.advice.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : null}

        <div className="space-y-1" data-testid="plan-measured">
          <p className="label-xs text-muted-foreground">Measured on this PC</p>
          {measured.decodes + measured.turns > 0 || record.measured ? (
            <p className="text-meta-sm text-muted-foreground">
              {[
                (measured.decodeMsP50 ?? record.measured?.decodeMsP50) != null
                  ? `final decode ${Math.round((measured.decodeMsP50 ?? record.measured?.decodeMsP50) as number)} ms typical`
                  : "final decode not measured",
                (measured.firstPartialMsP50 ?? record.measured?.firstPartialMsP50) != null
                  ? `first words ${Math.round((measured.firstPartialMsP50 ?? record.measured?.firstPartialMsP50) as number)} ms`
                  : "first words not measured",
                (measured.endWaitMsP50 ?? record.measured?.endWaitMsP50) != null
                  ? `end-of-speech wait ${Math.round((measured.endWaitMsP50 ?? record.measured?.endWaitMsP50) as number)} ms`
                  : "wait not measured",
              ].join(" · ")}
            </p>
          ) : (
            <p className="text-meta-sm text-muted-foreground">
              Nothing measured yet. Talk to her in Auto mode for a few turns and the figures appear
              here. Whether they are good on your microphone and room is not judged until they are.
            </p>
          )}
          {record.notes.length > 0 ? (
            <ul className="list-disc space-y-0.5 pl-5 text-meta-sm text-muted-foreground">
              {record.notes.map((note) => (
                <li key={`${note.at}-${note.what}`}>{note.text}</li>
              ))}
            </ul>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            title="Forget the steps, the room and the figures FRIDAY measured. Your picks stay."
            onClick={() => {
              audioPlan.resetTuning();
              toast.success("What FRIDAY measured was cleared. Your picks stay.");
            }}
          >
            <RotateCcw className="mr-1.5 size-3.5" aria-hidden="true" />
            Clear what was measured
          </Button>
        </div>
      </div>
    </HudPanel>
  );
}
