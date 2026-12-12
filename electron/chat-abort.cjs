"use strict";

/**
 * Remembers which chat turns the owner stopped, so a Stop that arrives before the kernel socket exists (kernel wait,
 * model sync, model resolve, cold local load) still ends the turn instead of being lost. The set is bounded, holds
 * ids only (no prompt, no text), and an id is dropped when its turn ends.
 *
 * A turn that runs more than one model at once names its sockets after the turn: `<id>-h<n>` (route executor legs)
 * and `<id>-multi`, `<id>-multi-<n>` (multi-model collaboration legs). Stopping the turn stops every leg.
 */

const DEFAULT_CAP = 64;

function legOf(rootId, id) {
  if (typeof rootId !== "string" || !rootId || typeof id !== "string") return false;
  if (id === rootId) return true;
  return (
    id.startsWith(`${rootId}-h`) || id === `${rootId}-multi` || id.startsWith(`${rootId}-multi-`)
  );
}

function createChatAbortRegistry(cap = DEFAULT_CAP) {
  const aborted = new Set();
  return {
    /** Records a stopped turn. Oldest ids fall out past the cap. */
    abort(requestId) {
      if (typeof requestId !== "string" || !requestId) return;
      aborted.delete(requestId);
      aborted.add(requestId);
      while (aborted.size > cap) aborted.delete(aborted.values().next().value);
    },
    /** True for the stopped turn itself and for any of its legs. */
    isAborted(requestId) {
      if (typeof requestId !== "string" || !requestId || !aborted.size) return false;
      for (const root of aborted) if (legOf(root, requestId)) return true;
      return false;
    },
    /** A turn that ends (or starts again under the same id) is no longer remembered. */
    forget(requestId) {
      aborted.delete(requestId);
    },
    size: () => aborted.size,
  };
}

module.exports = { createChatAbortRegistry, legOf };
