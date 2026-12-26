/** The six readings on top of Hardware. A reading this PC did not give shows a dash with the reason, never a number. */
import type { Tone } from "@/components/friday/tones";
import type { DetectedHardware, HardwareFacts, SystemSensors } from "@/lib/friday/desktop";
import type { HardwareSection } from "@/lib/friday/hardware-sections";
import { vramHeadline } from "@/lib/friday/pc-status";
import type { LiveMetrics, SystemSample } from "@/lib/friday/use-live-metrics";

export type Gauge = {
  key: "cpu" | "gpu" | "ram" | "vram" | "disk" | "temperature";
  label: string;
  /** How full the ring is, 0 to 100. */
  value: number;
  text: string;
  sub: string;
  tone: Tone;
  /** What the press shows, and the panel it brings into view. */
  opens: HardwareSection;
  panel: string;
};

type Readings = {
  live: LiveMetrics;
  sample: SystemSample | null;
  detected: DetectedHardware | null;
  facts: HardwareFacts | null;
  sensors: SystemSensors | null;
};

const percent = (value: number | null | undefined) =>
  typeof value === "number" && Number.isFinite(value)
    ? { value: Math.max(0, Math.min(100, value)), text: `${Math.round(value)}%` }
    : { value: 0, text: "—" };

/** The live drives, or the measured facts of this PC while the sampler has none. */
export function disksOf(
  sample: SystemSample | null,
  facts: HardwareFacts | null,
): SystemSample["disks"] {
  if (sample?.disks.length) return sample.disks;
  return (facts?.drives ?? []).flatMap(({ letter, totalGb, freeGb }) =>
    totalGb && freeGb !== null && freeGb !== undefined
      ? [
          {
            id: letter ?? "Drive",
            totalGb,
            freeGb,
            percent: ((totalGb - freeGb) / totalGb) * 100,
          },
        ]
      : [],
  );
}

/** The drive FRIDAY keeps her data on, else the fullest one. */
export function mainDisk(sample: SystemSample | null, facts: HardwareFacts | null) {
  const disks = disksOf(sample, facts);
  const home = facts?.drives?.find((drive) => drive.holdsDataRoot)?.letter?.toLowerCase();
  return (
    (home ? disks.find((disk) => disk.id.toLowerCase().startsWith(home.slice(0, 1))) : undefined) ??
    [...disks].sort((a, b) => b.percent - a.percent)[0] ??
    null
  );
}

/** The warmest thing that was measured: the board's sensor, else the graphics card. */
function temperature(sample: SystemSample | null, sensors: SystemSensors | null) {
  const board = sensors?.temperature.available
    ? Number.parseFloat(sensors.temperature.value ?? "")
    : Number.NaN;
  if (Number.isFinite(board)) return { degrees: board, from: "this PC" };
  const card = sample?.gpu.temperatureC;
  if (typeof card === "number") return { degrees: card, from: "graphics card" };
  return {
    degrees: null,
    from: sensors?.temperature.reason ?? sample?.gpu.temperatureReason ?? "not reported",
  };
}

export function gauges({ live, sample, detected, facts, sensors }: Readings): Gauge[] {
  const total = sample?.ram.totalGb ?? detected?.memory.totalGb ?? null;
  const free = sample?.ram.freeGb ?? detected?.memory.freeGb ?? null;
  const used =
    sample?.ram.usedGb ??
    (total !== null && free !== null ? Math.round((total - free) * 10) / 10 : null);
  const card = detected?.gpus[0] ?? null;
  // The live reading of the compute card first (every vendor, the one shared sampler); the detection figure after it.
  const vram = live.vram.available
    ? live.vram.value
    : card?.vramTotalMb && card.vramUsedMb !== null
      ? (card.vramUsedMb / card.vramTotalMb) * 100
      : null;
  const disk = mainDisk(sample, facts);
  const heat = temperature(sample, sensors);
  const cores = sample?.cpu.cores ?? detected?.cpu.cores;
  return [
    {
      key: "cpu",
      label: "CPU",
      ...percent(live.cpu.available ? live.cpu.value : null),
      sub: cores ? `${cores} cores` : live.cpu.detail,
      tone: "primary",
      opens: "pc",
      panel: "pc-facts",
    },
    {
      key: "gpu",
      label: "GPU",
      ...percent(live.gpu.available ? live.gpu.value : null),
      sub: (sample?.gpu.available ? sample.gpu.name : card?.name) ?? live.gpu.detail,
      tone: "accent",
      opens: "now",
      panel: "graphics",
    },
    {
      key: "ram",
      label: "RAM",
      ...percent(sample?.ram.percent ?? (live.ram.available ? live.ram.value : null)),
      sub: total !== null ? `${used} / ${total} GB` : live.ram.detail,
      tone: "magenta",
      opens: "pc",
      panel: "pc-facts",
    },
    {
      key: "vram",
      label: "VRAM",
      ...percent(vram),
      sub: vramHeadline(facts, card?.vramTotalMb ?? null) ?? live.vram.detail,
      tone: "warning",
      opens: "now",
      panel: "graphics",
    },
    {
      key: "disk",
      label: "Disk",
      ...percent(disk?.percent),
      sub: disk ? `${disk.id} · ${Math.round(disk.freeGb)} GB free` : "not measured",
      tone: disk && disk.percent >= 90 ? "warning" : "primary",
      opens: "now",
      panel: "storage",
    },
    {
      key: "temperature",
      label: "Temperature",
      value: heat.degrees === null ? 0 : Math.max(0, Math.min(100, heat.degrees)),
      text: heat.degrees === null ? "—" : `${Math.round(heat.degrees)}°C`,
      sub: heat.from,
      tone: heat.degrees !== null && heat.degrees >= 85 ? "warning" : "accent",
      opens: "pc",
      panel: "machine",
    },
  ];
}
