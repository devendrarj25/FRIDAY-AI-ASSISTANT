import { Lock, MessageSquare, Mic, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import {
  chatPrivacy,
  LOCAL_ALWAYS_RULE,
  refusedByPrivacy,
  SENSITIVE_RULE,
  voicePrivacy,
  type PrivacyReadout,
} from "@/lib/friday/models-limits";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useOpenSettings } from "./limits/use-open-settings";
import { ModelPanel } from "./ModelPanel";
import { useOpenVoiceSettings } from "./voice/use-open-voice-settings";
import { useModelsPage } from "./use-models-page";

function ReadoutRow({
  readout,
  icon: Icon,
  where,
  onOpen,
}: {
  readout: PrivacyReadout;
  icon: typeof Mic;
  where: string;
  onOpen: () => void;
}) {
  return (
    <li
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5 first:pt-0 last:pb-0"
      data-privacy-row={readout.label}
    >
      <span className="flex min-w-20 items-center gap-1.5 text-sm font-medium">
        <Icon className="size-4 text-primary" aria-hidden="true" />
        {readout.label}
      </span>
      <StatusPill
        label={readout.value}
        tone={readout.tone}
        icon={readout.on ? Lock : ShieldCheck}
      />
      <span className="min-w-0 flex-1 text-meta text-muted-foreground">{readout.note}</span>
      <Button
        size="sm"
        variant="link"
        className="h-auto p-0 text-meta"
        aria-label={`Open ${where} settings for ${readout.label.toLowerCase()} privacy`}
        onClick={onOpen}
      >
        Open {where}
      </Button>
    </li>
  );
}

/**
 * Limits > Daily > Privacy firewall: two read-outs, never a control. Chat privacy follows the quality target (the Chat
 * tab and Settings > AI), voice privacy follows Settings > Voice. This block cannot switch privacy off; it says what is
 * in force and which cloud models it refuses right now, and each row opens the page that owns the setting.
 */
export function PrivacyFirewall() {
  const { registry } = useModelsPage();
  const prefs = usePreferences();
  const openAi = useOpenSettings("ai");
  const openVoice = useOpenVoiceSettings();
  const chat = chatPrivacy(registry.qualityTarget);
  const voice = voicePrivacy(prefs.voice.privacyMode === true);
  const refused = refusedByPrivacy(registry.models, registry.qualityTarget);
  const shownNames = refused.names.slice(0, 4);

  return (
    <ModelPanel
      title="Privacy firewall"
      hint="read-only: where the setting lives is named on each row"
    >
      <div className="space-y-3" data-privacy-firewall="">
        <p className="flex items-start gap-1.5 text-sm" data-sensitive-rule="">
          <Lock className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <span>{SENSITIVE_RULE}</span>
        </p>
        <ul aria-label="Privacy read-outs" className="divide-y divide-border/60">
          <ReadoutRow readout={chat} icon={MessageSquare} where="Settings > AI" onOpen={openAi} />
          <ReadoutRow readout={voice} icon={Mic} where="Settings > Voice" onOpen={openVoice} />
        </ul>
        <div className="space-y-1 text-meta text-muted-foreground" data-privacy-refused="">
          {refused.count > 0 ? (
            <p>
              <strong className="text-foreground">Refused right now:</strong> {refused.count} cloud{" "}
              {refused.count === 1 ? "model" : "models"} ({shownNames.join(", ")}
              {refused.count > shownNames.length
                ? `, and ${refused.count - shownNames.length} more`
                : ""}
              ). {refused.reason}
            </p>
          ) : (
            <p>
              <strong className="text-foreground">Refused right now:</strong> no cloud model is
              refused by privacy. Sensitive content stays on this PC either way.
            </p>
          )}
          <p>{LOCAL_ALWAYS_RULE}</p>
          <p>Read-only here. Nothing on this page can switch privacy off.</p>
        </div>
      </div>
    </ModelPanel>
  );
}
