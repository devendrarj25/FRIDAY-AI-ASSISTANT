import { useEffect, useState } from "react";
import { isUiVisible, onUiVisibility, visibleInterval } from "./visibility-store";

/**
 * Live system telemetry for the main window.
 *
 * In the desktop app every number here is measured by the main process
 * (`electron/system-monitor.cjs`): CPU from tick deltas, RAM from the OS, GPU
 * and VRAM from nvidia-smi (NVIDIA) or the Windows GPU counters (AMD, Intel and
 * the integrated chip). There is one shared sampler for the whole app, so
 * opening ten screens costs exactly one interval and zero extra process spawns.
 *
 * A reading this machine cannot take (no graphics counters, for example) reports
 * 0 with a "not available" detail — never an invented value. Outside Electron
 * the hook keeps a clearly-marked simulated signal (`live: false`) so the
 * browser preview still renders.
 */

export type LiveMetric = { label: string; value: number; detail: string; available: boolean };

export type LiveMetrics = {
  cpu: LiveMetric;
  gpu: LiveMetric;
  ram: LiveMetric;
  vram: LiveMetric;
  net: { up: string; down: string; series: number[] };
  uptime: string;
  live: boolean;
  at: number;
};

/** One graphics adapter as the shared GPU reader sees it (electron/system-monitor.cjs mergeAdapters). */
export type GpuAdapterSample = {
  name: string;
  vendor: string;
  luid: string;
  percent: number | null;
  /** Busiest engine of each type, in percent: 3D, Compute, Cuda, VideoDecode… */
  engines: Record<string, number>;
  dedicatedUsedMb: number | null;
  dedicatedTotalMb: number | null;
  sharedUsedMb: number | null;
  temperatureC: number | null;
  temperatureReason?: string | null;
  powerW: number | null;
  integrated?: boolean | null;
  source: string;
};

/** A FRIDAY process on the card: main, renderer, gpu, kernel, stt, core (llama-server), ollama, runner… */
export type GpuProcessSample = {
  role: string;
  pid: number;
  percent: number;
  dedicatedMb: number;
  luid: string;
};

/** Raw sample pushed by the main process. */
export type SystemSample = {
  at: number;
  cpu: { percent: number | null; cores: number; model: string };
  ram: { percent: number | null; usedGb: number; freeGb: number; totalGb: number };
  gpu: {
    available: boolean;
    name: string | null;
    percent: number | null;
    vramUsedMb: number | null;
    vramTotalMb: number | null;
    vramPercent: number | null;
    temperatureC: number | null;
    reason: string | null;
    /** Why the temperature is null (AMD and Intel cards through the Windows counters report none). */
    temperatureReason?: string | null;
    powerW?: number | null;
    /** "nvidia-smi", "nvidia-smi+counters", "windows-wmi" or "windows-counters". */
    source?: string | null;
    /** Every graphics adapter the readers see, the compute card first when it is NVIDIA. */
    adapters?: GpuAdapterSample[];
    /** FRIDAY's own processes that hold the card now (Windows counters), largest video memory first. */
    processes?: GpuProcessSample[];
  };
  disks: { id: string; totalGb: number; freeGb: number; percent: number }[];
  network?: {
    available: boolean;
    downMbps: number | null;
    upMbps: number | null;
    addresses: { name: string; address: string; mac: string | null }[];
    reason: string | null;
  };
  uptime: string;
};

type Bridge = {
  systemMetrics?: () => Promise<SystemSample | null>;
  subscribeSystemMetrics?: () => Promise<SystemSample | null>;
  unsubscribeSystemMetrics?: () => Promise<boolean>;
  onSystemMetrics?: (cb: (sample: SystemSample) => void) => () => void;
};

const bridge = (): Bridge | null =>
  typeof window === "undefined"
    ? null
    : ((window as unknown as { friday?: Bridge }).friday ?? null);

const PREVIEW: LiveMetrics = {
  cpu: { label: "CPU", value: 23, detail: "preview (not measured)", available: false },
  gpu: { label: "GPU", value: 41, detail: "preview (not measured)", available: false },
  ram: { label: "RAM", value: 45, detail: "preview (not measured)", available: false },
  vram: { label: "VRAM", value: 38, detail: "preview (not measured)", available: false },
  net: {
    up: "—",
    down: "—",
    series: [8, 14, 9, 22, 16, 11, 28, 19, 24, 13, 31, 17, 26, 12, 20, 15, 29, 18],
  },
  uptime: "—",
  live: false,
  at: 0,
};

