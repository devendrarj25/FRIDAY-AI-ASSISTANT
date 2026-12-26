/** Hardware: six live readings, what this PC is, how much of it FRIDAY may use, and what Windows Security reports. */
import { useEffect, useState } from "react";
import { Activity, Cpu, Gauge as GaugeIcon, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { SettleStrip, type SettleItem } from "@/components/friday/capability/SettleStrip";
import { HudPanel, Ring } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { useHardware, useSystemSensors, useWindowsSecurity } from "@/lib/friday/desktop";
import { HARDWARE_ADDRESS, type HardwareSection } from "@/lib/friday/hardware-sections";
import { healthView, pcSummaryLine } from "@/lib/friday/pc-status";
import { useLiveMetrics, useSystemSample } from "@/lib/friday/use-live-metrics";
import { usePageSection } from "@/lib/friday/use-page-section";
import { usePcStatus } from "@/lib/friday/use-pc-status";
import { LimitsSection } from "./HardwareLimits";
import { NowSection } from "./HardwareNow";
import { PcSection } from "./PcSection";
import { SecuritySection } from "./SecuritySection";
import { gauges, type Gauge } from "./gauges";

const ICONS = { now: Activity, pc: Cpu, limits: GaugeIcon, security: ShieldCheck };

export function HardwarePage() {
  const [section, setSection] = usePageSection<HardwareSection>(HARDWARE_ADDRESS);
  /** The panel a reading asked for; it is brought into view once its section is drawn. */
  const [wanted, setWanted] = useState<{ panel: string } | null>(null);
  const detected = useHardware();
  const sensors = useSystemSensors();
  const live = useLiveMetrics();
  const sample = useSystemSample();
  const security = useWindowsSecurity();
  const pc = usePcStatus();
  const ready = pc.view.phase === "ready" ? pc.view : null;
  const facts = ready?.facts ?? null;
  const health = healthView(facts);
  const readings = gauges({ live, sample, detected, facts, sensors });

  useEffect(() => {
    if (wanted)
      document
        .getElementById(`hardware-${wanted.panel}`)
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [wanted, section]);

  const show = (gauge: Pick<Gauge, "opens" | "panel">) => {
    if (section !== gauge.opens) setSection(gauge.opens);
    setWanted({ panel: gauge.panel });
  };
  const openSecurity = async () => {
    if (await security.open()) toast.success("Windows Security is open.");
    else toast.error("Windows Security could not be opened: it is a part of Windows.");
  };

  const settle: SettleItem[] = [
    ...(health.level === "tight" || health.level === "critical" ? health.reasons : []).map(
      (line) => ({
        id: line,
        text: line,
        tone: health.level === "critical" ? ("destructive" as const) : ("warning" as const),
        action: {
          label: "Show",
          run: () =>
            show(
              /drive|disk/i.test(line)
                ? { opens: "now", panel: "storage" }
                : { opens: "pc", panel: "pc-facts" },
            ),
        },
      }),
    ),
    ...(security.security?.items ?? [])
      .filter((item) => item.state === "off")
      .map((item) => ({
        id: item.id,
        text: `${item.label} is off in Windows.`,
        ...(item.detail ? { detail: item.detail } : {}),
        tone: "warning" as const,
        action: { label: "Open Windows Security", run: () => void openSecurity() },
        why: () => setSection("security"),
      })),
  ];

  return (
    <AppShell
      title="Hardware"
      subtitle="Machine overview · everything measured locally"
      live={{ at: live.live ? live.at : null, everyMs: 5000, offline: !live.live }}
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={!security.supported}
          title={
            security.supported
              ? "Opens the Windows Security window"
              : "Only in the FRIDAY desktop app"
          }
          onClick={() => openSecurity()}
        >
          <ShieldCheck className="size-4" /> Open Windows Security
        </Button>
      }
    >
      <div className="space-y-3">
        <HudPanel title="Hardware Overview" hint={live.live ? "live telemetry" : "no live reading"}>
          <div
            role="group"
            aria-label="Hardware at a glance"
            className="grid grid-cols-3 gap-2 md:grid-cols-6"
          >
            {readings.map((gauge) => (
              <button
                key={gauge.key}
                type="button"
                title={gauge.sub}
                aria-label={`${gauge.label} ${gauge.text}, ${gauge.sub}. Show it`}
                onClick={() => show(gauge)}
                className="min-w-0 rounded-surface border border-transparent px-1 py-1 text-center transition-colors hover:border-primary/45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [&_p]:max-w-full [&_p]:truncate"
              >
                <Ring
                  value={gauge.value}
                  text={gauge.text}
                  label={gauge.label}
                  sub={gauge.sub}
                  tone={gauge.tone}
                />
              </button>
            ))}
          </div>
        </HudPanel>
        <SettleStrip items={settle} />
        <SectionPageTabs
          address={HARDWARE_ADDRESS}
          icons={ICONS}
          value={section}
          onChange={setSection}
          label="Sections of Hardware"
        />
        <SectionPanel address={HARDWARE_ADDRESS} value={section}>
          {section === "now" ? (
            <NowSection live={live} sample={sample} facts={facts} />
          ) : section === "pc" ? (
            <PcSection pc={pc} detected={detected} sensors={sensors} uptime={live.uptime} />
          ) : section === "limits" ? (
            <LimitsSection detected={detected} pc={pc} />
          ) : (
            <SecuritySection state={security} onOpen={() => void openSecurity()} />
          )}
          <AskFridayPanel
            page="hardware"
            about="FRIDAY can see the readings above, what this PC is and how much of it she may use. Ask why it is slow, or which model fits."
            placeholder="Why is this PC slow? · Konsa model chalega?"
            extra={() =>
              [
                "HARDWARE PAGE (measured on this PC now)",
                pcSummaryLine(facts, ready?.governor ?? null),
                ...readings.map((gauge) => `${gauge.label}: ${gauge.text} (${gauge.sub})`),
                ...health.reasons,
                detected
                  ? `plan: ${detected.plan.reason}, ${detected.plan.threads} threads, ${detected.plan.maxRamGb} GB RAM, ${detected.plan.maxVramGb} GB VRAM`
                  : "",
              ]
                .filter(Boolean)
                .join("\n")
            }
          />
        </SectionPanel>
      </div>
    </AppShell>
  );
}
