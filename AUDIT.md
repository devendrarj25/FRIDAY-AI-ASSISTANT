# FRIDAY — Project Audit (v1.3.5.7)

Owner: **Devendra Singh Meena (`devendrarj25`)**
Scope: state of the codebase at version **1.3.5.7**.

📋 What is verified versus not, with the command that is the evidence. Live briefing: [FRIDAY_STATE.md](FRIDAY_STATE.md). Feature map: [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md).

This file is for the owner and for anyone who changes FRIDAY. It answers one question: for each thing FRIDAY claims, which command proves it, what did that command print on its last real run, and where has it never run at all. It keeps only the current state, not a history of earlier audits.

Contents: [1. How to read it](#1-how-to-read-this-file) · [2. Linux verification table](#2-linux-verification-table) · [3. Windows PC evidence](#3-windows-pc-evidence-the-owners-own-runs) · [4. Hosted Actions](#4-hosted-actions) · [5. Dependency advisories](#5-dependency-advisories) · [6. Published line](#6-published-line) · [7. How the tests stay green](#7-how-the-tests-stay-green-without-attention) · [8. Open limitations](#8-open-limitations-that-still-match-the-code) · [9. How to update this table](#9-how-to-update-this-table) · [10. What this file is not](#10-what-this-file-is-not)

## 1. How to read this file

- A result written with a date ("re-run 2026-12-15") is the output of a command that ran on this tree when the date was written.
- "Last recorded run" is a number from an earlier full run (recorded in [FRIDAY_STATE.md](FRIDAY_STATE.md)) that was not repeated since. The tree has moved on, so the count is a floor for what the next run will print, not a promise.
- **NOT VERIFIED** and "unverified" mean the command never ran in that place. Linux evidence is not Windows evidence, and a Linux pack is not an owner's PC run.
- The first three rows of the Linux table (Lint, Types, Tests) are what Self-Management reads (`parseAuditVerificationRows` in `src/lib/friday/brain/self-diagnosis.ts`), and only the first row of each counts. A later row must not put a positive error count in front of these three. Keep every row in the shape `| Check | `command` | result |`.

## 2. Linux verification table

Everything in this table ran, or was last recorded, on Linux. The Windows rows are in section 3 and the hosted runs in section 4.

| Check                 | `command`                                      | result                                                                                                                                                                                                                                                                                    |
| --------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lint | `npm run lint` | 2026-12-26 on Linux: **0 errors** (14 warnings about fast refresh). Ruff reported `All checks passed!` and `396 files already formatted`. |
| Types | `npm run typecheck` | clean, 2026-12-26 on Linux. |
| Tests | `npm test` | 2026-12-26 on Linux, in six parts with 60 s for each test: all 2017 files passed, 37896 tests passed, 16 skipped, 0 failed.                                                                                                                                                                                                                                                                |
| Kernel tests | `npm run test:kernel` | 2026-12-26 on Linux: 5568 passed, 20 skipped, 0 failed. |
| Kernel types | `npm run typecheck:py` | 4 passed, 2026-12-26 (pyright against the ceiling in `kernel/pyright-baseline.txt`, which is 68; the count may shrink and may not grow). |
| Dependency advisories | `node scripts/advisory-audit.cjs`              | production: **0** in npm and in pip at the last read; two packages have advisories with no fixed version and are listed with a reason and an expiry (section 5). Not re-read in this pass (needs the network); hosted result unverified.                                                  |
| Docs registry         | `npm run docs:check`                           | clean, re-run 2026-12-26: 33 documents registered, 0 missing, 0 unregistered, 0 duplicated blocks, 0 thin, 0 mistitled, index, map, kernel routes, flow registry and the four folder maps in sync, capability counts equal the disk.                                                      |
| Version heal          | `npm run verify:version`                       | in sync, re-run 2026-12-26 (public version and its npm encoding): all version sources and governed documents agree.                                                                                                                                                                       |
| Layout                | `npm run arrange:check`                        | **120 folders**, missing 0, duplicates 0, junk 0, faults 0, re-run 2026-12-26: every tracked file has a class and lies in a place of FRIDAY's, no double, dead, stray or misnamed file, generated parts up to date.                                                                                    |
| Architecture audit    | `node scripts/audit-architecture.cjs --strict` | pass, re-run 2026-12-26 (exit 0; the REVIEW lines about entry points with no importer are notices).                                                                                                                                                                                       |
| Commit provenance     | `npm run check:provenance`                     | pass, re-run 2026-12-26 (`provenance ok (origin/main)`).                                                                                                                                                                                                                                  |
| Renderer build        | `npm run build:desktop`                        | pass, re-run 2026-12-26 on Linux, `src/routeTree.gen.ts` unchanged. |
| Local CI substitute   | `npm run preflight -- --full`                  | last recorded run: every Linux gate passed. The Windows NSIS pack, the packaged verify and the installer smoke were skipped on Linux.                                                                                                                                                     |
| Pricing snapshot age  | `npm run pricing:status`                       | the snapshot in `electron/model-access.cjs` is past its date (read 2026-12-15: every source reported expired; the oldest, DeepSeek, was checked 2026-10-07 and expired 2026-10-21). It is a report, not a unit test; the app re-reads the provider pages at start and every 24 hours.     |

**The real app on Linux, 2026-12-26.** The development build of the real Electron app was opened under a virtual display, with a data folder of its own. It is evidence of the pages and the wiring, not of Windows or of the packaged app.

- Every sidebar page and tab was opened and looked at, dark at 1440x900; many also at 1080x680 and 1920x1080, and in Daylight. Buttons that change the machine or open a system window were not pressed.
- Lines of the owner in English, Hinglish and Hindi ran through the real chat brain with a scripted model.
- A root made by the published 1.3.5.7 with a few items of each kind was opened by this build, and the code of 1.3.5.7 opened a root this build had used.
- What this did not show is listed in [FRIDAY_STATE.md](FRIDAY_STATE.md), "Not run, therefore unverified".

**The FRIDAY folder on Linux, 2026-12-26.** Real programs on throwaway folders with names such as `मेरा FRIDAY & App (1)`; evidence of the logic, not of Windows.

- **Update of a folder of 1.3.5.7 without `.git`,** with a file of the owner's in each place that is his: by the old script and by the new one, by archive and by Git, with Undo, with a cut in the middle (kill at ten points of the new script, and a simulation of a cut of the old one), on a full disk and with a held lock. His files stayed byte for byte the same and every shipped file arrived.
- **Backup and rollback, change of the folder** with a cut in each phase, and **the folder tree** for five odd names, by the real modules.
- **Setup and the uninstaller,** built with electron-builder and run under Wine: install, keep, reinstall, erase, the page and its questions. Wine has no PowerShell, so the helpers did not run there; they ran alone in PowerShell 7 on Linux.
- **The package:** electron-builder built the unpacked Windows program from such a folder with foreign files in it; none was packed.
- **The app from source:** the Folders page with Tidy and Undo, a changed folder and the answers about the folder.
- `scripts/root-update-smoke.cjs` passed its four cases with the real npm step.

## 3. Windows PC evidence (the owner's own runs)

These are the owner's runs on his Windows PC, as recorded in [FRIDAY_STATE.md](FRIDAY_STATE.md) (Deliberate design decisions and Known gaps). Nothing here ran on Linux, and no agent ran anything on Windows. Every change made after the dated run is unverified until he runs it again.

| Check                                             | `command`                                                                                                     | result                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup                                             | `npm run setup`                                                                                               | **VERIFIED** on the owner's PC: SETUP PASS on 2026-11-20, 2026-12-07 and, with everything downloaded in one run, 2026-12-14 (Windows 11, i7-10870H, RTX 2060 6 GB); 11 of 11 steps on 2026-12-15.                                                                                                                                 |
| Doctor                                            | `npm run doctor`                                                                                              | **VERIFIED**: DOCTOR PASS on 2026-11-20, 2026-12-07 and 2026-12-14; 10 of 10 on 2026-12-15.                                                                                                                                                                                                                                       |
| Build                                             | `npm run build:win`                                                                                           | **VERIFIED**: FRIDAY BUILD READY on 2026-11-20, 2026-12-07 (56 checks) and 2026-12-14 (57 checks; Setup EXE 535.5 MB, Portable EXE 486.7 MB, the packed app booted; `readiness`, `installer-smoke` and `stt-self-test` are not run on a local build).                                                                             |
| Install and uninstall                             | the Setup EXE                                                                                                 | **VERIFIED** by the owner on 2026-12-15: installing, uninstalling with keep data, and uninstalling with erase all data all work.                                                                                                                                                                                                  |
| Update of a downloaded folder                     | `npm run update:root`                                                                                         | **VERIFIED** for the check, the GitHub download and the "already on the newest main, sources kept, data kept" path (2026-12-15), then `npm run build:win` on the same folder ended FRIDAY BUILD READY (57 checks).                                                                                                                |
| Earlier failed run                                | `npm run setup`, `npm run doctor`, `npm run build:win`                                                        | history: the owner's first run on Windows 11 Home ended in FAIL (Windows Sandbox counted as a failed install, winget results mislabelled, Rust launcher mistaken for a compiler, stale PATH after installs). Each cause is fixed in code and pinned by `core/__tests__/real-pc-setup-fixes.test.ts`; the later runs above passed. |
| Windows CMD pack of this tree                     | `scripts\build-windows.cmd`                                                                                   | **NOT VERIFIED** for this tree: the last real pack is the owner's 2026-12-14 and 2026-12-15 run. Edits made to the chain since then were tested on Linux only (the chain is hash-locked in `config/cmd-chain-lock.json`).                                                                                                         |
| Build downloads reach the installed app           | `electron/staged-assets.cjs`, `electron/install-inventory.cjs`, `PATHS` in `electron/friday-contract.cjs` | Linux tests only (`staged-assets`, `install-inventory`, `ownership-contract`). First launch after a build with no folder chosen, and an update over a real install: **NOT VERIFIED**.                                                                                                                                             |
| In-app update, rollback, other install edge cases | the in-app update and rollback                                                                                | **NOT VERIFIED** on Windows: the in-app update from a real repository, rollback, an interrupted Setup, an adopted or linked folder, a file held by an antivirus, FRIDAY Test beside FRIDAY, the install, update and uninstall changes of 2026-12-26 (one table of the folder), and the edge cases of the uninstall guards ([docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md)).                      |

## 4. Hosted Actions

All eleven workflows exist in `.github/workflows`; the four composite actions are `checkout`, `friday-node`, `python` and `friday-build`. Every run below was started by the owner; no agent runs, reruns, cancels or dispatches one. The per-workflow table is in [FRIDAY_STATE.md](FRIDAY_STATE.md) and the catalogue in [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md).

| Workflow                             | result on the hosted runs read                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR Validation | Run 676 (2026-12-25, pull request 117, head `e2e71c7`) green in every job that ran: `gate`, `static`, `kernel`, `kernel-windows`, `tests-linux` 1 to 4, `tests-windows` 1 to 4, `package-windows`, `lifecycle-windows`, `update-windows`, `root-update-windows`, `secrets`, `audit`, `validate`. Run 672 (the same day, pull request 112) green. The branch in work has no hosted run yet. |
| FRIDAY Release                       | Run 2 (2026-11-03) green in all 23 jobs: release pull request 28 merged through Safe Merge with the workflow token, `v1.1.5.7` packed, published and read back, `release/v1.1.5.7` removed. The release recorded in section 6.                                                                                                                                                           |
| FRIDAY Test Build                    | Run 3 green (TEST prerelease `v1.1.5.7-test.1`), before the 2026-12-04 no-persist-credential change. Run 6 (2026-12-15) failed at the credential-removal step; fixed and covered by Linux tests, the hosted re-run is unverified.                                                                                                                                                        |
| Branch Cleanup, Main Safety Recovery | Green on each merge (runs 21 to 23), then Branch Cleanup run 26 and Main Safety Recovery run 24.                                                                                                                                                                                                                                                                                         |
| Scheduled workflows                  | Health Weekly (run 1), Maintenance Cleanup (run 1) and Auto Recover (run 8) green on 2026-11-02; Maintenance Cleanup run 2 and Auto Recover run 10 green after the 2026-11-03 fixes of pull request 26.                                                                                                                                                                                  |
| Security Scan | Run 8 (on schedule, 2026-12-22) red in `secrets` and `audit`; the causes are fixed by pull request 112, and no run has confirmed it yet. |
| Repository Control    | The owner reports it green. Its runs are not in the history read, so that part is the owner's report.                                                                                                                                                                                                                                                                                |
| Hash lock on the workflow files      | `config/workflow-lock.json` and `core/__tests__/workflow-lock.test.ts`, on (`enforced: true`) since 2026-12-15.                                                                                                                                                                                                                                                                          |
| Dependabot                           | The monthly npm, pip and Actions version updates succeed and their pull requests were merged. The **security** run for `minimatch` fails after each merge because the fix is a major that electron-builder's older helpers do not allow ([docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md)); it stops when electron-builder drops them or the alert is dismissed on GitHub. |

Workflow, action and script changes made after those runs (the rounds of 2026-12-11 and 2026-12-14 in [FRIDAY_STATE.md](FRIDAY_STATE.md), among them the `friday-build` action, the PR Validation `gate`, `lifecycle-windows` and `root-update-windows` jobs, and the Windows Node unpack without `unzip`) were checked on Linux only (YAML parse and the workflow tests). Their hosted behaviour is **NOT VERIFIED** until the owner runs them.

## 5. Dependency advisories

The row in section 2 is the summary; this is the detail behind it.

- Production dependencies: **0** advisories in npm (`npm audit --omit=dev`) and in pip. `pip-audit` reads both `kernel/requirements.txt` and `kernel/requirements-capabilities.txt` (the optional packages were never audited before).
- `chromadb` 1.5.9, the newest release, has four server-side advisories with no fixed version. They are listed in `config/advisory-allow.json` with a reason and an expiry (2027-02-01); FRIDAY runs the embedded `PersistentClient`, no Chroma server.
- `orjson` 3.13.0 (also the newest, pulled in by chromadb) has four advisories (PYSEC-2026-4403 to 4406) with no fixed version, listed the same way.
- `Pillow` 13.0.0 (the newest release) has one advisory, CVE-2026-137940 (GHSA-rr9w-vmjp-9cg9, ImageMath integer divide and modulo), with no released fix yet. It is listed the same way, because FRIDAY never calls ImageMath; `core/__tests__/advisory-audit.test.ts` fails if a kernel module starts using it.
- Dev tools: `npm audit` 0 (2026-12-04: `tar` 8, `glob` 14.0.7 and `rimraf` 6 through `overrides`; the `GHSA-25mm-r35j-6hgm` allow entry is gone). Linux only; the hosted result is unverified.
- Each allow entry must be re-read before it expires; when a fixed release is published, the entry is deleted.

## 6. Published line

The last published Official release is v1.3.5.7, published on 2026-12-16 (GitHub release read on 2026-12-26: Setup 533621111 bytes, Portable 484848778 bytes, `friday-update.json`, `latest.yml`, `SHA256SUMS.txt`, `friday-bundle.json`, `CHANGELOG.md`). The EXEs were not downloaded or installed here; the owner ran the app on his PC (section 3). Version history stays in [CHANGELOG.md](CHANGELOG.md) and `releases/notes/`.

## 7. How the tests stay green without attention

- No test depends on today's date: pricing / free-plan classification is tested with a pinned clock; freshness itself is reported by `npm run pricing:status`.
- No test depends on this checkout's git history: release-range logic is tested in a throwaway repository.
- A missing environment (offline, no `netstat`, no `.git`) skips visibly; a wrong result still fails.
- Health Weekly runs the same checks as `npm run resume` every Monday and keeps one issue open while anything is broken. Auto Recover re-runs validation runs that never started because Actions minutes ran out.

## 8. Open limitations that still match the code

**Security and safety**

- Unsigned default (`signExecutable: false`). SmartScreen may warn.
- Exec-tier kernel tools wait for desktop approval (`auto_approve_exec: false`).
- Hands-free Auto defaults off.
- Secret storage (API keys, connector tokens, the voice profile, the voiceprint) uses only the asynchronous `safeStorage` methods through `electron/secret-box.cjs` (`core/__tests__/secret-box-async.test.ts`, a mocked store on Linux). Real Windows DPAPI, including opening ciphertext an older build wrote with `encryptString`, is unverified until the owner runs it on the PC ([docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md)).

**Models and providers**

- LocalAI on Windows has no vendor-documented native EXE (Docker). FRIDAY will not fake a winget install or a successful start without `local-ai` on PATH.
- llama.cpp / vLLM are not fully automatic: they need exactly one matching model file in `<FRIDAY_ROOT>/models` before `startEngine` builds a command.
- Cloudflare Workers AI is not wired (account id in the chat URL; no OpenAI `/v1/models` on that base).
- DeepSeek has no readable price table, so its models stay unknown until one is published.
- The pricing snapshot in `electron/model-access.cjs` is past its date in `npm run pricing:status` (the app re-reads the provider pages at start and every 24 hours).
- Live keyed provider calls and a live speech-model download: **NOT VERIFIED**.

**Dependencies and build**

- `chromadb` 1.5.9 and `orjson` 3.13.0 have advisories with no published fix (section 5); both entries expire on 2027-02-01 and must be re-read before then. Hosted result unverified.
- numpy / chromadb / device extras are optional at kernel boot; missing extras must not abort FastAPI startup.
- Dependency updates change the lockfile: let PR Validation rebuild the Windows package before merging them.
- Five React Compiler rules and `react-hooks/exhaustive-deps` are `"error"` in `eslint.config.js`. `react-refresh/only-export-components` stays `"warn"`. FRIDAY does not ship the React Compiler.

**Not verified on Windows hardware**

- Physical microphone / wake word / barge-in: **NOT VERIFIED** (needs a Windows desktop with capture hardware).
- Shutdown and Restart on the packaged EXE: **NOT VERIFIED**.
- Nothing from Electron 45, the new resource editor (`resedit`), the voice-worker stops or the kernel's worker threads has run on Windows beyond the owner's builds of section 3: **NOT VERIFIED** until the owner's Windows runs of `package-windows` and a real session.

## 9. How to update this table

Change a row only when a command really ran, in the same change as the work that moved it ([AGENTS.md](AGENTS.md) names this file as the one to update when a verification row changed).

1. Run the row's `command` on the tree you are describing.
2. Write what it printed: the result, the counts of that run, and the date. Never invent or round a count; a number you did not just read stays labelled "last recorded run".
3. If the command could not run (no Windows PC, no network, no hosted run), write "unverified" or **NOT VERIFIED** and say why.
4. Keep the Lint, Types and Tests rows first and in the three-column shape, keep the title line and the `Scope` line as they are (the release engine rewrites their version), and keep `**N folders**` equal to what `npm run arrange:check` prints (`core/__tests__/state-snapshot-truth.test.ts` pins it).
5. Run `npm run docs:check` and `npm run verify:version`; run the targeted tests that read this file (`core/__tests__/self-diagnosis.test.ts`, `core/__tests__/state-snapshot-truth.test.ts`).
6. Record the same facts in [FRIDAY_STATE.md](FRIDAY_STATE.md); do not copy its paragraphs here.

## 10. What this file is not

Not a second architecture document. Not a feature catalog. Not a chronological log of prior audits: only the current state is kept.
