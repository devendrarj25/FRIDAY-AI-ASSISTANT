# FRIDAY — Release Runbook

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Current shipping version: 1.3.5.7**

🚀 How to publish. This runbook is for the owner: it lists the clicks for a local CMD build, a TEST build and an official release, the checks before and after, and what to do when a publish fails. The number rules are [VERSIONING.md](VERSIONING.md). The workflow catalog is [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md). Pack internals are [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md). How a pull request reaches `main` is [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md).

**Contents:** [Who does what](#who-does-what) · [Pre-flight](#pre-flight) · [Local CMD](#local-cmd-no-github-publish) · [TEST EXE](#test-exe) · [Official](#official) · [If publish fails](#if-publish-fails) · [After a successful publish](#after-a-successful-publish) · [Owner acceptance](#owner-acceptance)

## Who does what

- **The owner clicks.** Every GitHub Actions run, including FRIDAY Release and FRIDAY Test Build, is started by hand in the Actions tab by the owner (`devendrarj25`). Nobody else runs, reruns, cancels or dispatches a workflow, merges, deletes a branch, or edits `main` ([AGENTS.md](AGENTS.md) → Actions, pull, and merge).
- **Who may start a workflow.** Only the owner, `github-actions[bot]` and `dependabot[bot]`; see [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md), section 1.1.
- **The release engine writes the number.** `scripts/release-engine.cjs` rewrites the version, the notes and the governed pages inside the run. Nobody edits `config/friday-version.json`, `CHANGELOG.md` or `releases/notes` by hand for a release ([VERSIONING.md](VERSIONING.md)).
- **A release never trips a hash lock.** The release engine rewrites no locked file, except the two version numbers in `AGENTS.md` that its lock ignores ([AGENTS.md](AGENTS.md) → Locked and verified and Automation that keeps `main` current).

## Pre-flight

- [ ] `main` is the commit you mean to ship.
- [ ] You know whether this run is a rebuild, the same release type as a failed attempt, or a different release type.
- [ ] `npm run release:heal:check` is clean, or you will let prepare heal.
- [ ] You are not starting FRIDAY Release for a docs-only change by accident.

## Local CMD (no GitHub publish)

```cmd
npm run build:win
```

Produces `FRIDAY-Setup-1.3.5.7.exe` and `FRIDAY-Portable-1.3.5.7.exe` under `release\`. It does not create a GitHub Release. Steps: [INSTALL.md](INSTALL.md).

## TEST EXE

Actions → **FRIDAY Test Build** (`test-build.yml`). Inputs and the separate Windows identity: [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md). With `publish` off the build is kept as an owner-only draft prerelease (the run summary prints its link; nothing is public); Maintenance Cleanup keeps the newest 3 such drafts. A TEST build is a prerelease of the version that comes next (for example `1.4.1.4-test.1` while `1.4.1.3` is the latest published), so the Test channel offers it as an update; the rule is in [VERSIONING.md](VERSIONING.md). The `ref` is a branch, a tag, a full commit SHA, or a pull request as `42` or `pr/42`; a fork's pull request is refused. UNVERIFIED on a hosted run.

## Official

Actions → **FRIDAY Release** (`release.yml`), run from `main`. The inputs are `stage`, `mode`, `release_type`, `title` and `notes`. The default `stage` is `all`: plan, prepare, validate, merge, then publish. `stage=prepare` opens the release pull request and stops. `stage=publish` packs the version already on `main`. `stage=verify` builds nothing: it reads the version `main` already declares as published back from GitHub, checks it against its manifest (and its attestation when the owner has switched on immutable releases), then runs the cleanup that keeps the last 3 releases. The workflow file on `main` is the one a manual click uses, so a fix to that file applies only after it is merged. When the latest number on `main` is already published, the next revision is published by dispatching FRIDAY Release with `stage` `all`, `mode` `update` and `release_type` `patch` (`mode` `auto` stops with "does not invent the next number"). The required commit status is **PR Validation**; the job checks are named `prepare` and `publish`. The full job list (plan, prepare, pin, evidence, validate, confirm-checks, merge, verify-main, publish, confirm, cleanup, summary) is in the catalog.

1. **Prepare** — tests (not on `stage=all`, where `validate` runs the full suite on the same tree), heals the documents, and opens or updates the release pull request. `release-engine.cjs handoff` writes the identity before the pack.
2. Merge that pull request into `main`. On `stage=all` the same run does this through Safe Merge. After `stage=prepare` you merge it yourself: Actions → **Safe Merge** with `scope` `selected`, the pull request number and `confirm` `MERGE`.
3. **Publish** — Windows pack, checksums, and the GitHub Release. The version counts as used only when this step succeeds.

`stage=publish` takes its What's New only from the reviewed `releases/notes/<tag>.md` on `main` and refuses a filled `notes` input. A `rebuild` needs the tag's tree to equal `main`'s head tree, and reads every uploaded asset back by SHA-256. A pull request opened by a workflow token (release, revert, restore) starts no PR Validation, because GitHub starts no workflow from an event the workflow token caused. On `stage=all` the run validates the pinned commit itself; after `stage=prepare`, revert or restore, run PR Validation from the Actions tab with the head SHA before Safe Merge. Detail: [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md) and [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md). UNVERIFIED on a hosted run.

### If publish fails

| Next run                                                              | Result                                                                                                |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Same release type (`patch` again, `minor` again, …)                   | The failed number is published. The counters do not move                                              |
| A different explicit level                                            | The failed number is skipped. Only the chosen counter moves, counted from the last successful publish |
| `mode` auto with `release_type` auto                                  | The number stays. A new counter is not invented. A never-published line is finished as it stands      |
| An explicit patch, minor, major, or extreme on a never-published line | That one counter still moves from the declared number                                                 |
| `mode` update with `release_type` auto                                | Patch, minor, or major from the size of the change. Extreme stays manual                              |
| Rebuild, or release type revision                                     | The declared number is packed again for a check                                                       |

A patch of `1.0.1.2` is `1.0.1.3`. A minor is `1.0.2.2`. A major is `1.1.1.2`. An extreme is `2.0.1.2`. The other places stay. The full rule is [VERSIONING.md](VERSIONING.md). A stuck release is diagnosed in [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md) → Diagnosing a stuck release.

## After a successful publish

- [ ] The GitHub Release tag matches `config/friday-version.json`.
- [ ] All eight assets are there: Setup, Portable, `Setup.exe.blockmap`, `latest.yml`, `friday-update.json`, `friday-bundle.json`, `SHA256SUMS.txt` and `CHANGELOG.md` (the update path needs `latest.yml` and the blockmap).
- [ ] Settings → Updates on an installed copy sees the new Stable build.
- [ ] What's New for that version reads by area, with no internal notes.

Merging a product pull request does not publish. Publish is this runbook.

## Owner acceptance

Run this on the Windows PC after the pull request is merged, or run step 1 on the pull request ref before merge. A Linux check does not replace it. If a step fails, send the on-screen error text and the step number.

1. Actions → **FRIDAY Test Build** on the pull request ref. Open the owner-only draft prerelease that the run summary links (or, with `publish` on, the TEST prerelease in Settings → Updates → Test channel) and install the test EXE from it. No Actions artifact is uploaded.
2. After that pull request is on `main`, Actions → **FRIDAY Release** with `stage` left at `all`. `stage=prepare` only opens the release pull request. `stage=publish` packs the version already on `main`.
3. Confirm Setup and Portable are each at least 70 percent of the bundled pin sum (the sum is read from the manifest at run time) and strictly under 2 GiB.
4. First launch, then Doctor. Voice rows may stay Warning until a live check.
5. One Chat turn and one Auto turn. Both must offer the same free pool. Chat stays quiet. Auto is the only microphone and speech session.
6. One web search. The result names the provider. Keyless HTML may say it can be blocked.
7. One sandbox run from the staged or bootstrapped Python.
8. MCP pairing from Connectors, then one `friday.ask` call. Turn the server off after.
9. Install the official Setup over the test copy, or update from Settings, then uninstall. User data under the FRIDAY folder stays.
10. On a clean PC, first launch shows Doctor rows for Python, Node, and whisper.cpp turning Ready (version, source, hash OK, last run).

The owner publishes: PR Validation green on the pull request head, the owner merges, then FRIDAY Release `stage` `publish` runs only when the line on `main` is not already a GitHub release. It stops unless a fresh green PR Validation exists for that tree and never replaces an existing release; `mode` `rebuild` is the only input that does.
