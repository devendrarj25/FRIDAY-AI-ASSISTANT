import { useCallback, useEffect, useState } from "react";
import { askConfirm } from "@/lib/friday/ask-owner";
import { deferEffect } from "@/lib/friday/defer-effect";
import { GitPullRequest, Hammer, History, Loader2, RotateCcw, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { FilterTabs, HudPanel, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  devAvailable,
  devCommit,
  devHistory,
  devMergedPullRequests,
  devOpenPullRequest,
  devPublish,
  devRestoreCommit,
  devRestorePreview,
  devRevertCommit,
  devValidate,
  safetyPullRequestBody,
  type CommitDetail,
  type HistoryCommit,
  type MergedPull,
  type RestorePreview,
  type SafetyResult,
} from "@/lib/friday/dev-workflow";

/**
 * Manual Revert Center — two independent safety actions that do NOT depend on
 * a recovery branch (that stays a separate, passive backup):
 *
 *   1. Revert a commit or merged PR — `git revert` on a new branch off main.
 *   2. Restore main's content to a historical commit — the historical tree is
 *      committed forward on a new branch; no history is rewritten or deleted.
 *
 * Both end in a pull request. Nothing is ever auto-merged, reset or force-pushed.
 */

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : "");

export function RevertCenter({ turn }: { turn: number }) {
  const desktop = devAvailable();
  const [mode, setMode] = useState<"revert" | "restore">("revert");
  const [commits, setCommits] = useState<HistoryCommit[]>([]);
  const [base, setBase] = useState("main");
  const [baseSha, setBaseSha] = useState("");
  const [pulls, setPulls] = useState<MergedPull[]>([]);
  const [sha, setSha] = useState("");
  const [detail, setDetail] = useState<CommitDetail | null>(null);
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<SafetyResult | null>(null);
  const [validation, setValidation] = useState("");
  const [validated, setValidated] = useState(false);
  // Why a list is empty: a commit list comes from this PC, the merged pull requests from GitHub.
  const [commitsWhy, setCommitsWhy] = useState("Reading the history…");
  const [pullsWhy, setPullsWhy] = useState("Asking GitHub…");

  const refresh = useCallback(async () => {
    const failed = () => ({ ok: false as const, error: "It could not be read." });
    const log = await devHistory(60).catch(failed);
    if (log.ok) {
      setCommits(("commits" in log && log.commits) || []);
      setBase(("base" in log && log.base) || "main");
      setBaseSha(("baseSha" in log && log.baseSha) || "");
    }
    setCommitsWhy(log.ok ? "No commits here yet." : log.error || "The history could not be read.");
    const merged = await devMergedPullRequests().catch(failed);
    if (merged.ok) setPulls(("pulls" in merged && merged.pulls) || []);
    setPullsWhy(
      merged.ok ? "No merged pull requests found." : merged.error || "They could not be read.",
    );
  }, []);

  useEffect(() => {
    if (!desktop) return;
    return deferEffect(() => void refresh());
  }, [desktop, refresh, turn]);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusy(id);
    try {
      await fn();
    } catch (error) {
      toast.error(String((error as Error)?.message || error));
    } finally {
      setBusy(null);
    }
  };

  const inspect = (next: string) =>
    run("inspect", async () => {
      setSha(next);
      setPrepared(null);
      setValidation("");
      setValidated(false);
      if (mode === "revert") {
        const result = await devCommit(next);
        setPreview(null);
        setDetail(result);
        if (!result.ok) toast.error(result.error ?? "Could not read that commit.");
      } else {
        const result = await devRestorePreview(next);
        setDetail(null);
        setPreview(result);
        if (!result.ok) toast.error(result.error ?? "Could not preview that restore.");
      }
    });

  const prepare = async () => {
    const yes = await askConfirm({
      title: mode === "revert" ? "Create a revert branch?" : "Create a restore branch?",
      lines: [
        `A new branch is made from ${base} with the ${mode === "revert" ? "opposite of this commit" : "old content"}. Nothing leaves this PC.`,
        "The checkout must have no changed files.",
      ],
      confirmLabel: mode === "revert" ? "Create revert branch" : "Create restore branch",
    });
    if (!yes) return;
    await run("prepare", async () => {
      const result =
        mode === "revert"
          ? await devRevertCommit(sha, detail?.commit?.subject)
          : await devRestoreCommit(sha);
      if (!result.ok) {
        toast.error(result.error ?? "Could not prepare the branch.");
        return;
      }
      setPrepared(result);
      setValidated(false);
      setValidation("");
      toast.success(`Prepared ${result.branch} from ${result.base}. Run validation next.`);
    });
  };

  const validate = () =>
    run("validate", async () => {
      const result = await devValidate();
      const summary = result.ok
        ? result.summary || "All checks passed."
        : result.summary || result.error || "Validation failed.";
      setValidation(summary);
      setValidated(result.ok);
      if (result.ok) toast.success(summary);
      else toast.error(summary);
    });

  const openPr = async () => {
    const yes = await askConfirm({
      title: `Push ${prepared?.branch} and open a pull request?`,
      lines: [
        `Title: ${prepared?.title || prepared?.branch}`,
        ...(validated ? [] : ["Its checks have not passed yet."]),
        `You merge it into ${base} yourself on GitHub.`,
      ],
      confirmLabel: "Push and open",
    });
    if (!yes) return;
    await run("pr", async () => {
      if (!prepared?.branch) return;
      const push = await devPublish(prepared.title || prepared.branch);
      if (!push.ok) {
        toast.error(push.error ?? "Push failed.");
        return;
      }
      const pr = await devOpenPullRequest({
        branch: prepared.branch,
        title: prepared.title || prepared.branch,
        body: safetyPullRequestBody(prepared, validation),
      });
      if (!pr.ok) {
        toast.error(pr.error ?? "Could not open the pull request.");
        return;
      }
      toast.success(`Pull request #${pr.number} is open. Merge it yourself when you are ready.`);
    });
  };

  const choose = (next: string) => {
    setMode(next === "restore" ? "restore" : "revert");
    setDetail(null);
    setPreview(null);
    setPrepared(null);
    setSha("");
  };

  const ready = Boolean(sha) && (mode === "revert" ? detail?.ok : preview?.ok);

  return (
    <HudPanel
      title="Manual Revert Center"
      hint={`${base}${baseSha ? ` · ${baseSha.slice(0, 8)}` : ""}`}
    >
      <div className="space-y-3">
        <FilterTabs
          label="What to undo"
          value={mode}
          onChange={choose}
          tabs={[
            { key: "revert", label: "Revert commit / PR" },
            { key: "restore", label: "Restore main to a commit" },
          ]}
        />
        <p className="text-xs text-muted-foreground">
          {mode === "revert"
            ? "Pick one commit or merged pull request: a new commit takes back exactly what it changed."
            : `Pick a commit: ${base} gets the content it had then, as one new commit on top. Nothing is lost from the history.`}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Commit SHA"
            value={sha}
            onChange={(event) => setSha(event.target.value.trim())}
            placeholder="commit SHA"
            className="h-8 w-56 text-meta"
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!sha || busy === "inspect"}
            title={!sha ? "Choose or paste a commit first" : undefined}
            onClick={() => inspect(sha)}
          >
            {busy === "inspect" ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <History className="size-3.5" />
            )}
            Inspect
          </Button>
        </div>

        <div className="grid gap-2 md:grid-cols-2">
          <div className="rounded-ctl border border-primary/20 bg-surface p-2">
            <p className="label-xs mb-1 text-primary/70">Commits on {base}</p>
            <div className="max-h-52 space-y-1 overflow-auto">
              {commits.map((commit) => (
                <button
                  key={commit.sha}
                  type="button"
                  onClick={() => inspect(commit.sha)}
                  className={`block w-full rounded-ctl px-1.5 py-1 text-left text-meta-sm hover:bg-primary/10 ${
                    sha === commit.sha ? "bg-primary/15 text-primary" : "text-muted-foreground"
                  }`}
                >
                  {commit.short} · {commit.subject.slice(0, 60)}
                  <span className="block opacity-70">
                    {commit.author} · {when(commit.date)}
                    {commit.merge ? " · merge" : ""}
                  </span>
                </button>
              ))}
              {!commits.length ? (
                <p className="text-xs text-muted-foreground">{commitsWhy}</p>
              ) : null}
            </div>
          </div>

          <div className="rounded-ctl border border-primary/20 bg-surface p-2">
            <p className="label-xs mb-1 text-primary/70">Merged pull requests</p>
            <div className="max-h-52 space-y-1 overflow-auto">
              {pulls.map((pr) => (
                <button
                  key={pr.number}
                  type="button"
                  onClick={() => inspect(pr.sha)}
                  className={`block w-full rounded-ctl px-1.5 py-1 text-left text-meta-sm hover:bg-primary/10 ${
                    sha === pr.sha ? "bg-primary/15 text-primary" : "text-muted-foreground"
                  }`}
                >
                  #{pr.number} {pr.title.slice(0, 56)}
                  <span className="block opacity-70">
                    {pr.author} · merged {when(pr.mergedAt)} · {pr.short}
                  </span>
                </button>
              ))}
              {!pulls.length ? <p className="text-xs text-muted-foreground">{pullsWhy}</p> : null}
            </div>
          </div>
        </div>

        {mode === "revert" && detail?.ok && detail.commit ? (
          <div className="space-y-2 rounded-ctl border border-primary/20 bg-surface p-2">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill label={detail.commit.short} tone="primary" />
              <span className="text-meta text-muted-foreground">
                {detail.commit.author} · {when(detail.commit.date)} · {detail.files?.length ?? 0}{" "}
                file(s)
              </span>
            </div>
            <p className="text-xs">{detail.commit.subject}</p>
            <div className="max-h-32 space-y-0.5 overflow-auto">
              {detail.files?.map((file) => (
                <p key={file.path} className="text-meta-sm text-muted-foreground">
                  {file.state} {file.path}
                </p>
              ))}
            </div>
            <details>
              <summary className="cursor-pointer text-meta text-muted-foreground">Diff</summary>
              <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap text-data-sm text-muted-foreground">
                {detail.diff}
              </pre>
            </details>
          </div>
        ) : null}

        {mode === "restore" && preview?.ok ? (
          <div className="space-y-2 rounded-ctl border border-primary/20 bg-surface p-2">
            <p className="text-meta text-muted-foreground">
              {preview.base} is at {preview.currentShort} → restoring content of{" "}
              {preview.targetShort}
            </p>
            <p className="text-meta text-muted-foreground">
              {preview.commitsBetween?.length ?? 0} commit(s) in between (kept in history) ·{" "}
              {preview.files?.length ?? 0} file(s) change
            </p>
            <div className="max-h-32 space-y-0.5 overflow-auto">
              {preview.files?.map((file) => (
                <p key={file.path} className="text-meta-sm text-muted-foreground">
                  {file.state} {file.path}
                </p>
              ))}
            </div>
            <details>
              <summary className="cursor-pointer text-meta text-muted-foreground">
                Commits that will be superseded ({preview.commitsBetween?.length ?? 0})
              </summary>
              <div className="mt-1 max-h-40 space-y-0.5 overflow-auto">
                {preview.commitsBetween?.map((commit) => (
                  <p key={commit.sha} className="text-meta-sm text-muted-foreground">
                    {commit.short} · {commit.subject}
                  </p>
                ))}
              </div>
            </details>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={!ready || busy !== null}
            title={ready ? undefined : "Pick a commit first"}
            onClick={() => prepare()}
          >
            {busy === "prepare" ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : mode === "revert" ? (
              <Undo2 className="size-3.5" />
            ) : (
              <RotateCcw className="size-3.5" />
            )}
            {mode === "revert" ? "Create revert branch" : "Create restore branch"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!prepared || busy !== null}
            title={prepared ? undefined : "Create the branch first"}
            onClick={() => validate()}
          >
            {busy === "validate" ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Hammer className="size-3.5" />
            )}
            Run validation
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!prepared || busy !== null}
            title={prepared ? undefined : "Create the branch first"}
            onClick={() => openPr()}
          >
            {busy === "pr" ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <GitPullRequest className="size-3.5" />
            )}
            Push &amp; open PR to {base}
          </Button>
          {prepared ? <StatusPill label={`branch: ${prepared.branch}`} tone="primary" /> : null}
          {validation ? (
            <StatusPill
              label={validation.slice(0, 60)}
              tone={validated ? "accent" : "destructive"}
            />
          ) : null}
        </div>

        <p className="text-xs text-muted-foreground">
          Both actions branch off current {base}, keep the full Git history and always end in a pull
          request you merge yourself. FRIDAY never auto-merges, resets or force-pushes, and neither
          action needs a recovery branch to exist.
        </p>
      </div>
    </HudPanel>
  );
}
