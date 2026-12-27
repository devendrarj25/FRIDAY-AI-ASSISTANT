import { useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { preferences } from "@/lib/friday/preferences";
import { autonomy } from "@/lib/friday/self/autonomy";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import type { LiveRepair } from "@/lib/friday/voice-engine/live-status";
import { applyVoiceSetup } from "@/lib/friday/voice-engine/voice-setup";

/** What the button of a reason does. Paid access is never one of them: a model that costs money stays his own press. */
async function repairLive(
  action: LiveRepair,
  openModels: () => void,
  say: (line: string) => void,
): Promise<void> {
  const voice = preferences.getSnapshot().voice;
  switch (action) {
    case "test": {
      say("Testing");
      const out = await assistantMode.testLive();
      say(
        out.ok
          ? `Connected in ${out.connectMs} ms, first sound after ${out.firstSoundMs} ms`
          : out.line,
      );
      return;
    }
    case "add-key":
    case "replace-key":
      openModels();
      return;
    case "turn-on": {
      const setup = applyVoiceSetup(voice, { live: true }, { consent: true });
      if (setup.ok) preferences.setVoice(setup.patch);
      return;
    }
    case "use-chain": {
      const setup = applyVoiceSetup(voice, { live: false }, { consent: true });
      if (setup.ok) preferences.setVoice(setup.patch);
      return;
    }
    case "privacy-off":
      preferences.setVoice({ privacyMode: false });
      return;
    case "unmute":
      assistantMode.setMuted(false);
      return;
    case "resume":
      if (assistantMode.getSnapshot().stopped) autonomy.resume();
      else assistantMode.setPaused(false);
      return;
    case "try-again":
      assistantMode.retryLive();
      return;
    default:
  }
}

/**
 * What the Live conversation is doing now, in one line, and the one press that repairs it. It reads the state every
 * other surface reads (`assistantMode` `live`), so the voice window and Settings cannot say two different things. The
 * switch beside it in Settings carries the words he says yes to; this line only appears while that switch is on.
 */
export function LiveTalkLine({ className = "" }: { className?: string }) {
  const live = useAssistantSlice((state) => state.live);
  const router = useRouter({ warn: false });
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const { action, label } = live.repair;
  const press = () => {
    setSaid("");
    setBusy(true);
    void repairLive(
      action,
      () => void router?.navigate({ to: "/models", search: { section: "cloud" } as never }),
      setSaid,
    ).finally(() => setBusy(false));
  };
  return (
    <div className={`flex flex-wrap items-center justify-between gap-2 ${className}`}>
      <p
        role="status"
        className={`min-w-0 text-meta-sm ${
          live.phase === "blocked" || live.phase === "fallback"
            ? "text-warning"
            : "text-muted-foreground"
        }`}
      >
        {said || live.line}
      </p>
      {action ? (
        <Button size="sm" variant="outline" disabled={busy} onClick={press}>
          {label}
        </Button>
      ) : null}
    </div>
  );
}
