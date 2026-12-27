import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Mic, Play, Square, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SegmentedControl, StatusPill, ToggleRow } from "@/components/friday/ui";
import { EditField, SELECT_CLASS } from "@/components/friday/settings/fields";
import { VoicePrivacy } from "@/components/friday/settings/VoicePrivacy";
import { OwnVoiceGuide } from "@/components/friday/settings/voice/OwnVoiceGuide";
import { desktopApi } from "@/lib/friday/desktop";
import type { VoiceMatchResult, VoicePrivacyStatus } from "@/lib/friday/desktop";
import { models } from "@/lib/friday/models-engine";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useVoiceProfile } from "@/lib/friday/use-voice-profile";
import {
  ALL_PROMPTS,
  GOOD_WAKE_TAKES,
  MIN_SPEECH_CLIPS,
  SPEAKER_BARS,
  buildProfile,
  clearRecordings,
  deleteSample,
  enrollProgress,
  forgetMyVoice,
  giveVoiceConsent,
  loadVoicePrivacy,
  ownerOnlyState,
  parseSpeakerBar,
  profileVerdict,
  promptText,
  saveSample,
  speakerVerdict,
  testVerdictLine,
  type EnrollPrompt,
} from "@/lib/friday/voice-profile";
import {
  MAX_SAMPLE_MS,
  startEnrollRecording,
  type EnrollRecorder,
  type EnrollRecording,
} from "@/lib/friday/voice-enroll-recorder";

const pct = (value: number | undefined) =>
  value === undefined ? "—" : `${Math.round(value * 100)}%`;

function Meter({ level }: { level: number }) {
  return (
    <div className="h-1.5 w-24 overflow-hidden rounded bg-border" aria-hidden>
      <div
        className="h-full w-full origin-left bg-primary transition-transform duration-100"
        style={{ transform: `scaleX(${Math.max(0, Math.min(1, level))})` }}
      />
    </div>
  );
}

/**
 * Settings → Voice → My voice. One line at a time the owner records his voice (OwnVoiceGuide); FRIDAY builds a
 * voiceprint and a personal "Friday" template from it (kept encrypted on this PC), says in plain words how good it is,
 * and may use it to answer only him, wake on his voice and hear him better. A voice match never approves an action.
 */
