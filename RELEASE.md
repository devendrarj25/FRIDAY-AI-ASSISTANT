# FRIDAY — Release Runbook

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Current shipping version: 1.3.5.7**

How to publish. This runbook is for the owner: the clicks for a local build, a TEST build and an official release, the checks before and after, and what to do when a publish fails. The number rules are [VERSIONING.md](VERSIONING.md), what each job of the workflow does is [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md) (section 9), what goes into the EXE is [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md), and how a pull request reaches `main` is [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md).

**Contents:** [Who does what](#who-does-what) · [Pre-flight](#pre-flight) · [Local CMD](#local-cmd-no-github-publish) · [TEST EXE](#test-exe) · [Official](#official) · [If publish fails](#if-publish-fails) · [After a successful publish](#after-a-successful-publish) · [Owner acceptance](#owner-acceptance)

## Who does what

- **The owner clicks.** He starts every run in the Actions tab himself ([AGENTS.md](AGENTS.md) → Actions, pull, and merge).
- **The release engine writes the number.** `scripts/release-engine.cjs` rewrites the version, the notes and the governed pages inside the run. Nobody edits `config/friday-version.json`, `CHANGELOG.md` or `releases/notes` by hand for a release. It touches no file a hash lock lists.
- **Merging a product pull request publishes nothing.** Publishing is this runbook.

## Pre-flight

- [ ] `main` is the commit you mean to ship.
- [ ] You know whether this run is a rebuild, the same release type as a failed attempt, or a different one.
- [ ] `npm run release:heal:check` is clean, or you let prepare repair it.
- [ ] You are not starting FRIDAY Release for a documents-only change by accident.

## Local CMD (no GitHub publish)

```cmd
npm run build:win
```

Makes `FRIDAY-Setup-1.3.5.7.exe` and `FRIDAY-Portable-1.3.5.7.exe` under `release\`. It creates no GitHub Release. Steps: [INSTALL.md](INSTALL.md).

## TEST EXE

Actions → **FRIDAY Test Build** (`test-build.yml`): choose `ref` (a branch, a tag, a full commit SHA, or a pull request as `42` or `pr/42`), `package` and `publish`.

- `publish` off: the files are kept as a draft prerelease that only you see; the run summary prints its link.
- `publish` on: a TEST prerelease that an installed FRIDAY offers on its Test channel.

FRIDAY Test installs beside the official app. The rules for refs, signing and clean-up: [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md), section 8. The TEST number: [VERSIONING.md](VERSIONING.md), section 1.

## Official

Actions → **FRIDAY Release** (`release.yml`), run from `main`. The usual next release is `stage` `all`, `mode` `update` and a `release_type`.

| Input | Values |
| --- | --- |
| `stage` | `all` (default): plan, prepare, validate, merge, publish, confirm. `prepare`: opens the release pull request and stops. `publish`: packs the version already on `main`. `verify`: builds nothing, reads the published version back from GitHub and checks it, then keeps the last 3 releases |
| `mode` | `auto` (default): finishes the current number and never invents the next; it stops when that number is already published. `update`: the next number, from `release_type`. `rebuild`: packs this number again, the only way to replace the files of a published version |
| `release_type` | `auto`, `patch`, `minor`, `major`, `extreme`, `revision` ([VERSIONING.md](VERSIONING.md), section 4) |
| `title`, `notes` | Optional. `stage=publish` refuses a filled `notes`: it takes the text from the reviewed `releases/notes/<tag>.md` on `main` |

1. **Prepare** repairs the documents, moves the version (`release-engine.cjs handoff` writes the identity before the pack) and opens or updates the release pull request.
2. **Merge.** On `stage=all` the same run validates the commit and merges it through Safe Merge. After `stage=prepare` you do both: run PR Validation from the Actions tab with the head SHA (a pull request a workflow opened starts none by itself), then Safe Merge with `scope` `selected`, its number and `confirm` `MERGE`.
3. **Publish** packs on Windows, writes the checksums and creates the GitHub Release. It needs a green PR Validation of that same tree, not older than 7 days. The number counts as used only when this step succeeds.

The workflow file on `main` is the one a click uses, so a repair of it counts only after its merge. A `rebuild` needs the tag's tree to equal the head of `main`.

### If publish fails

| Next run | Result |
| --- | --- |
| The same inputs, or the same release type again | The failed number is published. The counters do not move |
| A different explicit level | The failed number is skipped. Only the chosen counter moves, counted from the last successful publish |
| `mode` `auto` with `release_type` `auto` | The number stays. A never-published line is finished as it stands |
| An explicit patch, minor, major or extreme on a never-published line | That one counter still moves from the declared number |
| `mode` `update` with `release_type` `auto` | Patch, minor or major from the size of the change. Extreme stays manual |
| `rebuild`, or release type `revision` | The declared number is packed again |

The counters with an example: [VERSIONING.md](VERSIONING.md), section 4. Error texts and their repair: [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md) → Diagnosing a stuck release.

## After a successful publish

- [ ] The tag of the GitHub Release matches `config/friday-version.json`.
- [ ] All eight files are there: Setup, Portable, `Setup.exe.blockmap`, `latest.yml`, `friday-update.json`, `friday-bundle.json`, `SHA256SUMS.txt` and `CHANGELOG.md`. The update path needs `latest.yml` and the blockmap; `friday-update.json` and `SHA256SUMS.txt` carry the SHA256 of every file.
- [ ] Settings → Updates on an installed copy sees the new Stable build.
- [ ] What's New for that version reads by area, with no internal notes.

## Owner acceptance

Run this on the Windows PC after the pull request is merged, or step 1 on the pull request before it. A Linux check does not replace it. If a step fails, send the error text on the screen and the step number.

1. Actions → **FRIDAY Test Build** on the pull request. Install the test EXE from the draft the summary links or, with `publish` on, from Settings → Updates → Test channel.
2. After the merge, Actions → **FRIDAY Release** as above.
3. Setup and Portable are each at least 70 percent of the bundled pin sum (read from the manifest at run time) and under 2 GiB.
4. First launch, then Doctor. Voice rows may stay Warning until a live check. On a clean PC the rows for Python, Node and whisper.cpp turn Ready with version, source and hash.
5. One Chat turn and one Auto turn. Both offer the same free pool. Chat stays quiet; Auto is the only microphone and speech session.
6. One web search. The result names the provider; the keyless one may say it can be blocked.
7. One sandbox run with FRIDAY's own Python.
8. MCP pairing from Connectors, then one `friday.ask` call. Turn the server off afterwards.
9. Install the official Setup over the test copy, or update from Settings, then uninstall. User data under the FRIDAY folder stays.
