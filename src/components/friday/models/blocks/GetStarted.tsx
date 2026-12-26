import { Check, Circle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FirstRunSetupButton } from "@/components/friday/FirstRunSetup";
import { HudPanel } from "@/components/friday/ui";
import { packMembers, voicePacks } from "@/lib/friday/model-catalog";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsJump } from "../use-models-jump";
import { useModelsPage } from "../use-models-page";

type Step = { id: string; label: string; done: boolean; button: string; run: () => void };

/**
 * Local > first run: four steps for a PC with nothing set up (check this PC, install a local brain, install a voice
 * language pack, optionally connect a cloud provider). Each step reads what is really installed, so a step is ticked
 * only when it is true, and the panel leaves by itself once the three required steps are done. Every button only opens
 * the block that owns the step (or runs Check system): it installs and connects nothing on its own.
 */
export function GetStarted() {
  const { state, counts } = useModelsPage();
  const jump = useModelsJump();
  const voiceDone = voicePacks.some((pack) =>
    packMembers(pack).every((member) => Boolean(state.installed[member.id])),
  );
  const steps: Step[] = [
    {
      id: "pc",
      label: "Check this PC",
      done: Boolean(state.system.probedAt),
      button: "Check system",
      run: () => engine.probeSystem(),
    },
    {
      id: "brain",
      label: "Install a local brain",
      done: counts.installed > 0,
      button: "Open Get models",
      run: () => jump({ section: "local", open: "get" }),
    },
    {
      id: "voice",
      label: "Install a voice language pack",
      done: voiceDone,
      button: "Open Voice",
      run: () => jump({ section: "voice", open: "packs" }),
    },
    {
      id: "cloud",
      label: "Optional: connect a cloud provider",
      done: counts.cloud > 0,
      button: "Open Cloud",
      run: () => jump({ section: "cloud", open: "connect" }),
    },
  ];
  // The fourth step is optional, so the panel is done when the first three are.
  if (steps.slice(0, 3).every((step) => step.done)) return null;
  return (
    <HudPanel
      title="Get started"
      hint="four steps, in any order, or all in one go"
      actions={<FirstRunSetupButton />}
    >
      <ol aria-label="Get started steps" className="space-y-2" data-get-started="">
        {steps.map((step, index) => (
          <li key={step.id} className="flex flex-wrap items-center gap-2 text-sm">
            {step.done ? (
              <Check className="size-4 shrink-0 text-accent" aria-hidden="true" />
            ) : (
              <Circle className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <span className="min-w-0 flex-1">
              {index + 1}. {step.label}
              <span className="sr-only">{step.done ? " (done)" : " (not done)"}</span>
            </span>
            <Button size="sm" variant="outline" onClick={step.run}>
              {step.button}
            </Button>
          </li>
        ))}
      </ol>
    </HudPanel>
  );
}
