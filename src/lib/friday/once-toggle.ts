/**
 * One click in flight at a time. While the voice engine is still loading, the title strip's switch is drawn from the
 * saved mode; a second click during that load must not toggle back, so it is ignored until the first one is done.
 */
export function createOnceToggle(run: () => Promise<unknown>): () => void {
  let pending: Promise<void> | null = null;
  return () => {
    if (pending) return;
    pending = run()
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        pending = null;
      });
  };
}
