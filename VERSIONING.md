# FRIDAY — Versioning Policy

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Current shipping version: 1.3.5.7**

📦 This is the version policy: which number FRIDAY shows, where that number is written once, when it moves, and how every other page keeps up with it. It is for the owner and for anyone who needs to know why a number is what it is. The public version lives in one file, `config/friday-version.json`. Everything else that must show it is rewritten from that file. Click-by-click publish is [RELEASE.md](RELEASE.md). How the pack is built is [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md). The working rules for any tool that works on this repository, including "never bump the version", are in [AGENTS.md](AGENTS.md).

**Contents:** [1. One number, two shapes](#1-one-number-two-shapes) · [2. Epoch](#2-epoch) · [3. Who changes the number](#3-who-changes-the-number) · [4. When the number moves](#4-when-the-number-moves) · [5. Channels](#5-channels) · [6. What's New](#6-whats-new) · [7. Where the number is allowed to appear](#7-where-the-number-is-allowed-to-appear) · [8. Keeping every page in step](#8-keeping-every-page-in-step) · [9. Research decisions](#9-research-decisions)

## 1. One number, two shapes

| Surface                                           | Value     | Used for                                                                                                                     |
| ------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Public FRIDAY (`releaseVersion`)                  | `1.3.5.7` | Four parts from `config/friday-version.json`: the version you see, the release tag, EXE names, and the in-app update compare |
| npm / electron-builder (`package.json` `version`) | `1.3.5`   | Tools that only accept three-part SemVer                                                                                     |

🧭 `npm run typecheck` prints `FRIDAY` and the public version from the version file before the checker runs. npm itself still prints `friday@` and the three-part encoding first, because that `package.json` field is the first three public parts. It is not a second product version, and it is rewritten whenever the public number changes. Never compare it as an update identity.

Artifacts are `FRIDAY-Setup-1.3.5.7.exe` and `FRIDAY-Portable-1.3.5.7.exe`.

Ordering example (an example only, not a shipping claim): 1.4.0 < 1.4.1-test.1 < 1.4.1-test.2 < 1.4.1

**Test numbers.** A TEST build is a prerelease of the version that comes next, never of a number that is already published, because a prerelease ranks below its own release and the Test channel would never offer it as an update. With `P` the newest published stable number and `D` the number the ref under test declares: nothing published gives `D`, a `D` above `P` gives `D`, anything else gives `P` with its fourth part plus one. The build is `<that number>-test.<n>`, and `n` counts the tags and releases that already carry that number. While `1.4.1.3` is the latest published: a ref that declares `1.4.1.3` builds `1.4.1.4-test.1` (then `-test.2`), a ref that already declares `1.4.1.4` builds `1.4.1.4-test.1`, and a ref that declares `1.5.1.3` builds `1.5.1.3-test.1`. Test Build never changes `config/friday-version.json` ([docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md), section 1.0i). Hosted behaviour UNVERIFIED.

## 2. Epoch

`epoch` / `epochName` in `config/friday-version.json` are `2` / `friday-2`. They do not appear in artifact names.

## 3. Who changes the number

- **One authority.** `config/friday-version.json` is the only place the product version changes. Do not scatter versions, invent release history, or write a second What's New store.
- **The owner decides.** A version bump, or a change to that file, happens only when the owner asks for exactly that. Nobody else bumps it ([AGENTS.md](AGENTS.md) → Identity and provenance).
- **The release engine writes it.** `scripts/release-engine.cjs` reads the version file, decides the next number and rewrites every governed page from it. It runs inside **FRIDAY Release**, which only the owner starts ([RELEASE.md](RELEASE.md), [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md)). `AGENTS.md` carries two numbers the engine rewrites (the current public line and the next public revision); its lock ignores exactly those two.
- **Merging a pull request never publishes.** The number is used up only by a successful publish (section 4).

## 4. When the number moves

A number is used only after a **successful** publish: a stable git tag or a GitHub release. A changelog heading written while prepare is still running is not a publish.

The four counters keep counting. A chosen level moves only its own place. The others stay, so the number still shows how many patches, minors, majors, and extremes have happened.

Worked example, starting from `1.0.1.2` (the counters in `scripts/release-engine.cjs`, not the shipping line):

| Level               | Next number             |
| ------------------- | ----------------------- |
| patch               | `1.0.1.3`               |
| minor               | `1.0.2.2`               |
| major               | `1.1.1.2`               |
| extreme             | `2.0.1.2`               |
| revision or rebuild | `1.0.1.2` (same number) |

In that example the written steps are `1.0.0.0` (base) → `1.0.0.1` → `1.0.0.2` → `1.0.1.2`. The last step is a minor: the third place moved from 0 to 1 and the fourth place stayed 2. New publishes do not reset the lower places. The shipping line is the current shipping version at the top of this file. Notes after the example are [CHANGELOG.md](CHANGELOG.md).

| What you run next                                               | What the version does                                                                                                       |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| The workflow failed, then you fix and run the same release type | The same unpublished number is published. No bump                                                                           |
| A different explicit level                                      | The failed number is skipped. The new number is that one counter, counted from the last successful publish                  |
| `mode` = `auto` and `release_type` = `auto`                     | The number does not move. An unpublished line is finished as it stands                                                      |
| `mode` = `update` and `release_type` = `auto`                   | Patch, minor, or major, from how much the project changed. Extreme is never chosen this way                                 |
| An explicit patch, minor, major, or extreme                     | Only that counter moves, including when the declared line has never been published. Extreme happens only when you select it |
| `revision` or `rebuild`                                         | The same version. This is a rebuild so you can check that it works                                                          |

`auto` with `release_type` auto publishes a never-released declared number as written, so the first public line is not skipped. Naming patch, minor, major, or extreme moves that counter from the declared number. A stable git tag and a GitHub release both count as a published number. The first bump is never invented by walking the whole git history, and an empty change list stays empty.

FRIDAY Release and the in-app Analyze preview both ask `scripts/release-engine.cjs`. `handoff` writes the identity into the tree before the pack. The in-app update check reads the same 100-release window.

`release_type`: `auto`, `patch`, `minor`, `major`, `extreme`, `revision`.

## 5. Channels

| Channel           | Windows `appId`        | GitHub                           |
| ----------------- | ---------------------- | -------------------------------- |
| Official / Stable | `dev.friday.desk`      | Latest release, tag `vX.Y.Z.W`   |
| Test              | `dev.friday.desk.test` | prerelease tag `vX.Y.Z.W-test.N` |

TEST can sit beside Official. The Windows identity and the in-app channel are in [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md).

## 6. What's New

📝 Each published version has one store-style note: what arrived, in which area, in plain language. The same text is [CHANGELOG.md](CHANGELOG.md), `releases/notes/vX.md`, the short README summary, and the in-app preview.

The note does not name pull requests, commits, branches, or internal files. A workflow publish writes that note itself, so nobody writes `CHANGELOG.md`, `releases/notes`, or `release-notes.md` by hand. History that already shipped is kept. A failed attempt that is later skipped is removed from the written history, because it never became a release.

**How to read CHANGELOG.md.** The newest version is first. Each published release has one `## vX.Y.Z.W` heading, never repeated, followed by the lines **Released** (the date), **Channel** (Stable, or TEST for a prerelease), **Release type** (left out for a rebuild), **Changes since** (the previous version; the first public version shows **Baseline** instead) and **Summary**. Below them the body is the What's New text, grouped by area (for example Voice, Chat, Models, Desktop, Safety) and by kind (Added, Fixed, Changed, Performance, Removed). The same text is in `releases/notes/vX.Y.Z.W.md`, and `npm run verify:version` reports a mismatch. The release engine writes `CHANGELOG.md` when FRIDAY Release prepares or heals a version, and rebuilds its header on every release, so nobody edits it by hand unless the owner asks for exactly that; guidance on reading it belongs here, not in its header.

When the last successful line has no git tag in this checkout, the note is still built from the changes since that line, then written in the same shape. A first version that the changelog does not record yet confirms with an empty log.

## 7. Where the number is allowed to appear

Most pages only need the name FRIDAY. The number stays in:

- `config/friday-version.json` (the source)
- the npm encoding in `package.json` (derived)
- installer and portable file names
- What's New for that release
- the one “current shipping version” line in a document that has to name it

Do not paste the number into a page that only needs the name. Where a page can point to the version file or to a generated block instead, it does.

## 8. Keeping every page in step

`npm run verify:version` and `npm run release:heal` rewrite those lines from the version file. `npm run release:heal:check` reports drift without writing. That includes the Snapshot of `FRIDAY_STATE.md` (Public version and its release, Next public revision, the worked bump example), which `verify:version` also reports when it drifts (2026-11-22, after FRIDAY Release run 3 stopped on it).

Only the declaration shapes the engine knows are rewritten: the `Current shipping version:` line, a version in brackets in a title, artifact names such as `FRIDAY-Setup-<version>.exe`, the two table rows of section 1 (the public version and the npm encoding), the `| <version> (current) |` row of [SECURITY.md](SECURITY.md), and the `(currently version …)` line of `FRIDAY_STATE.md`. A number written in any other shape is not rewritten and would go stale, which is why this policy keeps every number it names inside one of those shapes. Illustrative ordering examples are policy text and are left alone.

The tests that pin this: `core/__tests__/version-sync.test.ts`, `core/__tests__/release-heal.test.ts`, `core/__tests__/version-system-reset.test.ts`, `core/__tests__/release-decision.test.ts` and `core/__tests__/project-governance.test.ts`. The generated documentation map and index are `npm run docs:sync` (see [AGENTS.md](AGENTS.md) → Documents, version, and session record).

## 9. Research decisions

| Topic                                                  | Source                                                                 | Decision | Reason                                                                                                      |
| ------------------------------------------------------ | ---------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| Four-part public number with a three-part npm encoding | [SemVer](https://semver.org/)                                          | ADAPT    | Tools that only accept SemVer read the first three public parts; the npm field is never an update identity. |
| Change size drives `auto` update level                 | [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) | ADAPT    | Patch, minor, or major from the size of the change; extreme stays manual.                                   |
| First release hold                                     | [pnpm first-release hold](https://github.com/pnpm/pnpm/pull/13207)     | ADOPT    | A never-released declared number publishes as written; an explicit counter still moves from it.             |
