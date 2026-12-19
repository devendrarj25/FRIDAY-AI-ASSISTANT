import { useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Cloud, Cpu, HardDrive } from "lucide-react";
import { Button } from "@/components/ui/button";
import { installer } from "@/lib/friday/installer-engine";
import { modelsLinkCounts } from "@/lib/friday/installer-sections";
import { useInstaller } from "@/lib/friday/use-installer";

/**
 * Models, their runners, the chat engines and the cloud model providers live on the Models page (and the chat engine
 * choice in Settings > General > Brain). The Install Manager lists everything else and points there with live counts.
 */
export function ModelsLinkCard() {
  const navigate = useNavigate();
  const state = useInstaller();
  const counts = useMemo(() => {
    void state.extra;
    return modelsLinkCounts(installer.modelEntries());
  }, [state.extra]);
  return (
    <section
      aria-label="Models and their runners are in Models"
      className="flex flex-wrap items-center justify-between gap-2 rounded-surface border border-primary/20 bg-primary/5 px-3 py-2"
    >
      <p className="min-w-0 text-xs text-muted-foreground">
        <span className="text-foreground">Models and their runners are in Models.</span>{" "}
        {counts.local} local runners and engines, {counts.cloud} cloud providers. Install, update
        and start them there.
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2 text-note"
          title="Open Models › Local: runners, engines and local models"
          onClick={() => void navigate({ to: "/models", search: { section: "local" } as never })}
        >
          <HardDrive className="size-3.5" /> Local runners
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2 text-note"
          title="Open Models › Cloud: cloud providers and their keys"
          onClick={() => void navigate({ to: "/models", search: { section: "cloud" } as never })}
        >
          <Cloud className="size-3.5" /> Cloud providers
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-note"
          title="Open Settings › General › Brain: which chat engine FRIDAY uses, and its benchmark"
          onClick={() =>
            void navigate({ to: "/settings", search: { section: "general" } as never })
          }
        >
          <Cpu className="size-3.5" /> Chat engine
        </Button>
      </div>
    </section>
  );
}
