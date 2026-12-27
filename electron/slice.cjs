/**
 * Slicing: long main-process work that gives the event loop back on a time budget.
 *
 * Windows calls a window "Not Responding" when the thread that owns it does not read its messages for about five
 * seconds, and the Electron main thread is that thread. A scan, a hash or a rebuild that walks thousands of files in
 * one go keeps it for as long as the walk lasts. Work written as a generator yields at every natural step (one folder,
 * one file, one record); `drain` runs it to the end in place, exactly as before, and `runSliced` runs it in short
 * slices, handing the loop back (a `setImmediate`, so pending I/O and window messages run first) whenever a slice has
 * used up its budget. One body of code serves both callers, so the sliced and the in-place answers cannot drift apart.
 */

/** About half a frame: the longest a slice runs before it hands the loop back. */
const DEFAULT_BUDGET_MS = 8;

const hrNow = () => performance.now();

/** One turn of the event loop. `setImmediate` lets pending I/O and window messages run before the work resumes. */
function yieldToLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Resolves when the caller may start a program: one start in a turn of the loop. The system makes a new process while
 * the caller waits (several milliseconds, more with a virus scanner), so a dozen version checks started in one go are a
 * visible stop of the window; one by one they still run side by side.
 */
let lastStart = Promise.resolve();
function turnToStart() {
  lastStart = lastStart.then(yieldToLoop);
  return lastStart;
}

/**
 * A time budget shared by whatever runs inside one slicer. `check()` is `null` while the slice still has time, and
 * otherwise a promise that resolves after the loop has had a turn (and a new slice has begun). `now` and `yieldFn`
 * are injectable, so a test needs no real clock and no real waiting.
 */
function createSlicer({ budgetMs = DEFAULT_BUDGET_MS, now = hrNow, yieldFn = yieldToLoop } = {}) {
  let started = now();
  const slicer = {
    budgetMs,
    yields: 0,
    check() {
      if (now() - started < budgetMs) return null;
      slicer.yields += 1;
      return Promise.resolve(yieldFn()).then(() => {
        started = now();
      });
    },
  };
  return slicer;
}

/** Runs a step generator to its end in place and returns its result: the caller that cannot wait. */
function drain(steps) {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/**
 * Runs a step generator in slices and resolves with its result. Every `yield` in the generator is a place where the
 * loop may be handed back; a thrown error rejects. Pass `slicer` to share one budget across several calls.
 */
async function runSliced(steps, { slicer = createSlicer() } = {}) {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    const wait = slicer.check();
    if (wait) await wait;
  }
}

/** `items.forEach(fn)` in slices: `fn(item, index)` runs for every item, the loop is handed back on the budget. */
async function sliceEach(items, fn, { slicer = createSlicer() } = {}) {
  let index = 0;
  for (const item of items) {
    fn(item, index);
    index += 1;
    const wait = slicer.check();
    if (wait) await wait;
  }
}

module.exports = {
  DEFAULT_BUDGET_MS,
  yieldToLoop,
  turnToStart,
  createSlicer,
  drain,
  runSliced,
  sliceEach,
};
