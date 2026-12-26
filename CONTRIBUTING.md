# Contributing to FRIDAY

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**App:** FRIDAY · **Owner:** Devendra Singh Meena (devendrarj25)
**Current shipping version: 1.3.5.7**

The contributor workflow: where work goes, how a branch and a pull request are named, which prefixes a merge trusts, how commits are written, which documents move with a change. It is for anyone who changes this repository, by hand or with a tool.

[AGENTS.md](AGENTS.md) is the rulebook and outranks this page; where this page touches a rule, it links to it. Where a file lies: [ARCHITECTURE.md](ARCHITECTURE.md). Facts of today: [FRIDAY_STATE.md](FRIDAY_STATE.md).

The only recorded owner, author and changer is **Devendra Singh Meena (devendrarj25)**. No contributors list, no second author, no tool name, no record of who did the work. FRIDAY installs, builds and runs from these files alone; no outside assistant service is needed.

**Contents:** [1. Where the work goes](#1-where-the-work-goes) · [2. Who does what](#2-who-does-what) · [3. Working rule](#3-working-rule) · [4. Environment](#4-environment) · [5. Prefixes the merge engine trusts](#5-prefixes-the-merge-engine-trusts) · [6. Commits and documentation](#6-commits-and-documentation) · [7. What not to touch](#7-what-not-to-touch)

## 1. Where the work goes

Never edit `main`. All work stays on one open work pull request into `main`:

1. When the owner names a branch or a pull request, use that one.
2. Else continue on the open work pull request, draft or not, also for a different topic.
3. When none is open, create one branch from the latest `main` and one draft pull request.

Dependabot's pull requests and release pull requests (`release/v…`, made by `release.yml` only) do not count and take no other work. Never push to a merged branch. The full rule: [AGENTS.md](AGENTS.md) → Upgrade flow.

A new branch names the area and the purpose in plain words. The owner or the contributor chooses the name; a host, session or tool never does:

| Prefix | Example |
| --- | --- |
| `upgrade/<area>-<purpose>` | `upgrade/models-free-tier` |
| `fix/<area>-<purpose>` | `fix/chat-strip` |
| `change/<area>-<purpose>` | `change/docs-map` |
| `modify/<area>-<purpose>` | `modify/voice-wake` |

When a host already made a branch, rename it before the first commit ([AGENTS.md](AGENTS.md) → Naming the branch and the pull request).

The pull request has a title in the same words as the branch, and its body follows `.github/pull_request_template.md` section by section. Read it back after writing: no attribution line, no session link, no tool name.

## 2. Who does what

A contributor works on the open branch, opens or updates the draft pull request, and stops. Only the owner marks it ready, runs a workflow, merges, closes, and deletes a branch ([AGENTS.md](AGENTS.md) → Actions, pull, and merge). What each actor does on the path into `main`: [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md), section 8. Who may start a workflow: [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md), section 4.

Pushing to the open pull request is allowed, and GitHub may start a workflow from that push: leave that run alone, read its log, fix the code.

## 3. Working rule

Inspect, change only what the task needs, integrate, then test. One implementation for each feature. Do not remove a working feature or invent a parallel path. Classify a change with the gate in [docs/FRIDAY_CHANGE_CONTROL.md](docs/FRIDAY_CHANGE_CONTROL.md) and find its owner in [ARCHITECTURE.md](ARCHITECTURE.md), Which file owns what work.

**Where a file goes** is decided by one table, `PATHS` in `electron/friday-contract.cjs`. Put it into a folder of FRIDAY's, never into one of the owner's. A new name in `config/` or `resources/` and a new top folder need a row first. `npm run arrange:check` names a file that is misplaced, double, dead or misnamed. How to look a place up, and the commands for a new thing in their order: [ARCHITECTURE.md](ARCHITECTURE.md), sections 1 and 5; what each class means: [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md).

**What is locked:** the look of FRIDAY, `AGENTS.md`, and the areas the owner verified on his Windows PC. Editing a hash-locked file fails `npm test` until the same change records the new hash. Which files, and when a change is allowed: [AGENTS.md](AGENTS.md) → Locked and verified, and Changing something that already works.

## 4. Environment

- Node and npm: the floors in `config/toolchain-versions.json`, written into `package.json` `engines` and checked by `scripts/check-engines.cjs`.
- Python: `node scripts/setup-python.cjs` (live venv).
- Electron: `node scripts/ensure-electron.cjs`.
- Install with `npm ci`, so `package-lock.json` decides.
- A cloud machine: `bash scripts/cloud-agent-install.sh` (`npm ci`, Python, Electron, the runtime folders; on Ubuntu also Python, SQLite and Git up to `config/toolchain-versions.json`), then `bash scripts/cloud-agent-start.sh` (the page server on port 8080 and the kernel on port 8765, in tmux sessions). `scripts/cloud-agent-path.sh` selects a fitting Node.js when the first one on `PATH` is too old.

```bash
npm run preflight        # the cheap gates in one table
npm test                 # the full Vitest suite
npm run test:kernel      # the kernel tests
npm run typecheck
npm run lint
```

While building, run only what the change can affect; run the full set once at the end ([AGENTS.md](AGENTS.md) → Checks). `npm run setup:hooks` points this clone at the hooks that run preflight before a push and refuse a commit message with an attribution line.

Windows pack: `scripts\build-windows.cmd` ([INSTALL.md](INSTALL.md), [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md)).

## 5. Prefixes the merge engine trusts

`TRUSTED_HEAD` in `scripts/merge-engine.cjs`:

| Prefix | Use |
| --- | --- |
| `upgrade/` `fix/` `change/` `modify/` `feature/` `bugfix/` `hotfix/` | product work |
| `chore/` `docs/` `refactor/` `perf/` `test/` `ci/` `build/` | maintenance |
| `dev/` | an already open branch of that old shape; do not create a new one |
| `revert/` `restore/` | Repository Control and the Revert Center |
| `release/vX.Y.Z` or `release/vX.Y.Z.W` | created by `release.yml` only |

Safe Merge refuses every other head: a prefix that names a tool, a host-style name, a session id, and `dependabot/…`. The owner merges a Dependabot pull request with the merge button or Repository Control `merge-pr`, which take any head and still need PR Validation green on it. Which branches are kept and when a merged one is deleted: [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md), sections 4 and 5.

## 6. Commits and documentation

Commits are signed as `devendrarj25` only, author and committer: no trailer, no `Co-authored-by`, no session link, no tool name. The subject follows Conventional Commits (`feat`, `fix`, `refactor`, `perf`, `docs`, `test`, `chore`), one commit for each finished part, so `scripts/release-engine.cjs` can tell the size of a change. `npm run check:provenance` fails on an attribution line, a tool-named author and a file a tool leaves behind ([AGENTS.md](AGENTS.md) → Identity and provenance).

The same pull request **must update the affected documents**: the owning document of the subject, [FRIDAY_STATE.md](FRIDAY_STATE.md), and only the others the work touched ([AGENTS.md](AGENTS.md) → Documents, version, and session record). Then run `npm run docs:sync` and `npm run docs:check`. Never edit by hand: a generated block, `CHANGELOG.md`, `releases/notes`, `release-notes.md`. What's New is written at publish time in plain language ([VERSIONING.md](VERSIONING.md), section 6).

## 7. What not to touch

- `config/friday-version.json`, unless the owner asked for a version change.
- `AGENTS.md` and `config/agents-lock.json`, unless the owner asked for that exact change.
- `main`: no commit, no push.
- The run button: no workflow is started, rerun, cancelled or dispatched. A workflow file may be edited with care when the work needs it ([docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md), section 5).
- The automation: do not disable, slow or reschedule a workflow, a schedule or `.github/dependabot.yml`.
- GitHub's comment box: no comment, review, reply or issue, unless the owner asks for it in that message.
