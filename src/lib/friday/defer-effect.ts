import { onVisibleFrame } from "./frame-clock";

/**
 * Run work after the effect's synchronous turn.
 * A state update from an external read then happens on a later turn, which is
 * what a subscription or a fetch is for. The returned function cancels work
 * that has not started. A promise the work hands back that fails is taken here: a failed background read keeps
 * what the page already shows, and the page's own error state or Retry stays the way to see it.
 */
export function deferEffect(work: () => unknown): () => void {
  let cancelled = false;
  void Promise.resolve().then(() => {
    if (!cancelled) quietly(work());
  });
  return () => {
    cancelled = true;
  };
}

/** Takes the failure of a promise a background step hands back; anything else passes by. */
function quietly(result: unknown): void {
  if (result && typeof (result as PromiseLike<unknown>).then === "function") {
    Promise.resolve(result).catch(() => undefined);
  }
}

/** A hidden or covered window draws no frame; its work must not wait for one. */
const NO_FRAME_MS = 120;

/** Runs `work` once the frame that is being made now is on the screen (or soon, when no frame comes). */
export function afterFirstPaint(work: () => void): void {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    clearTimeout(late);
    work();
  };
  const late = setTimeout(run, NO_FRAME_MS);
  const stop = onVisibleFrame(() => {
    stop();
    setTimeout(run, 0);
  });
}

/**
 * Run several heavy reads one after another, `gapMs` apart, the first after the next paint, so four IPC-heavy
 * refreshes and four re-renders never land in one frame. A read whose data is younger than `freshMs` is skipped.
 * `schedule` is injectable for tests. The returned function cancels what has not started.
 */
export type StaggerStep = { run: () => unknown; lastAt?: () => number };
export function staggerEffects(
  steps: readonly StaggerStep[],
  opts: {
    gapMs?: number;
    freshMs?: number;
    now?: () => number;
    schedule?: (fn: () => void, ms: number) => unknown;
    cancel?: (handle: unknown) => void;
  } = {},
): () => void {
  const gap = opts.gapMs ?? 150;
  const fresh = opts.freshMs ?? 5000;
  const now = opts.now ?? (() => Date.now());
  const schedule = opts.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = opts.cancel ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let cancelled = false;
  const handles: unknown[] = [];
  steps.forEach((step, index) => {
    handles.push(
      schedule(
        () => {
          if (cancelled) return;
          const at = step.lastAt?.() ?? 0;
          if (at > 0 && now() - at < fresh) return;
          quietly(step.run());
        },
        gap * (index + 1),
      ),
    );
  });
  return () => {
    cancelled = true;
    for (const h of handles) cancel(h);
  };
}
