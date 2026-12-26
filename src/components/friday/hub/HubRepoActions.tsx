/**
 * The workflows and releases of the chosen repository. FRIDAY's own official release stays in ReleaseControls above, so
 * its two workflows are not offered a second time here. What went wrong while reading is said here, with Retry.
 */
import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Loader2, Play, RotateCcw, Rocket, Workflow } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { askConfirm } from "@/lib/friday/ask-owner";
import { deferEffect } from "@/lib/friday/defer-effect";
import {
  dispatchHubWorkflow,
  listHubReleases,
  listHubWorkflows,
  type HubConnection,
  type HubRelease,
  type HubWorkflow,
} from "@/lib/friday/hub-repos";

const when = (at?: number) => (at ? new Date(at).toLocaleDateString() : "—");

export function HubRepoActions({ repo, turn }: { repo: HubConnection | null; turn: number }) {
  const [workflows, setWorkflows] = useState<HubWorkflow[] | null>(null);
  const [releases, setReleases] = useState<HubRelease[] | null>(null);
  const [busy, setBusy] = useState("");
  const [typed, setTyped] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const self = (repo?.role ?? "self") === "self";
  const ref = typed ?? repo?.defaultBranch ?? "main";

  const refresh = useCallback(async () => {
    let read;
    try {
      read = await Promise.all([listHubWorkflows(), listHubReleases()]);
    } catch {
      setProblems(["The repository could not be read."]);
      return;
    }
    const [wf, rel] = read;
    // The same reason for both reads (a rate limit) is said once, here in the panel.
    setProblems([
      ...new Set([
        ...(wf.ok ? [] : [wf.error || "The workflows could not be read."]),
        ...(rel.ok ? [] : [rel.error || "The releases could not be read."]),
      ]),
    ]);
    if (wf.ok) {
      const rows = ("workflows" in wf && wf.workflows) || [];
      setWorkflows(
        rows.filter((workflow) => {
          const file = String(workflow.path || "").replace(/\\/g, "/");
          return !self || !/(^|\/)(release|test-build)\.yml$/i.test(file);
        }),
      );
    }
    if (rel.ok) setReleases(("releases" in rel && rel.releases) || []);
  }, [self]);

  useEffect(() => deferEffect(() => void refresh()), [refresh, turn]);

  const start = async (workflow: HubWorkflow) => {
    const branch = ref.trim() || "main";
    const yes = await askConfirm({
      title: `Start "${workflow.name}" on GitHub?`,
      lines: [`${workflow.path}, on ${branch}.`, "It runs on GitHub with your account."],
      confirmLabel: "Dispatch",
    });
    if (!yes) return;
    setBusy(String(workflow.id));
    try {
      const result = await dispatchHubWorkflow(workflow.id, branch);
      if (!result.ok) toast.error(result.error || "Dispatch failed.");
      else toast.success(`Dispatched ${workflow.name}`);
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "Dispatch failed.");
    } finally {
      setBusy("");
    }
  };

  return (
    <>
      {problems.length ? (
        <div
          role="alert"
          className="hud-tile flex flex-wrap items-center justify-between gap-2 rounded-surface px-3 py-2 text-xs"
        >
          <p className="min-w-0 flex-1 text-warning">
            {problems.join(" ")}{" "}
            <span className="text-muted-foreground">
              {self
                ? "FRIDAY's own repository and token are set in Settings, Updates."
                : "A token raises GitHub's limit and opens private repositories: add this one again with a token under Repositories."}
            </span>
          </p>
          <Button size="sm" variant="outline" onClick={() => refresh()}>
            <RotateCcw className="size-3.5" /> Retry
          </Button>
        </div>
      ) : null}
      <HudPanel
        title="Actions"
        icon={Workflow}
        hint={workflows ? `${workflows.length} workflows` : "not read yet"}
        actions={
          <Input
            value={ref}
            onChange={(event) => setTyped(event.target.value)}
            aria-label="Branch or tag to run on"
            placeholder="ref (branch or tag)"
            className="h-7 w-36 text-xs"
          />
        }
      >
        {workflows?.length ? (
          <DataTable
            pinLast
            step={12}
            columns={["Workflow", "File", "Do"]}
            rowKey={(index) => workflows[index]?.id ?? index}
            rows={workflows.map((workflow) => [
              <span key="n" className="text-xs text-foreground">
                {workflow.name}
              </span>,
              <span key="p" className="text-meta text-muted-foreground">
                {workflow.path}
              </span>,
              <Button
                key="d"
                size="sm"
                variant="outline"
                className="h-7"
                disabled={busy !== ""}
                aria-label={`Dispatch ${workflow.name}`}
                onClick={() => start(workflow)}
              >
                {busy === String(workflow.id) ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Play className="size-3.5" />
                )}
                Dispatch
              </Button>,
            ])}
          />
        ) : workflows ? (
          <EmptyState
            title="No active workflow"
            hint="A private repository needs a token to show them."
          />
        ) : problems.length ? (
          <p className="text-xs text-muted-foreground">Not read. The reason stands above.</p>
        ) : (
          <LoadingState label="Asking GitHub…" rows={2} />
        )}
      </HudPanel>
      <HudPanel
        title="Releases"
        icon={Rocket}
        hint={releases ? `${releases.length} on GitHub` : "not read yet"}
      >
        {releases?.length ? (
          <DataTable
            step={10}
            columns={["Tag", "Name", "Published", "Open"]}
            rowKey={(index) => releases[index]?.tag ?? index}
            rows={releases.map((release) => [
              <span key="t" className="flex items-center gap-2 text-xs text-foreground">
                {release.tag}
                {release.prerelease ? <StatusPill label="test build" tone="muted" /> : null}
              </span>,
              <span key="n" className="text-xs text-muted-foreground">
                {release.name}
              </span>,
              <span key="w" className="text-meta text-muted-foreground">
                {when(release.at)}
              </span>,
              release.url ? (
                <a
                  key="o"
                  href={release.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  aria-label={`Open ${release.tag} on GitHub`}
                >
                  <ExternalLink className="size-3.5" /> Open
                </a>
              ) : (
                <span key="o">—</span>
              ),
            ])}
          />
        ) : releases ? (
          <EmptyState title="No releases listed" />
        ) : problems.length ? (
          <p className="text-xs text-muted-foreground">Not read. The reason stands above.</p>
        ) : (
          <LoadingState label="Asking GitHub…" rows={2} />
        )}
      </HudPanel>
    </>
  );
}