const drift = (v: number, spread = 6) =>
  Math.min(98, Math.max(3, Math.round(v + (Math.random() - 0.5) * spread))); // preview only

const mbps = (value: number | null | undefined) =>
  typeof value === "number" && value >= 0 ? `${value.toFixed(value >= 10 ? 0 : 1)} Mbps` : "—";

/** Network panel + sparkline, driven by measured interface throughput. */
function netMetric(sample: SystemSample, previous: LiveMetrics): LiveMetrics["net"] {
  const net = sample.network;
  const down = typeof net?.downMbps === "number" ? net.downMbps : null;
  const series = [...previous.net.series.slice(1), down ?? 0];
  const peak = Math.max(1, ...series);
  return {
    up: mbps(net?.upMbps),
    down: mbps(down),
    // Keep raw Mbps in the series and scale on read, so the shape stays honest
    // as throughput grows.
    series: series.map((v) => Math.round((v / peak) * 100)),
  };
}

const gb = (mb: number | null) => (mb === null ? null : Math.round((mb / 1024) * 10) / 10);

function toMetrics(sample: SystemSample, previous: LiveMetrics): LiveMetrics {
  const gpu = sample.gpu;
  const vramDetail =
    gpu.vramTotalMb !== null
      ? `${gb(gpu.vramUsedMb) ?? 0} / ${gb(gpu.vramTotalMb)} GB`
      : (gpu.reason ?? "not available");
  return {
    cpu: {
      label: "CPU",
      value: sample.cpu.percent ?? 0,
      detail: `${sample.cpu.model} · ${sample.cpu.cores} cores`,
      available: sample.cpu.percent !== null,
    },
    gpu: {
      label: "GPU",
      value: gpu.percent ?? 0,
      detail: gpu.available
        ? `${gpu.name}${gpu.temperatureC !== null ? ` · ${gpu.temperatureC}°C` : ""}`
        : (gpu.reason ?? "not available"),
      available: gpu.percent !== null,
    },
    ram: {
      label: "RAM",
      value: sample.ram.percent ?? 0,
      detail: `${sample.ram.usedGb} / ${sample.ram.totalGb} GB`,
      available: sample.ram.percent !== null,
    },
    vram: {
      label: "VRAM",
      value: gpu.vramPercent ?? 0,
      detail: vramDetail,
      available: gpu.vramPercent !== null,
    },
    // Real throughput from the OS interface counters. The sparkline plots the
    // measured download rate (normalised to 0-100 against the rolling peak) —
    // never the CPU signal, and never a random walk.
    net: netMetric(sample, previous),
    uptime: sample.uptime,
    live: true,
    at: sample.at,
  };
}

export function useLiveMetrics(): LiveMetrics {
  const [state, setState] = useState<LiveMetrics>(PREVIEW);

  useEffect(() => {
    const api = bridge();

    // Browser preview: no bridge, no measurements. Keep an obviously-simulated
    // signal so the HUD still animates, flagged with live: false.
    if (!api?.onSystemMetrics) {
      return visibleInterval(() => {
        setState((prev) => ({
          ...prev,
          cpu: { ...prev.cpu, value: drift(prev.cpu.value) },
          gpu: { ...prev.gpu, value: drift(prev.gpu.value, 10) },
          ram: { ...prev.ram, value: drift(prev.ram.value, 4) },
          vram: { ...prev.vram, value: drift(prev.vram.value, 5) },
          net: {
            ...prev.net,
            series: [...prev.net.series.slice(1), drift(prev.net.series.at(-1) ?? 18, 18)],
          },
        }));
      }, 2000);
    }

    let active = true;
    // The last sample that arrived while the window was off screen: the HUD takes it on the first visible moment
    // instead of re-rendering a screen nobody sees. The raw sample (`publishSample`) is kept either way.
    let waiting: SystemSample | null = null;
    const apply = (sample: SystemSample | null) => {
      if (!active || !sample) return;
      publishSample(sample);
      if (!isUiVisible()) {
        waiting = sample;
        return;
      }
      waiting = null;
      setState((prev) => toMetrics(sample, prev));
    };
    const offVisible = onUiVisibility((visible) => {
      if (visible && waiting) apply(waiting);
    });

    const off = api.onSystemMetrics(apply);
    api
      .subscribeSystemMetrics?.()
      .then(apply)
      .catch(() => undefined);

    return () => {
      active = false;
      offVisible();
      off?.();
      api.unsubscribeSystemMetrics?.().catch(() => undefined);
    };
  }, []);

  return state;
}

