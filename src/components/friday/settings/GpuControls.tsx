import { Button } from "@/components/ui/button";
import { LoadingState, SegmentedControl } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import {
  COMPUTE_OPTIONS,
  GRAPHICS_OPTIONS,
  useGpuState,
  type ComputeMode,
  type GraphicsMode,
} from "@/lib/friday/gpu-state";
import { useGpuLive } from "@/lib/friday/use-live-metrics";

/**
 * Graphics acceleration (Auto, On, Off) and Compute (Auto, GPU, CPU), with the adapter FRIDAY really uses and the one
 * human reason for any fallback. Graphics applies from the next start (Restart now); Compute applies at once to speech
 * and from the next model load. The Windows graphics preference is written only by the button the owner presses.
 */
export function GpuControls() {
  const gpu = useGpuState();
  // Live video memory from the one shared sampler (every vendor), not only the reading taken when the page opened.
  const live = useGpuLive();
  const { view, status } = gpu;
  if (status === "no-desktop") {
    return (
      <p className="py-2 text-meta text-muted-foreground" role="status">
        Graphics settings can only be read and changed in the FRIDAY desktop app.
      </p>
    );
  }
  if (status === "loading" && !view)
    return <LoadingState label="Reading the graphics card…" rows={2} />;
  if (status === "error" && !view) {
    return (
      <ErrorState
        title="Graphics state not available"
        error={gpu.error}
        onRetry={() => void gpu.reload()}
      />
    );
  }
  const state = view?.state ?? null;
  const mode = view?.mode ?? { graphics: "auto" as GraphicsMode, compute: "auto" as ComputeMode };
  const restartPending = (view?.appliedGraphics ?? "auto") !== mode.graphics;
  const vram = state?.vram;
  const liveVram =
    live.vramUsed !== null && live.vramTotal
      ? { freeMb: Math.max(0, live.vramTotal - live.vramUsed), totalMb: live.vramTotal }
      : null;
  const shownVram = liveVram ?? (vram && vram.freeMb !== null ? vram : null);
  // Notes about the card that are not a fallback (electron/gpu-manager.cjs buildState `notes`).
  const notes = state?.notes ?? {};
  const windowNote = notes["window-on-integrated"] ?? "";
  return (
    <div className="space-y-3 border-b border-border/60 pb-3">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm text-foreground">Graphics acceleration</p>
          <p className="line-clamp-2 text-meta-sm text-muted-foreground">
            How the FRIDAY window draws. Auto uses the card and falls back to software if the driver
            crashes. Applies from the next start.
          </p>
        </div>
        <SegmentedControl
          label="Graphics acceleration"
          value={mode.graphics}
          options={GRAPHICS_OPTIONS}
          onChange={(value) => void gpu.setMode({ graphics: value })}
        />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm text-foreground">Compute</p>
          <p className="line-clamp-2 text-meta-sm text-muted-foreground">
            Where models and speech run. Auto picks the strongest card with free memory; CPU keeps
            everything off the card.
          </p>
        </div>
        <SegmentedControl
          label="Compute"
          value={mode.compute}
          options={COMPUTE_OPTIONS}
          onChange={(value) => void gpu.setMode({ compute: value })}
        />
      </div>
      {state ? (
        <p className="text-meta text-muted-foreground" role="status">
          {state.headline}
          {shownVram && shownVram.freeMb !== null
            ? ` Video memory: ${(shownVram.freeMb / 1024).toFixed(1)} GB free of ${(shownVram.totalMb / 1024).toFixed(1)} GB${liveVram ? " (live)" : ""}.`
            : ""}
          {state.fallback.active &&
          state.fallback.text &&
          !state.headline.includes(state.fallback.text)
            ? ` ${state.fallback.text}`
            : ""}
          {windowNote ? ` ${windowNote}` : ""}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {restartPending ? (
          <Button size="sm" variant="outline" onClick={() => gpu.restartNow()}>
            Restart now
          </Button>
        ) : null}
        {state?.reasons.includes("power-saving") ||
        state?.reasons.includes("window-on-integrated") ? (
          <Button size="sm" variant="outline" onClick={() => gpu.pinFastCard()}>
            Use the fast graphics card
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={() => gpu.reload()}>
          Check again
        </Button>
        {gpu.message ? (
          <span className="text-meta text-muted-foreground" role="status">
            {gpu.message}
          </span>
        ) : null}
      </div>
    </div>
  );
}
