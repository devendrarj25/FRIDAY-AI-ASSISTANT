/**
 * FRIDAY boot screen: the one thing on screen while FRIDAY starts.
 *
 * It sits in the middle of the window with the FRIDAY mark, says why this start is a start (the first one, a restart,
 * a start with Windows, or a normal one), and shows the real work: a bar that follows the stages the main process
 * finishes (electron/boot-plan.cjs), the stage being worked on, and a short list of every stage with its state.
 * It leaves when FRIDAY reports ready, not after a fixed time, and never in the browser preview. Opening the window
 * again while FRIDAY runs in the tray does not show it: the page is still alive.
 *
 * Drawing is cheap on purpose: the bar is one transformed element moved by a frame loop that eases toward the real
 * target (never backwards, always creeping so it never looks stuck), nothing blurs the page behind it, and the
 * clocks tick once a second in the store.
 */
import { useEffect, useRef } from "react";
import {
  CheckCircle2,
  CircleAlert,
  CircleDashed,
  LoaderCircle,
  MinusCircle,
  XCircle,
} from "lucide-react";
import { FridayOrb } from "@/components/friday/FridayOrb";
import { WindowHitAreas } from "@/components/friday/WindowHitAreas";
import { bootTarget, desktopApi, useBootSequence } from "@/lib/friday/desktop";
import { onVisibleFrame } from "@/lib/friday/frame-clock";
import type { StageState } from "@/lib/friday/boot-progress";
import { cn } from "@/lib/utils";

const ICONS: Record<StageState, typeof CheckCircle2> = {
  done: CheckCircle2,
  warn: CircleAlert,
  missing: XCircle,
  active: LoaderCircle,
  waiting: CircleDashed,
  skipped: MinusCircle,
};

const TONES: Record<StageState, string> = {
  done: "text-success",
  warn: "text-warning",
  missing: "text-destructive",
  active: "text-primary",
  waiting: "text-muted-foreground/60",
  skipped: "text-muted-foreground/60",
};

const seconds = (ms: number) => `${Math.floor(ms / 1000)}s`;
/** A step's own time: tenths under ten seconds, whole seconds after. */
const took = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : seconds(ms));
/** After this long without a report the line says FRIDAY is still working, so the screen never looks frozen. */
const QUIET_MS = 4000;

/**
 * The bar: one element, moved every frame. It eases toward the store's target (the finished stages plus the easing
 * inside the stage being worked on), never goes backwards, and the buffered steps that arrive together while the
 * window loads are played out as a short run instead of one jump.
 */
function useSmoothBar(active: boolean) {
  const bar = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const track = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let shown = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(250, now - last);
      last = now;
      const target = bootTarget();
      if (target > shown) {
        // Ease (about 0.25 s to the next report) with a floor of 12 points a second so a long catch-up still moves.
        const eased = shown + (target - shown) * (1 - Math.exp(-dt / 250));
        shown = reduce ? target : Math.min(target, Math.max(eased, shown + (dt / 1000) * 12));
      }
      if (bar.current) bar.current.style.transform = `scaleX(${Math.max(0.02, shown / 100)})`;
      const whole = Math.round(shown);
      if (label.current && label.current.textContent !== `${whole}%`) {
        label.current.textContent = `${whole}%`;
        track.current?.setAttribute("aria-valuenow", String(whole));
      }
    };
    // The shared frame clock: nothing is drawn while the window is minimised or covered, and the bar catches up on
    // the first visible frame.
    return onVisibleFrame(tick);
  }, [active]);
  return { bar, label, track };
}

/** The static splash in index.html is replaced as soon as the real screen (or the app) is on screen. */
function useSplashHandoff() {
  useEffect(() => {
    const splash = document.getElementById("friday-splash");
    if (!splash) return;
    splash.classList.add("friday-splash-out");
    const timer = setTimeout(() => splash.remove(), 220);
    return () => clearTimeout(timer);
  }, []);
}

