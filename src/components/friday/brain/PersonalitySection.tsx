/** Who FRIDAY is to the owner, and the switches of how her brain works. Tone and language are set in AI Settings. */
import { useNavigate } from "@tanstack/react-router";
import { Settings2 } from "lucide-react";
import { FridayOrb } from "@/components/friday/FridayOrb";
import { Button } from "@/components/ui/button";
import { HudPanel, StatusPill, ToggleRow } from "@/components/friday/ui";
import { identity } from "@/lib/friday/brain-catalog";
import { brain, type BrainSettings } from "@/lib/friday/brain-engine";
import { preferences } from "@/lib/friday/preferences";
import { useBrain } from "@/lib/friday/use-brain";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useIdentity } from "./use-rules";

type Row = { key: keyof BrainSettings; label: string; hint: string };

const FIRST: Row[] = [
  {
    key: "confirmImportant",
    label: "Confirm important changes",
    hint: "write and exec tools always ask first",
  },
  { key: "autoLearn", label: "Learn from conversations", hint: "write memories after each run" },
  {
    key: "multiModel",
    label: "Multi-model answers",
    hint: "run every selected agent, then merge",
  },
  { key: "useKnowledge", label: "Use knowledge base", hint: "recall approved documents" },
  { key: "useProjectMemory", label: "Use project memory", hint: "recall per-repository facts" },
];
const LAST: Row[] = [
  {
    key: "selfImprove",
    label: "Propose improvements",
    hint: "self-review after every third run",
  },
  {
    key: "checkUpdatesOnStart",
    label: "Check updates on startup",
    hint: "app, plugins, modules, agents, providers",
  },
];

export function PersonalitySection() {
  const navigate = useNavigate();
  const state = useBrain();
  const voice = usePreferences().voice;
  const { profile } = useIdentity();
  const row = (item: Row) => (
    <ToggleRow
      key={item.key}
      label={item.label}
      hint={item.hint}
      on={state.settings[item.key]}
      onToggle={() => brain.toggleSetting(item.key)}
    />
  );
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <HudPanel bodyClassName="grid place-items-center p-6">
        <FridayOrb size={140} />
        <p className="mt-3 font-display text-xl font-bold tracking-[0.2em] text-primary glow-text">
          {identity.name}
        </p>
        <p className="label-xs mt-1 text-accent">{identity.role}</p>
        <p className="mt-2 text-center text-meta text-muted-foreground">
          Creator {identity.owner} · {identity.handle}
        </p>
        <p className="mt-2 text-center text-xs text-muted-foreground">{identity.voice}</p>
      </HudPanel>
      <div className="space-y-4">
        <HudPanel
          title="Behaviour"
          actions={
            <Button
              size="sm"
              variant="outline"
              onClick={() => navigate({ to: "/settings", search: { section: "ai" } as never })}
            >
              <Settings2 className="size-4" /> Change in Settings
            </Button>
          }
        >
          <div className="flex flex-wrap gap-1.5">
            {(profile.traits.length ? profile.traits : identity.traits).map((t) => (
              <StatusPill key={t} label={t} tone="primary" />
            ))}
          </div>
          <p className="mt-3 text-xs text-foreground">
            Tone {profile.tone}, humour {profile.humour}, answers {profile.responseStyle}, language{" "}
            {profile.replyLanguage.replace("-", " ")}, format {profile.answerFormat}. When unsure:{" "}
            {profile.whenUncertain.replace(/-/g, " ")}.
          </p>
          <p className="mt-2 text-xs text-muted-foreground">{identity.charter}</p>
        </HudPanel>
        <HudPanel title="Brain settings">
          {FIRST.map(row)}
          <ToggleRow
            label="Spoken replies"
            hint="Auto mode only. Manual and chat stay silent"
            on={voice.speakReplies}
            onToggle={() => {
              const next = !voice.speakReplies;
              preferences.setVoice({ speakReplies: next });
              if (state.settings.voiceReplies !== next) brain.toggleSetting("voiceReplies");
            }}
          />
          {LAST.map(row)}
        </HudPanel>
      </div>
    </div>
  );
}
