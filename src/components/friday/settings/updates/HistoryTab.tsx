/**
 * History and safety: every applied update with the way back to the data saved before it, the folder record and its
 * snapshots, what an update never touches, the log of this session, and Repair and remove.
 */
import { askConfirm } from "@/lib/friday/ask-owner";
import { Copy, GitBranch, History, RotateCcw, ShieldCheck, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { RepairAndRemove } from "@/components/friday/settings/RepairAndRemove";
import { PortableCopies } from "./PortableCopies";
import { KEPT_FOLDERS, when } from "./shared";
import { useUpdates } from "./UpdatesContext";

const mb = (bytes: number) => `${(bytes / 1048576).toFixed(bytes > 1e8 ? 0 : 1)} MB`;

export function HistoryTab() {
  const c = useUpdates();
  const { desktop, config, root } = c;
  const locked = c.blocked;
  const history = root.status?.record?.history ?? [];
  const snapshots = root.status?.snapshots ?? [];
  // Release and source-update copies; folder snapshots already have their own rows (Take back) below.
  const savedCopies = (root.status?.backups ?? []).filter((copy) => copy.kind !== "root-snapshot");
  const kindLabel: Record<string, string> = {
    "release-backup": "Release update",
    "import-backup": "Source update",
  };
  return (
    <div className="space-y-4">
      <HudPanel title="Update history" hint="Every applied update keeps a backup for rollback.">
        {config.history.length ? (
          <ul className="space-y-2 text-xs">
            {config.history.map((entry) => (
              <li key={`${entry.ref}-${entry.at}`} className="flex items-start gap-2">
                <History className="mt-0.5 size-3.5 text-accent" />
                <div className="min-w-0">
                  <p className="font-mono text-foreground">{entry.ref?.slice(0, 12)}</p>
                  <p className="text-muted-foreground">
                    {when(entry.at)} · {entry.applied} file(s) · {entry.areas?.join(", ") || "no areas"}
                  </p>
                  {entry.backup ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-1"
                      disabled={!desktop || locked}
                      onClick={() => c.restoreBackup(entry.backup)}
                    >
                      <RotateCcw className="size-4" /> Restore data from this backup
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title="No GitHub update has been applied yet"
            hint="Manual ZIP and folder imports stay available in Import & Build."
          />
        )}
      </HudPanel>

      <HudPanel
        title="Folder updates and snapshots"
        hint="The shared record of this folder (the app and npm run update:root write the same one), and the snapshots in backup/."
      >
        {!root.available ? (
          <EmptyState title="Desktop only" hint="The record is read by the FRIDAY desktop app." />
        ) : root.load === "loading" && !root.status ? (
          <LoadingState label="Reading the record…" rows={2} />
        ) : root.load === "error" && !root.status ? (
          <ErrorState
            title="The record could not be read"
            error={root.error}
            onRetry={() => void root.refresh()}
          />
        ) : history.length || snapshots.length ? (
          <div className="space-y-3 text-xs">
            {history.length ? (
              <ul className="space-y-1">
                {[...history].reverse().map((entry, at) => (
                  <li key={`${entry.updatedAt}-${at}`} className="text-muted-foreground">
                    <span className="text-foreground">{entry.updatedAt ? when(Date.parse(entry.updatedAt)) : "?"}</span>{" "}
                    · {entry.updatedBy === "in-app" ? "the app" : entry.updatedBy === "cmd" ? "npm run update:root" : entry.updatedBy || "unknown"}{" "}
                    · {entry.sourceCommit.slice(0, 12)} · {entry.branch}
                  </li>
                ))}
              </ul>
            ) : null}
            {snapshots.map((snap) => (
              <div
                key={snap.name}
                className="flex flex-wrap items-center justify-between gap-2 rounded-surface border border-border/60 p-3"
              >
                <div className="min-w-0">
                  <p className="break-all text-foreground">{snap.name}</p>
                  <p className="text-muted-foreground">
                    {snap.from.slice(0, 8)} → {snap.to.slice(0, 8) || "?"} · {snap.files} file(s), {mb(snap.bytes)}
                    {snap.undone ? " · taken back" : snap.finished ? "" : " · did not finish"}
                    {snap.hasPatch ? " · your edits saved as a patch" : ""}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!desktop || locked || snap.undone || !snap.finished}
                    title={snap.undone ? "Already taken back." : snap.finished ? undefined : "This run did not finish."}
                    onClick={async () => {
                      const yes = await askConfirm({
                        title: "Take this folder update back?",
                        lines: ["Your own files are kept."],
                        confirmLabel: "Take back",
                      });
                      if (yes) void root.undo(snap.name);
                    }}
                  >
                    <RotateCcw className="size-4" /> Take back
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!desktop || locked}
                    onClick={async () => {
                      const yes = await askConfirm({
                        title: "Delete this snapshot?",
                        lines: [snap.name, "It cannot be undone."],
                        confirmLabel: "Delete",
                        destructive: true,
                      });
                      if (yes) void root.removeSnapshot(snap.name);
                    }}
                  >
                    <Trash2 className="size-4" /> Delete snapshot
                  </Button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            title="No folder update yet"
            hint="After Update the folder, its record and its snapshot are listed here."
          />
        )}
      </HudPanel>

      <HudPanel
        title="Saved copies" icon={History}
        hint="Every kind of copy an update leaves, with the command that restores it from CMD (close FRIDAY first)."
      >
        {!root.available ? (
          <EmptyState title="Desktop only" hint="The copies are listed by the FRIDAY desktop app." />
        ) : root.load === "error" && !root.status ? (
          <ErrorState
            title="The saved copies could not be listed"
            error={root.error}
            onRetry={() => void root.refresh()}
          />
        ) : savedCopies.length || snapshots.length ? (
          <ul className="space-y-2 text-xs">
            {snapshots.map((snap) => (
              <li key={snap.name} className="rounded-surface border border-border/60 p-3">
                <p className="break-all text-foreground">backup/{snap.name}</p>
                <p className="text-muted-foreground">Folder update · restored with Take back above</p>
                <p className="mt-1 break-all font-mono text-muted-foreground">
                  npm run update:backups -- --restore "backup/{snap.name}"
                </p>
              </li>
            ))}
            {savedCopies.map((copy) => (
              <li key={copy.id} className="rounded-surface border border-border/60 p-3">
                <p className="break-all text-foreground">{copy.id}</p>
                <p className="text-muted-foreground">
                  {kindLabel[copy.kind] ?? copy.kind} · {copy.created ? when(Date.parse(copy.created)) : "date unknown"} · {copy.summary}
                </p>
                {copy.restorable ? (
                  <p className="mt-1 break-all font-mono text-muted-foreground">{copy.command}</p>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!desktop || locked || !copy.restorable}
                    onClick={() => c.restoreBackup(`${root.status?.root ?? ""}/${copy.id}`)}
                  >
                    <RotateCcw className="size-4" /> Restore data from this copy
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => navigator.clipboard?.writeText(copy.command)}
                  >
                    <Copy className="size-4" /> Copy command
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title="No saved copies yet"
            hint="An update saves a copy before it changes anything; it is listed here with the command that restores it."
          />
        )}
      </HudPanel>

      {c.portable ? <PortableCopies busy={locked} /> : null}

      <HudPanel
        title="Data safety"
        hint="user data under the FRIDAY folder is never destroyed by install, update, rollback or app-only uninstall."
      >
        <ul className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
          {KEPT_FOLDERS.map((name) => (
            <li key={name} className="flex gap-2">
              <ShieldCheck className="mt-0.5 size-3.5 text-accent" aria-hidden="true" /> {name}
            </li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => c.copyLog()}>
            <Copy className="size-4" /> Copy log
          </Button>
        </div>
        {c.attempts.length ? (
          <pre className="mt-2 max-h-40 overflow-auto rounded-surface border border-border/60 bg-background/40 p-2 text-data text-muted-foreground">
            {c.attempts.join("\n")}
          </pre>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">
            No update was started in this session. The log lists each attempt and its failure.
          </p>
        )}
      </HudPanel>

      <HudPanel title="Other ways to update" hint="Every route ends in the same backed-up importer.">
        <ul className="space-y-1.5 text-xs text-muted-foreground">
          <li className="flex gap-2">
            <GitBranch className="mt-0.5 size-3.5 text-accent" /> Import &amp; Build — upload a ZIP,
            a folder, loose files or a Git archive URL, review the diff, then apply.
          </li>
          <li className="flex gap-2">
            <GitBranch className="mt-0.5 size-3.5 text-accent" /> Import &amp; Build → Build — after
            applying, rebuild the Windows EXE and install it over the current one; your workspace,
            downloads and data stay untouched.
          </li>
          <li className="flex gap-2">
            <GitBranch className="mt-0.5 size-3.5 text-accent" /> Self-management — FRIDAY scans her
            own tree, decides hot-reload / restart / rebuild and asks before applying.
          </li>
        </ul>
      </HudPanel>

      <RepairAndRemove />
    </div>
  );
}
