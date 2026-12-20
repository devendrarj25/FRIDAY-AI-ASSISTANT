import { onVisibleSecond } from "@/lib/friday/frame-clock";
import { lazy, memo, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { getPerfStatus, subscribePerfStatus } from "@/lib/friday/perf-governor";
import {
  getFrameReading,
  subscribeFrameReading,
  type FpsTone,
  type FrameReading,
} from "@/lib/friday/frame-budget";
import { Minus, Wifi, WifiOff, X } from "lucide-react";
// Pulls in the `window.friday` global type declaration.
import "@/lib/friday/bridge";
import { FridayOrb } from "@/components/friday/FridayOrb";
import { NotificationCenter } from "@/components/friday/NotificationCenter";
import { ModeSwitchView } from "@/components/friday/mode-switch-view";
import { useNetwork } from "@/lib/friday/use-network";
import { createOnceToggle } from "@/lib/friday/once-toggle";
import { readLocalState } from "@/lib/friday/persist";
import { cn } from "@/lib/utils";

/**
 * The custom FRIDAY title strip. The native Windows title bar is hidden
 * (`frame: false` in electron/main.cjs) so this is the only chrome: brand on
 * the left, live FPS / GPU / network / clock and window controls on the right.
 *
 * Performance: the FPS chip reads the quality governor's frame sample (the
 * page's one sampler) and holds no frame of its own; the clock is its own small
 * child on the shared one-second clock, so a tick re-renders the clock text and
 * not the strip, the mode switch or the chips; network status is event-driven.
 * Nothing polls the system.
 */

// The switch is driven by the voice engine, which is a large module: it loads right after the first paint, and the
// switch is drawn meanwhile (a click during that moment loads the engine and then toggles).
const TitleModeSwitch = lazy(() => import("@/components/friday/TitleModeSwitch"));
// The live GPU chip rides the shared system sampler: it loads after the first paint, so the first screen does not wait
// on the metrics module, and shows nothing until then.
const TitleGpuChip = lazy(() => import("@/components/friday/TitleGpuChip"));

// The saved mode is read from the light persistence module so the switch draws the right side while the engine loads.
// One click is in flight at a time: a second click during the load does not toggle back.
const toggleWhenLoaded = createOnceToggle(() =>
  import("@/lib/friday/assistant-mode").then((m) => m.assistantMode.toggle()),
);

function ModeSwitchPending() {
  const savedAuto = readLocalState<string>("friday.assistant.mode") !== "manual";
  return (
    <ModeSwitchView
      auto={savedAuto}
      listening={false}
      error=""
      status=""
      heard=""
      pending
      onToggle={toggleWhenLoaded}
    />
  );
}

const FPS_TONE: Record<FpsTone, string> = {
  good: "text-accent",
  warn: "text-warning",
  bad: "text-destructive",
};

/** The tooltip detail of one reading: the display's own rate, the dropped share and the decorative cap. */
function fpsDetail(reading: FrameReading | null): string {
  if (!reading) return "Measuring.";
  const cap = reading.capHz > 0 ? `, decoration drawn at up to ${reading.capHz} Hz` : "";
  return `${reading.fps} of ${reading.displayHz} Hz, ${reading.droppedPct}% dropped${cap}.`;
}

/**
 * Live FPS: the frames the page really drew in the governor's last sample, toned against this display's own rate. The
 * chip holds the last reading between samples and while the window is not in use.
 */
const FpsChip = memo(function FpsChip() {
  const reading = useSyncExternalStore(subscribeFrameReading, getFrameReading, getFrameReading);
  const effects = useSyncExternalStore(subscribePerfStatus, getPerfStatus, getPerfStatus);
  return (
    <span
      className={cn(
        "title-chip hidden rounded-ctl px-1.5 @min-[40rem]:inline",
        reading && FPS_TONE[reading.tone],
      )}
      aria-label="Live frames per second"
      title={`Live frames per second: ${fpsDetail(reading)} ${effects.text}`}
    >
      {reading ? reading.fps : "--"} FPS
    </span>
  );
});

/** The clock, date and weekday: the only part of the strip the one-second clock re-renders. */
const TitleClock = memo(function TitleClock() {
  const [now, setNow] = useState<Date | null>(null);
  // The app's one shared one-second clock, paused while the window is hidden.
  useEffect(() => {
    const kick = window.setTimeout(() => setNow(new Date()), 0);
    const off = onVisibleSecond(() => setNow(new Date()));
    return () => {
      window.clearTimeout(kick);
      off();
    };
  }, []);
  return (
    <>
      <span className="hidden text-primary/25 @min-[64rem]:inline">|</span>
      <span className="hidden text-foreground @min-[64rem]:inline" suppressHydrationWarning>
        {now ? now.toLocaleTimeString("en-GB", { hour12: false }) : "--:--:--"}
      </span>
      <span className="hidden text-primary/25 @min-[80rem]:inline">|</span>
      <span className="hidden @min-[80rem]:inline" suppressHydrationWarning>
        {now ? now.toLocaleDateString("en-GB") : "--/--/----"}
      </span>
      <span className="hidden text-primary/25 @min-[96rem]:inline">|</span>
      <span className="hidden @min-[96rem]:inline" suppressHydrationWarning>
        {now ? now.toLocaleDateString("en-GB", { weekday: "long" }) : "—"}
      </span>
    </>
  );
});

export function TitleStrip() {
  const net = useNetwork();

  const desktop = typeof window !== "undefined" ? window.friday : undefined;
  const minimize = () => desktop?.minimizeWindow?.();
  const close = () => desktop?.closeWindow?.();

  // Windows caption conventions on the custom strip: double-click toggles
  // maximize/restore, right-click opens the window's system menu.
  const onDoubleClick = (event: React.MouseEvent) => {
    if ((event.target as HTMLElement).closest("button")) return;
    desktop?.toggleMaximizeWindow?.();
  };
  const onContextMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    desktop?.openWindowSystemMenu?.();
  };

  return (
    <header
      className="friday-titlestrip @container flex h-9 shrink-0 items-center justify-between gap-3 border-b border-primary/20 bg-sidebar px-3 select-none"
      style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
    >
      <div className="flex min-w-0 items-center gap-2">
        <FridayOrb size={18} still className="shrink-0" />
        <p className="min-w-0 truncate font-display text-[0.8125rem] font-bold tracking-[0.2em] text-primary glow-text">
          FRIDAY <span className="text-muted-foreground">— PERSONAL AI ASSISTANT</span>
        </p>
      </div>

      <div
        className="flex min-w-0 shrink items-center gap-2 overflow-hidden text-meta text-muted-foreground"
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
      >
        <Suspense fallback={<ModeSwitchPending />}>
          <TitleModeSwitch />
        </Suspense>
        <span className="hidden text-primary/25 @min-[40rem]:inline">|</span>
        <FpsChip />
        <Suspense fallback={null}>
          <TitleGpuChip />
        </Suspense>
        <span className="hidden text-primary/25 @min-[40rem]:inline">|</span>
        <span
          className={
            net.online
              ? "title-chip hidden items-center gap-1 rounded-ctl px-1.5 @min-[32rem]:flex"
              : "title-chip flex items-center gap-1 rounded-ctl px-1.5 text-destructive"
          }
          title={
            net.online
              ? [
                  `Connectivity: ${net.detail}`,
                  `FRIDAY now: ${net.appMbps > 0.01 ? `${net.appMbps.toFixed(2)} Mbps` : "idle"}`,
                  net.liveDownMbps >= 0
                    ? `Machine: ↓${net.liveDownMbps.toFixed(1)} ↑${Math.max(0, net.liveUpMbps).toFixed(1)} Mbps`
                    : net.machineDetail
                      ? `Machine counters unavailable: ${net.machineDetail}`
                      : null,

                  net.latencyMs >= 0 ? `Latency ${Math.round(net.latencyMs)} ms` : null,
                  net.downMbps >= 0 ? `Link speed ${net.downMbps.toFixed(1)} Mbps` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : `Offline · ${net.detail}`
          }
        >
          {net.online ? <Wifi className="size-3" /> : <WifiOff className="size-3" />}
          {net.label}
        </span>
        <TitleClock />

        <div className="ml-1 flex items-center gap-1">
          <NotificationCenter />
          <button
            type="button"
            onClick={minimize}
            aria-label="Minimize FRIDAY"
            title="Minimize"
            className="friday-btn grid size-6 place-items-center rounded-ctl text-muted-foreground transition-colors hover:bg-primary/15 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Minus className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={close}
            aria-label="Close FRIDAY"
            title="Close"
            className="friday-btn grid size-6 place-items-center rounded-ctl text-muted-foreground transition-colors hover:bg-destructive hover:text-destructive-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
}