export function BootScreen() {
  const {
    plan,
    progress,
    nowMs: now,
    sinceStartMs,
    quietMs,
    retrying,
    gate,
    done,
    leaving,
    dismiss,
    retry,
  } = useBootSequence();
  useSplashHandoff();
  const { bar, label, track } = useSmoothBar(!done && Boolean(progress));
  if (done) return null;

  const title = plan?.title ?? "Starting FRIDAY";
  const detail = plan?.detail ?? "Loading everything she needs.";
  const notReady = progress?.ready && !progress.readyOk;
  // The background stages carry on after "FRIDAY ready" and are one small line, not rows of the list.
  const listed = progress ? progress.stages.filter((stage) => !stage.background) : [];
  const working = listed.filter((stage) => stage.state === "active");
  const quiet = Boolean(progress && !progress.ready && quietMs >= QUIET_MS);
  const detailLine = quiet
    ? `Still working on ${progress?.currentLabel.toLowerCase()} (${seconds(quietMs)})`
    : progress?.currentDetail;

  return (
    <div
      className={cn(
        "fixed inset-0 z-50 grid place-items-center bg-background transition-opacity duration-200",
        leaving ? "opacity-0" : "opacity-100",
      )}
      role="status"
      aria-live="polite"
      aria-busy={!progress?.ready}
    >
      {/* Nothing to see: the strip is hidden under this screen, so its drag and its two buttons are kept here. */}
      <WindowHitAreas />
      <div className="w-full max-w-md px-6 text-center">
        <FridayOrb size={120} live className="mx-auto" />
        <p className="mt-[18px] font-display text-[2.125rem] font-bold tracking-[0.3em] text-primary glow-text">
          FRIDAY
        </p>
        <p className="mt-2.5 text-[0.9375rem] font-medium text-foreground">{title}</p>
        <p className="mt-1 text-meta text-muted-foreground">{detail}</p>

        <div className="mt-5">
          <div
            ref={track}
            className="mx-auto h-[5px] w-[300px] max-w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress ? 0 : undefined}
            aria-label="FRIDAY start-up progress"
          >
            {progress ? (
              <div
                ref={bar}
                className="h-full w-full origin-left rounded-full bg-primary will-change-transform"
                style={{ transform: "scaleX(0.02)" }}
              />
            ) : (
              <div className="friday-boot-indeterminate h-full w-1/3 rounded-full bg-primary" />
            )}
          </div>
          <div className="mt-2 flex items-center justify-between font-mono text-xs text-muted-foreground">
            <span className="truncate text-foreground">
              {retrying ? "Trying again…" : (progress?.currentLabel ?? "Initializing…")}
              {progress && progress.concurrent > 1 ? ` +${progress.concurrent - 1} more` : ""}
            </span>
            <span className="shrink-0 pl-3 tabular-nums">
              <span ref={label}>{progress ? "0%" : ""}</span> · {seconds(sinceStartMs)}
            </span>
          </div>
          {detailLine ? (
            <p
              className="mt-1 truncate text-left text-meta text-muted-foreground"
              title={detailLine}
            >
              {detailLine}
            </p>
          ) : null}
        </div>

        {progress ? (
          <ul className="mt-4 max-h-56 space-y-1 overflow-y-auto text-left">
            {listed.map((stage) => {
              const Icon = ICONS[stage.state];
              const clock =
                stage.state === "active" && stage.startedAt
                  ? seconds(Math.max(0, now - stage.startedAt))
                  : stage.ms !== undefined && stage.ms >= 100
                    ? took(stage.ms)
                    : "";
              const why =
                stage.detail &&
                (stage.state === "missing" ||
                  stage.state === "warn" ||
                  stage.state === "active" ||
                  stage.state === "skipped")
                  ? stage.detail
                  : "";
              return (
                <li
                  key={stage.id}
                  className={cn(
                    "text-meta",
                    stage.state === "skipped" || stage.state === "waiting"
                      ? "text-muted-foreground/70"
                      : "text-foreground",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <Icon
                      className={cn(
                        "size-3.5 shrink-0",
                        TONES[stage.state],
                        stage.state === "active" && "animate-spin",
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate">{stage.label}</span>
                    {clock ? (
                      <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                        {clock}
                      </span>
                    ) : null}
                  </div>
                  {why ? (
                    <p
                      className={cn(
                        "truncate pl-[22px] text-muted-foreground",
                        stage.state === "missing" && "text-destructive",
                        stage.state === "warn" && "text-warning",
                      )}
                      title={why}
                    >
                      {why}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {progress && progress.backgroundTotal > 0 ? (
          <p
            className="mt-2 text-left font-mono text-xs text-muted-foreground"
            data-testid="boot-background"
          >
            Background: {progress.backgroundDone} of {progress.backgroundTotal}
            {progress.backgroundActive ? ` · ${progress.backgroundActive}` : ""}
          </p>
        ) : null}
        {working.length > 1 ? (
          <p className="mt-2 text-left text-meta text-muted-foreground">
            {working.length} parts start together.
          </p>
        ) : null}

        {notReady ? (
          <p className="mt-4 text-meta text-warning">
            FRIDAY started, but not everything is ready: {progress?.blockers}
          </p>
        ) : null}
        {gate === "stuck" || notReady ? (
          <div className="mt-4 flex items-center justify-center gap-2">
            {notReady ? (
              <button
                type="button"
                onClick={retry}
                disabled={retrying}
                className="rounded-md border border-border px-3 py-1.5 text-meta text-foreground hover:bg-muted disabled:opacity-60"
              >
                Retry
              </button>
            ) : null}
            <button
              type="button"
              onClick={() =>
                void (
                  desktopApi() as unknown as { openBootLogs?: () => Promise<unknown> } | undefined
                )?.openBootLogs?.()
              }
              className="rounded-md border border-border px-3 py-1.5 text-meta text-foreground hover:bg-muted"
            >
              Open logs
            </button>
            <button
              type="button"
              onClick={dismiss}
              className="rounded-md border border-border px-3 py-1.5 text-meta text-foreground hover:bg-muted"
            >
              {notReady ? "Continue" : "Taking longer than usual: continue anyway"}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
