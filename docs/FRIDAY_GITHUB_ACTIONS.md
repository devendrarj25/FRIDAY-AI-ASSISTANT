# FRIDAY — GitHub Actions Catalog (Repository Automation)

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Current shipping version: 1.3.5.7**

Every workflow under `.github/workflows` and every composite action under `.github/actions`: what starts it, what it may do, how a pull request is validated, how a release is built and published, how dependencies move, and which owner settings the automation needs. It is for the owner and for anyone who changes a workflow. The path into `main` is [FRIDAY_MERGE_FLOW.md](FRIDAY_MERGE_FLOW.md), the publish clicks are [RELEASE.md](../RELEASE.md), what goes into the EXE is [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md). Who may start them: [section 4](#4-who-may-start-a-workflow).

## Contents

- [1. State today](#1-state-today)
- [2. The life of a change](#2-the-life-of-a-change)
- [3. Catalog](#3-catalog)
- [4. Who may start a workflow](#4-who-may-start-a-workflow)
- [5. Changing a workflow, and what needs no change](#5-changing-a-workflow-and-what-needs-no-change)
- [6. PR Validation](#6-pr-validation)
- [7. The one Windows build in CI (`friday-build`)](#7-the-one-windows-build-in-ci-friday-build)
- [8. FRIDAY Test Build](#8-friday-test-build)
- [9. FRIDAY Release](#9-friday-release)
- [10. Scheduled workflows](#10-scheduled-workflows)
- [11. Dependabot and dependency updates](#11-dependabot-and-dependency-updates)
- [12. Tokens, secrets and downloaded tools](#12-tokens-secrets-and-downloaded-tools)
- [13. GitHub Settings → Branches: the exact required check names](#13-github-settings--branches-the-exact-required-check-names)
- [14. Diagnosing a stuck release](#14-diagnosing-a-stuck-release)
- [15. Research decisions](#15-research-decisions)
- [16. Open and not built](#16-open-and-not-built)

## 1. State today

| Topic | State | Section |
| --- | --- | --- |
| Workflows | Eleven files. Add one only when no existing one fits | 3 |
| Composite actions | Four: `checkout`, `friday-node`, `python`, `friday-build`. No `uses:` points outside this repository | 2, 7 |
| Hash lock | `config/workflow-lock.json` is on over the eleven workflows and four actions | 5 |
| Who may start | The owner, `github-actions[bot]`, `dependabot[bot]` | 4 |
| Required status | One: `PR Validation`. Fourteen jobs; a draft runs only the secret scan | 6, 13 |
| Publishing | FRIDAY Release and FRIDAY Test Build, both draft first, both read the files back | 8, 9 |
| Tool versions | The newest release at every run; only the gitleaks image is pinned | 12 |

**What hosted runs have shown** (read from the run history on 2026-12-26; the runs themselves: [AUDIT.md](../AUDIT.md), section 4):

- **PR Validation** has been green in every job of a code change, the Windows jobs included (run 676, 2026-12-25).
- **FRIDAY Release** published 1.3.5.7 on 2026-12-16 with `publish`, `confirm` and `cleanup` green: draft first, eight files, read back. That run resumed a merged version, so `prepare` to `verify-main` did not run in it.
- **FRIDAY Test Build** published a TEST prerelease the same day.
- **Dependabot**, Maintenance Cleanup, Branch Cleanup, Main Safety Recovery, Auto Recover and Health Weekly run green. Repository Control ran `delete-branch`.

**UNVERIFIED on a hosted run:** the present form of `stage=all` from `prepare` to `verify-main`, `stage=verify`, `mode=rebuild`, a pull request build in Test Build, the attestation check (GitHub's immutable releases are off), `create-pr`, `merge-pr`, `revert-commit` and `restore-commit` of Repository Control, and the signing of an EXE. A path that only a failure reaches is tested on Linux, not by a run. Linux evidence is not a Windows verification.

**This catalog stays true by tests.** `core/__tests__/workflow-documentation.test.ts` fails when a workflow is missing here or a removed one is still named, `core/__tests__/workflow-lock.test.ts` when a file changes without the lock refresh, `core/__tests__/workflow-resolver.test.ts` when a `run:` line names a script, action or npm script that does not exist. A workflow change updates this file in the same change.

## 2. The life of a change

A workflow is a YAML file GitHub runs on its own machines. It has jobs, a job has steps, and a step runs a shell command or one of the four composite actions: `checkout` fetches the code, `friday-node` installs Node.js and npm, `python` puts a Python on PATH, `friday-build` runs the Windows CMD build.

1. **A ready pull request into `main`** starts **PR Validation**, which publishes one commit status. A documentation-only change takes the short path.
2. **The owner merges.** **Branch Cleanup** deletes the merged branch and every other branch whose work is already in `main`; **Main Safety Recovery** checks that the push came from a merged pull request and keeps a copy when it did not.
3. **The owner may run FRIDAY Test Build** on any ref for a TEST installer.
4. **The owner runs FRIDAY Release** to publish: it plans the version, opens a release pull request, validates that exact commit, merges it through **Safe Merge**, builds on Windows, publishes and reads the files back.
5. **On a schedule** run Health Weekly, Security Scan, Auto Recover and Maintenance Cleanup. **Repository Control** is the owner's manual tool for merging, undoing and deleting.

## 3. Catalog

| File | Name | Trigger | Jobs | Permissions |
| --- | --- | --- | --- | --- |
| `pr-validation.yml` | PR Validation | `pull_request` into `main`; by hand (`sha`); called by FRIDAY Release (`sha`, `head_ref`, `caller`) | `gate`, `static`, `kernel`, `kernel-windows`, `tests-linux` (4 shards), `tests-windows` (4 shards), `package-windows`, `lifecycle-windows`, `update-windows`, `root-update-windows`, `audit`, `secrets`, `docs-only` (4 shards), `validate` | read-only; `static` adds `contents` and `statuses` write (docs heal, status), `docs-only` and `validate` add `statuses: write` |
| `test-build.yml` | FRIDAY Test Build | by hand (`ref`, `package`, `publish`) | `test-build` | `contents: write`; `actions`, `checks`, `statuses`, `pull-requests` read |
| `release.yml` | FRIDAY Release | by hand (`stage`, `mode`, `release_type`, `title`, `notes`) | `plan`, `prepare`, `pin`, `evidence`, `validate`, `confirm-checks`, `merge`, `verify-main`, `publish`, `confirm`, `cleanup`, `summary` | read-only; `prepare` adds `contents` and `pull-requests` write, `publish` and `cleanup` add `contents: write` |
| `safe-merge.yml` | Safe Merge | by hand (`scope`, `pr_numbers`, `delete_branch`, `confirm`); called by FRIDAY Release | `merge` | `contents` and `pull-requests` write; `checks`, `statuses`, `actions` read |
| `repository-control.yml` | Repository Control | by hand (`action`, `source_branch`, `target_branch`, `pr_number`, `commit_sha`, `branch_name`, `delete_branch_after_merge`, `confirm`) | `control` | as Safe Merge |
| `maintenance.yml` | Maintenance Cleanup | `17 3 * * 1`; by hand (`apply`, `keep_official`, `keep_runs`) | `cleanup` | `contents` and `actions` write, `pull-requests` read |
| `branch-cleanup.yml` | Branch Cleanup | `pull_request` closed on `main` | `delete-merged-branch` | `contents: write`, `pull-requests: read` |
| `main-safety-recovery.yml` | Main Safety Recovery | `push` to `main` | `preserve-unexpected-push` | `contents: write`, `pull-requests: read` |
| `health-weekly.yml` | Health Weekly | `23 4 * * 1`; by hand | `health` | `contents: read`, `issues: write` |
| `auto-recover.yml` | Auto Recover | `41 */12 * * *`; by hand | `recover` | `actions: write`, `contents` and `pull-requests` read |
| `security.yml` | Security Scan | `37 5 * * 2`; by hand | `secrets`, `scope`, `codeql` (a notice), `audit` | `contents: read` |

Times are UTC. Linux jobs run on `ubuntu-latest`; `prepare`, `publish`, `test-build` and the jobs named `*-windows` run on `windows-latest`. Every job has a time limit. A publishing workflow is never cancelled in the middle.

## 4. Who may start a workflow

Three actors: the repository owner, `github-actions[bot]` and `dependabot[bot]`. The first step of every job that waits for no other job checks `github.actor` and `github.triggering_actor` and stops for anyone else, before a checkout, a secret or a minute is used; the jobs behind it inherit the answer. A stranger's pull request from a fork is refused this way. The owner's rerun of a Dependabot run passes. `core/__tests__/ci-workflows.test.ts` fails when an entry job loses that step.

GitHub's own **workflow execution protections** (Settings → Actions → General) are a separate setting that only the owner can change. They may refuse `github-actions[bot]` before any job exists: a release pull request then shows PR Validation `startup_failure` with no jobs. The release is not blocked, because its own run validates the pinned commit.

## 5. Changing a workflow, and what needs no change

**The rule** is [AGENTS.md](../AGENTS.md) → GitHub workflows: only when the task's own work needs it, the smallest change, the effect read on every workflow that shares the behaviour, the YAML and the workflow tests run locally, this file in the same change.

- **The lock.** `node scripts/workflow-lock.cjs` checks the recorded SHA-256 of each file (line endings normalised); `--write` records them anew. An edit without it fails `npm test`. No lock lists a file that Dependabot or the release engine rewrites, and the lock test pins that.
- **How an action is called.** `checkout` as `$/.github/actions/checkout` (it is loaded from the workflow's own commit), the other three as `./.github/actions/<name>`.
- **Shell traps the tests hold.** A `shell: bash` step runs as `bash -e -o pipefail`, so an unguarded `grep`, `git config --get*` or `git diff --quiet` that finds nothing ends the job (`core/__tests__/ci-step-exit-codes.test.ts`). A `cmd` step takes the exit code of its last command only, so each line ends with `|| exit /b 1` and npm is started with `call`. A branch name, title, body or input never stands inside a `run:` line; it goes through `env`.

**What follows FRIDAY by itself:**

- **A new test** under `core/__tests__/` or `kernel/tests/` runs without a list. `scripts/tests-required.cjs` warns when code changed without a test.
- **A new check** is a gate in `scripts/preflight.cjs`; `core/__tests__/one-gate.test.ts` fails until PR Validation runs it too.
- **A new Node or Python line** is one edit of `config/toolchain-versions.json`. `friday-node` reads `nodeLine`, `nodeMinimum` and `npmMinimum` there (`package.json` `engines` for an older ref), takes the newest patch of the line, checks its SHA-256 and holds npm to the major of the floor. `python` uses the series `scripts/python-fit.cjs` chooses: the newest of `pythonPrefer` for which every kernel package installs on Windows. When a runner image lacks it, uv installs it on Linux, or an older listed series is used; never a newer one, never one outside the list.
- **Runner images** (`ubuntu-latest`, `windows-latest`) move with GitHub.

## 6. PR Validation

### The jobs

| Job | Runner | Cap (min) | What it proves |
| --- | --- | --- | --- |
| `gate` | Linux | 5 | Who started it, full or documentation-only, and `Branch contains the current main`: a branch behind `main` is refused before any heavy job (local twin: `scripts/check-main-contained.cjs`) |
| `static` | Linux | 30 | Types, ESLint, kernel ruff (check and format), documents and version in sync, folder layout, architecture audit, provenance, no added build output, `check-test-literals`, `test:winsim` (a SIMULATION), actionlint, zizmor, and a clean tree after `docs:sync` and the renderer build |
| `tests-linux` | Linux | 20 | Four Vitest shards; a PowerShell test file that silently skipped fails its shard |
| `kernel` | Linux | 30 | Kernel pytest, the skip ceiling (`scripts/check-kernel-skips.cjs`), the pyright baseline |
| `kernel-windows` | Windows | 45 | Kernel pytest and the skip ceiling on Windows, and every tracked `.ps1` and `.psm1` parsed by Windows PowerShell 5.1 and PowerShell 7 (`scripts/powershell-parse-all.ps1`) |
| `tests-windows` | Windows | 30 | Four Vitest shards |
| `package-windows` | Windows | 60 | The whole CMD chain (setup, Doctor, build, boot, readiness with the fake model, packaged self-check), then a clean checkout |
| `lifecycle-windows` | Windows | 45 | The installer: install, boot, reinstall, silent update while it runs, uninstall with data kept |
| `update-windows` | Windows | 45 | The newest published release updated to this build, then uninstalled, then erased |
| `root-update-windows` | Windows | 45 | `update:root` on a throwaway repository: the happy path, a diverged and a dirty checkout, a downloaded archive; then `update-root.cmd --check` |
| `docs-only` | Linux | 30 | The short path of a documentation-only change: documents, version, types, provenance, secret scan and the full Vitest suite in four shards |
| `secrets` | Linux | 15 | gitleaks over the full history, with the network off |
| `audit` | Linux | 15 | The advisory policy, and a dependency review of what the pull request adds |
| `validate` | Linux | 10 | Publishes the one status |

A code change starts at most 17 jobs at once. The longest is `package-windows`, about 22 minutes on 2026-12-25; the Linux jobs end within about 8.

### How the result is judged

- `validate` runs whenever `gate` succeeded and judges every job in its `needs` through `scripts/pr-validation-aggregate.cjs`. A new job is judged without a list; `core/__tests__/pr-validation-design.test.ts` fails when a job is missing from `needs`.
- Every job must succeed. `skipped` passes only for the documentation-only scope and only for jobs that change cannot reach. Cancelled, missing, unknown or behind `main` is a failure.
- A phase of the Windows build that reports `skipped:` fails its job (`strict`), so a missing smoke never reads as green.
- `update-windows` skips the update only on HTTP 404 (no published release); it then runs the `erase` scenario on a fresh install. Any other answer fails.
- A newer push cancels the older run of the same pull request. Two pull requests never cancel each other.
- The Vitest shards run with `--retry 0`, and `isolate` stays on: switching it off was never proven safe. Each shard names its first failures and its slowest files in the summary (`scripts/vitest-failure-summary.cjs`).
- `kernel/tests/SKIP_CEILING.txt` holds the most tests that may skip per optional package and system. A count may shrink, never grow.
- The commit under test of a pull request is GitHub's merge commit (`refs/pull/<n>/merge`), not the branch tip.
- A pull request carries the version already on `main`, so `update-windows` proves an in-place update; a real version increase is exercised by FRIDAY Release.

### What runs, and what does not

| Situation | What runs | Why the rest is safe to skip |
| --- | --- | --- |
| Draft pull request | The secret scan | A draft cannot be merged; the full run starts when the owner marks it ready |
| Any code, config, workflow, script, capability, or `CHANGELOG.md` | Everything except `docs-only` | |
| Documentation only (`scripts/pr-scope.cjs`) | `gate`, `docs-only`, `secrets`, `validate` | No file the other jobs read or pack changed |
| By hand with a `sha` | Everything except `docs-only` | |
| A commit with a green status not older than 7 days | FRIDAY Test Build and FRIDAY Release reuse it (`scripts/validation-freshness.cjs`), also from a merge commit's second parent with the same tree | The tree did not change |

`scripts/pr-scope.cjs` is the only definition of "documentation only". The workflow reads it from the **base** commit, so a pull request cannot rewrite the rule that judges it. Anything unknown, an empty list, or more than 3000 changed files means the full run. PR Validation has no `paths-ignore`: a required check GitHub skips stays pending and blocks the merge.

### Provenance and hygiene

These run before `npm ci`, so a mistake shows within about a minute.

- `scripts/check-provenance.cjs` reads the commits and the pull request's title and body. It refuses a tool-named author or trailer, a "generated with" or "generated by" line, a robot mark, a session link, and `github-actions[bot]` as an author. `GitHub` as the committer of a change merged on github.com passes.
- `dependabot[bot]` passes with exactly its own no-reply address, as author, committer or co-author, and its sign-off with `support@github.com`. In a Dependabot pull request the quoted release notes may say "generated with"; only a tool named as co-author is refused there.
- `scripts/check-added-files.cjs` refuses build output, caches, logs, installers, a file over 5 MiB, and the folders and rule files a coding tool leaves behind.
- Some tools add a footer to a pull request on their own, so its body is read back after writing ([AGENTS.md](../AGENTS.md) → Identity and provenance).
- `npm run setup:hooks` gives a clone the same check as a `commit-msg` hook, and preflight as a `pre-push` hook.

### The documentation repair

When the documents or the version are out of sync, `static` repairs them (documents, empty `.gitkeep` files, and the version files the release engine writes: `package.json`, `package-lock.json`, `src/lib/friday/version.ts`, `LICENSE`, `config/friday-version.json`, `installer/build/friday-version.nsh`; nothing else, never `npm audit fix`) and pushes one commit to the branch of a same-repository pull request. A push by a workflow starts no new run, so the run publishes its status on both commits. The repair runs without a token; only the push step has one. A run cancelled between the push and the status loses nothing: a rerun finds the repair in place.

### The same gates on your machine

- `npm run preflight` (also `npm run validate:local`) runs the cheap gates first, goes on after a failure, prints one table and says for each PR Validation job whether it would block the merge. `--full` adds the suite and the Windows pack, `--changed` keeps the gates the diff can affect, `--job <id>` runs one job's gates.
- A tool that is not installed shows `SKIP`, never `PASS`. An offline check of `main` shows a notice, but a branch behind the last fetched `main` still fails.
- `npm run test:winsim` reruns the tests that read the Windows environment with a Windows-shaped one. `check-test-literals` refuses a bare `taskkill` or `powershell` in such a test (use `isTaskkill` and `isPowershell` of `core/__tests__/helpers/windows-host.ts`; exceptions with a reason: `config/test-literals-allow.json`). Neither is a Windows run.
- `npm run pr:status` reads the newest run of the branch, with `--logs` the failing lines. It only reads.
- **Tests that need a network, Git history or a desktop** skip visibly where that is missing and stay beside a test that needs nothing; `node scripts/test-audit.cjs` lists them. Under `CI` a missing pyright fails.

### The update smoke and the readiness run

- `scripts/windows-installer-smoke.ps1` takes its scenario from `FRIDAY_SMOKE_SCENARIO` (`lifecycle`, `update`, `erase`). `update` covers the in-app update, a Setup run by hand over the earlier release (`/S /D=`), an update while FRIDAY runs, a keep file in each of 12 data folders after every step, and the erase of an old install.
- A refusing Setup (exit code 2) writes its reason to `%TEMP%\friday-setup-refusal.txt`, which the smoke prints. Each failed check is one `::error title=Installer smoke::` line.
- `scripts/readiness-test.cjs` seeds the memory model into its throwaway root and prints the kernel log for a failed start.
- `kernel-windows` keeps its temp files on the data drive, because some tests write model-sized files. `tests-windows` does not, on purpose. `core/__tests__/helpers/windows-rm-retry-setup.ts` retries a delete Windows holds.

## 7. The one Windows build in CI (`friday-build`)

`.github/actions/friday-build/action.yml` runs `scripts\build-windows.cmd`, the same command the owner runs as `npm run build:win`, so CI and the CMD build cannot drift apart. What the build does is in [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md).

| Caller | Setup and Doctor | What is special |
| --- | --- | --- |
| `package-windows` | yes | `strict`; its installer smoke runs in `lifecycle-windows` instead (`installer-smoke-elsewhere`, honoured for this caller only) |
| `lifecycle-windows`, `update-windows` | no | `through: package`, `targets: nsis`, `strict`, then their own smoke. Each builds its own installer, because no artifact action is allowed to hand one over |
| FRIDAY Test Build | yes | `channel: test`, `caller: test`; time limit 120 minutes |
| FRIDAY Release `publish` | yes | `caller: release`; time limit 120 minutes |

- **`caller`** is `pr-validation`, `test` or `release`, never `cmd` or `npm`: those mean the owner's own PC, where readiness and the installer smoke are skipped.
- **Inputs** that are not a plain word, number or path are refused, and each reaches a script through an environment variable.
- **Speed only.** The Windows jobs ask Defender to leave the workspace and temp alone; a refusal is a notice.
- **One run id.** `FRIDAY_RUN_ID` joins setup, Doctor and the build, so each tool is resolved from its official source once and the build packs what setup installed. In Test Build it belongs to the build step only: on the whole job it breaks the test suite.
- **Tools on a runner.** A missing tool is installed at its newest release, and a tool the image already has is reused as it is, because the update policy is off under `CI`. The extras for an own PC stay off (`FRIDAY_PREFETCH=0`, `FRIDAY_SETUP_UPDATE=0`).
- **The report** is the job summary: the verdict (`FRIDAY BUILD READY` only when the installer smoke ran and passed, else `PARTIAL` or `FAILED`), every phase, the open items and the SHA-256 of every file. There is no Actions artifact.
- **The floor of the Windows jobs.** They run `npm run setup`, which needs Windows 11 (every edition) and 8 GB of memory (`config/setup-thresholds.json`). A public repository's `windows-latest` has more than that; a private one needs a larger runner label (GitHub documents 7 GB there), and is unverified.

**The signing certificate comes last and leaves first.** The PFX comes from the two repository secrets, is written to `RUNNER_TEMP` only after setup, Doctor and prepare, and is deleted right after the build whatever happens. Inside the build only the pack and `sign-hook` phases receive it. Everything else, freshly downloaded tools included, runs without it. No certificate means an unsigned build. Test: `core/__tests__/ci-sec-hardening.test.ts`. Whether to buy one: section 15 and [INSTALL.md](../INSTALL.md).

## 8. FRIDAY Test Build

Builds any ref of this repository as FRIDAY Test, which stands beside the official app. It never touches `main`, never changes the version and never makes a stable release.

- **`ref`** is a branch, a tag, `refs/pull/<n>/head` or `merge`, a full commit SHA, or a pull request as `42` or `pr/42`; empty means the ref the run was started on. Each form is matched exactly; allowed characters are letters, digits and `. _ / @ + -`. A pull request of a fork, and a commit on no branch or tag of this repository, are refused, because the ref's own scripts run in the build.
- **Signing** happens for a branch or a tag only; a SHA or a pull request builds unsigned, with a notice.
- **`package`** chooses portable, installer, both, or only the unpacked folder. With `publish` it has to include an installer.
- **The version** is a prerelease of the version that comes next ([VERSIONING.md](../VERSIONING.md), section 1).
- **`publish` off:** the files are kept as a draft prerelease tagged `<test tag>-draft.<run id>` that only the owner sees. The summary prints the link. It does not count as a TEST number.
- **`publish` on:** a TEST prerelease on the test update channel, draft first and read back. The run then keeps the newest 3 TEST prereleases; the weekly Maintenance Cleanup keeps the newest one.
- **Type check and tests** are skipped when the commit already has a fresh green PR Validation.

Two publishing builds never overlap, so they cannot take the same number; a build that publishes nothing is replaced by a newer one of the same ref. Tests: `core/__tests__/ci-rel-test-build-refs.test.ts`, `core/__tests__/ci-test-build-version.test.ts`, `core/__tests__/ci-build-recipe.test.ts`.

## 9. FRIDAY Release

The only workflow that versions, tags, packs the official build or creates a stable release. The clicks and what each input does are in [RELEASE.md](../RELEASE.md); the numbers are [VERSIONING.md](../VERSIONING.md). It runs from `main` only.

| Job | What it does |
| --- | --- |
| `plan` | Reads tags, releases and pull requests and decides the next safe step; stops on an unclear state |
| `prepare` | Moves the version and the notes, checks them, opens the release pull request, closes superseded ones. The suite runs here only for `stage=prepare`; on `all`, `validate` runs it on the same tree |
| `pin` | Fixes the exact commit of the release pull request |
| `evidence`, `validate`, `confirm-checks` | Waits for or runs PR Validation on that commit, then reads the status again |
| `merge`, `verify-main` | Safe Merge, then proof that `main` holds that tree |
| `publish` | Notes from the reviewed file, a fresh green status, the Windows build, no blocker left, the GitHub release |
| `confirm` | Reads the published files back and checks them against the manifest |
| `cleanup` | Keeps the newest 3 official releases |
| `summary` | One line for each job; a release that is public but not confirmed is named with its two ways out (`stage=verify`, `mode=rebuild`) |

**What stops a publish.** A missing, stale or red `PR Validation`; a build report without a passed installer smoke; a `STILL BROKEN` blocker of Doctor; a missing file among the eight ([RELEASE.md](../RELEASE.md), After a successful publish); a file of 2 GiB (2147483648 bytes) or more.

**Draft first.** `scripts/ci-publish-release.sh` creates a draft, uploads each file by the release's id, compares each SHA-256 with the built file, and only then publishes, which creates the tag at the built commit. A mismatch, a missing file or a failed publish deletes the draft; a public release is never deleted. Uploads are tried three times (`FRIDAY_UPLOAD_BACKOFF`), and a list that lags behind is read again (`FRIDAY_LIST_BACKOFF`, `FRIDAY_VERIFY_BACKOFF`). A draft never counts as a published version.

**Read back.** `scripts/verify-published-release.cjs --retries 4 --wait 30` compares what GitHub serves with `friday-update.json`, `friday-bundle.json` (the build record, written by `scripts/release-manifest.cjs` through `electron/build-bundle.cjs`) and the checksums. When the repository has immutable releases on, it also checks GitHub's attestation of each file; when the setting cannot be read it fails.

**`rebuild`** replaces the files of a published version in place and is refused for an immutable release: publish the next version then.

**Called workflows.** `validate` and `merge` call `pr-validation.yml` and `safe-merge.yml` with `caller: friday-release`; both refuse any other caller. Inside a called workflow `github.event_name` stays the caller's event, so the guard reads `github.workflow` and `github.workflow_ref`. The release pull request's body is cut at 60000 characters with a pointer to the notes file.

FRIDAY makes, hosts and publishes no model weights; models come from their own upstream. Tests: `core/__tests__/ci-release-publish.test.ts`, `core/__tests__/official-publish.test.ts`, `core/__tests__/ci-rel-publish-guards.test.ts`, `core/__tests__/release-resume.test.ts`.

## 10. Scheduled workflows

They keep a project healthy that is worked on in bursts. None of them versions, tags, publishes, merges or changes code. Maintenance Cleanup is described in [FRIDAY_MERGE_FLOW.md](FRIDAY_MERGE_FLOW.md), section 4.

- **Health Weekly** (Monday) runs the script of `npm run resume` on `main` and keeps one issue, "FRIDAY health check failing", open while something is wrong. The run stays green; the issue is the alert. A blocking advisory is a warning there. It also reports a pinned tool that is behind a release at least 14 days old (`scripts/pin-freshness.cjs`) and every cap of `config/version-caps.json` whose reason is gone (`scripts/cap-watch.cjs`).
- **Auto Recover** (every 12 hours) re-runs validation that never started because the minutes had run out: PR Validation, Health Weekly and Security Scan only, for open pull request heads or scheduled runs of the last 30 days, at most 5 in one pass. A run that recorded any step, a timeout included, is a real result and is left alone.
- **Security Scan** (Tuesday) runs gitleaks over the full history and `scripts/advisory-audit.cjs` on `main`. Its CodeQL job only says that CodeQL does not run, because `github/codeql-action` is not on the allow-list; on a private repository it is skipped.
- **The advisory policy.** High, critical and unknown severity fail, unless `config/advisory-allow.json` lists the id with an expiry that is still ahead. Moderate and low warn. An npm error, a missing table or an empty pip-audit answer is a failure, never "no findings".
- **`.gitleaksignore`** lists the known false alarms by fingerprint, and `core/__tests__/model-router-max.test.ts` pins the list. A fingerprint holds the commit, the file and the line, so a public hash that moves to another line in a new commit needs a new entry.

GitHub switches off the schedules of a public repository after 60 days without activity: after a long gap re-enable them in the Actions tab, or run `npm run resume`. Auto Recover needs minutes itself, so it acts on the first schedule after they come back.

## 11. Dependabot and dependency updates

`.github/dependabot.yml` opens pull requests; nothing merges itself.

- **When.** npm and the kernel's pip packages weekly (Monday), because each pull request costs a full Windows run. GitHub Actions daily, over `/` and the four action folders. Security updates at once and ungrouped, whatever the schedule.
- **How many.** Two groups for each ecosystem, `…-minor-and-patch` and `…-major`, one pull request each, so a major that needs work never holds the small ones back.
- **Waiting.** Version updates wait 7 days after a release, because zizmor fails a shorter `cooldown`. FRIDAY herself does not wait: setup, Doctor and the build read the newest release at run time, and a floor only decides what a fresh checkout starts from.
- **Ignored** are only packages held by a cap of `config/version-caps.json` that names them for Dependabot: the `typescript` major (`typescript-below-7`), `elkjs` minor and major (`elkjs-0-12-2`), `indic-transliteration` minor and major (`indic-transliteration-below-2-4`). `electron-builder-latest-tag-lag` needs no entry: Dependabot reads the lower `latest` tag and proposes nothing. When a cap lifts, its `ignore` goes with it; `core/__tests__/project-governance.test.ts` fails when the two files disagree.

**Reading a red Dependabot run or pull request:**

| What you see | Cause and repair |
| --- | --- |
| A security run: "a patched version exists … would downgrade electron-builder" | A parent package asks for an older major, so Dependabot's only path is to downgrade the parent. Add an `overrides` entry in `package.json` whose selector is the advisory's version **range** (`"tar@>=7.0.0 <8.0.2": ">=8.1.2"`), not the range a package asks for today: such a selector matches nothing. `core/__tests__/project-governance.test.ts` reads the lockfile for `minimatch`, `tar` and `glob` in their advisory ranges |
| Only `prettier/prettier` errors after a prettier update | Run `npx prettier --write .` on the branch |
| `docs`, `floors` or lock tests | A test pins a version. `core/__tests__/floors-latest.test.ts` holds a major line and a floor, never an exact range |
| A workflow or action was edited | The lock refresh of section 5 has to be on that branch |
| `Branch contains the current main` | The owner comments `@dependabot rebase` ([FRIDAY_MERGE_FLOW.md](FRIDAY_MERGE_FLOW.md), section 8) |

The overrides in `package.json` today: `global-agent`, `@electron/asar`, `minimatch`, `glob`, `tar`, `rimraf`, `semver`. The `rimraf` one would break electron-builder's Squirrel target, which FRIDAY never builds.

## 12. Tokens, secrets and downloaded tools

- **Tokens.** Read-only by default; a job raises only what it needs, and a write token is named on the steps that call `gh` or push, never on the job, so the pull request's own code does not see it.
- **No credential on disk.** A checkout that pushes nothing passes `persist-credentials: "false"`. The jobs that must push remove the credential before `npm ci`. A later fetch or push goes through `scripts/ci-git.sh`, which gives one git command the token and writes nothing. Repository Control, Main Safety Recovery, Maintenance Cleanup and Branch Cleanup keep the checkout credential: they run no code of a pull request. `core/__tests__/ci-credential-step.test.ts` runs the removal step.
- **No `pull_request_target`,** no `workflow_run`, no cache action, no artifact action.
- **No third-party action.** Every `uses:` is this repository's own, so there is no action SHA to keep.
- **Commits a workflow makes** carry the owner's name.

| Tool | Version | Guard |
| --- | --- | --- |
| Node.js, npm, Python | `config/toolchain-versions.json` (section 5) | SHA-256 from nodejs.org; python-build-standalone hashes built into uv |
| zizmor, pip-audit, uv | newest on PyPI at every run | each in its own throwaway environment under `RUNNER_TEMP`, called by its full path, so it never touches the job's Python |
| actionlint, shellcheck | newest release (`scripts/run-actionlint.cjs`) | the release's own digest; without the feed the last verified copy; with neither the step stops |
| gitleaks | the one pin, tag and digest in `pr-validation.yml` and `security.yml` | runs without a network; `scripts/run-gitleaks.cjs` reads the same reference; `scripts/pin-freshness.cjs` watches it |

zizmor runs offline over the whole `.github` folder and fails at medium and above. Reproduce it with `zizmor --offline --min-severity medium .github`. A finding is fixed in the workflow; an inline ignore carries its reason. `cap-watch` cleans every string it prints, because a registry answer that starts with `::` would be a command to the runner.

## 13. GitHub Settings → Branches: the exact required check names

This is a **repository setting, not repository code**. If the required name does not match, GitHub reports `mergeStateStatus: BLOCKED`. The name is exactly:

```text
PR Validation
```

GitHub's picker may also offer `PR Validation / validate` (workflow name `/` job name). Pick **one**, never both. `scripts/check-contract.cjs` accepts either.

| Setting only the owner can change | Wanted | Read on 2026-12-26 |
| --- | --- | --- |
| Ruleset on `main` | a pull request, `PR Validation` from GitHub Actions, no deletion, no force-push | on ([FRIDAY_MERGE_FLOW.md](FRIDAY_MERGE_FLOW.md), section 2) |
| Automatically delete head branches | either way | on |
| Dependency graph | on, or the dependency review of PR Validation fails | on (its runs are green) |
| Allowed actions | only those owned by `devendrarj25` | not read |
| Allow GitHub Actions to create and approve pull requests | on, for the release, revert and restore pull requests | not read |
| Dependabot alerts and security updates, secret scanning, push protection | on | not read |
| Immutable releases | optional; try a rebuild first, because a rebuild of a published version is refused then | off for the published releases |
| Merge queue | not used | — |

## 14. Diagnosing a stuck release

**A publish that failed after the merge** leaves `main` at the new version with no tag. Start FRIDAY Release again with the default inputs: it resumes that number. The evidence is the green status of `main`'s head commit or, when the trees are equal, of the merged pull request head. So a fix reaches `main` through a pull request with its own green PR Validation, merged as a merge commit, with nothing else landing after it. If `main` moved, run PR Validation on its new head first.

| Symptom | Cause and fix |
| --- | --- |
| `pull request moved` | A push landed after the commit was pinned. Run FRIDAY Release again with `mode` `auto` |
| `does not invent the next number` | The number on `main` is already published. Use `mode` `update` with a `release_type` ([RELEASE.md](../RELEASE.md)) |
| It looks for the release branch of another version | `plan` pins the version that `mode` and `release_type` give. Rules: [VERSIONING.md](../VERSIONING.md), section 4 |
| `GitHub Actions is not permitted to create or approve pull requests` | The setting of section 13 is off. The release branch is already pushed: open the pull request, or switch it on and run again |
| `no open release Pull Request exists` in `pin` | `prepare` made none. It fails when its decision differs from the plan; read its log |
| `startup_failure`: an action is not allowed | A `uses:` points outside this repository. Checkout, Node and Python come from `.github/actions` |
| `startup_failure`: `Actor is not allowed to trigger Actions workflows`, or no jobs for a bot | The workflow execution protections (section 4). The owner runs PR Validation from the Actions tab with the commit's SHA |
| Safe Merge `startup_failure` without jobs | `delete_branch` is a string (`true` or `false`) and `confirm` has no default; both must be sent |
| Workflow dispatch answers HTTP 403 | An integration token cannot start workflows. The owner starts them |
| `required check "PR Validation" has not reported` | Validation ran on another commit |
| Safe Merge `GraphQL: Resource not accessible` | The token lacks `actions: read` |
| Safe Merge `merge state is BLOCKED` | A required name that does not match (section 13) |
| Safe Merge `head branch is not a trusted work branch` | The prefix is not in `TRUSTED_HEAD` of `scripts/merge-engine.cjs` |
| Safe Merge does nothing | `confirm` was not `MERGE` |
| A merged branch is still there | [FRIDAY_MERGE_FLOW.md](FRIDAY_MERGE_FLOW.md), section 5. Delete it on the Branches page or let Maintenance Cleanup do it |
| `npm ci` stops with `ECONNRESET` | A network reset of the runner. The Linux installs of PR Validation try three times; run a failed Windows job again |
| `duplicate-stems.test.ts` lists `.cache/electron-builder/…` | A test that walks the checkout has to skip `.cache` |
| `Orphan FRIDAY is still running after the boot self-test` | A process under the install folder did not end; the smoke names its pid and path |
| `packaged self-check: python failed` | The embeddable Python ships no pip; the check writes its `._pth` and runs get-pip |
| `packaged self-check: stt-self-test failed` | The embeddable Python leaves the script's folder off `sys.path`; `kernel/stt.py` adds its own |
| No matching version of a kernel package | The runner's newest Python has no wheel for it. `scripts/python-fit.cjs` chooses the series ([FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md)) |
| `GitHub Personal Access Token is not set` | electron-builder wants to publish under `CI`. `scripts/electron-pack.cjs` passes `--publish never` |
| `pack.bin` missing under `win-unpacked\resources` | `to` of an extra resource is relative to the resources folder |
| A stub named `gh` is not found in a Windows test | Windows runs no shebang file: the stub is `gh.cmd`, started through `spawnDirect` of `scripts/win-spawn.cjs` |
| `docs-only` plugin tests: `Cannot find module` | Docker and Podman mount the workspace at the same path as on the host; Windows uses `/work` |

## 15. Research decisions

ADOPT is built as described, ADAPT in a reduced form, REJECT is left out on purpose. The date is the day the source was read; a row without one is older than 2026-11-28.

| Topic | Source | Decision | Reason |
| --- | --- | --- | --- |
| One workflow starting another | [Workflow execution protections](https://github.blog/changelog/2026-09-17-workflow-execution-protections-in-github-actions-generally-available), [reusable workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations) | ADAPT | A nested run belongs to `github-actions[bot]` and is refused; `workflow_call` keeps the actor, and a called workflow can only reduce the token |
| A personal access token to start workflows | same | REJECT | A second credential and a second way to start workflows |
| A twelfth workflow, a second Linux test workflow | [AGENTS.md](../AGENTS.md) | REJECT | PR Validation is the full suite |
| Own actions for checkout, Node, Python | [Node 20 removal](https://github.blog/changelog/2026-09-23-node-20-is-no-longer-available-in-github-actions/) | ADOPT | The allow-list permits only the owner's actions, and an official action follows its own runtime |
| Python on a runner image | [Windows Server 2025 readme](https://github.com/actions/runner-images/blob/main/images/windows/Windows2025-Readme.md) | ADAPT | An image may drop a series, so the action looks on PATH, in the tool cache, then asks uv. The scripts folder goes on PATH too |
| `$/` for a same-repository action | [Changelog](https://github.blog/changelog/2026-07-30-reference-same-repository-actions-with-self-repository-syntax/), [metadata syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/metadata-syntax) | ADOPT | A Test Build of another ref still loads the workflow's own checkout action |
| actionlint and `$/` | [process.go](https://github.com/rhysd/actionlint/blob/v1.7.12/process.go), [issue 650](https://github.com/rhysd/actionlint/issues/650) | ADAPT | Only its false "missing ref" message is ignored. On Windows shellcheck runs apart, because stdin fills a 4 KiB pipe |
| SHA-pinned third-party actions | [Pinning policy](https://github.blog/changelog/2025-08-15-github-actions-policy-now-supports-blocking-and-sha-pinning-actions/) | REJECT | There is no third-party action |
| gitleaks by tag and digest | Docker Hub (2026-12-04) | ADOPT | A tag alone can move, and the image reads every pull request. `gitleaks git` replaces `detect` with the next bump, in both workflows and `scripts/run-gitleaks.cjs` together |
| Unpinned zizmor, pip-audit, uv | PyPI (2026-12-04) | ADOPT | The owner's newest-release rule; a new audit rule is fixed in the workflow |
| `cooldown` of Dependabot | [Options reference](https://docs.github.com/en/code-security/dependabot/working-with-dependabot/dependabot-options-reference), [zizmor audits](https://docs.zizmor.sh/audits/) (2026-12-04) | ADAPT | 7 days: Dependabot waits 3 anyway, zizmor fails below 7, security updates never wait |
| Printed lines as workflow commands | [ActionCommand.cs](https://github.com/actions/runner/blob/main/src/Runner.Common/ActionCommand.cs) (2026-12-04) | ADOPT | The runner trims a line before it looks for `::` and finds `##[` anywhere, so `cap-watch` cleans what it prints |
| Actions audited with the workflows | [zizmor audits](https://docs.zizmor.sh/audits/) | ADOPT | The actions run inside every job |
| Free text inside `run:` | [Secure use](https://docs.github.com/en/actions/reference/secure-use-reference), [script injections](https://docs.github.com/en/actions/concepts/security/script-injections) | ADOPT | Inputs reach scripts as environment variables; `${{ env.NAME }}` inside `run:` is still an injection |
| Write token only where it is used | [Secure use](https://docs.github.com/en/actions/reference/security/secure-use), [`persist-credentials`](https://github.com/actions/checkout) | ADAPT | Named for each step; no credential left for untrusted code |
| `pull_request_target` | [Secure use](https://docs.github.com/en/actions/reference/secure-use-reference) (2026-11-28) | REJECT | A pull request's code never runs with a write token |
| Cancelling superseded runs | GitHub docs, workflow concurrency (2026-11-28) | ADOPT | PR Validation only; a publishing run is never cut in an upload |
| Required status and path filters | GitHub docs, rulesets (2026-11-28) | ADOPT | Exactly `PR Validation`, never path-filtered |
| Merge queue | GitHub docs (2026-11-28) | REJECT | It needs an organization, and Safe Merge already gates |
| Default shell on Windows | [ADR 0277](https://github.com/actions/runner/blob/main/docs/adrs/0277-run-action-shell-options.md) | ADOPT | Every bash step says `shell: bash` |
| Starting a `.cmd` from Node | [child_process](https://nodejs.org/api/child_process.html), [CVE-2024-27980](https://github.com/nodejs/node/commit/64b67779f7), [cmd](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/cmd) | ADOPT | `cmd.exe /d /s /c` with verbatim arguments and doubled `%` (`scripts/win-spawn.cjs`); npm starts as `node` with `npm-cli.js`. `cross-spawn` REJECT: a second implementation |
| GNU tar and a drive colon | GNU tar 1.35 | ADOPT | The archive is given by its base name from its own folder; `--force-local` only when a colon remains |
| Deleting a temp folder on Windows | Node `fs.rm` `maxRetries` | ADOPT | A held handle answers EBUSY or EPERM; `rimraf` is not added |
| Retrying a crashed test worker; 8.3 short names | [forks teardown](https://github.com/go-to-k/cdk-local/issues/402), [MAX_PATH](https://learn.microsoft.com/en-us/troubleshoot/windows-server/backup-and-storage/cannot-delete-file-folder-on-ntfs-file-system) | REJECT | A retry hides a real crash; 8.3 can be off. Long paths use the `\\?\` prefix |
| A toolchain cache by content | `scripts/stage-toolchain.cjs` | ADOPT | A hit is the SHA-256; `--offline` never fetches |
| Runner image labels | [Image migrations](https://github.blog/changelog/2026-05-14-github-actions-upcoming-image-migrations), [VS 2026 readme](https://github.com/actions/runner-images/blob/main/images/windows/Windows2025-VS2026-Readme.md) (2026-12-15) | ADOPT | A dated label means editing locked files at every retirement. NSIS is not preinstalled; electron-builder fetches it. The data drive is ReFS since 2026-11-30, and no code here needs an NTFS-only feature ([ReFS](https://learn.microsoft.com/en-us/windows-server/storage/refs/refs-overview)) |
| Dependency review | GitHub docs (2026-11-28) | ADAPT | The official action is not allowed; `audit` asks the same API with the run's token, and a refused answer fails |
| Immutable releases | [GitHub docs](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases) (2026-12-15) | ADAPT | Supported, not required. Deleting an immutable release retires its tag name for good, so never delete the newest one by hand |
| Attestations made by us | GitHub docs (2026-11-28) | REJECT | `gh` cannot create one, and `actions/attest` is not on the allow-list |
| Files and size of a release | [About releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) (2026-12-15) | ADOPT | Each file under 2 GiB, up to 1000 files |
| Splitting a file above 2 GiB | a third-party splitter | REJECT | A second publisher |
| Length of a pull request body | two community reports of 65536 characters, no official page (2026-12-15) | ADAPT | Cut at 60000 with a pointer |
| An own client for Actions artifacts | [Put Blob](https://learn.microsoft.com/en-us/rest/api/storageservices/put-blob) (2026-12-15) | REJECT | A private protocol; the summary and the draft prerelease are the reports |
| One reusable build | Signal, siyuan, sanctum (2026-11-28; links not stored) | ADAPT | `friday-build`; a build of the unpacked folder only on pull requests is not built |
| Node and Electron lines | [nodejs.org](https://nodejs.org/dist/index.json), [Electron schedule](https://releases.electronjs.org/schedule) (2026-12-15) | ADOPT | The newest Node LTS and the newest stable Electron, each held by a cap that names its end (`node-lts-floors`, `electron-below-46`) |
| Code signing | [CA/B requirements](https://cabforum.org/working-groups/code-signing/requirements/), [CSC-31](https://cabforum.org/2025/11/17/ballot-csc-31-maximum-validity-reduction), [Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/faq) (2026-12-15) | ADAPT | The PFX path stays for a self-signed or private certificate. A publicly trusted one keeps its key on hardware for at most 460 days and cannot be a repository secret. Microsoft's service gives individuals public trust only in the United States and Canada and costs money: REJECT until the owner is eligible and asks. SmartScreen's reputation grows with downloads even for a signed file |

## 16. Open and not built

- A retry of the attestation check after a publish, and an early refusal of `mode=rebuild` for an immutable release: the setting is off, so neither could be tried.
- An `electron-builder` 27: only an alpha exists, with another `win.sign` shape.
- Test Build does not run the architecture audit, and Test Build and Release do not pass `strict`: accepted, because their own guards stop a skipped smoke (Release) or a TEST prerelease is not an official one.
- Building beside validation instead of after it: faster, but a failed validation would find a built release.
