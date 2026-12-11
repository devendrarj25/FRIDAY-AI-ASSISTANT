/**
 * FRIDAY · Settings → Updates (GitHub source)
 *
 * Connect FRIDAY to her own repository — public or private — so she can check for changes, download them and apply
 * them through the same backed-up, rollback-able pipelines already in electron/updater.cjs and github-sync.cjs. This
 * page is read-only toward GitHub (check / download / install). Push, commit, PR, branch and file-edit stay on
 * Friday Hub. The section itself lives in ./updates (one controller, six tabs); this file keeps the import path.
 */
import { UpdatesSection } from "@/components/friday/settings/updates/UpdatesSection";
import type { UpdatesTab } from "@/components/friday/settings/updates/UpdatesContext";

export function GithubUpdates({ initialTab }: { initialTab?: UpdatesTab }) {
  return <UpdatesSection {...(initialTab ? { initialTab } : {})} />;
}

export default GithubUpdates;
