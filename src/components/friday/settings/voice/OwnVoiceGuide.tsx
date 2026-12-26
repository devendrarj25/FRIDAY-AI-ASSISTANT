/**
 * Settings > Voice > My voice: the guided recording. One line at a time in large letters, one button; the recording
 * ends by itself when he stops talking and the next line follows, until there is enough, and then the voice is built.
 * Every recording stays in the full list below, where it can be played, redone or deleted.
 */
import { useEffect, useRef, useState } from "react";
import { Mic, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { startEnrollRecording, type EnrollRecorder } from "@/lib/friday/voice-enroll-recorder";
import type { EnrollRecording } from "@/lib/friday/voice-enroll-recorder";
import {
  GUIDE_PROMPTS,
  nextGuidePrompt,
  promptText,
  saveSample,
  type EnrollPrompt,
} from "@/lib/friday/voice-profile";

/** A breath between two lines, so the next one is read before the microphone opens. */
const NEXT_LINE_MS = 1300;

export function OwnVoiceGuide({
  desktop,
  consented,
  busy,
  recorded,
  built,
  wakeWord,
  deviceId,
  onAgree,
  onBuild,
  onSaved,
}: {
  desktop: boolean;
  consented: boolean;
  /** Something else of the page records or builds now. */
  busy: boolean;
  /** The prompts that already have a recording. */
  recorded: ReadonlySet<string>;
  built: boolean;
  wakeWord: string;
  deviceId: string | null;
  onAgree: () => Promise<boolean>;
  onBuild: () => Promise<void>;
  onSaved: () => void;
}) {
  const [phase, setPhase] = useState<"idle" | "next" | "listening" | "saving">("idle");
  const [level, setLevel] = useState(0);
  const [problem, setProblem] = useState("");
  const recorder = useRef<EnrollRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Read when a recording ends, long after the press: the lines recorded so far, not those of the press.
  const done = useRef<Set<string>>(new Set());
  const alive = useRef(true);
  const [current, setCurrent] = useState<EnrollPrompt | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      recorder.current?.cancel();
      recorder.current = null;
    };
  }, []);

  const running = phase !== "idle";
  const waiting = nextGuidePrompt(recorded);
  const shown = running ? current : waiting;
  const at = shown ? GUIDE_PROMPTS.indexOf(shown) + 1 : GUIDE_PROMPTS.length;

  const rest = (message = "") => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    recorder.current = null;
    if (!alive.current) return;
    setLevel(0);
    setProblem(message);
    setPhase("idle");
  };

  const listen = async (prompt: EnrollPrompt) => {
    const started = await startEnrollRecording({
      deviceId,
      endOnSilence: true,
      onLevel: (value) => alive.current && setLevel(value),
      onAutoStop: (recording) => void keep(prompt, recording),
      onNobody: () => rest("I did not hear you. Come closer to the microphone and try again."),
    });
    if (!started.ok) {
      rest(started.error);
      return;
    }
    if (!alive.current) {
      started.recorder.cancel();
      return;
    }
    recorder.current = started.recorder;
    setPhase("listening");
  };

  const goOn = async () => {
    const prompt = nextGuidePrompt(done.current);
    if (!prompt) {
      rest();
      await onBuild();
      return;
    }
    setCurrent(prompt);
    setPhase("next");
    timer.current = setTimeout(() => void listen(prompt), NEXT_LINE_MS);
  };

  const keep = async (prompt: EnrollPrompt, recording: EnrollRecording) => {
    recorder.current = null;
    if (!alive.current) return;
    setLevel(0);
    setPhase("saving");
    const saved = await saveSample({
      prompt,
      take: 1,
      text: promptText(prompt, wakeWord),
      wavBytes: recording.wavBytes,
    });
    if (!alive.current) return;
    if (!saved.ok) {
      rest(`${saved.message} Press the button to say it again.`);
      return;
    }
    done.current.add(prompt.id);
    onSaved();
    await goOn();
  };

  const start = async () => {
    setProblem("");
    if (!consented && !(await onAgree())) return;
    done.current = new Set(recorded);
    await goOn();
  };

  const stop = () => {
    recorder.current?.cancel();
    rest();
  };

  if (!waiting && !running)
    return built ? null : (
      <p role="status">All lines are recorded. Press Build my voice profile below.</p>
    );

  return (
    <div className="hud-tile grid gap-2 rounded-ctl p-3" data-testid="own-voice-guide">
      <div className="flex items-center justify-between gap-2">
        <span className="label-xs text-muted-foreground">Read this aloud</span>
        <span className="label-xs text-muted-foreground">
          {at} of {GUIDE_PROMPTS.length}
        </span>
      </div>
      <p className="text-lg text-foreground" aria-live="polite">
        {shown ? promptText(shown, wakeWord) : ""}
      </p>
      <p>{shown?.hint}</p>
      <div className="h-1.5 w-full overflow-hidden rounded bg-border" aria-hidden>
        <div
          className="h-full w-full origin-left bg-primary transition-transform duration-100"
          style={{ transform: `scaleX(${Math.max(0, Math.min(1, level))})` }}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {running ? (
          <Button size="sm" variant="outline" onClick={stop}>
            <Square className="mr-1 size-3" aria-hidden="true" />
            Stop recording
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={!desktop || busy}
            title={desktop ? undefined : "Recording runs in the installed FRIDAY app"}
            onClick={() => void start()}
          >
            <Mic className="mr-1 size-3" aria-hidden="true" />
            {!consented
              ? "I agree, set up my voice"
              : recorded.size > 0
                ? "Go on recording"
                : "Set up my voice"}
          </Button>
        )}
        <span role="status">
          {problem ||
            (phase === "listening"
              ? "Listening. It stops by itself when you are done."
              : phase === "next"
                ? "Get ready…"
                : phase === "saving"
                  ? "Saved. Next line…"
                  : consented
                    ? "The next line follows by itself."
                    : "Your recordings are stored on this PC only, and you can delete them at any time.")}
        </span>
      </div>
    </div>
  );
}
