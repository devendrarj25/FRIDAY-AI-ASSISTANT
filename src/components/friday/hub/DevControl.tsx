/**
 * Changes: the source checkout of the chosen repository, a change set handed over from the Sandbox, and the road from a
 * branch to a pull request. Every button is one real git or GitHub operation; main only moves through a merged pull
 * request, which the owner merges himself.
 */
import { useState } from "react";
import {
  Check,
  FilePen,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Hammer,
  Loader2,
  RefreshCw,
  Rocket,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { askConfirm } from "@/lib/friday/ask-owner";
import { devReadFile, devWriteFile, type DevChangeSet } from "@/lib/friday/dev-workflow";
import { cn } from "@/lib/utils";
import { FileWorkbench } from "../files/FileWorkbench";
import { useFileEditor } from "../files/use-file-editor";
import { SELECT_CLASS } from "../tools/tool-args";
import { useCheckout, type Checkout } from "./use-checkout";

const spin = (on: boolean, icon: React.ReactNode) =>
  on ? <Loader2 className="size-3.5 animate-spin" /> : icon;

const STEP_TONE = {
  passed: "accent",
  failed: "destructive",
  running: "primary",
  skipped: "muted",
} as const;

function CheckoutPanel({ work }: { work: Checkout }) {
  const { space, busy, diff, steps, validation } = work;
  const [picked, setPicked] = useState("");
  const [message, setMessage] = useState("");
  const [editing, setEditing] = useState(false);
  const changes = space?.changes ?? [];
  const target = picked || space?.branch || "";
  return (
    <HudPanel
      title="Source checkout"
      icon={GitBranch}
      hint={
        !space
          ? "reading"
          : space.repo
            ? space.connectedRepo || "no repository connected"
            : "no source here"
      }
    >
      {!space ? (
        <LoadingState label="Reading the checkout…" />
      ) : !space.repo ? (
        <EmptyState
          icon={GitBranch}
          title="No source checkout on this PC"
          hint={
            space.message ??
            "Branches, commits and pull requests need the repository's source on this PC. Change sets can still be read here."
          }
        />
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill
              label={space.branch ?? "no branch"}
              icon={GitBranch}
              tone={space.onProtectedBranch ? "warning" : "primary"}
            />
            <StatusPill
              label={`${space.dirty ?? 0} changed`}
              tone={space.dirty ? "accent" : "muted"}
            />
            <StatusPill
              label={space.hasToken ? "token stored" : "no token"}
              tone={space.hasToken ? "accent" : "muted"}
            />
            <span className="ml-auto flex flex-wrap gap-2">
              <select
                aria-label="Branch to switch to"
                className={cn(SELECT_CLASS, "max-w-56")}
                value={target}
                onChange={(event) => setPicked(event.target.value)}
              >
                {(space.branches ?? []).map((branch) => (
                  <option key={branch} value={branch}>
                    {branch}
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== "" || !target || target === space.branch}
                title={target === space.branch ? "This branch is open now" : undefined}
                onClick={() => work.switchBranch(target)}
              >
                {spin(busy === "checkout", <GitBranch className="size-3.5" />)} Switch branch
              </Button>
            </span>
          </div>
          {space.onProtectedBranch ? (
            <p className="flex items-center gap-2 rounded-ctl border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-xs text-warning">
              <ShieldAlert className="size-3.5 shrink-0" /> You are on {space.branch}. FRIDAY does
              not commit here: create a branch below. {space.branch} only changes through a merged
              pull request.
            </p>
          ) : null}

          <ul
            aria-label="Changed files"
            className="max-h-40 overflow-auto rounded-ctl border border-border/60"
          >
            {changes.map((change) => (
              <li key={change.path}>
                <button
                  type="button"
                  className={cn(
                    "flex w-full items-center gap-2 px-2 py-1 text-left text-meta text-muted-foreground hover:bg-primary/10",
                    diff?.file === change.path && "bg-primary/10 text-foreground",
                  )}
                  onClick={() => void work.showDiff(change.path)}
                >
                  <span className="w-6 text-primary">{change.state || "M"}</span>
                  <span className="min-w-0 truncate">{change.path}</span>
                  {busy === `diff:${change.path}` ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : null}
                </button>
              </li>
            ))}
            {!changes.length ? (
              <li className="px-2 py-1.5 text-xs text-muted-foreground">No changed files.</li>
            ) : null}
          </ul>
          {diff ? (
            <div className="rounded-ctl border border-primary/20 bg-surface p-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <p className="min-w-0 truncate text-meta text-primary">{diff.file}</p>
                <Button size="sm" variant="ghost" onClick={work.closeDiff}>
                  <X className="size-3.5" /> Close
                </Button>
              </div>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-data-sm text-muted-foreground">
                {diff.text}
              </pre>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== ""}
              title="The repository's own audit, typecheck and tests. It can take several minutes."
              onClick={() => work.validate()}
            >
              {spin(busy === "validate", <Hammer className="size-3.5" />)}
              Validate (audit · typecheck · tests)
            </Button>
            <Input
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              aria-label="Commit message"
              placeholder="Commit message"
              className="h-8 min-w-[10rem] flex-1 text-xs"
            />
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== "" || Boolean(space.onProtectedBranch) || !space.dirty}
              title={
                space.onProtectedBranch
                  ? "Not on this branch: create a branch first"
                  : space.dirty
                    ? undefined
                    : "No changed files"
              }
              onClick={() =>
                work.commit(message.trim() || `friday: ${space.branch}`).then(() => setMessage(""))
              }
            >
              {spin(busy === "commit", <GitCommitHorizontal className="size-3.5" />)} Commit working
              tree
            </Button>
          </div>
          {busy === "validate" && !steps.length ? (
            <p role="status" className="text-xs text-primary">
              Starting the checks…
            </p>
          ) : null}
          {steps.length ? (
            <ul className="space-y-1" aria-label="Checks">
              {steps.map((step) => (
                <li key={step.id} className="text-xs text-muted-foreground">
                  <span className="flex flex-wrap items-center gap-2">
                    <StatusPill label={step.state} tone={STEP_TONE[step.state]} />
                    {step.label}
                  </span>
                  {step.state === "failed" && step.detail ? (
                    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded-ctl bg-background p-2 text-data-sm text-destructive">
                      {step.detail}
                    </pre>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {validation ? <p className="text-xs text-muted-foreground">{validation}</p> : null}

          <div className="border-t border-border/60 pt-3">
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={editing}
              disabled={busy !== "" && !editing}
              onClick={() => {
                if (!editing && !work.files) void work.listFiles();
                setEditing((open) => !open);
              }}
            >
              {spin(busy === "files", <FilePen className="size-3.5" />)}
              {editing ? "Close the file editor" : "Edit a file of the checkout"}
            </Button>
            {editing ? <CheckoutFiles work={work} /> : null}
          </div>
        </div>
      )}
    </HudPanel>
  );
}

function CheckoutFiles({ work }: { work: Checkout }) {
  const { space } = work;
  const editor = useFileEditor(
    `checkout:${space?.dir ?? ""}`,
    {
      read: devReadFile,
      write: devWriteFile,
      confirm: (path) =>
        askConfirm({
          title: `Write ${path}?`,
          lines: [`It changes the real file in the checkout, on the branch ${space?.branch}.`],
          confirmLabel: "Write it",
        }),
    },
    () => void work.changed(),
  );
  return (
    <div className="pt-2">
      <FileWorkbench
        files={(work.files ?? []).map((path) => ({ path }))}
        editor={editor}
        empty={work.busy === "files" ? "Reading the files…" : "No files could be listed."}
        placeholder="Open a file of the checkout to read or edit it."
        tools={
          <Button
            size="sm"
            variant="ghost"
            className="px-2"
            aria-label="List files"
            title="List files again"
            disabled={work.busy !== ""}
            onClick={() => work.listFiles().then(() => editor.reload())}
          >
            <RefreshCw className="size-3.5" />
          </Button>
        }
      />
    </div>
  );
}

function ChangeSets({
  work,
  active,
  onPick,
}: {
  work: Checkout;
  active: string | null;
  onPick: (id: string | null) => void;
}) {
  return (
    <HudPanel title="Change sets" icon={GitCommitHorizontal} hint={`${work.sets.length} waiting`}>
      {work.sets.length ? (
        <ul className="space-y-1.5">
          {work.sets.map((set: DevChangeSet) => (
            <li
              key={set.id}
              className={cn(
                "rounded-ctl border p-2",
                active === set.id ? "border-primary/50 bg-primary/5" : "border-border/60",
              )}
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  aria-pressed={active === set.id}
                  className="min-w-0 truncate text-left text-xs text-foreground hover:text-primary"
                  onClick={() => onPick(active === set.id ? null : set.id)}
                >
                  {set.title}
                </button>
                <StatusPill
                  label={set.status}
                  tone={set.status === "queued" ? "muted" : "primary"}
                />
                <span className="text-meta text-muted-foreground">
                  {set.kind} · {set.fileCount} file(s) · from {set.origin}
                  {set.tested ? " · tested" : ""}
                </span>
                {set.pullRequest?.url ? (
                  <a
                    className="text-meta text-primary underline"
                    href={set.pullRequest.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    PR #{set.pullRequest.number}
                  </a>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto h-7"
                  disabled={work.busy !== ""}
                  onClick={() => work.discard(set)}
                >
                  <Trash2 className="size-3.5" /> Discard
                </Button>
              </div>
              {active === set.id ? (
                <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                  <p>{set.summary}</p>
                  <ul className="max-h-40 overflow-auto text-meta">
                    {set.files.map((file) => (
                      <li key={file} className="truncate">
                        {file}
                      </li>
                    ))}
                  </ul>
                  {set.problems.length ? (
                    <p className="text-warning">Problems: {set.problems.slice(0, 5).join(" · ")}</p>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          title="No change set waits"
          hint="An upgrade you applied from the Sandbox becomes one: Sandbox, History, To Friday Hub."
        />
      )}
    </HudPanel>
  );
}

function BranchRoad({ work, set }: { work: Checkout; set: DevChangeSet | null }) {
  const { space, busy, validated, pulls } = work;
  const [name, setName] = useState("");
  const repo = Boolean(space?.repo);
  const onBase = Boolean(space?.onProtectedBranch);
  const title = name.trim() || set?.title || "";
  const branchWhy = !repo
    ? "No source checkout on this PC"
    : title
      ? undefined
      : "Say what the change does first";
  const pushWhy = !repo
    ? "No source checkout on this PC"
    : onBase
      ? "Create a branch first"
      : validated
        ? undefined
        : "Validate this checkout first";
  const pullWhy = !repo
    ? "No source checkout on this PC"
    : onBase
      ? "Create a branch first"
      : undefined;
  const mark = (done: boolean, label: string) => (
    <StatusPill label={label} tone={done ? "accent" : "muted"} {...(done ? { icon: Check } : {})} />
  );
  return (
    <HudPanel title="Branch → push → pull request" hint="main is never written to directly">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {mark(repo && !onBase, "1 branch")}
          {mark(validated, "2 validated")}
          {mark(repo && !onBase && !space?.dirty, "3 committed")}
        </div>
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-label="What this change does"
          placeholder={set ? set.title : "what this change does"}
          className="h-8 text-xs"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={busy !== "" || Boolean(branchWhy)}
            title={branchWhy}
            onClick={() => work.createBranch(title, set)}
          >
            {spin(busy === "branch", <GitBranch className="size-3.5" />)} Create branch
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== "" || Boolean(pushWhy)}
            title={pushWhy}
            onClick={() => work.push(title || `friday: ${space?.branch}`, set)}
          >
            {spin(busy === "push", <Upload className="size-3.5" />)} Commit &amp; push branch
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== "" || Boolean(pullWhy)}
            title={pullWhy}
            onClick={() => work.openPull(title || space?.branch || "", set)}
          >
            {spin(busy === "pr", <GitPullRequest className="size-3.5" />)} Prepare pull request
          </Button>
          {space?.hubRole === "self" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== "" || Boolean(pullWhy)}
              title={pullWhy}
              onClick={() => work.testBuild()}
            >
              {spin(busy === "test-build", <Rocket className="size-3.5" />)} Test build this branch
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" disabled={busy !== ""} onClick={() => work.readPulls()}>
            <RefreshCw className={cn("size-3.5", busy === "pulls" && "animate-spin")} /> Check PR
            status
          </Button>
        </div>
        {!validated && repo && !onBase ? (
          <p className="text-xs text-muted-foreground">
            A push needs a passing Validate of the files as they are now.
          </p>
        ) : null}
        {pulls && !pulls.length ? (
          <p role="status" className="text-xs text-muted-foreground">
            No pull request is open in {space?.connectedRepo ?? "this repository"}.
          </p>
        ) : null}
        {(pulls ?? []).map((pr) => (
          <div
            key={pr.number}
            className="flex flex-wrap items-center gap-2 rounded-ctl border border-border/60 p-2"
          >
            <a
              className="text-xs text-primary underline"
              href={pr.url}
              target="_blank"
              rel="noreferrer"
            >
              #{pr.number} {pr.title}
            </a>
            <span className="text-meta text-muted-foreground">
              {pr.branch} → {pr.base}
              {pr.draft ? " · draft" : ""}
            </span>
            <StatusPill
              label={
                pr.checks.total
                  ? `checks ${pr.checks.passed}/${pr.checks.total}${pr.checks.failed ? ` · ${pr.checks.failed} failed` : ""}${pr.checks.pending ? ` · ${pr.checks.pending} running` : ""}`
                  : "no checks yet"
              }
              tone={
                pr.checks.failed
                  ? "destructive"
                  : pr.checks.pending || !pr.checks.total
                    ? "warning"
                    : "accent"
              }
            />
          </div>
        ))}
        <p className="text-xs text-muted-foreground">
          You merge the pull request yourself on GitHub. After that a release starts under Releases.
        </p>
      </div>
    </HudPanel>
  );
}

export function DevControl({ turn }: { turn: number }) {
  const work = useCheckout(turn);
  const [active, setActive] = useState<string | null>(null);
  const set = work.sets.find((item) => item.id === active) ?? null;
  if (work.error)
    return (
      <ErrorState
        title="The checkout could not be read"
        error={work.error}
        onRetry={() => void work.read()}
      />
    );
  return (
    <>
      <CheckoutPanel work={work} />
      <div className="grid gap-4 xl:grid-cols-2">
        <ChangeSets work={work} active={active} onPick={setActive} />
        <BranchRoad work={work} set={set} />
      </div>
    </>
  );
}
