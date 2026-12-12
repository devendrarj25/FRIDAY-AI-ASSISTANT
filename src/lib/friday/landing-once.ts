import { resolveLandingPath } from "@/lib/friday/navigation";

export const LANDING_APPLIED_KEY = "friday.landing.applied";

type LandingDeps = {
  /** Resolves with the saved preferences once they have been read from disk. */
  hydrate: () => Promise<{ fields: Record<string, string> }>;
  storage: Pick<Storage, "getItem" | "setItem">;
  /** The page being shown right now (read when the preferences arrive, not when asked). */
  currentPath: () => string;
  go: (to: string) => void;
  /** False once the owner of this effect has gone away. */
  alive?: () => boolean;
};

/**
 * Open the saved landing page once per session, after the saved preferences have arrived. It never moves the owner
 * when they have already left the home page while the preferences loaded, and never runs twice.
 */
export async function applyLandingOnce(deps: LandingDeps): Promise<void> {
  if (deps.storage.getItem(LANDING_APPLIED_KEY)) return;
  const loaded = await deps.hydrate();
  if (deps.alive && !deps.alive()) return;
  if (deps.storage.getItem(LANDING_APPLIED_KEY)) return;
  deps.storage.setItem(LANDING_APPLIED_KEY, "1");
  const dest = resolveLandingPath(loaded.fields["landingPage"]);
  const here = deps.currentPath();
  if (dest && dest !== here && here === "/") deps.go(dest);
}
