import { memo } from "react";
import { useGpuLive, type GpuLive } from "@/lib/friday/use-live-metrics";
import { cn } from "@/lib/utils";

/*
 * The live GPU chip of the title strip (TitleStrip.tsx), beside FPS. Loaded after the first paint.
 */

/** A card this hot, or this full, is worth a glance: the chip turns to the warning tone. */
const GPU_HOT_C = 85;
const GPU_FULL_SHARE = 0.92;

/** The tooltip of the GPU chip: the card, its load, video memory, temperature, and whether FRIDAY computes on it. */
function gpuDetail(gpu: GpuLive): string {
  const gb = (mb: number) => (mb / 1024).toFixed(1);
  return [
    `Graphics card: ${gpu.name ?? "unknown"}`,
    gpu.util !== null ? `load ${Math.round(gpu.util)}%` : "load not reported",
    gpu.vramUsed !== null && gpu.vramTotal
      ? `video memory ${gb(gpu.vramUsed)} of ${gb(gpu.vramTotal)} GB`
      : null,
    gpu.temp !== null ? `${Math.round(gpu.temp)} °C` : null,
    gpu.active ? "FRIDAY is computing on it" : "FRIDAY is not computing on it now",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Live GPU: the compute card's load from the one shared system sampler (no new interval or process). The accent tone
 * says FRIDAY's own work (a model, speech) is on the card; a hot or nearly full card takes the warning tone. A PC
 * with no graphics reading shows no chip rather than an invented number.
 */
const TitleGpuChip = memo(function TitleGpuChip() {
  const gpu = useGpuLive();
  if (!gpu.name && gpu.util === null) return null;
  const hot =
    (gpu.temp !== null && gpu.temp >= GPU_HOT_C) ||
    (gpu.vramUsed !== null && gpu.vramTotal
      ? gpu.vramUsed / gpu.vramTotal >= GPU_FULL_SHARE
      : false);
  return (
    <>
      <span className="hidden text-primary/25 @min-[48rem]:inline">|</span>
      <span
        className={cn(
          "title-chip hidden rounded-ctl px-1.5 @min-[48rem]:inline",
          hot ? "text-warning" : gpu.active && "text-accent",
        )}
        aria-label="Live graphics card load"
        title={gpuDetail(gpu)}
      >
        GPU {gpu.util !== null ? `${Math.round(gpu.util)}%` : "--"}
      </span>
    </>
  );
});

export default TitleGpuChip;
