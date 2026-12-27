/**
 * "Test": hearing, thinking and speaking with their real times, the slow part named with one press that helps. The same
 * card stands in Settings > Voice, Models > Voice and Voice Doctor. It needs no microphone.
 */
import { useState } from "react";
import { Gauge, Loader2 } from "lucide-react";
import { useRouter } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { askConfirm } from "@/lib/friday/ask-owner";
import { preferences } from "@/lib/friday/preferences";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { usePreferences } from "@/lib/friday/use-preferences";
import { voiceLatency } from "@/lib/friday/voice-engine/latency-monitor";
import {
  canTestTurn,
  lastTurnTests,
  rateStage,
  repairFor,
  runTurnTest,
  secondsLine,
  STAGE_LABEL,
  STAGES,
  testSends,
  togetherMs,
  turnTestRequest,
  turnTestThinker,
  worstStage,
  type Rating,
  type StageName,
  type StageRepair,
  type StageResult,
  type TurnTestResult,
} from "@/lib/friday/voice-engine/turn-test";
import { applyVoiceSetup, type VoicePart } from "@/lib/friday/voice-engine/voice-setup";
import { activeVoiceSettings, speakSample } from "@/lib/friday/voice-library";

const RATING: Record<Rating, { label: string; tone: "accent" | "warning" | "destructive" }> = {
  good: { label: "Good", tone: "accent" },
  slow: { label: "Slow", tone: "warning" },
  "very-slow": { label: "Very slow", tone: "destructive" },
  failed: { label: "Not working", tone: "destructive" },
};
const PART: Record<StageName, VoicePart> = {
  hearing: "ear",
  thinking: "brain",
  speaking: "speaker",
};

const engineOf = (stage: StageResult): string =>
  [stage.model || stage.engine, stage.place === "cloud" ? "cloud" : "PC"]
    .filter(Boolean)
    .join(", ");

function StageRow({ name, result }: { name: StageName; result: StageResult }) {
  const rating = RATING[rateStage(name, result)];
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 py-1.5 last:border-0"
      data-stage={name}
    >
      <span className="min-w-0">
        <span className="text-sm text-foreground">
          {STAGE_LABEL[name]}
          {result.ok && result.ms !== undefined ? ` ${secondsLine(result.ms)}` : ""}
        </span>
        <span className="block text-meta-sm text-muted-foreground">
          {result.ok ? engineOf(result) : result.reason}
          {result.ok && result.coldMs !== undefined && result.coldMs > (result.ms ?? 0) * 1.5
            ? `, first time ${secondsLine(result.coldMs)}`
            : ""}
          {result.ok && result.speed
            ? result.speed >= 1
              ? `, made ${result.speed} times as fast as it is spoken`
              : ", made slower than it is spoken"
            : ""}
        </span>
      </span>
      <StatusPill label={rating.label} tone={rating.tone} />
    </li>
  );
}

/** The medians of the real turns of this session, from the same clocks the Doctor reads. */
function lastTalkLine(): string {
  const of = (name: string) => voiceLatency.summary(`budget.${name}`);
  const sound = of("firstSound");
  if (!sound) return "";
  const parts = [
    ["pause", of("eou")],
    ["hearing", of("finalAsr")],
    ["thinking", of("llmFirstToken")],
    ["speaking", of("ttsFirstByte")],
  ]
    .filter((row): row is [string, NonNullable<ReturnType<typeof of>>] => row[1] !== null)
    .map(([name, row]) => `${name} ${secondsLine(row.p50)}`);
  return `In your last ${sound.count} real ${sound.count === 1 ? "turn" : "turns"} she began to speak ${secondsLine(sound.p50)} after you stopped (${parts.join(", ")}).`;
}

