import { useEffect } from "react";
import { useRouter } from "@tanstack/react-router";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { desktopApi } from "@/lib/friday/desktop";
import { runTrayCommand } from "@/lib/friday/tray-commands";
import { usePreferences } from "@/lib/friday/use-preferences";

/** A Live caption is written once the words stop changing for this long (the provider streams them). */
const LIVE_CAPTION_SETTLE_MS = 1_200;

/**
 * Carries the tray menu's voice requests (Mute, Stop speaking, Open voice settings) into the Auto session and the
 * router. It renders nothing and lives in the shell, so the tray works whatever page is open. Mounted lazily by the
 * shell (AppShell.tsx). In the browser preview there is no tray and nothing subscribes.
 *
 * It also attaches the Live conversation to the Auto session while the owner's `voice.liveConversation` is on (off by
 * default), whatever page is open: Auto mode alone starts and closes it (mute, pause, Stop everything, leaving Auto, a
 * privacy change). The glue is loaded only when the switch is on.
 */
export default function TrayCommandHost() {
  const router = useRouter({ warn: false });
  const liveOn = usePreferences().voice.liveConversation === true;
  useEffect(
    () =>
      desktopApi()?.onVoiceTrayCommand?.((payload) => {
        runTrayCommand(payload, {
          setMuted: (muted) => assistantMode.setMuted(muted),
          stopSpeaking: () => assistantMode.stopSpeaking(),
          openVoiceSettings: () =>
            void router?.navigate({ to: "/settings", search: { section: "voice" } as never }),
        });
      }),
    [router],
  );
  useEffect(() => {
    if (!liveOn || !desktopApi()) return;
    let detach: (() => void) | null = null;
    let gone = false;
    let settle: ReturnType<typeof setTimeout> | null = null;
    let shown = "";
    void import("@/lib/friday/voice-engine/live-conversation-glue").then(
      ({ createLiveConversationSource }) => {
        if (gone) return;
        const source = createLiveConversationSource({
          // Final words only: a caption is written when the streamed text has settled, once per change.
          onText: (assistant, heard) => {
            if (settle) clearTimeout(settle);
            settle = setTimeout(() => {
              const key = `${heard}\u0000${assistant}`;
              if (key === shown) return;
              shown = key;
              assistantMode.noteLiveText(assistant, heard);
            }, LIVE_CAPTION_SETTLE_MS);
          },
        });
        detach = assistantMode.attachLiveConversation(source);
      },
    );
    return () => {
      gone = true;
      if (settle) clearTimeout(settle);
      detach?.();
    };
  }, [liveOn]);
  return null;
}
