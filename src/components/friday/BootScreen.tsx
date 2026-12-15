/**
 * FRIDAY boot screen: the one thing on screen while FRIDAY starts.
 *
 * It shows the FRIDAY mark, says why this start is a start (the first one, a restart, a start with Windows, or a
 * normal one), and shows the real work: a bar that follows the stages the main process finishes
 * (electron/boot-plan.cjs), the stage being worked on, and every stage of the plan with its state, its live detail
 * and its clock, in two groups (essential, then background). The list is there the moment the screen mounts (the
 * default plan, every stage waiting) and goes live when the main process answers. On a wide window the brand and the
 * bar are on the left and the list on the right; on a narrow one they stack. It follows the window: no fixed card
 * width, and the list is as tall as the screen allows. It leaves when FRIDAY reports ready, not after a fixed time,
 * and never in the browser preview. Opening the window again while FRIDAY runs in the tray does not show it: the page
 * is still alive.
 *
 * Drawing is cheap on purpose: the bar is one transformed element moved by a frame loop that eases toward the real
 * target (never backwards, always creeping so it never looks stuck), nothing blurs the page behind it, and the
 * clocks tick once a second in the store. A small PC (tier T0) or a reduced-motion setting gets no endless
 * decorative motion: the mark and the working icons stand still.
 */
import { useEffect, useRef, useState } from "react";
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
import {
  bootIsLean,
  groupStages,
  type StageRow,
  type StageState,
} from "@/lib/friday/boot-progress";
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

/** What a screen reader hears for a state (the icon alone says nothing). */
const WORDS: Record<StageState, string> = {
  done: "Done",
  warn: "Needs attention",
  missing: "Missing",
  active: "Working",
  waiting: "Waiting",
  skipped: "Skipped",
};

const ENDED = new Set<StageState>(["done", "warn", "missing", "skipped"]);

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

/** One stage of the plan: its state, its label, its live detail and its clock (the seconds it has been working, or took). */
function StageItem({ stage, now, lean }: { stage: StageRow; now: number; lean: boolean }) {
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
      data-stage={stage.id}
      data-state={stage.state}
      className={cn(
        "flex items-center gap-2 py-0.5 text-meta",
        stage.state === "skipped" || stage.state === "waiting"
          ? "text-muted-foreground/70"
          : "text-foreground",
      )}
    >
      <Icon
        className={cn(
          "size-3.5 shrink-0",
          TONES[stage.state],
          stage.state === "active" && !lean && "animate-spin",
        )}
        aria-hidden="true"
      />
      <span className="sr-only">{WORDS[stage.state]}: </span>
      <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:gap-2">
        <span className="truncate sm:max-w-[60%] sm:shrink-0">{stage.label}</span>
        {why ? (
          <span
            className={cn(
              "min-w-0 truncate text-muted-foreground sm:flex-1",
              stage.state === "missing" && "text-destructive",
              stage.state === "warn" && "text-warning",
            )}
            title={why}
          >
            {why}
          </span>
        ) : null}
      </div>
      {clock ? (
        <span className="shrink-0 font-mono tabular-nums text-muted-foreground">{clock}</span>
      ) : null}
    </li>
  );
}

/** A group of the plan (essential or background) with its heading and how many of its stages have ended. */
function StageGroup({
  title,
  rows,
  now,
  lean,
  testId,
}: {
  title: string;
  rows: StageRow[];
  now: number;
  lean: boolean;
  testId?: string;
}) {
  if (!rows.length) return null;
  const ended = rows.filter((row) => ENDED.has(row.state)).length;
  return (
    <div>
      <h2 className="flex items-center justify-between font-mono text-xs uppercase tracking-wider text-muted-foreground">
        <span>{title}</span>
        <span className="tabular-nums" data-testid={testId}>
          {ended} of {rows.length}
        </span>
      </h2>
      <ul className="mt-1">
        {rows.map((stage) => (
          <StageItem key={stage.id} stage={stage} now={now} lean={lean} />
        ))}
      </ul>
    </div>
  );
}

/** Facts about this window that do not change while the screen is up: the core count and the motion setting. */
function readWindowFacts() {
  return {
    cores: typeof navigator === "undefined" ? undefined : navigator.hardwareConcurrency,
    reduced:
      typeof window !== "undefined" &&
      (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false),
  };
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
  const [facts] = useState(readWindowFacts);
  useSplashHandoff();
  const { bar, label, track } = useSmoothBar(!done);
  if (done) return null;

  const lean = bootIsLean(plan?.tier, facts.cores, facts.reduced);
  const title = plan?.title ?? "Starting FRIDAY";
  const detail = plan?.detail ?? "Loading everything she needs.";
  const notReady = progress.ready && !progress.readyOk;
  const { essential, background } = groupStages(progress.stages);
  const quiet = !progress.ready && quietMs >= QUIET_MS;
  const detailLine = quiet
    ? `Still working on ${progress.currentLabel.toLowerCase()} (${seconds(quietMs)})`
    : progress.currentDetail;

  return (
    <div
      className={cn(
        "fixed inset-0 z-50 overflow-y-auto bg-background transition-opacity duration-200",
        leaving ? "opacity-0" : "opacity-100",
      )}
      role="status"
      aria-live="polite"
      aria-busy={!progress.ready}
    >
      {/* Nothing to see: the strip is hidden under this screen, so its drag and its two buttons are kept here. */}
      <WindowHitAreas />
      <div className="mx-auto grid min-h-full w-full max-w-6xl content-center gap-5 px-5 pb-5 pt-10 sm:px-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:items-center lg:gap-14">
        <section className="min-w-0 text-center">
          <FridayOrb
            size={120}
            live
            still={lean}
            className="mx-auto [@media(max-height:560px)]:hidden"
          />
          <p className="mt-[18px] font-display text-[2.125rem] font-bold tracking-[0.3em] text-primary glow-text [@media(max-height:560px)]:mt-0">
            FRIDAY
          </p>
          <p className="mt-2.5 text-[0.9375rem] font-medium text-foreground">{title}</p>
          <p className="mt-1 text-meta text-muted-foreground">{detail}</p>

          <div className="mx-auto mt-5 w-full max-w-sm sm:max-w-md">
            <div
              ref={track}
              className="h-[5px] w-full overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={0}
              aria-label="FRIDAY start-up progress"
            >
              <div
                ref={bar}
                className="h-full w-full origin-left rounded-full bg-primary will-change-transform"
                style={{ transform: "scaleX(0.02)" }}
              />
            </div>
            <div className="mt-2 flex items-center justify-between font-mono text-xs text-muted-foreground">
              <span className="truncate text-foreground">
                {retrying ? "Trying again…" : progress.currentLabel}
                {progress.concurrent > 1 ? ` +${progress.concurrent - 1} more` : ""}
              </span>
              <span className="shrink-0 pl-3 tabular-nums">
                <span ref={label}>0%</span> · {seconds(sinceStartMs)}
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

          {notReady ? (
            <p className="mt-4 text-meta text-warning">
              FRIDAY started, but not everything is ready: {progress.blockers}
            </p>
          ) : null}
          {gate === "stuck" || notReady ? (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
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
        </section>

        <section
          aria-label="Start-up steps"
          aria-live="off"
          className="min-w-0 space-y-3 lg:max-h-[min(86vh,46rem)] lg:overflow-y-auto lg:pr-2"
        >
          <StageGroup title="Essential" rows={essential} now={now} lean={lean} />
          <StageGroup
            title="Background"
            rows={background}
            now={now}
            lean={lean}
            testId="boot-background"
          />
        </section>
      </div>
    </div>
  );
}
