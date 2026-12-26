# Contributing to FRIDAY

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**App:** FRIDAY · **Owner:** Devendra Singh Meena (devendrarj25)
**Current shipping version: 1.3.5.7**

This page is the contributor workflow: where work goes, how a branch and a pull request are named, which branch prefixes the merge engine trusts, how commits are written, which documents move with a change, and what nobody touches. It is for anyone who changes this repository, by hand or with a tool. This repository is the whole product. FRIDAY installs, builds, and runs from these files. It does not need an outside assistant service to do that.

The only recorded owner and the only recorded changer is **Devendra Singh Meena
(devendrarj25)**. Do not add a contributors list, a second author, a tool name,
or a record of who did the work. Working rules live in [AGENTS.md](AGENTS.md), which
outranks this page and is locked. Where this page touches a rule, it links to it.
Current facts live in [FRIDAY_STATE.md](FRIDAY_STATE.md). How a merged pull
request is cleaned up lives in [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md).

**Contents:** [1. Where the work goes](#1-where-the-work-goes) · [2. Who does what](#2-who-does-what) · [3. Working rule](#3-working-rule) · [4. Environment](#4-environment) · [5. Prefixes the merge engine trusts](#5-prefixes-the-merge-engine-trusts) · [6. Commits and documentation](#6-commits-and-documentation) · [7. What not to touch](#7-what-not-to-touch)

## 1. Where the work goes

Never edit `main`. Work stays on one non-release pull request into `main`.

1. If a draft pull request into `main` is open, and it is not a release pull
   request, continue there. A different topic still goes in that draft.
2. If there is no such draft, and another pull request into `main` is open,
   and it is not a release pull request, continue there.
3. If neither is open, create one branch and one draft pull request, with the name
   the owner gives it.

A second non-release pull request is allowed only after the first is merged. The
owner merges it and deletes its branch (the remote then lists only `main`, or a
`recovery/*` branch); never push to a merged branch. Dependency-bot pull
requests and release pull requests (`release/v…`) do not count as the open pull
request and take no other work. A release pull request is created by `release.yml`
only. The full rule is [AGENTS.md](AGENTS.md) → Upgrade flow.

A new branch names the area and the purpose, in plain words. The name is chosen by
the owner or the contributor, never taken from a host, session or tool:

| Prefix                     | Example                    |
| -------------------------- | -------------------------- |
| `upgrade/<area>-<purpose>` | `upgrade/models-free-tier` |
| `fix/<area>-<purpose>`     | `fix/chat-strip`           |
| `change/<area>-<purpose>`  | `change/docs-map`          |
| `modify/<area>-<purpose>`  | `modify/voice-wake`        |

`scripts/merge-engine.cjs` trusts these heads, plus the maintenance prefixes in
section 5. `dev/` stays trusted so an already-open branch of that shape can stay
the one open pull request; do not create a new one. A prefix that names a tool, a
host-style name or a session id is not trusted. A host may add its own suffix; do
not hard-code one. If a host already created a branch, rename it before the first
commit and push only the properly named branch ([AGENTS.md](AGENTS.md) → Naming the
branch and the pull request).

The pull request carries a descriptive title in the same words as the branch. Its
body follows `.github/pull_request_template.md` section by section. After writing
it, read it back: no attribution line, no session link, no tool name belongs in it.

## 2. Who does what

Only the owner, `github-actions[bot]` and `dependabot[bot]` may start a workflow; see
[docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md), section 1.1. What each
actor does on the path into `main` is in [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md), section 8.

A contributor, by hand or with a tool, works on the one open branch, opens or updates
the draft pull request, and stops. Nobody except the owner runs, reruns, cancels or
dispatches a workflow, merges, closes or deletes a pull request or a branch (before
or after a merge), or pulls a pull request into `main`. A run that is
already going may be watched, and the code fixed from its log. Pushing to the open pull
request is allowed, and GitHub may start a workflow from that push; leave that run
alone. Do not mark a draft ready unless the owner says to do that for this pull
request. The full rule is [AGENTS.md](AGENTS.md) → Actions, pull, and merge.

The hash locks are on. Editing a locked file fails `npm test` until the same change
records the new hashes; which files are locked, and what a Dependabot or release-engine
pull request that edits a workflow needs, is in [AGENTS.md](AGENTS.md) → Locked and
verified and Automation that keeps `main` current. Read the failing log and tell the
owner; never push to a branch you did not open.

## 3. Working rule

Inspect, change only what the task needs, integrate, then test. One
implementation per feature (`config/project-structure.json`). Do not remove
a working feature or invent a parallel path. Publisher stays **Devendra Singh
Meena (devendrarj25)**.

Where a file goes is decided by one table, `PATHS` in `electron/friday-contract.cjs`.
Put it into a folder of FRIDAY's, never into one of the owner's; a new name in
`config/` or `resources/` and a new top folder need a row first, then
`npm run arrange`. The map of every folder is section 2 of
[docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md), and
`npm run arrange:check` names a file that is misplaced, double, dead or misnamed.

Two things are locked. The look of FRIDAY (text, font, UI, design, graphics, color,
logo, theme, animation) changes only when the owner asks for that change. `AGENTS.md`
changes only when the owner asks for that exact change. The areas the owner verified on
his Windows PC (install and uninstall, setup, Doctor and build, update, the GitHub
workflows) change only when the task's own work needs it, with their tests, documents
and lock records in the same change. Everything else is changed with care: keep the
product working and move the tests and documents in the same change. The rules are in
[AGENTS.md](AGENTS.md) → Locked and verified and Changing something that already works.
Canonical files that re-run their tests: `src/lib/friday/navigation.ts`,
`electron/update-safety.cjs`.

Classify a change with the route table in [docs/FRIDAY_CHANGE_CONTROL.md](docs/FRIDAY_CHANGE_CONTROL.md).

## 4. Environment

- Node and npm: the floors in `config/toolchain-versions.json`, written into `package.json` `engines` and checked by `scripts/check-engines.cjs`. Read the number there; it is not copied here.
- Python: `node scripts/setup-python.cjs` (live venv).
- Electron: `node scripts/ensure-electron.cjs`.
- Install with `npm ci` so `package-lock.json` decides.

```bash
npm test
npm run typecheck
npm run lint
npm run validate:local
```

While building, run only what the change can affect. Run the full set once at the end ([AGENTS.md](AGENTS.md) → Checks); `npm run preflight` is the gate before a push, and `npm run setup:hooks` points this clone at the hooks that run it.

Windows pack: `scripts\build-windows.cmd` — [INSTALL.md](INSTALL.md) and [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md).

## 5. Prefixes the merge engine trusts

| Prefix                                                               | Use                                |
| -------------------------------------------------------------------- | ---------------------------------- |
| `upgrade/` `fix/` `change/` `modify/` `feature/` `bugfix/` `hotfix/` | product work                       |
| `chore/` `docs/` `refactor/` `perf/` `test/` `ci/` `build/`          | maintenance                        |
| `dev/`                                                               | an already-open work branch        |
| `revert/` `restore/`                                                 | Repository Control / Revert Center |
| `release/vX.Y.Z` or `release/vX.Y.Z.W`                               | created by `release.yml` only      |

A `dependabot/…` head is not in this list, so Safe Merge refuses it as "not a trusted work branch". Repository Control `merge-pr` takes any head except `main` and `recovery/*`, and still needs PR Validation green on that head. Both are owner actions.

Never delete `main`, `master`, `develop`, `development`, `release`, or `recovery/*`. A branch with no merge and no commit for 30 days is only listed as stale in the cleanup summaries; the owner decides. A merged branch is deleted only when its tip is still the merged commit and no open pull request uses it as head or base; a branch that moved after the merge stays. Details: [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md).

## 6. Commits and documentation

Commits are signed as `devendrarj25` only: author and committer, no trailer, no
`Co-authored-by`, no session link, no tool name. Commit subjects follow Conventional
Commits (`feat`, `fix`, `refactor`, `perf`, `docs`, `test`, `chore`) so
`scripts/release-engine.cjs` can classify a bump; one commit per finished step.
What's New is rewritten into plain language at publish
time: what was added, improved, or fixed. It does not name pull requests,
internal files, or how the release was prepared. [VERSIONING.md](VERSIONING.md).
`npm run check:provenance` fails on an attribution line, a tool-named author and a
file a tool leaves behind; `npm run setup:hooks` also installs a `commit-msg`
hook that refuses the same on your clone ([AGENTS.md](AGENTS.md) → Identity and provenance).

The same pull request **must update the affected documents**: the owning document of
the subject, [FRIDAY_STATE.md](FRIDAY_STATE.md) (every task, without exception), and
only the others the work touched ([AGENTS.md](AGENTS.md) → Documents, version, and session
record). After Markdown edits run `npm run docs:sync` then `npm run docs:check`. Do not
hand-edit the generated blocks in `docs/README.md` or the README documentation map,
and do not hand-edit `CHANGELOG.md`, `releases/notes` or `release-notes.md`. Do not
invent a second registry or a second What's New store.

## 7. What not to touch

- Do not bump `config/friday-version.json` unless the owner asked.
- Do not edit `AGENTS.md`, or refresh `config/agents-lock.json`, unless the owner asked for that exact change.
- Do not run a GitHub Actions workflow. The owner runs them. Leave the tree so those jobs would stay green. Workflow files under `.github/workflows/` and `.github/actions/` may be edited with care when the work needs it: read the effect on every workflow that shares the behaviour, validate the YAML and the workflow tests locally, refresh `node scripts/workflow-lock.cjs --write` in the same change (the workflow hash lock is on), and mark hosted Actions unverified ([AGENTS.md](AGENTS.md) → GitHub workflows).
- Do not disable, slow or reschedule a workflow, a schedule or `.github/dependabot.yml` to keep automation from running.
- Do not commit to `main`. Open a pull request; the owner merges.
- Do not post a comment, review, reply or issue on GitHub unless the owner asks for it in that message.
