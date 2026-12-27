import { useEffect } from "react";
import { useRouter } from "@tanstack/react-router";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { desktopApi } from "@/lib/friday/desktop";
import { runTrayCommand } from "@/lib/friday/tray-commands";
import { usePreferences } from "@/lib/friday/use-preferences";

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
    void import("@/lib/friday/voice-engine/live-conversation-glue").then(
      ({ createLiveConversationSource }) => {
        if (gone) return;
        const source = createLiveConversationSource();
        detach = assistantMode.attachLiveConversation(source);
      },
    );
    return () => {
      gone = true;
      detach?.();
    };
  }, [liveOn]);
  return null;
}
