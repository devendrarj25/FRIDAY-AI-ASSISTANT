/** The filters of the Runtimes tab and the order of its rows. Pure. */
import type { RuntimeRow } from "./RuntimesPanel";

export type RuntimeShow = "all" | "updates" | "installed" | "missing";

export const RUNTIME_SHOWS: Readonly<Record<RuntimeShow, (rt: RuntimeRow) => boolean>> = {
  all: () => true,
  updates: (rt) => rt.outdated,
  installed: (rt) => rt.installed !== null,
  missing: (rt) => rt.installed === null,
};

/** The rows of one filter: what has an update first, then what is installed, each in the order of the catalogue. Pure. */
export function runtimesShown(runtimes: readonly RuntimeRow[], show: RuntimeShow): RuntimeRow[] {
  const weight = (rt: RuntimeRow) => (rt.outdated ? 0 : rt.installed !== null ? 1 : 2);
  return runtimes.filter(RUNTIME_SHOWS[show]).sort((a, b) => weight(a) - weight(b));
}
