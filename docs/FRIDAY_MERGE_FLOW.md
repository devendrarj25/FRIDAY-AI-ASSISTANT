# FRIDAY — Repository Workflow

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Current shipping version: 1.2.5.7**

🌿 The repository may be **public or private**. The workflows do not depend on that choice. On a public free repository, ruleset **Main Protection** is active: it blocks deleting the default branch and force-pushing it. It does not require a review or a status check, so a normal push to `main` is still possible. On a private free personal repository those rulesets are not available. Required Code Owner review is not enforced in either case. Safety stays workflow design plus owner discipline. The catalog of every workflow is [FRIDAY_GITHUB_ACTIONS.md](FRIDAY_GITHUB_ACTIONS.md). The working rules are [AGENTS.md](../AGENTS.md).

This one document is the repository workflow. It is for the owner and for anyone who changes the repository, and it covers the path into `main`, Safe Merge, cleanup, the manual controls you use when you need to undo or restore, and who may act at each step.

**Contents:** [1. Path into `main`](#1-path-into-main) · [2. What actually protects `main`](#2-what-actually-protects-main) · [3. Safe Merge](#3--safe-merge) · [4. Maintenance Cleanup](#4--maintenance-cleanup) · [5. Branch Cleanup](#5--branch-cleanup) · [6. Repository Control](#6--repository-control) · [7. Revert Center](#7--revert-center) · [8. Who acts in this flow](#8-who-acts-in-this-flow)

## 1. Path into `main`

Every change starts on a **non-main development branch** and reaches `main` only through a pull request:

```text
non-main branch
  → PR Validation
  → optional FRIDAY Test Build
  → owner review
  → manual owner merge into main
  → merged work branch deleted
```

Never, on the human / Safe Merge path: direct push to `main`, automatic merge, or an automatic release after a merge.

Official release is a **separate** `workflow_dispatch` on `release.yml` (**FRIDAY Release**). It calls PR Validation and Safe Merge in that same run. Prepare and publish are jobs in that file. Merging a product pull request does not publish. The click path is [RELEASE.md](../RELEASE.md).

A green `PR Validation` means the whole pack ran on the ready head: static checks, kernel, the full Vitest suite, the kernel tests on Windows too, the Vitest suite on Linux and Windows (four shards each), the shared Windows build pipeline, the installer lifecycle smoke in its own job (install, reinstall, silent update, uninstall), a separate update-from-the-last-release run (which fails closed, with erase-all), the root-folder update smoke, the secret scan, the advisory audit with a dependency review of what the change adds and a workflow security audit. A branch that does not contain `main` is refused by the gate within a minute, before any heavy job starts, and `validate` still publishes the failure with that reason. The job graph is in [FRIDAY_GITHUB_ACTIONS.md](FRIDAY_GITHUB_ACTIONS.md) section 1d-0 (hosted runs unverified). It does not run on a draft. Merge through Safe Merge (`MERGE`), which refuses a missing, running or red status; the merge button on the GitHub page does not check it on this plan.

`.github/CODEOWNERS` records `* @devendrarj25` as a reference. That is not an enforced Ruleset on this plan.

## 2. What actually protects `main`

| Control                  | File                                                   |
| ------------------------ | ------------------------------------------------------ |
| Branch CI                | `pr-validation.yml`                                    |
| TEST EXE                 | `test-build.yml`                                       |
| Merge (typed `MERGE`)    | `safe-merge.yml` / `repository-control.yml` `merge-pr` |
| Merged-branch delete     | `branch-cleanup.yml`                                   |
| Unexpected push preserve | `main-safety-recovery.yml`                             |

`main-safety-recovery.yml` watches `push` to `main`. A push is normal only when the merged pull request's merge commit is the pushed commit and its committer is GitHub's `web-flow` account (a pull request head pushed straight to `main` also marks that pull request merged, so the committer is what tells the two apart; UNVERIFIED on a hosted run: that every GitHub merge, a rebase merge included, commits as `web-flow`; a wrong "unexpected" only costs one extra recovery branch). Any other push is copied onto `recovery/main-<timestamp>-<shortsha>` with a report. A forced push also keeps the commit it overwrote on `recovery/main-before-<time>-<sha>` (created through the API, nothing pushed). The committed record says `Actor: automated agent (name withheld)` (nothing in the repository names a bot or an assistant); the real actor login goes only to the run's step summary. It never resets or force-pushes `main`.

**Who may report the required check.** The merge gate (`scripts/check-contract.cjs`, used by Safe Merge, Repository Control and the FRIDAY Release gates) accepts `PR Validation` only from GitHub Actions. It reads the statuses from the list endpoint `/commits/{sha}/statuses` (newest entry per context; GitHub's combined `/status` endpoint carries no creator), and `creator.login` is `github-actions[bot]` on a status and `app.slug` is `github-actions` on a check run, and the Release gates read the creator and pass `--require-creator`. A status of that name from any other account never satisfies the requirement. A pull request opened by a workflow token (Repository Control `create-pr`, `revert-commit`, `restore-commit`) starts no PR Validation: run it from the Actions tab with the head SHA, then merge.

Trusted head prefixes live in `scripts/merge-engine.cjs` (`upgrade/`, `fix/`, `change/`, `modify/`, `dev/`, `release/v…`, and the rest of that list). A fork is refused. A release pull request is not the branch for other work.

## 3. ✅ Safe Merge

Actions → **Safe Merge** (`safe-merge.yml`) → `workflow_dispatch`. The engine is `scripts/merge-engine.cjs`. It fails closed. The run refuses unless `confirm` is exactly `MERGE`.

| Input           | Meaning                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| `scope`         | `auto` (eligible pull requests into `main`), `selected` (`pr_numbers`), or `release` (`release/v…` only) |
| `delete_branch` | delete the merged work branch (never a protected name)                                                   |
| `confirm`       | must be `MERGE`                                                                                          |

All of these have to be true before a merge:

- The base is `main`.
- The pull request is open, and it is not a draft.
- The mergeability is not `CONFLICTING` or `UNKNOWN`.
- The merge state is not `DIRTY`, `BLOCKED`, or `BEHIND`.
- The head uses a trusted prefix, and the pull request is from this same repository (no forks).
- Every reported check passed on the current commit, including PR Validation.
- A release pull request is the latest `release/v…`.

The merge command is `gh pr merge --merge --match-head-commit`. There is no squash, no rebase, no `--admin`, and no force-push.

## 4. 🧹 Maintenance Cleanup

`maintenance.yml` can be dispatched (dry unless you set `apply`) and it also runs weekly at `17 3 * * 1`.

It removes:

- merged work branches that are not protected
- TEST prereleases except the newest one
- owner-only Test Build drafts (draft prereleases tagged `<test tag>-draft.<run id>`) beyond the newest 3, deleted by id; a published release is never selected
- official app releases beyond the newest 3 (a release that is not an app release is never counted or deleted)
- workflow runs beyond the newest 15 per workflow

A release deleted here takes its tag with it (`--cleanup-tag`). If GitHub immutable releases are switched on, a published release's tag cannot be deleted, so each such delete is a warning (best effort, never a failed run, hosted behaviour unverified).

It always keeps `main`, `master`, `develop`, `development`, `release`, `recovery/*`, any branch that is not merged, and any branch pinned by an open pull request.

A leftover `dev/…` tip after a squash merge is not a second upgrade to merge. Delete it after you confirm `main` already contains that pull request.

## 5. 🗑️ Branch Cleanup

`branch-cleanup.yml` runs when a pull request into `main` is closed. It deletes the merged temporary head. The protected-name list is the same one Maintenance Cleanup uses.

After the merged head it sweeps the rest of the repository (2026-11-21, hosted run unverified). `scripts/ci-sweep-branches.sh` (the one script both Branch Cleanup and Safe Merge call) runs three steps: `scripts/ci-branch-state.sh` collects, for every branch on `origin`, its tip and whether that tip is an ancestor of `main`, plus the open pull requests and the pull requests merged into `main` (`headRefName`, `headRefOid`); `scripts/merge-engine.cjs cleanup` decides, and `scripts/ci-delete-branch.sh` deletes. A branch goes only when its work is entirely in `main`: its tip is an ancestor of `main` (a merge commit), or its tip is exactly the head commit of a pull request merged into `main` (a squash or rebase merge leaves no ancestor, but a branch with nothing after that head has nothing left to lose). A branch with an open pull request, with any commit `main` does not have, whose pull request was never merged or came from a fork, a protected name and `recovery/*` all stay. The sweep reads branches only: no release and no workflow run is touched, a sweep that cannot read GitHub skips with a warning (the merge already succeeded), and Maintenance Cleanup uses the same collector for its weekly pass. Two merges close together queue one sweep after the other (`concurrency: friday-branch-cleanup`, nothing cancelled mid-delete). Safe Merge runs the same sweep after its merge when `delete_branch` is `true`, because a merge made with the workflow token (FRIDAY Release) does not start Branch Cleanup. With the repository setting "Automatically delete head branches" on, GitHub removes the merged head itself and this workflow finds nothing left to do for it.

The cleanup plan also carries two lists that are only reported, never deleted: `stale` (not protected, no open pull request, a commit `main` lacks, last commit older than 30 days; a branch with no known commit date is never called stale) and `closedUnmerged` (the head of a pull request closed without a merge stays, and the summary names it). The Branch Cleanup and Maintenance Cleanup summaries show both. The protected-name list is written once, as `PROTECTED_CASE_PATTERN` in `scripts/merge-engine.cjs`; `core/__tests__/merge-engine.test.ts` fails when `scripts/ci-sweep-branches.sh` or `maintenance.yml` drift from it. The setting "Automatically delete head branches" (Settings > General > Pull Requests) is a repository setting the owner controls (GitHub reports it on since 2026-12-15, not re-read here); Branch Cleanup stays correct either way because it deletes only a head that is still there. An agent never deletes a branch ([AGENTS.md](../AGENTS.md)). UNVERIFIED: the new summaries have not run on a hosted runner.

A merge made by a workflow token (FRIDAY Release calling Safe Merge) does not start Branch Cleanup, because GitHub does not start a workflow from an event the workflow token caused. Safe Merge therefore deletes the merged head itself when `delete_branch` is `true`. Every merged-branch delete (Branch Cleanup, Safe Merge, Repository Control, the sweep and Maintenance Cleanup) goes through `scripts/ci-delete-branch.sh <branch> [merged-sha]`: a REST delete, up to five attempts with a growing pause, and success only when a read shows the branch is gone. It keeps the branch when its tip moved after the merge or an open pull request uses it as head or base. Given the merged SHA it deletes only by one compare-and-delete lease (`git push --force-with-lease=refs/heads/<branch>:<sha> origin :refs/heads/<branch>`), so a commit pushed in the meantime is never lost; that is a branch-delete lease, not a force-push of history. The push goes through `scripts/ci-git.sh`, which authenticates that one command from `GH_TOKEN` (Safe Merge checks out with `persist-credentials: "false"` and holds no credential in its config; when a checkout did persist one, the push uses it and adds no second header). UNVERIFIED: not run on a hosted runner. With a SHA there is never a fallback to the unconditional REST delete (it cannot compare the tip): a failed lease push is retried (five attempts), then the branch stays and the script exits 1. Without a SHA (the weekly sweep, the owner's manual delete) it is the plain REST delete. A branch that still stands after that is a warning on Safe Merge and an error on Branch Cleanup; the weekly Maintenance Cleanup removes any merged head that is left. Release `v1.1.5.6` is the case that found this: `git push --delete` got a transient `Internal Server Error` from GitHub, the old step printed "already removed", and `release/v1.1.5.6` stayed on the remote.

## 6. ↩️ Repository Control

`repository-control.yml` is `workflow_dispatch` only. Concurrency is `friday-repository-control`. The job permission includes `actions: read` because the job reads `statusCheckRollup`.

| Action           | Confirm   | What you get                                                                                                                                                                                                                                     |
| ---------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `create-pr`      | —         | Opens a pull request when the two sides differ. It never merges.                                                                                                                                                                                 |
| `merge-pr`       | `MERGE`   | Merges into `main` only. The head cannot be `main` or `recovery/*`. `scripts/check-contract.cjs` must report that PR Validation passed on that head commit. A missing, running, stale, or failed check is refused. The result is a merge commit. |
| `revert-commit`  | `REVERT`  | Branch `revert/<utc>-<short>` from `origin/main`, then `git revert`, then `npm ci`, typecheck, and test, then a pull request.                                                                                                                    |
| `restore-commit` | `RESTORE` | `git read-tree --reset -u <sha>` on a `restore/…` branch, one new commit, the same checks, then a pull request. History moves forward.                                                                                                           |
| `delete-branch`  | `DELETE`  | Deletes one remote branch. It refuses `main`, `master`, `develop`, `development`, `release`, and `recovery/*`.                                                                                                                                   |

`merge-pr` deletes the merged branch by default (`delete_branch_after_merge` is true) through `scripts/ci-delete-branch.sh`, because a merge made with the workflow token starts no Branch Cleanup.

There is no force-push of history, no reset of `main`, and no silent merge. Decision left as it is: a merge made through Safe Merge or Repository Control is recorded as `github-actions[bot]`, while [AGENTS.md](../AGENTS.md) says an owner-requested merge is done as `devendrarj25`; the owner decides whether that needs a different path. UNVERIFIED: none of the merge, delete and recovery changes ran on a hosted runner.

## 7. 🖥️ Revert Center

The same two operations are in the app: Friday Hub → Revert Center (`src/components/friday/hub/RevertCenter.tsx`), backed by `electron/dev-workflow.cjs` (`revertCommit`, `restoreToCommit`). A revert and a content restore each open a new branch and a pull request. You still merge that pull request yourself.

The Hub can attach extra repositories. Those tokens are stored as `github.token.<id>` in the encrypted store on this PC.

## 8. Who acts in this flow

Only the owner, `github-actions[bot]` and `dependabot[bot]` may start a workflow; see [FRIDAY_GITHUB_ACTIONS.md](FRIDAY_GITHUB_ACTIONS.md), section 1.1. The rules for any tool working on the repository are [AGENTS.md](../AGENTS.md) → Actions, pull, and merge.

| Actor                 | What it does in this flow                                                                                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The owner             | Runs every workflow by hand (PR Validation, FRIDAY Test Build, FRIDAY Release, Safe Merge, Repository Control, the rest), reviews, merges, and deletes branches. No agent does any of these, before or after a merge.                                                      |
| `github-actions[bot]` | Opens the release pull request and the revert and restore pull requests with the workflow token, and the merge FRIDAY Release makes through Safe Merge is recorded under its name (section 6). A pull request it opens starts no PR Validation; the owner runs it. |
| `dependabot[bot]`     | Opens dependency and security pull requests (`.github/dependabot.yml`). Nothing it opens merges itself, and its read-only token cannot publish the `PR Validation` status.                                                                                         |
| Anyone else           | Works on the one open non-release branch and stops. Nobody else runs, reruns, cancels or dispatches a workflow, merges, enables auto-merge, pulls a pull request into `main`, or commits or pushes to `main`.                                                      |

**A Dependabot pull request** is read like any other: PR Validation on its head, then the owner's review. Run PR Validation from the Actions tab with the head SHA, because its token cannot publish the status. A pull request that is only behind `main` fails the `Branch contains the current main` step; comment `@dependabot rebase` on it, then run PR Validation again. Safe Merge refuses a `dependabot/…` head (it is not a trusted work prefix, see [CONTRIBUTING.md](../CONTRIBUTING.md)); Repository Control `merge-pr` takes any head except `main` and `recovery/*` and still needs PR Validation green on that head. Hosted behaviour is unverified.

**The hash locks** are on and apply to every pull request on this path, a bot's included. Which files they list, and what a Dependabot or release-engine pull request that edits a workflow needs, is in [AGENTS.md](../AGENTS.md) → Locked and verified and Automation that keeps `main` current. Nothing in this flow may disable, slow or reschedule a workflow or `.github/dependabot.yml`.
