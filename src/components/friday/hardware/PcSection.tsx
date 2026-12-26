/** What this PC is: the measured facts by part, and what the board says about itself. */
import { Cpu } from "lucide-react";
import { PcStatusPanel, type PcStatusState } from "@/components/friday/PcStatusPanel";
import { EmptyState, HudPanel, LoadingState } from "@/components/friday/ui";
import type { DetectedHardware, SystemSensors } from "@/lib/friday/desktop";
import { isDesktopApp } from "@/lib/friday/desktop";

const FACTS = ["system", "processor", "memory", "graphics", "storage", "network", "power"];

function MachinePanel({
  detected,
  sensors,
  uptime,
}: {
  detected: DetectedHardware | null;
  sensors: SystemSensors | null;
  uptime: string;
}) {
  const read = (key: "motherboard" | "bios" | "temperature" | "uptime") => ({
    value: sensors?.[key].value ?? null,
    reason: sensors ? (sensors[key].reason ?? "not reported") : "reading…",
  });
  const rows: { label: string; value: string | null; reason: string }[] = detected
    ? [
        { label: "Motherboard", ...read("motherboard") },
        { label: "BIOS", ...read("bios") },
        { label: "Architecture", value: `${detected.platform} · ${detected.arch}`, reason: "" },
        { label: "Uptime", value: read("uptime").value ?? uptime, reason: "" },
        { label: "Temperature", ...read("temperature") },
      ]
    : [];
  return (
    <HudPanel
      title="Machine"
      icon={Cpu}
      hint={
        detected
          ? `read at ${new Date(detected.detectedAt).toLocaleTimeString([], { hour12: false })}`
          : "not read yet"
      }
    >
      {rows.length ? (
        <dl className="grid gap-x-8 gap-y-1.5 sm:grid-cols-2">
          {rows.map((row) => (
            <div key={row.label} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 text-xs">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd
                className={`break-words font-mono ${row.value ? "text-foreground" : "text-muted-foreground/70"}`}
              >
                {row.value ?? `— ${row.reason}`}
              </dd>
            </div>
          ))}
        </dl>
      ) : isDesktopApp() ? (
        <LoadingState label="Reading the board…" rows={3} />
      ) : (
        <EmptyState icon={Cpu} title="Hardware probes run in the FRIDAY desktop app." />
      )}
    </HudPanel>
  );
}

export function PcSection({
  pc,
  ...machine
}: {
  pc: PcStatusState;
  detected: DetectedHardware | null;
  sensors: SystemSensors | null;
  uptime: string;
}) {
  return (
    <>
      <div id="hardware-pc-facts">
        <PcStatusPanel state={pc} only={FACTS} />
      </div>
      <div id="hardware-machine">
        <MachinePanel {...machine} />
      </div>
    </>
  );
}
