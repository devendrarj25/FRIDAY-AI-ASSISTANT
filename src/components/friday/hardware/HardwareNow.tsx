/** What the machine does this second: the graphics cards and FRIDAY's share of them, the drives, the network. */
import { ArrowDown, ArrowUp, HardDrive, Network, Timer } from "lucide-react";
import {
  EmptyState,
  HudPanel,
  LoadingState,
  MetricBar,
  Sparkline,
  StatusPill,
} from "@/components/friday/ui";
import { isDesktopApp, type HardwareFacts } from "@/lib/friday/desktop";
import { fridayGpuUse, gpuAdapterRows } from "@/lib/friday/pc-status";
import type { LiveMetrics, SystemSample } from "@/lib/friday/use-live-metrics";
import { useNetwork } from "@/lib/friday/use-network";
import { disksOf } from "./gauges";

const barTone = (percent: number) =>
  percent >= 90 ? "warning" : percent >= 70 ? "magenta" : "accent";

function GraphicsPanel({ sample, reason }: { sample: SystemSample | null; reason: string }) {
  const cards = gpuAdapterRows(sample?.gpu);
  const mine = fridayGpuUse(sample?.gpu.processes);
  const perProcess =
    sample?.gpu.source?.startsWith("windows") || sample?.gpu.source?.includes("counters");
  return (
    <HudPanel
      title="Graphics cards"
      hint={cards.length ? "live · every adapter" : "no live reading"}
    >
      {cards.length ? (
        <div className="space-y-3">
          {cards.map((card) => (
            <MetricBar
              key={card.key}
              label={card.label}
              value={card.value}
              detail={card.detail}
              tone="accent"
            />
          ))}
          <div className="border-t border-border pt-3">
            <p className="text-note text-muted-foreground">Used by FRIDAY</p>
            {mine.length ? (
              <div
                className="mt-1.5 flex flex-wrap gap-1.5"
                aria-label="FRIDAY on the graphics card"
              >
                {mine.map((line) => (
                  <StatusPill key={line} label={line} tone="primary" />
                ))}
              </div>
            ) : (
              <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                {perProcess
                  ? "nothing of FRIDAY's holds the card right now"
                  : "per-process use needs the Windows GPU counters"}
              </p>
            )}
          </div>
        </div>
      ) : (
        <EmptyState title="No graphics reading" hint={reason} />
      )}
    </HudPanel>
  );
}

function StoragePanel({ disks, read }: { disks: SystemSample["disks"]; read: boolean }) {
  return (
    <HudPanel
      title="Storage"
      icon={HardDrive}
      hint={
        disks.length ? `${disks.length} volume${disks.length === 1 ? "" : "s"}` : "not measured"
      }
    >
      {disks.length ? (
        <div className="space-y-2.5">
          {disks.map((disk) => (
            <MetricBar
              key={disk.id}
              label={disk.id}
              value={Math.round(disk.percent)}
              detail={`${Math.round(disk.totalGb - disk.freeGb)} / ${Math.round(disk.totalGb)} GB used · ${Math.round(disk.freeGb)} GB free`}
              tone={barTone(disk.percent)}
            />
          ))}
        </div>
      ) : isDesktopApp() && !read ? (
        <LoadingState label="Reading the drives…" rows={2} />
      ) : (
        <EmptyState
          icon={HardDrive}
          title={
            isDesktopApp()
              ? "This PC reported no drive"
              : "Disk usage is measured in the FRIDAY desktop app."
          }
        />
      )}
    </HudPanel>
  );
}

const speed = (value: number | null | undefined) =>
  typeof value === "number" && value >= 0 ? `${value.toFixed(1)} Mbps` : "—";

function NetworkPanel({ sample, series }: { sample: SystemSample | null; series: number[] }) {
  const net = useNetwork();
  const lines = sample?.network;
  return (
    <HudPanel title="Network" icon={Network} hint={net.online ? net.source : "offline"}>
      <div className="flex items-center gap-4">
        <dl className="space-y-1 font-mono text-xs">
          {(
            [
              ["Round trip", Timer, net.latencyMs >= 0 ? `${Math.round(net.latencyMs)} ms` : "—"],
              ["Down", ArrowDown, speed(lines?.downMbps ?? net.downMbps)],
              ["Up", ArrowUp, speed(lines?.upMbps)],
            ] as const
          ).map(([label, Icon, value]) => (
            <div key={label} className="flex items-center gap-1.5 text-primary">
              <Icon className="size-3.5" aria-hidden="true" />
              <dt className="text-muted-foreground">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <div className="min-w-0 flex-1">
          <Sparkline series={series} />
        </div>
      </div>
      {lines?.addresses.length ? (
        <ul className="mt-3 space-y-2 border-t border-border pt-3" aria-label="Network Interfaces">
          {lines.addresses.map((entry) => (
            <li
              key={`${entry.name}-${entry.address}`}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 text-xs"
            >
              <span className="min-w-0">
                <span className="block truncate text-foreground">{entry.name}</span>
                <span className="block truncate text-meta text-muted-foreground">
                  {entry.mac ?? "—"}
                </span>
              </span>
              <span className="text-meta text-muted-foreground">{entry.address}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-xs text-muted-foreground">
          {lines?.reason ?? "The network cards are read in the FRIDAY desktop app."}
        </p>
      )}
    </HudPanel>
  );
}

export function NowSection({
  live,
  sample,
  facts,
}: {
  live: LiveMetrics;
  sample: SystemSample | null;
  facts: HardwareFacts | null;
}) {
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <div id="hardware-graphics">
        <GraphicsPanel
          sample={sample}
          reason={
            sample?.gpu.reason ??
            (isDesktopApp() ? live.gpu.detail : "It is read in the FRIDAY desktop app.")
          }
        />
      </div>
      <div id="hardware-storage">
        <StoragePanel disks={disksOf(sample, facts)} read={sample !== null} />
      </div>
      <div className="lg:col-span-2">
        <NetworkPanel sample={sample} series={live.live ? live.net.series : [0, 0]} />
      </div>
    </div>
  );
}
