import { useEffect } from "react";
import { useRouter } from "@tanstack/react-router";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { desktopApi } from "@/lib/friday/desktop";
import { runTrayCommand } from "@/lib/friday/tray-commands";

/**
 * Carries the tray menu's voice requests (Mute, Stop speaking, Open voice settings) into the Auto session and the
 * router. It renders nothing and lives in the shell, so the tray works whatever page is open. Mounted lazily by the
 * shell (AppShell.tsx). In the browser preview there is no tray and nothing subscribes.
 */
export default function TrayCommandHost() {
  const router = useRouter({ warn: false });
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
  return null;
}
