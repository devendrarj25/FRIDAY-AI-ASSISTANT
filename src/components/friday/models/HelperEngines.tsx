import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { helperGroups } from "@/lib/friday/models-voice";
import { ModelChipPill } from "./ModelChipPill";
import { ModelPanel } from "./ModelPanel";
import { useOpenVoiceSettings } from "./voice/use-open-voice-settings";
import { useVoiceFacts } from "./voice/use-voice-facts";

/**
 * Voice > Manage > Helper engines: the small engines around the ear (voice activity, turn end, noise removal,
 * punctuation, language id), each with what is in use now and the registry's rows with their real state. Read-only:
 * the picks are made in Settings > Voice, and a helper that is only a candidate says "Not wired yet".
 */
export function HelperEngines() {
  const { facts } = useVoiceFacts();
  const openSettings = useOpenVoiceSettings();
  const groups = helperGroups(facts);
  return (
    <ModelPanel
      title="Helper engines"
      hint="Voice activity, turn end, noise removal, punctuation and language id"
    >
      <div className="space-y-3" data-voice-helpers="">
        <ul aria-label="Helper engines in use" className="flex flex-wrap gap-1.5">
          {groups.map((group) => (
            <li key={group.role}>
              <StatusPill label={`${group.label} ${group.current}`} tone={group.tone} />
            </li>
          ))}
        </ul>
        <ul aria-label="Helper engines" className="divide-y divide-border/60">
          {groups.map((group) => (
            <li key={group.role} data-helper={group.role} className="space-y-1 py-2">
              <p className="text-sm font-medium">
                {group.label}
                <span className="ml-2 text-meta-sm font-normal text-muted-foreground">
                  now: {group.current}
                </span>
              </p>
              <ul className="space-y-1">
                {group.engines.map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-sm"
                  >
                    <span className="min-w-0">
                      {item.label}
                      {item.note ? (
                        <span className="block text-meta-sm text-muted-foreground">
                          {item.note}
                        </span>
                      ) : null}
                    </span>
                    <ModelChipPill chip={item.state} />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={openSettings}>
            Open Settings &gt; Voice
          </Button>
        </div>
      </div>
    </ModelPanel>
  );
}
