/** Why the two other realtime engines are not on. */
import { useEffect, useState } from "react";
import { ErrorState } from "@/components/friday/PageStates";
import { desktopApi } from "@/lib/friday/desktop";
import { useAssistantMode } from "@/lib/friday/use-assistant-mode";
import { useBilling } from "@/lib/friday/use-billing";
import { usePreferences } from "@/lib/friday/use-preferences";
import { realtimeStatus } from "@/lib/friday/voice-realtime";

type RealtimeFacts =
  | { phase: "loading" }
  | { phase: "ready"; gpuVramGb: number; cloudKey: boolean }
  | { phase: "error"; message: string };

/** Why the two other realtime engines are not on, in plain words, from the live switches and this PC's own facts. */
export function RealtimeEngineNotes() {
  const prefs = usePreferences();
  const billing = useBilling();
  const paused = useAssistantMode().paused;
  const [facts, setFacts] = useState<RealtimeFacts>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    const api = desktopApi();
    void Promise.all([
      Promise.resolve(api?.detectHardware?.()).catch(() => null),
      Promise.resolve(api?.voiceCloudKeyStatus?.()).catch(() => null),
    ])
      .then(([hardware, keys]) => {
        if (!live) return;
        const vramMb = Math.max(0, ...(hardware?.gpus ?? []).map((gpu) => gpu.vramTotalMb ?? 0));
        setFacts({
          phase: "ready",
          gpuVramGb: vramMb / 1024,
          cloudKey: Object.values(keys ?? {}).some((value) => value === true),
        });
      })
      .catch((error: unknown) => {
        if (live) setFacts({ phase: "error", message: String((error as Error)?.message ?? error) });
      });
    return () => {
      live = false;
    };
  }, [attempt]);
  const status = realtimeStatus({
    enabled: prefs.voice.realtimeExperiment === true,
    surface: "auto",
    paused,
    gpuVramGb: facts.phase === "ready" ? facts.gpuVramGb : 0,
    s2sRuntimeInstalled: false,
    paidAccess: billing.billing.paidAccess,
    cloudKey: facts.phase === "ready" && facts.cloudKey,
    privacyMode: prefs.voice.privacyMode === true,
  });
  return (
    <div className="grid gap-1 text-meta-sm text-muted-foreground">
      {facts.phase === "error" ? (
        <ErrorState
          title="This PC's graphics and key facts did not load"
          error={facts.message}
          onRetry={() => {
            setFacts({ phase: "loading" });
            setAttempt((n) => n + 1);
          }}
          className="py-2"
        />
      ) : null}
      <p>
        This PC, overlapping listen, think and speak: available (Realtime voice, in Turn taking).
      </p>
      {status.unavailable.map((row) => (
        <p key={row.engine}>
          {row.engine === "local-speech-to-speech" ? "Local speech-to-speech" : "Cloud realtime"}:
          not on — {row.why}.{" "}
          {row.engine === "local-speech-to-speech"
            ? "The session protocol, its safety gate and the connection to an engine on this PC are built; no microphone or speaker is attached to it yet."
            : "The session protocol, its safety gate and the connection to a named cloud provider are built; no microphone or speaker is attached to it yet, and it has not been tried against the live provider."}
        </p>
      ))}
    </div>
  );
}
