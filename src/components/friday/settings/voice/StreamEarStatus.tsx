/** What the streaming ear does on this PC right now. */
import { useEffect, useState } from "react";
import { ErrorState } from "@/components/friday/PageStates";
import { LoadingState } from "@/components/friday/ui";
import { desktopApi } from "@/lib/friday/desktop";
import {
  noteStreamAuto,
  type StreamAutoView,
  streamEarHint,
} from "@/lib/friday/voice-engine/stream-session";

type StreamEarRead =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; auto: StreamAutoView | null };

/**
 * What the stream ear setting does on this PC right now: the Auto explainer and the speed-check line from the speech
 * status (`streamAuto`), or a one-line note that Auto is available when Off is stored. It also tells the listening
 * path when Auto is refused, so the live-words pass never assumes a stream that does not run. Read when the choice
 * changes; Retry asks again. The stored choice is never changed here.
 */
export function StreamEarStatus({ choice }: { choice: string }) {
  const [read, setRead] = useState<StreamEarRead>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  const offline = !desktopApi()?.sttStatus;
  useEffect(() => {
    let live = true;
    const api = desktopApi();
    if (!api?.sttStatus) return undefined;
    api
      .sttStatus(false, true, false)
      .then((status) => {
        if (!live) return;
        const auto = noteStreamAuto((status as { streamAuto?: unknown } | null)?.streamAuto);
        setRead({ phase: "ready", auto });
      })
      .catch((error: unknown) => {
        if (live) setRead({ phase: "error", message: String((error as Error)?.message || error) });
      });
    return () => {
      live = false;
    };
  }, [choice, attempt]);

  if (!offline && read.phase === "loading") {
    return <LoadingState label="Checking this PC" rows={0} />;
  }
  if (!offline && read.phase === "error") {
    return (
      <ErrorState
        title="The streaming ear status did not load"
        error={read.message}
        onRetry={() => {
          setRead({ phase: "loading" });
          setAttempt((n) => n + 1);
        }}
        className="py-3"
      />
    );
  }
  const line =
    offline || read.phase !== "ready"
      ? "Open the FRIDAY desktop app to see whether this PC runs the streaming ear."
      : streamEarHint(choice, read.auto);
  if (!line) return null;
  return (
    <p className="text-meta-sm text-muted-foreground" role="status">
      {line}
    </p>
  );
}