export function VoiceEnrollment() {
  const status = useVoiceProfile();
  const prefs = usePreferences();
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [confirmForget, setConfirmForget] = useState(false);
  const [testing, setTesting] = useState<"" | "me" | "guest">("");
  const [testResult, setTestResult] = useState<{
    guest: boolean;
    answer: VoiceMatchResult | null;
  } | null>(null);
  const [privacy, setPrivacy] = useState<VoicePrivacyStatus | null>(null);
  const recorder = useRef<EnrollRecorder | null>(null);
  const playing = useRef<HTMLAudioElement | null>(null);
  const opening = useRef(false);
  const alive = useRef(true);

  const wakeWord = prefs.voice.wakeWord || "Friday";
  const counts = status?.counts;
  const progress = enrollProgress(counts);
  const summary = status?.profile.summary ?? null;
  const built = status?.profile.built === true;
  const desktop = Boolean(desktopApi()?.voiceEnrollStatus);
  const consented = privacy?.consent.given === true;

  const reloadPrivacy = () => void loadVoicePrivacy().then(setPrivacy);

  useEffect(() => {
    reloadPrivacy();
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      recorder.current?.cancel();
      playing.current?.pause();
    };
  }, []);

  const takesFor = (prompt: EnrollPrompt) =>
    (status?.samples ?? []).filter((sample) => sample.promptId === prompt.id);

  /** The microphone is opened by one press at a time: a second press while it still opens would leave it open. */
  const openMicrophone = async (options: Parameters<typeof startEnrollRecording>[0]) => {
    if (opening.current || recorder.current) return null;
    opening.current = true;
    const started = await startEnrollRecording(options).finally(() => {
      opening.current = false;
    });
    if (!started.ok) {
      setNote(started.error);
      return null;
    }
    // He left the page while it opened: nothing is recorded behind his back.
    if (!alive.current) {
      started.recorder.cancel();
      return null;
    }
    recorder.current = started.recorder;
    return started.recorder;
  };

  const record = async (prompt: EnrollPrompt, take: number) => {
    if (recordingId) return;
    setNote(null);
    const mine = await openMicrophone({
      deviceId: prefs.voice.inputDeviceId || null,
      onLevel: setLevel,
      onAutoStop: (recording) => void keep(prompt, take, recording),
    });
    if (!mine) return;
    setRecordingId(`${prompt.id}-${take}`);
  };

  const keep = async (prompt: EnrollPrompt, take: number, recording: EnrollRecording) => {
    recorder.current = null;
    setRecordingId(null);
    setLevel(0);
    if (recording.durationMs < 400) {
      setNote("That was too short. Press Record, speak, then Stop.");
      return;
    }
    setBusy(true);
    const saved = await saveSample({
      prompt,
      take,
      text: promptText(prompt, wakeWord),
      wavBytes: recording.wavBytes,
    });
    setBusy(false);
    setNote(saved.ok ? null : saved.message);
    if (saved.ok) toast.success("Sample saved");
    reloadPrivacy();
  };

  const stop = async (prompt: EnrollPrompt, take: number) => {
    const active = recorder.current;
    if (!active) return;
    await keep(prompt, take, await active.stop());
  };

  const play = async (id: string) => {
    const api = desktopApi();
    const read = await api?.voiceEnrollReadSample?.(id);
    if (!read?.ok || !read.bytes) {
      setNote("That recording could not be read.");
      return;
    }
    playing.current?.pause();
    const url = URL.createObjectURL(new Blob([read.bytes as BlobPart], { type: "audio/wav" }));
    const audio = new Audio(url);
    audio.onended = () => URL.revokeObjectURL(url);
    playing.current = audio;
    void audio.play().catch(() => URL.revokeObjectURL(url));
  };

  const build = async () => {
    setBusy(true);
    setNote("Building your voice profile…");
    const result = await buildProfile();
    setBusy(false);
    setNote(result.ok ? null : result.message);
    if (result.ok) toast.success(result.message);
  };

  const test = async (guest: boolean) => {
    if (recordingId || testing) return;
    setTestResult(null);
    const mine = await openMicrophone({
      deviceId: prefs.voice.inputDeviceId || null,
      onLevel: setLevel,
    });
    if (!mine) return;
    setTesting(guest ? "guest" : "me");
    setNote(
      guest
        ? "Listening for 4 seconds. Let somebody else say a sentence."
        : "Listening for 4 seconds. Say a sentence.",
    );
    await new Promise((resolve) => setTimeout(resolve, 4000));
    if (!alive.current) return;
    const recording = await mine.stop();
    recorder.current = null;
    setLevel(0);
    const api = desktopApi();
    const result = await api
      ?.voiceEnrollScore?.({ audioBytes: recording.wavBytes, mime: "audio/wav" })
      .catch(() => null);
    setTesting("");
    setNote(result?.ok ? null : "That sentence could not be checked. Try again.");
    setTestResult(result?.ok ? { guest, answer: result } : null);
  };

  const forget = async () => {
    if (!confirmForget) {
      setConfirmForget(true);
      setTimeout(() => setConfirmForget(false), 5000);
      return;
    }
    setConfirmForget(false);
    const gone = await forgetMyVoice();
    setTestResult(null);
    reloadPrivacy();
    if (gone) toast.success("Your voice recordings and profile were removed");
    else
      setNote("Something of your voice is still on this PC. Close other programs and try again.");
  };

  const agree = async () => {
    setBusy(true);
    const answer = await giveVoiceConsent();
    setBusy(false);
    setNote(answer.ok ? null : answer.message);
    reloadPrivacy();
    return answer.ok;
  };

  const bar = parseSpeakerBar(prefs.fields["speakerThreshold"]);
  const verdict = profileVerdict(summary);
  const owner = ownerOnlyState(status);
  const upgrade = status?.profile.upgrade ?? "";
  const onlyMe = prefs.voice.ownerVoiceOnly === true;

  return (
    <div className="grid gap-3 rounded-md border border-border p-3 text-meta-sm text-muted-foreground">
      <div>
        <p className="text-foreground">My voice</p>
        <p>
          Read a few lines aloud so FRIDAY can recognise you, wake up to your voice and hear you
          better. The recordings stay on this PC in your FRIDAY folder and the voiceprint is
          encrypted; nothing is uploaded. A voice match never approves an action, and it is a
          convenience, not a lock.
        </p>
        {!desktop ? <p className="mt-1">Recording needs the FRIDAY desktop app.</p> : null}
      </div>

      <div className="flex flex-wrap items-center gap-2" role="status">
        <StatusPill
          label={built ? verdict.title : "Not set up"}
          tone={verdict.tone === "good" ? "accent" : built ? "warning" : "muted"}
        />
        <span className="min-w-0 flex-1 text-foreground">
          {built ? verdict.line : "She does not know your voice yet."}
          {built && status?.profile.stale ? " Recordings changed since: build again." : ""}
        </span>
      </div>
      {upgrade === "building" ? (
        <p role="status">FRIDAY is building your voice again with the better check…</p>
      ) : upgrade === "record-again" ? (
        <p role="status">
          Your saved voice is from an older FRIDAY and its recordings are gone. Record your voice
          once more to use the better check.
        </p>
      ) : desktop && status?.speakerModel === false ? (
        <div className="flex flex-wrap items-center gap-2">
          <span>
            The speaker model (25 MB) is not on this PC. Without it only the basic check works.
          </span>
          <Button size="sm" variant="outline" onClick={() => models.install("speaker-wespeaker")}>
            Download FRIDAY Speaker
          </Button>
        </div>
      ) : null}

      <OwnVoiceGuide
        desktop={desktop}
        consented={consented}
        busy={busy || Boolean(recordingId) || testing !== ""}
        recorded={new Set((status?.samples ?? []).map((sample) => sample.promptId))}
        built={built}
        wakeWord={wakeWord}
        deviceId={prefs.voice.inputDeviceId || null}
        onAgree={agree}
        onBuild={build}
        onSaved={reloadPrivacy}
      />

      <div className="flex flex-wrap items-center gap-3">
        <span className="text-foreground">
          Sentences {progress.speechClips}/{MIN_SPEECH_CLIPS}+ ({progress.speechSeconds}s)
        </span>
        <span className="text-foreground">
          Wake word takes {progress.wakeTakes}/{GOOD_WAKE_TAKES}
        </span>
      </div>
      {progress.missing ? <p>{progress.missing}</p> : null}

      <details>
        <summary className="cursor-pointer text-foreground">All recordings</summary>
        <ul className="grid gap-1">
          {ALL_PROMPTS.map((prompt) => {
            const takes = takesFor(prompt);
            const take = prompt.kind === "wake" ? 1 : 1;
            const id = `${prompt.id}-${take}`;
            const active = recordingId === id;
            const done = takes.length > 0;
            return (
              <li
                key={prompt.id}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 py-1 last:border-0"
              >
                <span className="min-w-0 flex-1">
                  <span className="text-foreground">{promptText(prompt, wakeWord)}</span>{" "}
                  <span>({prompt.hint})</span>
                  {done ? <span className="ml-1 text-primary">✓</span> : null}
                </span>
                <span className="flex items-center gap-1">
                  {active ? <Meter level={level} /> : null}
                  {active ? (
                    <Button size="sm" variant="outline" onClick={() => stop(prompt, take)}>
                      <Square className="mr-1 h-3 w-3" />
                      Stop
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={
                        !desktop || !consented || busy || Boolean(recordingId) || testing !== ""
                      }
                      onClick={() => record(prompt, take)}
                      title={
                        !desktop
                          ? "Recording runs in the installed FRIDAY app"
                          : !consented
                            ? "Recording needs your agreement first: use the I agree button under Privacy, below"
                            : undefined
                      }
                      aria-label={`${done ? "Re-record" : "Record"}: ${promptText(prompt, wakeWord)}`}
                    >
                      <Mic className="mr-1 h-3 w-3" />
                      {done ? "Redo" : "Record"}
                    </Button>
                  )}
                  {done ? (
                    <>
                      <Button size="sm" variant="ghost" aria-label="Play" onClick={() => play(id)}>
                        <Play className="h-3 w-3" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label="Delete this recording"
                        onClick={() => deleteSample(id)}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
        {desktop && privacy && !consented ? (
          <p role="status">
            Recording is off until you agree: use the I agree button under Privacy, below. Nothing
            is recorded before that.
          </p>
        ) : null}
        <p>
          Each recording stops by itself after {Math.round(MAX_SAMPLE_MS / 1000)} seconds. Speak in
          your normal voice, close to the microphone, in a quiet room.
        </p>
      </details>

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={busy || !progress.canBuild || Boolean(recordingId)}
          title={progress.canBuild ? undefined : "Record the sentences above first"}
          onClick={() => build()}
        >
          {built ? "Build again" : "Build my voice profile"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!built || testing !== "" || Boolean(recordingId)}
          title={!built ? "Build your voice profile first" : undefined}
          onClick={() => test(false)}
        >
          {testing === "me" ? "Listening…" : "Test: say a sentence"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!built || testing !== "" || Boolean(recordingId)}
          title={!built ? "Build your voice profile first" : undefined}
          onClick={() => test(true)}
        >
          {testing === "guest" ? "Listening…" : "Try with somebody else"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!counts?.total}
          title={!counts?.total ? "No recording is kept" : undefined}
          onClick={() =>
            clearRecordings().then(() => toast.success("Recordings deleted; the profile is kept"))
          }
        >
          Delete recordings, keep profile
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!counts?.total && !built}
          title={!counts?.total && !built ? "Nothing of your voice is kept" : undefined}
          onClick={() => forget()}
        >
          {confirmForget ? "Click again to forget" : "Forget my voice"}
        </Button>
        {testing !== "" ? <Meter level={level} /> : null}
      </div>
      {note ? <p className="text-foreground">{note}</p> : null}
      <VoicePrivacy privacy={privacy} desktop={desktop} onChanged={reloadPrivacy} />

      {testResult ? (
        <div className="grid gap-1" role="status">
          <p className="text-foreground">
            {testVerdictLine(speakerVerdict(testResult.answer, bar), testResult.guest)}
          </p>
          <p>
            Voice similarity {pct(testResult.answer?.speaker?.similarity ?? undefined)}, your line{" "}
            {pct(testResult.answer?.speaker?.ownAt)}.
            {testResult.answer?.wake?.ready
              ? ` Personal "${wakeWord}": ${testResult.answer.wake.matched ? "matched" : "no match"}.`
              : ""}
          </p>
        </div>
      ) : null}

      {summary?.speaker || summary?.wake ? (
        <details>
          <summary className="cursor-pointer text-foreground">What was built</summary>
          {summary.speaker ? (
            <p>
              Voiceprint: {summary.speaker.ready ? "ready" : "not ready"},{" "}
              {summary.speaker.check === "neural" ? "speaker model" : "basic check"} (
              {summary.speaker.clips} clips
              {summary.speaker.seconds ? `, ${Math.round(summary.speaker.seconds)}s` : ""}
              {summary.speaker.learned ? `, ${summary.speaker.learned} learned from talks` : ""}
              {summary.speaker.knowsHerself?.length ? ", knows FRIDAY's own voice" : ""}).
              {summary.speaker.reasons.length ? ` ${summary.speaker.reasons.join("; ")}.` : ""}
            </p>
          ) : null}
          {summary.wake ? (
            <p>
              Personal wake word: {summary.wake.ready ? "ready" : "not ready"} ({summary.wake.takes}{" "}
              takes
              {summary.wake.ready
                ? `; held-out takes refused ${pct(summary.wake.heldOutRefusalRate)}, your other sentences matched ${summary.wake.falseAcceptsOnOwnSentences ?? 0} time(s)`
                : ""}
              ).{summary.wake.reasons.length ? ` ${summary.wake.reasons.join("; ")}.` : ""}
            </p>
          ) : null}
          <p>How sure this is: {summary.evidence}.</p>
        </details>
      ) : null}

      <div className="grid gap-1">
        <ToggleRow
          label="Recognise my voice"
          hint="A command that needs your confirmation is not run when the voice clearly is not yours. A match never approves anything."
          on={prefs.voice.recogniseMyVoice !== false}
          onToggle={() =>
            preferences.setVoice({ recogniseMyVoice: prefs.voice.recogniseMyVoice === false })
          }
        />
        <ToggleRow
          label="Only answer my voice"
          hint={`${owner.line} When she is not sure, she shows it and asks you to say it again. In a Live conversation every sentence is checked on this PC first and goes out as words.`}
          on={onlyMe}
          disabled={!onlyMe && !owner.ready}
          onToggle={() => preferences.setVoice({ ownerVoiceOnly: !onlyMe })}
        />
        <label className="block py-1">
          <span className="label-xs text-muted-foreground">When somebody else talks</span>
          <select
            value={prefs.voice.strangerReply}
            disabled={!onlyMe}
            title={onlyMe ? undefined : "Works together with Only answer my voice"}
            onChange={(event) =>
              preferences.setVoice({
                strangerReply: event.target.value === "polite" ? "polite" : "silent",
              })
            }
            className={SELECT_CLASS}
          >
            <option value="silent" className="bg-background">
              Say nothing
            </option>
            <option value="polite" className="bg-background">
              One polite line when they call her by name
            </option>
          </select>
        </label>
        <div className="py-1">
          <p className="label-xs text-muted-foreground">Speaker match bar</p>
          <SegmentedControl
            label="Speaker match bar"
            value={bar}
            options={SPEAKER_BARS}
            onChange={(next) => preferences.setField("speakerThreshold", next)}
            className="mt-1"
          />
          <p className="mt-1">{SPEAKER_BARS.find((row) => row.id === bar)?.hint}</p>
        </div>
        <ToggleRow
          label="Learn my voice from our talks"
          hint="Turns that clearly are you make the saved voice surer over time. Only numbers are kept, at most 20, never the sound. Build again forgets them. Off by default."
          on={prefs.voice.learnOwnerVoice === true}
          disabled={prefs.voice.learnOwnerVoice !== true && owner.check !== "neural"}
          onToggle={() =>
            preferences.setVoice({ learnOwnerVoice: prefs.voice.learnOwnerVoice !== true })
          }
        />
        <ToggleRow
          label="Wake on my own recordings of the wake word"
          hint="Your own takes can wake FRIDAY when the transcript wrote the word differently. Needs the personal wake word to be ready."
          on={prefs.voice.personalWake !== false}
          onToggle={() =>
            preferences.setVoice({ personalWake: prefs.voice.personalWake === false })
          }
        />
        <EditField
          label="Words and names FRIDAY should expect (comma separated)"
          value={prefs.voice.vocabulary ?? ""}
          onChange={(value) => preferences.setVoice({ vocabulary: value })}
        />
        <p>
          Names, places and Hinglish words you use often. They are a hint to the listener on this PC
          and are never sent anywhere by themselves.
        </p>
      </div>
    </div>
  );
}