export function TurnTestCard() {
  const router = useRouter({ warn: false });
  const voice = usePreferences().voice;
  const auto = useAssistantSlice((state) => state.mode === "auto");
  const canSpeak = useAssistantSlice((state) => state.mode === "auto" && !state.muted);
  const [stage, setStage] = useState<StageName | "">("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TurnTestResult | null>(() => lastTurnTests()[0] ?? null);
  const [fresh, setFresh] = useState(false);
  const ready = canTestTurn();
  const earlier = lastTurnTests().slice(1);

  const run = async () => {
    if (busy) return;
    setBusy(true);
    const request = await turnTestRequest();
    const thinker = await turnTestThinker(request);
    const sends = testSends(request, thinker);
    if (
      sends.length > 0 &&
      !(await askConfirm({
        title: "Test the cloud parts too?",
        lines: [...sends, "Each counts against your limits. Nothing else is sent."],
        confirmLabel: "Run the test",
      }))
    ) {
      setBusy(false);
      return;
    }
    const next = await runTurnTest(setStage, { cloud: sends.length > 0, thinking: thinker.cloud });
    setBusy(false);
    setFresh(true);
    setResult(next);
    const answer = next.stages?.thinking.text;
    if (answer && canSpeak) speakSample(answer, activeVoiceSettings());
  };

  const repair = (name: StageName, action: StageRepair["action"]) => {
    if (action === "use-pc") {
      const setup = applyVoiceSetup(
        voice,
        { mode: "custom", parts: { [PART[name]]: "local" } },
        { consent: true },
      );
      if (setup.ok) preferences.setVoice(setup.patch);
      toast.success(`${STAGE_LABEL[name]} runs on this PC now`);
      return;
    }
    if (action === "fix-voice" && auto) {
      void assistantMode.fixVoice();
      return;
    }
    void router?.navigate({
      to: "/models",
      search: {
        section: "voice",
        ...(action === "models-ears" || (action === "fix-voice" && name === "hearing")
          ? { open: "ears" }
          : action === "models-brain"
            ? {}
            : { open: "voices" }),
      } as never,
    });
  };

  const stages = result?.stages;
  const worst = stages ? worstStage(stages) : null;
  const help = stages && worst ? repairFor(worst, stages[worst]) : null;
  const together = stages ? togetherMs(stages) : null;
  const talk = lastTalkLine();
  return (
    <div className="space-y-2" data-testid="voice-turn-test">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-meta-sm text-muted-foreground">
          She says a line into memory, hears it herself and answers one question. No microphone is
          used.
        </p>
        <Button
          size="sm"
          variant="outline"
          disabled={!ready || busy}
          title={ready ? undefined : "The test runs in the FRIDAY desktop app"}
          onClick={() => void run()}
        >
          {busy ? (
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <Gauge className="size-4" aria-hidden="true" />
          )}
          {busy ? (stage ? `Testing ${STAGE_LABEL[stage].toLowerCase()}` : "Testing") : "Test"}
        </Button>
      </div>
      {!ready ? (
        <p role="status" className="text-meta-sm text-muted-foreground">
          The test runs in the FRIDAY desktop app.
        </p>
      ) : null}
      {result && !stages ? (
        <p role="alert" className="text-meta-sm text-destructive">
          {result.reason}
        </p>
      ) : null}
      {stages ? (
        <>
          <p role="status" className="text-meta-sm text-muted-foreground">
            {fresh ? "Now" : `Last test, ${new Date(result!.at).toLocaleString()}`}
            {together === null
              ? ""
              : `: together ${secondsLine(together)}, plus the short pause she waits after you stop.`}
          </p>
          <ul aria-label="Result of the test">
            {STAGES.map((name) => (
              <StageRow key={name} name={name} result={stages[name]} />
            ))}
          </ul>
          {help && worst ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 flex-1 text-meta-sm text-warning">{help.line}</p>
              <Button size="sm" variant="outline" onClick={() => repair(worst, help.action)}>
                {help.label}
              </Button>
            </div>
          ) : (
            <p className="text-meta-sm text-muted-foreground">
              All three are quick enough for a talk.
            </p>
          )}
          {earlier.length ? (
            <details>
              <summary className="cursor-pointer text-meta-sm text-muted-foreground">
                Earlier tests
              </summary>
              <ul className="mt-1 space-y-0.5 text-meta-sm text-muted-foreground">
                {earlier.map((row) => (
                  <li key={row.at}>
                    {new Date(row.at).toLocaleString()}:{" "}
                    {STAGES.map((name) => {
                      const one = row.stages![name];
                      return `${STAGE_LABEL[name]} ${one.ok && one.ms !== undefined ? secondsLine(one.ms) : "failed"}`;
                    }).join(", ")}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      ) : null}
      {talk ? <p className="text-meta-sm text-muted-foreground">{talk}</p> : null}
    </div>
  );
}
