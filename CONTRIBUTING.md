# Contributing to FRIDAY

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**App:** FRIDAY · **Owner:** Devendra Singh Meena (devendrarj25)
**Current shipping version: 1.2.5.7**

This repository is the whole product. FRIDAY installs, builds, and runs from
these files. It does not need an outside assistant service to do that.

The only recorded owner and the only recorded changer is **Devendra Singh Meena
(devendrarj25)**. Do not add a contributors list, a second author, a tool name,
or a record of who did the work. Working rules live in [AGENTS.md](AGENTS.md).
Current facts live in [FRIDAY_STATE.md](FRIDAY_STATE.md). How a merged pull
request is cleaned up lives in [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md).

## 1. Where the work goes

Never edit `main`. Work stays on one non-release pull request into `main`.

1. If a draft pull request into `main` is open, and it is not a release pull
   request, continue there. A different topic still goes in that draft.
2. If there is no such draft, and another pull request into `main` is open,
   and it is not a release pull request, continue there.
3. If neither is open, create one branch and one draft pull request.

Do not merge a pull request. Do not pull a pull request into `main`. The
owner merges. Do not run a GitHub Actions workflow. The owner runs them. A
run that is already going may be watched, and the code fixed from its log.
Do not mark a draft ready unless the owner says to do that for this pull
request. The full rule is [AGENTS.md](AGENTS.md) → Actions, pull, and merge. A release pull
request (`release/v…`) is created by `release.yml` only. Do not add other
work to it.

A new branch names the area and the purpose:

| Prefix                     | Example                    |
| -------------------------- | -------------------------- |
| `upgrade/<area>-<purpose>` | `upgrade/models-free-tier` |
| `fix/<area>-<purpose>`     | `fix/chat-strip`           |
| `change/<area>-<purpose>`  | `change/docs-map`          |
| `modify/<area>-<purpose>`  | `modify/voice-wake`        |

`scripts/merge-engine.cjs` trusts these heads, plus the maintenance prefixes
in the table below. `dev/` stays trusted so an already-open branch of that
shape can stay the one open pull request. A prefix that names a tool is not trusted. A host may add its own suffix; do not hard-code one.

## 2. Working rule

Inspect, change only what the task needs, integrate, then test. One
implementation per feature (`config/project-structure.json`). Do not remove
a working feature or invent a parallel path. Publisher stays **Devendra Singh
Meena (devendrarj25)**.

Only the look of FRIDAY is locked (text, font, UI, design, graphics, color, logo,
theme, animation): it changes only when the owner asks for that change. Everything
else is changed with care: keep the product working and move the tests and
documents in the same change. The rule is in [AGENTS.md](AGENTS.md). Canonical
files that re-run their tests: `src/lib/friday/navigation.ts`,
`electron/update-safety.cjs`.

## 3. Environment

- Node and npm: `package.json` `engines` (`>=26.14.0` / `>=11.21.3`, Node line 26), taken from `config/toolchain-versions.json` and checked by `scripts/check-engines.cjs`.
- Python: `node scripts/setup-python.cjs` (live venv).
- Electron: `node scripts/ensure-electron.cjs`.
- Install with `npm ci` so `package-lock.json` decides.

```bash
npm test
npm run typecheck
npm run lint
npm run validate:local
```

Windows pack: `scripts\build-windows.cmd` — [INSTALL.md](INSTALL.md) and [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md).

## 4. Prefixes the merge engine trusts

| Prefix                                                               | Use                                |
| -------------------------------------------------------------------- | ---------------------------------- |
| `upgrade/` `fix/` `change/` `modify/` `feature/` `bugfix/` `hotfix/` | product work                       |
| `chore/` `docs/` `refactor/` `perf/` `test/` `ci/` `build/`          | maintenance                        |
| `dev/`                                                               | an already-open work branch        |
| `revert/` `restore/`                                                 | Repository Control / Revert Center |
| `release/vX.Y.Z` or `release/vX.Y.Z.W`                               | created by `release.yml` only      |

Never delete `main`, `master`, `develop`, `development`, `release`, or `recovery/*`. A branch with no merge and no commit for 30 days is only listed as stale in the cleanup summaries; the owner decides. A merged branch is deleted only when its tip is still the merged commit and no open pull request uses it as head or base; a branch that moved after the merge stays. Details: [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md).

## 5. Commits and documentation

Commit subjects follow Conventional Commits so `scripts/release-engine.cjs`
can classify a bump. What's New is rewritten into plain language at publish
time: what was added, improved, or fixed. It does not name pull requests,
internal files, or how the release was prepared. [VERSIONING.md](VERSIONING.md).

The same pull request **must update the affected documents**. After Markdown
edits run `npm run docs:sync` then `npm run docs:check`. Do not invent a
second registry or a second What's New store.

## 6. What not to touch

- Do not bump `config/friday-version.json` unless the owner asked.
- Do not run a GitHub Actions workflow. The owner runs them. Leave the tree so those jobs would stay green. Workflow files under `.github/workflows/` and `.github/actions/` may be edited with care when the work needs it: read the effect on every workflow that shares the behaviour, validate the YAML and the workflow tests locally, refresh `node scripts/workflow-lock.cjs --write` in the same change (the workflow hash lock is on), and mark hosted Actions unverified ([AGENTS.md](AGENTS.md) → GitHub workflows).
- Do not commit to `main`. Open a pull request; the owner merges.
