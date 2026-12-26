import { useState } from "react";
import { FolderSearch } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { iconForTitle } from "@/components/friday/button-icons";
import { EmptyState, LoadingState, ToggleRow } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import {
  desktopApi,
  type InstallerAdoptItem,
  type InstallerAdoptResult,
  type InstallerCatalogRow,
} from "@/lib/friday/desktop";
import { preferences } from "@/lib/friday/preferences";
import { useInstallerCatalog } from "@/lib/friday/use-installer-catalog";
import { usePreferences } from "@/lib/friday/use-preferences";

const adoptWords: Record<InstallerAdoptItem["result"], string> = {
  adopted: "Copied into your FRIDAY folder",
  "in-place": "Already in your FRIDAY folder",
  skipped: "Left as it is",
};

/** The icon HudPanel would give the "Local builds" title, so this header matches every panel's. */
const LocalBuildsIcon = iconForTitle("Local builds");

/** Models a build made on this PC already holds: found, switched on or off, and copied in on request. */
export function LocalBuildsPanel() {
  const catalog = useInstallerCatalog();
  const prefs = usePreferences();
  const on = prefs.toggles["installUseLocalBuilds"] !== false;
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<InstallerAdoptResult | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);

  const adoptBridge = desktopApi()?.adoptLocalBuilds;
  const found = ((catalog.catalog?.rows ?? []) as InstallerCatalogRow[]).filter(
    (row) => row.localSource,
  );

  const adopt = async () => {
    if (!adoptBridge || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const out = await adoptBridge();
      setReply(out);
      if (out.ok) {
        const copied = (out.items ?? []).filter((item) => item.result === "adopted").length;
        toast[copied ? "success" : "message"](
          copied ? `${copied} item(s) copied from a local build` : "Nothing new to copy",
        );
      } else {
        setFailure(out.error || "Some items could not be copied.");
      }
    } catch (error) {
      setFailure(String((error as Error)?.message || error));
    } finally {
      setBusy(false);
      void catalog.load();
    }
  };

  // The setting reaches the main process first, so the list read afterwards already follows it (a build switched
  // off drops its "Found on this PC" rows at once, not at the next poll).
  const switchLocalBuilds = async () => {
    if (switching) return;
    setSwitching(true);
    try {
      preferences.setToggle("installUseLocalBuilds", !on);
      await preferences.flush();
    } finally {
      setSwitching(false);
      void catalog.load();
    }
  };

  let body;
  if (catalog.offline) {
    body = (
      <EmptyState
        title="Local builds are available in the desktop app."
        hint="This preview has no access to the files on this PC."
      />
    );
  } else if (catalog.error && !catalog.catalog) {
    body = (
      <ErrorState
        title="The list of local builds could not be read"
        error={catalog.error}
        onRetry={() => void catalog.load()}
      />
    );
  } else if (!catalog.loaded) {
    body = <LoadingState label="Looking for local builds…" rows={2} />;
  } else if (!found.length) {
    body = (
      <EmptyState
        icon={FolderSearch}
        title="No local build found on this PC."
        hint="A build made with the build script on this PC shows up here, and FRIDAY then uses it before it downloads anything."
      />
    );
  } else {
    body = (
      <ul className="space-y-1.5" aria-label="Models found in a local build">
        {found.map((row) => (
          <li
            key={row.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-ctl border border-border/60 px-3 py-2 text-sm"
          >
            <span className="min-w-0 truncate text-foreground">{row.name}</span>
            <span className="text-meta text-muted-foreground" title={row.localSource?.dir}>
              Found on this PC (from a local build)
            </span>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section
      aria-label="Local builds"
      className="space-y-3 rounded-surface border border-border/60 bg-muted/20 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* The same section header as every panel on this page: HudPanel's title icon (else its signal dot) and title. */}
        <div className="flex min-w-0 items-center gap-2">
          {LocalBuildsIcon ? (
            <LocalBuildsIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
          ) : (
            <span className="size-1.5 shrink-0 rounded-full bg-primary shadow-[0_0_10px_2px_var(--color-primary)]" />
          )}
          <h2 className="label-xs friday-panel-title glow-text truncate text-primary">
            Local builds
          </h2>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={!on || busy || catalog.offline || !adoptBridge}
          aria-busy={busy}
          aria-label="Use local builds: copy verified models from a build on this PC"
          onClick={() => adopt()}
        >
          <FolderSearch className="size-4" /> {busy ? "Copying…" : "Use local builds"}
        </Button>
      </div>
      <ToggleRow
        label="Look for local builds before downloading"
        hint="Only files that match their checksum are used, and nothing already in your FRIDAY folder is replaced."
        on={on}
        onToggle={() => void switchLocalBuilds()}
      />
      {body}
      {failure ? (
        <ErrorState
          title="Local builds could not be used"
          error={failure}
          onRetry={() => void adopt()}
        />
      ) : null}
      {reply?.off ? (
        <p role="status" className="text-meta text-muted-foreground">
          Local builds are switched off.
        </p>
      ) : reply?.items?.length ? (
        <ul role="status" aria-label="What was copied" className="space-y-1 text-meta">
          {reply.items.map((item) => (
            <li key={`${item.origin}|${item.id}`} className="text-muted-foreground">
              <span className="text-foreground">{item.id}</span>: {adoptWords[item.result]}
              {item.result === "skipped" && item.reason ? ` (${item.reason})` : ""}
            </li>
          ))}
        </ul>
      ) : null}
      {(reply?.swept?.length ?? 0) > 0 ? (
        <p role="status" className="text-meta text-muted-foreground">
          Cleaned up {reply?.swept?.length} partly copied file(s) left by an earlier try.
        </p>
      ) : null}
    </section>
  );
}
