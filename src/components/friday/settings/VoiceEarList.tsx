import { StatusPill } from "@/components/friday/ui";
import { earPickRows } from "@/lib/friday/voice-engine/voice-test-plan";
import type { VoiceModeState } from "@/lib/friday/use-voice-mode-status";

/**
 * Settings > Voice: every ear FRIDAY can listen with, whether it is on this PC and which one is answering now.
 * FRIDAY picks the ear for each turn from the language (Hinglish, Hindi, English), so the list names what each ear
 * is for and never offers an English-only ear for Hindi. It is read-only; cloud ears are not listed because the
 * billing firewall keeps them out of the mode status until paid access is on (the mode rows above show the ones
 * that are allowed). The state comes from the model store and the speech worker, read once, never on a timer.
 */
export function VoiceEarList({
  installed,
  modeState,
}: {
  installed: Readonly<Record<string, string | null | undefined>> | null;
  modeState: VoiceModeState;
}) {
  const ear = modeState.phase === "ready" ? modeState.status.local.stt : null;
  const rows = earPickRows({
    installed,
    ...(ear?.engine ? { engine: ear.engine } : {}),
    ...(ear?.model ? { model: ear.model } : {}),
  });
  return (
    <section aria-label="Listening ears" className="space-y-1.5">
      <p className="label-xs text-muted-foreground">Listening ears</p>
      <ul className="space-y-1">
        {rows.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 text-sm">
              {row.label}
              <span className="block text-meta-sm text-muted-foreground">{row.detail}</span>
            </span>
            <StatusPill
              tone={row.inUse ? "accent" : row.installed ? "primary" : "muted"}
              label={
                row.inUse
                  ? "Answering"
                  : row.installed
                    ? "Ready"
                    : row.installed === null
                      ? "Not read yet"
                      : "Not on this PC"
              }
            />
          </li>
        ))}
      </ul>
      <p className="text-meta-sm text-muted-foreground">
        {modeState.phase === "offline"
          ? "The FRIDAY desktop app reports which ear is answering; this window lists the ears without it."
          : "FRIDAY chooses the ear per turn from the language. Pick the language in Settings, Voice."}
      </p>
    </section>
  );
}
