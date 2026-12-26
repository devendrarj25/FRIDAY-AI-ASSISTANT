# FRIDAY — Project Audit (v1.3.5.7)

Owner: **Devendra Singh Meena (`devendrarj25`)**
Scope: state of the codebase at version **1.3.5.7**.

What is verified and what is not: for each thing FRIDAY claims, the command that proves it, what it printed on its last real run, and where it has never run. Only the current state is kept. Live briefing with gaps and next work: [FRIDAY_STATE.md](FRIDAY_STATE.md). Feature map: [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md).

Contents: [1. How to read and update it](#1-how-to-read-and-update-it) · [2. Checks on Linux](#2-checks-on-linux) · [3. The owner's runs on Windows](#3-the-owners-runs-on-windows) · [4. Hosted Actions](#4-hosted-actions) · [5. Dependency advisories](#5-dependency-advisories) · [6. Published line](#6-published-line)

## 1. How to read and update it

- One row for each verification, with the date of the run that really happened. The tree moves on after it, so a count is what that run printed, not a promise.
- **NOT VERIFIED** and "unverified" mean: never ran in that place. Linux evidence is not Windows evidence, and a hosted Windows runner is not the owner's PC.
- Change a row only when its command ran, in the same change as the work, by replacing the old result. Never invent or round a count. When the command could not run, say so and why.
- Every row has the shape `| Check | command in backticks | result |`. The rows Lint, Types and Tests stay first in section 2: Self-Management reads them (`parseAuditVerificationRows`, `src/lib/friday/brain/self-diagnosis.ts`), and only the first row of each name counts. No positive error count may stand in a passing row.
- The title and the `Scope` line keep their shape: the release engine writes the version there. The folder count in the Layout row must be what `npm run arrange:check` prints (`core/__tests__/state-snapshot-truth.test.ts`).
- After an edit: `npm run docs:check`, `npm run verify:version`, and the tests `self-diagnosis` and `state-snapshot-truth`.

## 2. Checks on Linux

| Check | `command` | result |
| --- | --- | --- |
| Lint | `npm run lint` | 2026-12-26: **0 errors** (14 warnings about fast refresh). Ruff: `All checks passed!`, `396 files already formatted`. |
| Types | `npm run typecheck` | 2026-12-26: clean. |
| Tests | `npm test` | 2026-12-26, in four parts with 60 s for each test, the PowerShell tests run again with PowerShell 7: all 2019 files passed, 37969 tests passed, 15 skipped, 0 failed. |
| Kernel tests | `npm run test:kernel` | 2026-12-26: 5574 passed, 20 skipped, 0 failed. |
| Kernel types | `npm run typecheck:py` | 2026-12-26: 4 passed, at or under the pyright ceiling of 68 (`kernel/pyright-baseline.txt`; it may shrink, never grow). |
| Documents | `npm run docs:check` | 2026-12-26: clean. Nothing missing, unregistered, duplicated, thin or mistitled; index, maps, routes, flow registry and capability counts equal the disk. |
| Versions | `npm run verify:version` | 2026-12-26: all version sources and governed documents are in sync (public version and npm encoding). |
| Layout | `npm run arrange:check` | 2026-12-26: **120 folders**, missing 0, duplicates 0, junk 0, faults 0. Every tracked file has a class and lies in a place of FRIDAY's; no double, dead, stray or misnamed file. |
| Architecture | `node scripts/audit-architecture.cjs --strict` | 2026-12-26: pass (exit 0). REVIEW lines about entry points without an importer are notices. |
| Commit provenance | `npm run check:provenance` | 2026-12-26: `provenance ok (origin/main)`. |
| Renderer build | `npm run build:desktop` | 2026-12-26: built, `src/routeTree.gen.ts` unchanged. |
| Dependency advisories | `node scripts/advisory-audit.cjs` | Last read 2026-12-25 on a hosted runner (run 676, job `audit`): production **0** in npm and pip beyond the allow list of section 5. |
| Pricing snapshot | `npm run pricing:status` | 2026-12-15: every source is past its date (the oldest, DeepSeek, was checked 2026-10-07). A report, not a test; the app reads the provider pages again at start and every 24 hours. |
| Update of a folder without Git | `scripts/root-update-smoke.cjs` | 2026-12-26: its four cases passed with the real npm step. |

Not possible on Linux and therefore skipped by `npm run preflight -- --full`: the Windows NSIS pack, the packaged verify and the installer smoke.

**The real app on Linux, 2026-12-26.** The development build under a virtual display, with a data folder of its own. It proves the pages and the wiring, not Windows and not the packaged app.

- Every sidebar page and tab was opened, dark at 1440x900, many also at 1080x680, 1920x1080 and in Daylight. Buttons that change the machine or open a system window were not pressed.
- Lines in English, Hinglish and Hindi ran through the real chat brain with a scripted model.
- A root of the release of 2026-12-16 with a few items of each kind was opened by this build, and the code of that release opened a root this build had used.
- The Folders page with Tidy and Undo, a changed folder, and the answers about the folder ran from source.

**The FRIDAY folder on Linux, 2026-12-26.** Real programs on throwaway folders with names such as `मेरा FRIDAY & App (1)`.

- **Update of a folder of the release of 2026-12-16 without `.git`** with a file of the owner's in each of his places: by the old script and the new one, by archive and by Git, with Undo, with a kill at ten points, on a full disk and with a held lock. His files stayed the same byte for byte and every shipped file arrived.
- **Backup, rollback and a change of the folder** with a cut in each phase, and the folder tree for five odd names.
- **Setup and the uninstaller** from electron-builder under Wine: install, keep, reinstall, erase, the page and its questions. Wine has no PowerShell, so the helpers ran alone in PowerShell 7.
- **The package:** the unpacked Windows program was built from a folder with foreign files in it; none was packed.

## 3. The owner's runs on Windows

His own runs on his PC (Windows 11, i7-10870H, RTX 2060 6 GB). A change made after a run is unverified until he runs it again. Setup, Doctor and `build:win` also passed in his earlier runs of 2026-11-20 and 2026-12-07. Which run was when: [FRIDAY_STATE.md](FRIDAY_STATE.md), Verified on the owner's Windows PC.

| Check | `command` | result |
| --- | --- | --- |
| Setup | `npm run setup` | **VERIFIED**, last 2026-12-20: `SETUP PASS` (11 of 11 steps). |
| Doctor | `npm run doctor` | **VERIFIED**, last 2026-12-20: `DOCTOR PASS` (10 of 10). |
| Build | `npm run build:win` | **VERIFIED**, last 2026-12-20: `FRIDAY BUILD READY`. The run of 2026-12-16 counted 57 checks; that of 2026-12-14 built a Setup EXE of 535.5 MB and a Portable EXE of 486.7 MB, and the packed app booted. A local build does not run `readiness` and `installer-smoke`. |
| The packed app | `FRIDAY.exe` | **VERIFIED** 2026-12-16: boots, opens and works. Voice did not work on his PC in the runs since; the repairs are unverified. |
| Install and uninstall | the Setup EXE | **VERIFIED** 2026-12-15 and 2026-12-16: install, uninstall with keep data, uninstall with erase all data. |
| Update of the folder | `npm run update:root:build` | **VERIFIED**, last 2026-12-20 in a folder without `.git`: download from GitHub, sources and data kept, build READY. |
| This tree on Windows | `scripts\build-windows.cmd` | **NOT VERIFIED**: everything changed since 2026-12-20. |
| Downloads of the build in the installed app | `electron/staged-assets.cjs` | **NOT VERIFIED**: first start after a build with no folder chosen, and an update over a real install (Linux tests: `staged-assets`, `install-inventory`, `ownership-contract`). |
| Update in the app, rollback, install edge cases | Settings, Updates | **NOT VERIFIED**: the in-app update from a real repository, rollback, an interrupted Setup, an adopted or linked folder, a file held by an antivirus, FRIDAY Test beside FRIDAY. |

What else has never run on Windows: [FRIDAY_STATE.md](FRIDAY_STATE.md), Not run, therefore unverified.

## 4. Hosted Actions

Eleven workflows and four composite actions. The runs below were started by the owner, by his pull requests and merges, or by a schedule. Catalogue: [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md).

| Workflow | Last evidence |
| --- | --- |
| PR Validation | Run 676 (2026-12-25, pull request 117, head `e2e71c7`) green in every job that ran: `gate`, `static`, `kernel`, `kernel-windows`, `tests-linux` 1 to 4, `tests-windows` 1 to 4, `package-windows`, `lifecycle-windows`, `update-windows`, `root-update-windows`, `secrets`, `audit`, `validate`. The branch in work (pull request 118): run 680 (2026-12-26, head `4644acc`) green in `package-windows`, `lifecycle-windows`, `update-windows`, `root-update-windows`, `static`, `secrets`, `audit`, `tests-linux` 1 to 4 and `tests-windows` 1 and 4; red in `kernel` and `kernel-windows` (stopped at the document repair, before any kernel test), `tests-windows` 2 (`stt-worker-adopt`, `capabilities-owner-orders`) and `tests-windows` 3 (`boot-startup-real`, `update-brings-everything`), so in `validate` too. The causes are repaired in later commits; no run has confirmed them. |
| FRIDAY Release | The release of 2026-12-16 is published (section 6). The last run read job by job is run 2 (2026-11-03): all 23 jobs green, the release pull request merged through Safe Merge, the assets read back, the release branch removed. |
| FRIDAY Test Build | Run by the owner on 2026-12-16 and reported working. Read here: run 5 (2026-11-21) green; run 6 (2026-12-15) failed at the credential removal, repaired and covered by Linux tests. |
| Safe Merge | Ran inside FRIDAY Release and merged its pull request each time. |
| Branch Cleanup, Main Safety Recovery | Green on every owner merge read (runs 26 and 24). |
| Maintenance Cleanup, Auto Recover, Health Weekly | Green in the runs of 2026-11 (2, 10 and 1). One later Health Weekly run reported a failed full suite without a reason; its report keeps the last lines since. |
| Security Scan | Run 8 (on schedule, 2026-12-22) red in `secrets` and `audit`. The causes are repaired by pull request 112; no run has confirmed it. |
| Repository Control | The owner reports it green; its runs were not read. |
| Dependabot | The npm, pip and Actions updates succeed and were merged. The **security** run for `minimatch` fails after each merge, see [FRIDAY_STATE.md](FRIDAY_STATE.md), Known gaps. |

## 5. Dependency advisories

- Production: **0** in npm (`npm audit --omit=dev`) and in pip outside the list below. `pip-audit` reads `kernel/requirements.txt` and `kernel/requirements-capabilities.txt`. Development tools: 0 in npm (`tar`, `glob`, `rimraf` and `semver` through `overrides`).
- `config/advisory-allow.json` holds what has no fixed release. Every entry has a reason and ends on **2027-02-01**; read it again before, and delete it when a fixed release is out.

| Package | Advisories | Why it is no risk here |
| --- | --- | --- |
| `chromadb` 1.5.9 (the newest) | `PYSEC-2026-311`, `PYSEC-2026-3813` to `3815` | They are about the Chroma server. FRIDAY opens the embedded `PersistentClient` and no port. |
| `orjson` 3.13.0 (the newest) | `PYSEC-2026-4403` to `4406` | It comes only with chromadb, and no untrusted JSON reaches it. The owner has not confirmed this entry yet. |
| `Pillow` 13.0.0 (the newest) | `CVE-2026-137940` | FRIDAY never calls ImageMath; `core/__tests__/advisory-audit.test.ts` fails when a kernel module does. |

## 6. Published line

The last published Official release is v1.3.5.7, published on 2026-12-16 (GitHub release read on 2026-12-26: Setup 533621111 bytes, Portable 484848778 bytes, `friday-update.json`, `latest.yml`, `SHA256SUMS.txt`, `friday-bundle.json`, `CHANGELOG.md`). The EXEs were not downloaded here; the owner ran the app on his PC (section 3). History: [CHANGELOG.md](CHANGELOG.md) and `releases/notes/`.
