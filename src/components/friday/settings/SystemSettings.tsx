import { SettingLinks } from "@/components/friday/settings/SettingLinks";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Activity, FolderOpen, Gauge, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { HudPanel, MetricBar, StatusPill, ToggleRow } from "@/components/friday/ui";
import { useLiveMetrics, useSystemSample } from "@/lib/friday/use-live-metrics";
import { fridayGpuUse } from "@/lib/friday/pc-status";
import { useNetwork } from "@/lib/friday/use-network";
import { useKernelStatus } from "@/lib/friday/use-kernel-status";
import { desktopApi, revealWorkspaceFolder } from "@/lib/friday/desktop";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useAppVersion } from "@/lib/friday/version";
import { models } from "@/lib/friday/models-engine";
import { GpuControls } from "@/components/friday/settings/GpuControls";

/**
 * Performance & system panel. Every number is a real reading — CPU/RAM/GPU from
 * the main-process sampler, throughput from the measured network probe, kernel
 * facts from the running Python kernel.
 */
export function SystemSettings() {
  const navigate = useNavigate();
  const metrics = useLiveMetrics();
  const sample = useSystemSample();
  const net = useNetwork();
  const kernel = useKernelStatus();
  const version = useAppVersion();
  const prefs = usePreferences();

  const isOn = (k: string) => prefs.toggles[k] === true;
  const flip = (k: string) => preferences.setToggle(k, !isOn(k));
  const num = (k: string, fallback: number) => Number(prefs.fields[k] ?? String(fallback));

  return (
    <div className="space-y-4">
      <HudPanel
        title="Live System"
        hint={metrics.live ? "measured on this machine" : "desktop app only"}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill label={metrics.uptime} tone="accent" />
            <Button size="sm" variant="outline" onClick={() => navigate({ to: "/system" })}>
              Open Hardware →
            </Button>
          </div>
        }
      >
        <div className="space-y-2">
          <MetricBar
            label={metrics.cpu.label}
            value={metrics.cpu.value}
            detail={metrics.cpu.detail}
          />
          <MetricBar
            label={metrics.ram.label}
            value={metrics.ram.value}
            detail={metrics.ram.detail}
            tone="accent"
          />
          <MetricBar
            label={metrics.gpu.label}
            value={metrics.gpu.value}
            detail={metrics.gpu.detail}
            tone="magenta"
          />
          <MetricBar
            label={metrics.vram.label}
            value={metrics.vram.value}
            detail={metrics.vram.detail}
            tone="warning"
          />
        </div>
        <dl className="mt-4 space-y-1 text-meta text-muted-foreground">
          <Row k="cpu" v={sample ? `${sample.cpu.model} · ${sample.cpu.cores} cores` : "—"} />
          <Row k="gpu" v={sample?.gpu.name ?? sample?.gpu.reason ?? "—"} />
          {/* Every adapter beside the compute card (an integrated chip, a second card), live from the same sampler. */}
          {(sample?.gpu.adapters?.length ?? 0) > 1 ? (
            <Row
              k="adapters"
              v={(sample?.gpu.adapters ?? [])
                .map((a) => `${a.name}${a.percent !== null ? ` ${a.percent}%` : ""}`)
                .join(" · ")}
            />
          ) : null}
          {fridayGpuUse(sample?.gpu.processes).length ? (
            <Row k="on the card" v={fridayGpuUse(sample?.gpu.processes).join(" · ")} />
          ) : null}
          <Row
            k="network"
            v={
              net.online
                ? `${net.downMbps > 0 ? `${net.downMbps.toFixed(1)} Mbps` : "measuring"} · ${net.latencyMs >= 0 ? `${net.latencyMs} ms` : "—"} (${net.source})`
                : "offline"
            }
          />
          {/* Why the OS adapter counters are missing — a real reason, never silence. */}
          {net.machineDetail ? <Row k="machine counters" v={net.machineDetail} /> : null}
          {sample?.network && !sample.network.available && sample.network.reason ? (
            <Row k="adapter probe" v={sample.network.reason} />
          ) : null}

          <Row k="kernel" v={`${kernel.host} · ${kernel.version}`} />
          <Row k="app" v={`${version.label} · build ${version.build}`} />
        </dl>
      </HudPanel>

      <HudPanel title="Performance">
        <GpuControls />
        <ToggleRow
          label="Lighten effects on battery or when memory is low"
          on={isOn("autoLite")}
          onToggle={() => flip("autoLite")}
        />
        <ToggleRow
          label="Skip heavy self-improvement when FRIDAY is unfocused or fullscreen"
          on={isOn("throttleFullscreen")}
          onToggle={() => flip("throttleFullscreen")}
        />
        <ToggleRow
          label="Pause heavy autonomy work on battery"
          on={isOn("pauseOnBattery")}
          onToggle={() => flip("pauseOnBattery")}
        />
        <ToggleRow
          label="Keep local models loaded between requests"
          on={isOn("keepModelsWarm")}
          onToggle={() => flip("keepModelsWarm")}
        />
        <ToggleRow
          label="Unload idle models to free VRAM"
          on={isOn("unloadIdleModels")}
          onToggle={() => flip("unloadIdleModels")}
        />
        <Tune
          label="CPU budget for background work"
          field="cpuBudget"
          value={num("cpuBudget", 50)}
          suffix="%"
        />
        <Tune
          label="Idle timeout before models unload"
          field="modelIdleMinutes"
          value={num("modelIdleMinutes", 10)}
          min={1}
          max={60}
          suffix=" min"
        />
        <Tune
          label="Telemetry sample interval"
          field="sampleSeconds"
          value={num("sampleSeconds", 2)}
          min={1}
          max={30}
          suffix=" s"
        />
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const api = desktopApi() as { systemMetrics?: () => Promise<unknown> } | null;
              if (!api?.systemMetrics) {
                toast.error("Live sampling runs in the FRIDAY desktop app");
                return;
              }
              void api
                .systemMetrics()
                .then(() => toast.success("Telemetry refreshed"))
                .catch((error: unknown) =>
                  toast.error(
                    `This PC could not be read: ${String((error as Error)?.message ?? error)}`,
                  ),
                );
            }}
          >
            <RefreshCw className="size-4" /> Refresh telemetry
          </Button>
          <Button size="sm" variant="outline" onClick={() => revealWorkspaceFolder("logs")}>
            <FolderOpen className="size-4" /> Open logs folder
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              preferences.flush().then(() => toast.success("Performance settings saved"))
            }
          >
            <Gauge className="size-4" /> Save performance settings
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const running = Object.values(models.getSnapshot().runtimes).filter(
                (rt) => rt.state === "Running" || rt.state === "Loading",
              );
              if (!running.length) {
                toast.info("No local models are loaded");
                return;
              }
              running.forEach((rt) => models.unload(rt.modelId));
              toast.success(`Unloaded ${running.length} model(s)`);
            }}
          >
            Unload loaded models
          </Button>
        </div>
        <SettingLinks
          lead="In their own place:"
          items={[
            {
              label: "What FRIDAY is watching and Owner control",
              section: "permissions",
              tab: "watching",
            },
            { label: "Motion and effects", section: "appearance", setting: "Animations" },
          ]}
        />
      </HudPanel>

      <HudPanel title="Storage" hint="real volumes on this machine">
        {sample?.disks.length ? (
          <div className="space-y-2">
            {sample.disks.map((disk) => (
              <MetricBar
                key={disk.id}
                label={`Volume ${disk.id}`}
                value={Math.round(disk.percent)}
                detail={`${disk.freeGb.toFixed(0)} GB free of ${disk.totalGb.toFixed(0)} GB`}
              />
            ))}
          </div>
        ) : (
          <p className="text-note text-muted-foreground" role="status">
            <Activity className="mr-1 inline size-3" />
            {!desktopApi()
              ? "Volume readings are reported by the FRIDAY desktop app."
              : sample
                ? "No drive could be read on this PC."
                : "Reading the drives…"}
          </p>
        )}
      </HudPanel>
    </div>
  );
}

function Tune({
  label,
  field,
  value,
  min = 0,
  max = 100,
  suffix,
}: {
  label: string;
  field: string;
  value: number;
  min?: number;
  max?: number;
  suffix: string;
}) {
  return (
    <div className="mt-4 space-y-1">
      <div className="flex items-center justify-between">
        <p className="label-xs text-muted-foreground">{label}</p>
        <span className="text-meta text-primary">
          {value}
          {suffix}
        </span>
      </div>
      <Slider
        aria-label={label}
        min={min}
        max={max}
        step={1}
        value={[value]}
        onValueChange={(next) => preferences.setField(field, String(next[0] ?? value))}
        onValueCommit={() => void preferences.flush()}
      />
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt>{k}</dt>
      <dd className="truncate text-foreground">{v}</dd>
    </div>
  );
}
