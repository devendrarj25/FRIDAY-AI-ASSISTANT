import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { Field } from "@/components/friday/settings/fields";
import { LearnSettings } from "@/components/friday/settings/LearnSettings";
import { desktopApi, type CoreStatus } from "@/lib/friday/desktop";
import { useLivePoll } from "@/lib/friday/use-live-poll";
import { engineLabel } from "@/lib/friday/llm-engine";
import { coreLine } from "@/lib/friday/models-local";
import { mainRunnerView, runnerName } from "@/lib/friday/runners-view";
import { useRunners } from "@/lib/friday/use-runners";
import { enginePreferOf } from "@/lib/friday/preferences";
import { brain as brainStore } from "@/lib/friday/brain-engine";
import { useBrain } from "@/lib/friday/use-brain";
import { SettingLinks } from "@/components/friday/settings/SettingLinks";
import { usePreferences } from "@/lib/friday/use-preferences";

/**
 * Brain settings: what she learns from her work, and a read-out of the two engine choices the Models page owns (FRIDAY
 * Core and the chat engine), with the way there. The Core line is the read-only `brainCoreStatus` call (never a key,
 * port or endpoint).
 */
export function BrainSettings() {
  const navigate = useNavigate();
  const prefs = usePreferences();
  const brainState = useBrain();
  const on = prefs.toggles["brainCoreEnabled"] === true;
  const desktop = desktopApi() !== null;
  const runners = useRunners().state;
  const first =
    prefs.toggles["llamaRunnerEnabled"] === false ? runnerName("ollama") : runnerName("llamacpp");
  const mainRunner =
    runners?.enabled && first === "llama.cpp"
      ? `${first}, ${mainRunnerView(runners).label.toLowerCase()}`
      : first;
  const [status, setStatus] = useState<CoreStatus | null>(null);

  const { error, refresh } = useLivePoll(
    "brain.core-status",
    async () => {
      const read = desktopApi()?.brainCoreStatus;
      if (!read) throw new Error("Core status is not available in this build");
      setStatus(await read());
    },
    8_000,
    desktop,
  );
  useEffect(() => {
    if (desktop) void refresh();
  }, [on, desktop, refresh]);

  const openModels = () =>
    navigate({ to: "/models", search: { section: "local", open: "engines" } as never });

  return (
    <>
      <HudPanel title="Brain">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="FRIDAY Core (local brain engine)" value={on ? "On" : "Off"} />
          <Field
            label="Chat engine"
            value={engineLabel(enginePreferOf(prefs.fields["brainEnginePrefer"]))}
          />
          <Field label="Main model runner" value={mainRunner} />
        </div>
        <p className="mt-2 text-note text-muted-foreground">
          {coreLine({ desktop, error, status, on })}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={openModels}>
            <SlidersHorizontal className="size-4" /> Change in Models
          </Button>
          {desktop && error ? (
            <Button size="sm" variant="outline" onClick={() => refresh()}>
              Retry
            </Button>
          ) : null}
        </div>
      </HudPanel>
      <HudPanel title="Learning from work" hint="what she does with a finished task">
        <ToggleRow
          label="Learn from finished tasks"
          on={brainState.settings.autoLearn}
          onToggle={() => brainStore.toggleSetting("autoLearn")}
        />
        <ToggleRow
          label="Propose self-improvements in the background"
          on={brainState.settings.selfImprove}
          onToggle={() => brainStore.toggleSetting("selfImprove")}
        />
        <SettingLinks
          lead="The background worker and what it may research:"
          items={[{ label: "Autonomy", section: "autonomy" }]}
        />
      </HudPanel>
      <LearnSettings />
    </>
  );
}
