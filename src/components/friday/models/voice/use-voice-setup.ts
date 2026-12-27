import { useCallback } from "react";
import { askConfirm } from "@/lib/friday/ask-owner";
import { preferences, type VoicePreferences } from "@/lib/friday/preferences";
import { applyVoiceSetup, type VoiceChoice } from "@/lib/friday/voice-engine/voice-setup";

/**
 * The one way a page changes where voice runs. Everything that a choice needs is written at once
 * (`applyVoiceSetup`), and a choice that sends his voice out asks for his yes first. True when it was changed.
 */
export function useVoiceSetup(keys: Record<string, boolean>, onChanged: () => void) {
  return useCallback(
    async (choice: VoiceChoice, title: string): Promise<boolean> => {
      let setup = applyVoiceSetup(preferences.getSnapshot().voice, choice, { keys });
      if (!setup.ok) {
        const yes = await askConfirm({
          title,
          lines: [setup.ask.line],
          confirmLabel: setup.ask.yes,
          cancelLabel: setup.ask.no,
        });
        if (!yes) return false;
        setup = applyVoiceSetup(preferences.getSnapshot().voice, choice, { keys, consent: true });
      }
      if (!setup.ok) return false;
      preferences.setVoice(setup.patch as Partial<VoicePreferences>);
      onChanged();
      return true;
    },
    [keys, onChanged],
  );
}
