import { useCallback, useEffect, useState } from "react";
import { deferEffect } from "@/lib/friday/defer-effect";
import { Loader2, Play, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Panel, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  dispatchHubWorkflow,
  hubReposAvailable,
  listHubConnections,
  listHubReleases,
  listHubWorkflows,
  type HubRelease,
  type HubWorkflow,
} from "@/lib/friday/hub-repos";

/**
 * Releases + workflow_dispatch for the Hub-selected repo.
 * FRIDAY's own Official Release train stays in ReleaseControls when self is selected.
 */
export function HubRepoActions() {
  const desktop = hubReposAvailable();
  const [workflows, setWorkflows] = useState<HubWorkflow[]>([]);
  const [releases, setReleases] = useState<HubRelease[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [ref, setRef] = useState("main");
  const [confirmWrite, setConfirmWrite] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);

  const refresh = useCallback(async () => {
    let read;
    try {
      read = await Promise.all([listHubWorkflows(), listHubReleases(), listHubConnections()]);
    } catch {
      setProblems(["The repository could not be read."]);
      return;
    }
    const [wf, rel, listed] = read;
    // The same reason for both reads (a rate limit) is said once, here in the panel.
    setProblems([
      ...new Set([
        ...(wf.ok ? [] : [wf.error || "Could not list workflows."]),
        ...(rel.ok ? [] : [rel.error || "Could not list releases."]),
      ]),
    ]);
    const selected =
      (listed.connections ?? []).find((conn) => conn.id === listed.selectedId) ||
      (listed.connections ?? [])[0];
    if (selected?.defaultBranch) setRef(selected.defaultBranch);
    if (wf.ok) {
      const role = selected?.role || "self";
      setWorkflows(
        (wf.workflows ?? []).filter((workflow) => {
          if (role !== "self") return true;
          const file = String(workflow.path || "").replace(/\\/g, "/");
          return !/(^|\/)release\.yml$/i.test(file) && !/(^|\/)test-build\.yml$/i.test(file);
        }),
      );
    }
    if (rel.ok) setReleases(rel.releases ?? []);
  }, []);

  useEffect(() => {
    if (!desktop) return;
    return deferEffect(() => {
      refresh().catch(() => undefined);
    });
  }, [desktop, refresh]);

  if (!desktop) return null;

  return (
    <Panel title="Selected repo · Actions &amp; releases" hint="workflow_dispatch · never silent">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={ref}
            onChange={(event) => setRef(event.target.value)}
            placeholder="ref (branch or tag)"
            className="h-8 w-40 text-meta"
          />
          <label className="flex items-center gap-2 text-meta text-muted-foreground">
            <input
              type="checkbox"
              checked={confirmWrite}
              onChange={(event) => setConfirmWrite(event.target.checked)}
            />
            I confirm this dispatch
          </label>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy !== null}
            onClick={() =>
              (async () => {
                setBusy("refresh");
                try {
                  await refresh();
                } finally {
                  setBusy(null);
                }
              })()
            }
          >
            <RefreshCw className={busy === "refresh" ? "size-3.5 animate-spin" : "size-3.5"} />
            Refresh
          </Button>
        </div>

        {problems.length ? (
          <div role="status" className="space-y-1 text-meta text-warning">
            {problems.map((problem) => (
              <p key={problem}>{problem}</p>
            ))}
            <p className="text-muted-foreground">
              Refresh tries again. A token is added with the repository above.
            </p>
          </div>
        ) : null}
        {workflows.length ? (
          workflows.map((workflow) => (
            <div
              key={workflow.id}
              className="flex flex-wrap items-center gap-2 rounded-ctl border border-border/60 p-2"
            >
              <span className="text-xs text-foreground">{workflow.name}</span>
              <span className="text-meta text-muted-foreground">{workflow.path}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null || !confirmWrite}
                onClick={() =>
                  (async () => {
                    setBusy(String(workflow.id));
                    try {
                      const result = await dispatchHubWorkflow(workflow.id, ref.trim() || "main");
                      setConfirmWrite(false);
                      if (!result.ok) toast.error(result.error || "Dispatch failed.");
                      else toast.success(`Dispatched ${workflow.name}`);
                    } finally {
                      setBusy(null);
                    }
                  })()
                }
              >
                {busy === String(workflow.id) ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Play className="size-3.5" />
                )}
                Dispatch
              </Button>
            </div>
          ))
        ) : (
          <p className="text-xs text-muted-foreground" hidden={problems.length > 0}>
            No active workflows reported for this repository (token may be required).
          </p>
        )}

        <div className="space-y-1">
          {(releases ?? []).slice(0, 8).map((release) => (
            <p key={release.tag} className="text-meta text-muted-foreground">
              {release.tag} · {release.name}
              {release.prerelease ? " · prerelease" : ""}
            </p>
          ))}
          {!releases.length ? <StatusPill label="no releases listed" tone="muted" /> : null}
        </div>
      </div>
    </Panel>
  );
}
