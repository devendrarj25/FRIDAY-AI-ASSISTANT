/** How much of this PC FRIDAY takes: her plan for the work, and what the resource governor holds back right now. */
import { Link } from "@tanstack/react-router";
import { Gauge, SlidersHorizontal } from "lucide-react";
import { PcStatusPanel, type PcStatusState } from "@/components/friday/PcStatusPanel";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { EmptyState, HudPanel, LoadingState } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { isDesktopApp, type DetectedHardware } from "@/lib/friday/desktop";

type Fact = { label: string; value: string };

function facts({ plan, cpu, cuda }: DetectedHardware): Fact[] {
  const toolkit = cuda.toolkitAvailable ?? cuda.available;
  return [
    { label: "Backend", value: plan.reason },
    { label: "Worker threads", value: `${plan.threads} of ${cpu.cores} (UI core kept free)` },
    { label: "RAM budget", value: `${plan.maxRamGb} GB (70% cap)` },
    { label: "VRAM budget", value: plan.maxVramGb ? `${plan.maxVramGb} GB (80% cap)` : "unused" },
    {
      label: "CUDA",
      value: toolkit
        ? `toolkit available${cuda.version ? ` ${cuda.version}` : ""}`
        : cuda.driverAvailable
          ? "driver acceleration available · toolkit not installed"
          : "not available",
    },
    {
      label: "When the card is full",
      value: plan.fallback === "cpu" ? "the processor takes over" : plan.fallback || "not said",
    },
  ];
}

export function LimitsSection({
  detected,
  pc,
}: {
  detected: DetectedHardware | null;
  pc: PcStatusState;
}) {
  return (
    <>
      <HudPanel
        title="Acceleration"
        icon={Gauge}
        hint={
          detected
            ? `${detected.plan.backend.toUpperCase()} · worked out for this PC`
            : isDesktopApp()
              ? "reading…"
              : "desktop app only"
        }
        actions={
          <>
            <Button size="sm" variant="outline" className={SMALL_BUTTON} asChild>
              <Link to="/settings" search={{ section: "performance" } as never}>
                <SlidersHorizontal className="size-3.5" /> Change the limits
              </Link>
            </Button>
            <Button size="sm" variant="outline" className={SMALL_BUTTON} asChild>
              <Link to="/models">Loaded models</Link>
            </Button>
          </>
        }
      >
        {detected ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {facts(detected).map(({ label, value }) => (
              <div key={label} className="rounded-ctl border border-border bg-surface px-3 py-2">
                <p className="text-note text-muted-foreground">{label}</p>
                <p className="mt-0.5 break-words font-mono text-xs text-foreground">{value}</p>
              </div>
            ))}
          </div>
        ) : isDesktopApp() ? (
          <LoadingState label="Working out what this PC can carry…" rows={3} />
        ) : (
          <EmptyState icon={Gauge} title="The plan is worked out in the FRIDAY desktop app." />
        )}
      </HudPanel>
      <PcStatusPanel state={pc} only={["governor"]} title="Resource governor" />
    </>
  );
}
