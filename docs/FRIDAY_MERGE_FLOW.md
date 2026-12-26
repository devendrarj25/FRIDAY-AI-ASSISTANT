# FRIDAY — Repository Workflow

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Current shipping version: 1.3.5.7**

How a change reaches `main`, what protects `main`, how branches are cleaned up, and the owner's controls to undo or restore. It is for the owner and for anyone who changes the repository. The catalog of every workflow is [FRIDAY_GITHUB_ACTIONS.md](FRIDAY_GITHUB_ACTIONS.md), the publish clicks are [RELEASE.md](../RELEASE.md), the working rules are [AGENTS.md](../AGENTS.md).

**Contents:** [1. Path into `main`](#1-path-into-main) · [2. What protects `main`](#2-what-protects-main) · [3. Safe Merge](#3-safe-merge) · [4. Maintenance Cleanup](#4-maintenance-cleanup) · [5. How a merged branch is deleted](#5-how-a-merged-branch-is-deleted) · [6. Repository Control](#6-repository-control) · [7. Revert Center](#7-revert-center) · [8. Who acts in this flow](#8-who-acts-in-this-flow) · [9. The owner's steps](#9-the-owners-steps)

## 1. Path into `main`

Every change starts on a **non-main development branch** and reaches `main` only through a pull request:

```text
non-main branch
  → draft pull request
  → the owner marks it ready: PR Validation
  → optional FRIDAY Test Build
  → owner review
  → manual owner merge into main
  → merged work branch deleted
```

Never: a direct push to `main`, an automatic merge, or an automatic release after a merge.

- **PR Validation** does not run on a draft. Green means that the whole pack ran on the ready head; the job list and what green proves are in [FRIDAY_GITHUB_ACTIONS.md](FRIDAY_GITHUB_ACTIONS.md), section 6. A branch that does not contain `main` is refused within a minute.
- **An official release is separate.** The owner starts **FRIDAY Release** (`release.yml`) by hand (`workflow_dispatch`); it calls PR Validation and Safe Merge in the same run. Merging a product pull request publishes nothing.

## 2. What protects `main`

The workflows run the same way whether the repository is **public or private**; the server-side rules do not:

| Repository | What GitHub enforces |
| --- | --- |
| A public one (today) | Ruleset **Main Protection** on the default branch, with nobody on its bypass list: no deletion, no force-push, a pull request for every change, the merge-commit method only, and the status `PR Validation` from GitHub Actions green. It asks for no approving review. Ruleset **Tag Protection** refuses a force-push of a `v*` tag |
| A private free personal repository | Rulesets are not available there. Safety is then the workflow design and the owner's discipline, so merge through Safe Merge |

Read from the GitHub API on 2026-12-26. Required Code Owner review is not enforced in either case; `.github/CODEOWNERS` records `* @devendrarj25` as a reference.

| Control | File |
| --- | --- |
| Branch checks | `pr-validation.yml` |
| TEST EXE | `test-build.yml` |
| Merge (typed `MERGE`) | `safe-merge.yml`, or `repository-control.yml` with `merge-pr` |
| Merged-branch delete | `branch-cleanup.yml` |
| Unexpected push kept | `main-safety-recovery.yml` |

**Main Safety Recovery** watches every push to `main`. A push is normal only when the pushed commit is the merge commit of a merged pull request and its committer is GitHub's `web-flow` account; the committer tells a real merge from a branch head pushed straight to `main`, which also marks its pull request merged. A wrong "unexpected" costs one extra recovery branch, nothing more.

- Any other push is copied to `recovery/main-<timestamp>-<shortsha>` with a report in `recovery/<timestamp>.md`.
- A forced push also keeps the commit it overwrote, on `recovery/main-before-<time>-<sha>`.
- The committed report says `Actor: automated agent (name withheld)`; the real login goes to the run's summary only.
- The first push that creates `main` in an empty repository makes no recovery branch.
- `main` is never reset or force-pushed.

**Who may report the required check.** The merge gate (`scripts/check-contract.cjs`, used by Safe Merge, Repository Control and the FRIDAY Release gates) accepts `PR Validation` only from GitHub Actions: `creator.login` is `github-actions[bot]` on a status, `app.slug` is `github-actions` on a check run. It reads the list endpoint `/commits/{sha}/statuses`, newest entry for each context, because GitHub's combined `/status` endpoint names no creator. The same status from any other account never counts.

**A pull request opened by a workflow token** (Repository Control `create-pr`, `revert-commit`, `restore-commit`, and the release pull request of `stage=prepare`) starts no PR Validation, because GitHub starts no workflow from an event the workflow token caused. The owner runs PR Validation from the Actions tab with the head SHA, then merges.

## 3. Safe Merge

Actions → **Safe Merge** (`safe-merge.yml`), started by hand. The engine is `scripts/merge-engine.cjs`. It fails closed, and refuses unless `confirm` is exactly `MERGE`.

| Input | Meaning |
| --- | --- |
| `scope` | `auto` (every eligible pull request into `main`), `selected` (`pr_numbers`), or `release` (`release/v…` only) |
| `delete_branch` | delete the merged work branch (never a protected name) |
| `confirm` | must be `MERGE` |

All of this has to be true before a merge:

- The base is `main`; the pull request is open and not a draft.
- Its mergeability is not `CONFLICTING` or `UNKNOWN`, and its merge state is not `DIRTY`, `BLOCKED` or `BEHIND`.
- The head has a trusted prefix ([CONTRIBUTING.md](../CONTRIBUTING.md), section 5) and lies in this repository, not in a fork.
- Every reported check passed on the current commit, PR Validation included.
- A release pull request is the latest `release/v…`.

The merge is `gh pr merge --merge --match-head-commit`: no squash, no rebase, no `--admin`, no force-push.

## 4. Maintenance Cleanup

`maintenance.yml` runs weekly (`17 3 * * 1`) and by hand; by hand it only prints its plan unless `apply` is set. It removes:

- merged work branches that are not protected;
- TEST prereleases except the newest one;
- owner-only Test Build drafts beyond the newest 3 (draft prereleases tagged `<test tag>-draft.<run id>`, deleted by id; a published release is never selected);
- official app releases beyond the newest 3 (`keep_official`); a release that is not an app release is never counted or deleted;
- workflow runs beyond the newest 15 of each workflow (`keep_runs`).

A deleted release takes its tag with it (`--cleanup-tag`), so that version can no longer be rebuilt. With GitHub immutable releases switched on, a published release's tag cannot be deleted: each such delete is then a warning, never a failed run.

**Always kept:** `main`, `master`, `develop`, `development`, `release`, `recovery/*`, every branch that is not merged, and every branch an open pull request uses. The protected names stand once, in `PROTECTED_CASE_PATTERN` of `scripts/merge-engine.cjs`; `core/__tests__/merge-engine.test.ts` fails when `scripts/ci-sweep-branches.sh` or `maintenance.yml` differ from it.

**Reported, never deleted:** `stale` (no open pull request, a commit `main` lacks, last commit older than 30 days; a branch with no known date is never called stale) and `closedUnmerged` (the head of a pull request closed without a merge). The Branch Cleanup and Maintenance Cleanup summaries list both, and the owner decides.

## 5. How a merged branch is deleted

**Branch Cleanup** (`branch-cleanup.yml`) runs when a pull request into `main` is closed, deletes the merged head and then sweeps the other branches whose work is already in `main`. The repository setting "Automatically delete head branches" is on (read 2026-12-26), so GitHub often removed the head before; the workflow is right either way.

**The sweep.** Branch Cleanup, Safe Merge (with `delete_branch`) and Repository Control `merge-pr` call `scripts/ci-sweep-branches.sh`; Maintenance Cleanup uses the same collector. The two merge workflows sweep themselves because a merge made with the workflow token does not start Branch Cleanup.

1. `scripts/ci-branch-state.sh` collects each branch's tip, whether that tip is an ancestor of `main`, the open pull requests and the merged ones.
2. `scripts/merge-engine.cjs cleanup` decides. A branch goes only when its whole work is in `main`: its tip is an ancestor of `main`, or its tip is exactly the head commit of a merged pull request (a squash or rebase leaves no ancestor). A branch with an open pull request, with a commit `main` lacks, from a fork, never merged, or with a protected name stays.
3. `scripts/ci-delete-branch.sh` deletes.

A sweep that cannot read GitHub skips with a warning. Two sweeps wait for each other (`friday-branch-cleanup`), and none is cancelled in the middle.

**The delete.** `scripts/ci-delete-branch.sh <branch> [merged-sha]` reports success only when a read shows that the branch is gone, with up to five attempts and a growing pause.

- It keeps a branch whose tip moved after the merge, or that an open pull request uses as head or base.
- With the merged SHA it deletes by one compare-and-delete lease (`git push --force-with-lease=refs/heads/<branch>:<sha> origin :refs/heads/<branch>`), so a commit pushed in the meantime is never lost. That is a lease on deleting the branch, not a force-push of history, and there is no fallback to a delete that cannot compare the tip.
- Without a SHA (the weekly sweep, the owner's manual delete) it is the plain REST delete.
- The push authenticates through `scripts/ci-git.sh`, so no credential is stored.
- A branch that still stands is a warning on Safe Merge and an error on Branch Cleanup; the weekly cleanup takes any merged head that is left.

Why so careful: a plain `git push --delete` once met a transient GitHub error, the step printed "already removed", and the branch stayed. Tests: `core/__tests__/ci-merge-delete-branch.test.ts`, `core/__tests__/merge-engine.test.ts`.

## 6. Repository Control

`repository-control.yml` starts by hand only (`workflow_dispatch`), one run at a time.

| Action | Confirm | What you get |
| --- | --- | --- |
| `create-pr` | — | Opens a pull request when the two sides differ. It never merges |
| `merge-pr` | `MERGE` | Merges into `main` only, as a merge commit. The head may be any branch except `main` and `recovery/*`. PR Validation must have passed on that head commit; missing, running, stale or failed is refused. The merged branch is deleted unless `delete_branch_after_merge` is off |
| `revert-commit` | `REVERT` | Branch `revert/<utc>-<short>` from `origin/main`, `git revert`, then `npm ci`, type check and tests, then a pull request |
| `restore-commit` | `RESTORE` | `git read-tree --reset -u <sha>` on a `restore/…` branch as one new commit, the same checks, then a pull request. History moves forward |
| `delete-branch` | `DELETE` | Deletes one remote branch; the protected names of section 4 are refused |

There is no force-push of history, no reset of `main` and no silent merge. UNVERIFIED on a hosted run: `create-pr`, `merge-pr`, `revert-commit` and `restore-commit` in their present form.

## 7. Revert Center

The same two operations are in the app: Friday Hub → Revert Center (`src/components/friday/hub/RevertCenter.tsx`), backed by `electron/dev-workflow.cjs` (`revertCommit`, `restoreToCommit`). Each opens a new branch and a pull request, which the owner merges himself. The Hub can attach extra repositories; their tokens are kept as `github.token.<id>` in the encrypted store on this PC.

## 8. Who acts in this flow

Only the owner, `github-actions[bot]` and `dependabot[bot]` may start a workflow ([FRIDAY_GITHUB_ACTIONS.md](FRIDAY_GITHUB_ACTIONS.md), section 4). The rules for any tool are [AGENTS.md](../AGENTS.md) → Actions, pull, and merge.

| Actor | What it does in this flow |
| --- | --- |
| The owner | Runs every workflow by hand, reviews, merges, closes, and deletes branches |
| `github-actions[bot]` | Opens the release, revert and restore pull requests. A merge made through Safe Merge or Repository Control is recorded under its name |
| `dependabot[bot]` | Opens dependency and security pull requests (`.github/dependabot.yml`). Nothing it opens merges itself |
| Anyone else | Works on the one open work branch and stops |

**A Dependabot pull request** is read like any other: PR Validation on its head, then the owner's review.

- Its read-only token cannot publish the `PR Validation` status, so the owner runs PR Validation from the Actions tab with the head SHA.
- One that is only behind `main` fails `Branch contains the current main`: the owner comments `@dependabot rebase` on it, then runs PR Validation again.
- Safe Merge refuses a `dependabot/…` head, which is no trusted work prefix. Repository Control `merge-pr` or the merge button takes it.

**The hash locks** apply to every pull request on this path, a bot's included: [AGENTS.md](../AGENTS.md) → Locked and verified and Automation that keeps `main` current.

## 9. The owner's steps

| To | Do this |
| --- | --- |
| Check a draft | Mark it **Ready for review**, then wait for a green `PR Validation` |
| Merge | The merge button of the pull request (a merge commit), or Actions → Safe Merge with `scope` `selected`, the number, `confirm` `MERGE` |
| Close without merging | **Close pull request** on its page. Its branch stays until you delete it |
| Delete a branch | The Branches page, or Repository Control `delete-branch` with `DELETE` |
| Undo a merged change | Repository Control `revert-commit` or the Revert Center, then PR Validation with the head SHA, then merge |
| Go back to an older state | Repository Control `restore-commit`, then the same |
| Look at an unexpected push | Open the `recovery/main-…` branch and its report. Delete the branch when you no longer need it |
| Repair a red Dependabot pull request that edits a workflow | The lock refresh `node scripts/workflow-lock.cjs --write` has to be committed on its branch ([AGENTS.md](../AGENTS.md)) |