/* ------------------------------------------------------------ raw sample --
 * The status board needs fields the HUD metrics do not carry (disks, network
 * interfaces, per-core counts). They come from the SAME shared sampler in the
 * main process — this store just keeps the last raw sample so no extra
 * interval or process spawn is created anywhere in the app.
 */
let lastSample: SystemSample | null = null;
const sampleListeners = new Set<() => void>();

function publishSample(sample: SystemSample) {
  lastSample = sample;
  for (const fn of sampleListeners) fn();
}

/**
 * Rides the shared sampler: `bump` runs after every raw sample. Asks once immediately so a panel is filled the moment the
 * page opens, then rides the shared subscription. Returns the cleanup.
 */
function followSamples(bump: () => void): () => void {
  const api = bridge();
  let active = true;
  const listener = () => {
    if (active) bump();
  };
  sampleListeners.add(listener);
  api
    ?.systemMetrics?.()
    .then((value) => {
      if (value) publishSample(value);
    })
    .catch(() => undefined);
  const off = api?.onSystemMetrics?.((value) => publishSample(value));
  api
    ?.subscribeSystemMetrics?.()
    .then((value) => value && publishSample(value))
    .catch(() => undefined);
  return () => {
    active = false;
    sampleListeners.delete(listener);
    off?.();
    api?.unsubscribeSystemMetrics?.().catch(() => undefined);
  };
}

/** Last raw measurement from the main process (null in the browser preview). */
export function useSystemSample(): SystemSample | null {
  const [sample, setSample] = useState<SystemSample | null>(lastSample);
  useEffect(() => followSamples(() => setSample(lastSample)), []);
  return sample;
}

/* --------------------------------------------------------------- GPU live --
 * The small, stable GPU shape for a chip or a row: from the same shared sampler (useSystemSample), so it costs no new
 * interval and no new process. Every field is null when this PC gives no reading; `active` is true only while FRIDAY's
 * own compute work (the kernel, the speech worker, FRIDAY Core, Ollama or another runner) holds video memory or load on
 * the card, as the Windows GPU counters measure it.
 */
export type GpuLive = {
  name: string | null;
  /** Load of the compute card, percent. */
  util: number | null;
  /** Video memory in use on the compute card, MB. */
  vramUsed: number | null;
  /** Video memory of the compute card, MB. */
  vramTotal: number | null;
  /** Celsius; null where the card reports none. */
  temp: number | null;
  active: boolean;
};

/** Roles whose video memory means FRIDAY computes on the card (the window's own drawing does not count). */
export const GPU_COMPUTE_ROLES: ReadonlySet<string> = new Set([
  "kernel",
  "stt",
  "core",
  "ollama",
  "runner",
  "engine",
]);

/** The GpuLive view of one raw sample. Pure. */
export function gpuLiveOf(sample: SystemSample | null): GpuLive {
  const gpu = sample?.gpu;
  if (!gpu || !gpu.available) {
    return { name: null, util: null, vramUsed: null, vramTotal: null, temp: null, active: false };
  }
  const active = (gpu.processes ?? []).some(
    (p) => GPU_COMPUTE_ROLES.has(p.role) && (p.dedicatedMb > 0 || p.percent > 0),
  );
  return {
    name: gpu.name,
    util: gpu.percent,
    vramUsed: gpu.vramUsedMb,
    vramTotal: gpu.vramTotalMb,
    temp: gpu.temperatureC,
    active,
  };
}

const sameGpuLive = (a: GpuLive, b: GpuLive) =>
  a.name === b.name &&
  a.util === b.util &&
  a.vramUsed === b.vramUsed &&
  a.vramTotal === b.vramTotal &&
  a.temp === b.temp &&
  a.active === b.active;

/**
 * Live GPU status for a chip: { name, util, vramUsed, vramTotal, temp, active }, from the one shared sampler. The same
 * object comes back while nothing changed, so the chip does not re-render on every sample.
 */
export function useGpuLive(): GpuLive {
  const [live, setLive] = useState<GpuLive>(() => gpuLiveOf(lastSample));
  useEffect(
    () =>
      followSamples(() => {
        const next = gpuLiveOf(lastSample);
        setLive((prev) => (sameGpuLive(prev, next) ? prev : next));
      }),
    [],
  );
  return live;
}
