# FRIDAY — Build, Release, Version & Update Guide

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Made by:** Devendra Singh Meena (devendrarj25)
**Current shipping version: 1.3.5.7**

How a Windows pack of FRIDAY is made, how a TEST pack stays beside the Official app, how setup and Doctor prepare the PC, and how an installed copy or a source folder is updated. This file is the documentation contract for packaging behaviour: a change to the build, the installer, setup, Doctor, or an update path changes this file in the same change.

What stands elsewhere: the steps a person follows and the switches he may set ([INSTALL.md](../INSTALL.md)), click-by-click publishing ([RELEASE.md](../RELEASE.md)), the counters ([VERSIONING.md](../VERSIONING.md)), each workflow ([FRIDAY_GITHUB_ACTIONS.md](FRIDAY_GITHUB_ACTIONS.md)), what lies where and what each phase may touch ([FRIDAY_STORAGE_CONTRACT.md](FRIDAY_STORAGE_CONTRACT.md)), chat tiers and the llama.cpp choice ([FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md)), the voice plan ([FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md)).

**What is proved.** The owner ran setup, Doctor, the CMD build, the packed app, install, uninstall, `npm run update:root:build` on a folder without `.git`, and the hosted PR Validation, Test Build and Release on his own PC and account; the dates stand in [FRIDAY_STATE.md](../FRIDAY_STATE.md). Everything else here rests on tests that ran on Linux: treat it as **unverified on Windows** until he runs it. [Section 11](#11-open-points) lists what no run on Windows has shown, and what is not built.

## Contents

- [1. One pack path](#1-one-pack-path): the thirteen phases, entry points, package identity, boot self-test and readiness
- [2. Rebuild, update, and auto](#2-rebuild-update-and-auto)
- [3. TEST identity](#3-test-identity)
- [4. Stable and Test on an installed copy](#4-stable-and-test-on-an-installed-copy)
- [5. Signing](#5-signing)
- [6. Pipeline details](#6-pipeline-details): the build gate, what the EXE unpacks, build id, build record, CMD placement, local builds, the 7-Zip failure, the small helpers
- [7. Setup, Doctor and the installed app](#7-setup-doctor-and-the-installed-app)
  - [The Windows CMD chain (setup, doctor, build)](#the-windows-cmd-chain-setup-doctor-build): its files and its rules
  - [7.1 Setup order, plan, ledger, stamps and PC records](#71-setup-order-plan-ledger-stamps-and-pc-records)
  - [7.2 Downloads, sources, mirrors and the network](#72-downloads-sources-mirrors-and-the-network)
  - [7.3 Models, voice, runners and training kits](#73-models-voice-runners-and-training-kits)
  - [7.4 Agent toolkit and tools](#74-agent-toolkit-and-tools)
  - [7.5 Doctor, console output and closing tables](#75-doctor-console-output-and-closing-tables)
  - [7.6 Installer, uninstall and the installed app](#76-installer-uninstall-and-the-installed-app)
  - [7.7 Updates: the app, the CMD tools and the folder](#77-updates-the-app-the-cmd-tools-and-the-folder)
  - [7.8 Node.js safety, progress protocol, line profile and deferral](#78-nodejs-safety-progress-protocol-line-profile-and-deferral)
  - [7.9 GPU libraries, drivers and every kind of PC](#79-gpu-libraries-drivers-and-every-kind-of-pc)
- [8. Python series for the build environment](#8-python-series-for-the-build-environment)
- [9. Toolchain reference](#9-toolchain-reference): versions at run time, npm, own engine builds, adapters and trainers
- [10. Research decisions](#10-research-decisions)
- [11. Open points](#11-open-points)

## 1. One pack path

`scripts/build-pipeline.cjs` is the only Windows pack recipe. Every entry point calls it; they differ only by named options: channel (`production` or `test`), version stamp, targets (`nsis`, `portable`, `dir`; anything else is refused), signing, caller, and whether a later job publishes. Change a phase there and every road follows. The order never changes, and the console prints `build N/13`:

| Phase | What it does |
| --- | --- |
| `prepare-environment` | Engines gate, `npm ci`, Electron, agent toolkit, Python, runtime folders, environment repair |
| `verify-versions` | Heals and verifies the version documents, then the dependencies |
| `stage-toolchain` | Stamps a test version when one was passed, stages the packs of the EXE |
| `build-renderer` | `npm run build:desktop` |
| `package` | `scripts/electron-pack.cjs` |
| `packaged-requires` | Lists `app.asar`; fails when a relative require in `electron/` points outside it |
| `sign-hook` | Authenticode when a certificate is present, else a plain pass |
| `manifest` | Checksums, update manifest, build record (not for `dir` alone) |
| `verify-artifacts` | `scripts/verify-build.cjs`, the unpacked layout, the size floor of the installer |
| `verify-boot` | Boots the packed app |
| `readiness` | `readiness-test.cjs --pack`; left out of a local build |
| `packaged-self-check` | Extracts and starts the packs that ship inside (Windows only) |
| `installer-smoke` | Silent install, boot, health, update, uninstall (Windows and NSIS only); left out of a local build |

| Road | Started by | Difference |
| --- | --- | --- |
| Local CMD | `scripts\build-windows.cmd`, `npm run build:win` | `--channel production --caller cmd`; no `npm test`, no publish. `readiness` and `installer-smoke` run on request (`FRIDAY_BUILD_READINESS=1`, `FRIDAY_BUILD_INSTALLER_SMOKE=1`, `npm run verify:install`) |
| npm | `build:all`, `release:package`, `build:portable`, `build:exe`, `desktop:build`, `desktop:pack`, `friday:release` | The same pipeline with other targets |
| TEST | Actions, **FRIDAY Test Build** | `--channel test` with a TEST version; an optional prerelease, else an owner-only draft |
| Official | Actions, **FRIDAY Release** | `--channel production`, after the release pull request is on `main` |

The hosted roads run `--through verify-versions` and then `--from stage-toolchain`; they do not list the phases themselves.

Rules of the pack:

- **Offline.** The first pack needs the network. Each pack comes from its official source with the digest that source publishes (section 9). A later pack reuses `.cache/toolchain/<sha256>.bin`. `--offline` or `FRIDAY_OFFLINE=1` uses that cache alone and fails with `offline build: <id> is not in the staging cache`. `build-windows.cmd` forwards extra arguments. `FRIDAY_SKIP_TOOLCHAIN_STAGE` is refused.
- **Size.** Setup and Portable must be at least 70 percent of the measured sum of the packs and under 2 GiB (2147483648 bytes, also the limit of a GitHub asset). A missing pack or a short file fails with `refusing a small EXE`.
- **Publishing.** `scripts/electron-pack.cjs` passes `--publish never` unless the command names `--publish`: electron-builder would otherwise try to publish from a hosted run and stop without a token. `scripts/ci-publish-release.sh` uploads draft first; the release stays a draft until every asset read back equals the built file.
- **Names.** Files carry the public four-part version, npm the three-part encoding.
- **Layout.** The `resources` entry of `extraResources` has no `to`: `to: resources` nested the packs at `resources/resources`. `verify-artifacts` requires `win-unpacked/resources/<dest>/<id>/pack.bin`.
- **Clean tree.** `scripts/route-tree-footer.cjs` gives the desktop build the same footer as the web plugin, so `src/routeTree.gen.ts` does not change. `release/build-report.json` holds the report of a run.
- **Rebuild of the dependencies.** `node_modules/.friday-lock-sha` holds the SHA-256 of `package-lock.json` from the last clean install, so a ZIP unpacked over the folder triggers a new install even when the dates look current. A folder that lacks `node_modules/vite/bin/vite.js` or electron-builder's `cli.js` is not current either.

### Package identity

Every package kind reads `scripts/identity.cjs`: npm (`package.json`), the NSIS Setup, the portable EXE, the unpacked app, the source zip (`FRIDAY-PACKAGE.json`) and the update manifest (`friday-update.json`). The stamp is the product name **FRIDAY** and the publisher line `Devendra Singh Meena (devendrarj25)`; no record carries an email, a phone number, or an address. `auditPackageIdentity` checks all six kinds on every machine; on Windows `scripts/verify-build.cjs` also reads product name, company and file version from the EXE. The installed app loads the file from `resources/scripts/identity.cjs`.

`scripts/brand-windows.cjs` (with `resedit`) writes icon, four-part version, strings and the normal-user execution level. It runs after packing and again after electron-builder's own resource pass, which would write the npm version back.

### Boot self-test and readiness (packaged app)

Both start the packed EXE with software drawing, on their own clock, and answer through files: a Windows GUI process does not deliver stdout to a redirected pipe. `scripts/packaged-launch.cjs` is the one harness that starts and ends the process.

- **Boot self-test** (`--friday-boot-selftest`, `--friday-workspace`): `electron/main.cjs` hands over to `electron/boot-selftest.cjs` before the workspace, the service and Python. It registers `friday://`, mounts the real window and exits. It replaces `<root>\logs\boot-selftest.txt` (BEGIN, then OK or FAIL), takes no single-instance lock, extracts no Python and starts no service. A crash of the page exits with `FRIDAY_BOOT_SELFTEST_FAIL`. The smoke deletes the file before each launch, so an old OK never passes. `scripts/verify-boot.cjs` reads the same file, listens on a free port, stops only new processes whose program lies under the checkout, and says SKIP, not PASS, for a packaged stage that did not run.
- **Readiness** (`--friday-readiness`, `--friday-workspace`, `--friday-python`, `--friday-progress`): START, ROOT, BOOT, KERNEL, DATABASE, MODEL, CHAT, VOICE, BASIC TASK, SHUTDOWN, RESTART. It writes `logs/readiness-progress.jsonl` and `logs/readiness-result.json`. Limits: 5 minutes while milestones advance, 30 seconds when a `load:` milestone stands or the process ended. Each subsystem writes `load:<module>` first, so a hang names the module. No tray, catalogue, plugin or provider probe runs, staged downloads are not moved, and priorities are not changed. Chat without a loaded local model is a warning under `--pack`.
- **What keeps `ready` reachable:** nothing asks `app.getPath("userData")`, `safeStorage`, `Tray` or `nativeImage` while a module loads (`electron/lazy-electron.cjs`); files of `config/` are found by `electron/resource-paths.cjs` and lie beside `app.asar`, never a second time inside it.
- **Exit:** `electron/app-lifecycle.cjs` cleans up and calls `app.exit` once. `/health` carries `instance_id`, and a launch accepts only the service it started.

To repeat a readiness run by hand:

```bat
rmdir /s /q %TEMP%\friday-readiness-clean
node scripts\readiness-test.cjs --pack --no-repair --root %TEMP%\friday-readiness-clean --app release\win-unpacked\FRIDAY.exe
```

What the service printed stands in `<root>\logs\kernel-output.log` (one file for each start, 256 KB at most; `FRIDAY_KERNEL_HANG_DUMP=40` adds every thread's stack after 40 s). The reports are `debug\reports\readiness-*.json`.

**Packaged self-check.** It checks hash and size of each staged pack, extracts Python, whisper.cpp and Node with the pure-Node extractor, writes the `._pth`, runs the packed get-pip, then `python -m pip --version`, the sandbox probe, `whisper-cli -h`, the MCP launcher (`initialize` or `FRIDAY is not running` passes), `node.exe --version`, and proves the wheelhouse with `pip install --dry-run --no-index`. An offline build names what it did not run. `stt-self-test` runs with the packed Python, or, because that one carries no speech packages, with the runtime environment of this PC on the planned speech size (`<root>\cache\stt`); a failure there is a notice in the line.

**Installer smoke** (`scripts/windows-installer-smoke.ps1`): silent per-user install into a sandbox (`RUNNER_TEMP`, else the temp folder), boot, health, hash of the manifest, orphans, the in-place update FRIDAY itself runs (`/S --updated --force-run`), keep-uninstall, reinstall. `FRIDAY_SMOKE_SCENARIO` picks `lifecycle`, `update`, `erase` or `all`; the erase scenario runs on a hosted runner or with `FRIDAY_SMOKE_ERASE=1`, because it deletes per-user folders. A keep file in each protected data folder must survive every step. A root that held data when Setup first looked is expected **adopted**, one Setup made itself **owned** (storage contract, Ownership marks). It never touches the owner's root and puts his settings pointer back.

## 2. Rebuild, update, and auto

Official `mode` means one of these:

- **rebuild**: pack the **same version** again and replace the release assets. The number does not move. The tagged tree must equal the tree of `main`'s head, and `ci-publish-release.sh --verify` reads every asset back and compares its SHA-256.
- **update**: move one counter, open the `release/v…` pull request, then publish. The number counts as used only when that publish succeeded. The same release type retries a failed number; another explicit level skips it and counts from the last success.
- **auto**, when `release_type` is also auto: finish the unpublished line as it stands. A level you pick yourself moves only that one counter, also under `auto` and also on a line that was never published. A stable git tag counts as published.

`stage=publish` refuses a non-empty `notes` input: the reviewed `releases/notes/<tag>.md` is binding. A failed publish deletes a release only while it is a draft.

`scripts/release-engine.cjs` writes the identity into the tree before the pack; the in-app Analyze preview asks that same decision. The app and the workflow read the same window of 100 releases. An installed copy checks the SHA256 in `friday-update.json` before it replaces itself.

## 3. TEST identity

`.github/workflows/test-build.yml` packs a Windows EXE from a branch, a tag, a commit or `pr/<n>`. It edits neither `main` nor `config/friday-version.json` and makes no Latest release.

| Property | Official (`electron-builder.yml`) | TEST |
| --- | --- | --- |
| `appId` | `dev.friday.desk` | `dev.friday.desk.test` |
| `productName` | `FRIDAY` | `FRIDAY Test` |
| Setup name | `FRIDAY-Setup-<ver>.exe` | `FRIDAY-Test-Setup-<ver>.exe` |
| Name in Windows Settings | `FRIDAY - Personal AI Assistant` | `FRIDAY Test - Personal AI Assistant` |
| Program folder | `<root>\App` | `<root>\TestApp` |

The program stays `FRIDAY.exe`; the app id lets Windows keep both. `electron/build-channel.cjs` reads the channel from `FRIDAY_BUILD_CHANNEL` or `FRIDAY_TEST_BUILD=1`, then from the packed `resources/build-channel.json`, then production. The pipeline writes that file for a test pack and deletes it for a production pack.

- `ref` must match a branch, a tag, `refs/pull/<n>/...`, a full commit, `42` or `pr/42`, in letters, digits and `. _ / @ + -`. A pull request from a fork and a commit on no branch or tag of this repository are refused: the scripts of the ref would run with the build's credentials.
- It signs only a branch or a tag. The version is a prerelease of the next one, `<next>-test.<n>` ([VERSIONING.md](../VERSIONING.md)).
- `package` is installer, portable or unpacked. `publish` is false by default (an owner-only draft); true uploads a prerelease and needs an installable file.
- Its setup runs with `FRIDAY_PREFETCH=0` and `FRIDAY_SETUP_UPDATE=0`.

## 4. Stable and Test on an installed copy

Settings, Updates, Update channel. The choice is `updateChannel` in `<root>/config/github.json`; `normalizeUpdateChannel()` maps anything unknown to `"stable"`.

| Channel | What it offers | Windows identity |
| --- | --- | --- |
| Stable (default) | Releases that are no prerelease | `dev.friday.desk` |
| Test (you opt in) | Prereleases, and names with test, rc, beta, alpha, nightly or preview | `dev.friday.desk.test` |

Each channel remembers its own applied build (`appliedRef`, `testAppliedRef`). A packaged copy updates from GitHub Releases only (`checkUpdate` in `electron/github-sync.cjs`); a source checkout may compare with a branch. `compareBuilds` in `scripts/release-engine.cjs` orders the candidates (four parts, then `-test.N`). How many releases, prereleases and drafts are kept stands in [FRIDAY_MERGE_FLOW.md](FRIDAY_MERGE_FLOW.md).

## 5. Signing

Unsigned is the honest default (`signExecutable: false`); no certificate is configured. The pipeline signs only when `CSC_LINK`, `WIN_CSC_LINK` or `FRIDAY_PFX` is set, and `--sign off` removes `CSC_*` from electron-builder's environment.

- **Hosted.** Optional secrets `WINDOWS_SIGNING_CERTIFICATE_BASE64` and `WINDOWS_SIGNING_CERTIFICATE_PASSWORD`, and the variable `WINDOWS_SIGNING_PUBLISHER` (the certificate subject the smoke expects). The `friday-build` action writes the `.pfx` after setup, Doctor and prepare, hands path and password only to the build step (never `GITHUB_ENV`: a byte order mark of Windows PowerShell 5.1 would corrupt it), and deletes the file right after it, always. So the newest tools setup fetches never run while the certificate exists.
- **Where.** Only the pack and the sign phase get certificate and password. `CSC_LINK` is set there too, so the inline signer signs before `latest.yml` and the block map are written; the pipeline fails when signing changed the installer afterwards.
- **How.** `scripts/sign-windows.ps1` skips a file that is already `Valid`, puts the certificate for the time of the run into the CurrentUser store and signs by `/sha1`, so the password is on no command line. It tries DigiCert, Sectigo and GlobalSign as time servers, and takes `signtool` from the newest Windows SDK by number. `scripts/ensure-signtool.cjs` installs the SDK only when a certificate is configured.
- **The hook stays.** `scripts/no-sign.cjs` signs instead of electron-builder's own step, which would unpack winCodeSign: its macOS links cannot be created on a normal Windows account, and the build dies.
- **What a PFX can be.** Only a certificate with an exportable key (self-signed or private CA). A new public code-signing certificate keeps its key on hardware and lives 460 days at most, so it cannot be stored as that secret. Microsoft's Artifact Signing needs a paid Azure subscription and takes individuals only from the United States and Canada; FRIDAY has no such road until the owner is eligible and asks.
- **SmartScreen.** Neither an EV certificate nor Artifact Signing skips reputation. An unsigned and a newly signed build both show "unknown publisher" until downloads build it up; there is no manual submission for consumer PCs.

## 6. Pipeline details

`scripts\build-windows.cmd` runs three parts under one run id (`FRIDAY_RUN_ID`): setup, one Doctor pass, the pipeline. It returns the pipeline's exit code. Hosted CI skips the first two parts; its workflow runs them as steps of its own.

### The build gate

`scripts/build-gate.cjs` reads the readiness record of this PC (`runtime/readiness.json`, written by setup and Doctor) before anything runs:

| Answer | Exit | When | What runs |
| --- | --- | --- | --- |
| `ready` | 0 | No required item is open | The build at once |
| `doctor` | 10 | Setup ran, a required item is open, or `node_modules` is missing | One Doctor pass, never setup again |
| `refresh` | 15 | Ready, but a dependency file or a recorded input moved | `--refresh`, below; Doctor only when that fails |
| `setup` | 20 | No record, another PC, or `FRIDAY_REDO_SETUP=1` | Setup, then Doctor |
| `notReady` | 30 | Doctor already ran and left a required item open; also the answer of `--final` after Doctor | The build stops with `NOT READY FOR BUILD` and one `Fix:` line for each item |

- **Refresh** brings in line only what changed: `npm ci` when `node_modules` does not match the lock, the Electron binary, the packs when `config/wheelhouse.lock.json` or a toolchain file moved, `setup-python` when the kernel requirements or the Python series moved. Then it records the verdict again. The recorded inputs are `py`, `python`, `packs` and `electron`.
- An item that installs later from Install Manager or Models never blocks and never triggers a run.
- An npm build without the `.cmd` asks the same gate. The build never rewrites `package-lock.json` (`FRIDAY_LOCK_READONLY=1`): it only says how far it is behind.
- The build does not start while a journal of a half-done source update stands (it names `npm run update:root`), while another update holds `system/update.lock` (exit 2), with less than 15 GB free on the checkout's drive (`buildNeedGb`; the old `release\` and `dist-desktop\` count as free), or while setup's Node.js window is open. `build-windows.cmd` waits for that window while no `node.exe` runs; a lock older than 15 minutes is stale.
- A FRIDAY running from `release\win-unpacked` is stopped by its path before the folder is cleared; a locked output folder is tried again for 15 seconds.

### What a build says at the end

`FRIDAY BUILD READY` stands over `WHAT WAS BUILT`, `CHECKS AND TESTS`, `NOTICES LEFT` and an install guide; `READY TO INSTALL FRIDAY` appears only when an installer exists. `Phases passed 11 of 13 (0 failed, 2 left to run on request)` counts against the 13 of the heads. A failed build repeats the first failed phase as `First error: <step>: <cause>` with a `Next:` line. The plain text goes to `runtime\last-build-result.txt` after every build and to `release\BUILD-RESULT.txt` after a green one.

A local build names an untracked item under `skills/`, `tools/`, `plugins/`, `agents/` or `workflows/` that would ship as the notice `other:custom-items`; a hosted build fails on it.

### Local order of `prepare-environment`

Toolchain pass (once; `FRIDAY_TOOLCHAIN_DONE=1` skips a second one), `scripts/check-engines.cjs`, the plan once, `npm ci`, Electron, agent toolkit, `scripts/setup-python.cjs`, one `doctor --once`. When setup ran in the same run, only the engines gate runs. When setup runs for the build, its downloads leave the 15 GB the build needs.

`npm ci` runs a ladder: the default registry, `registry.npmjs.org` after `npm cache verify`, `registry.npmmirror.com`. The scripts start vite, electron-builder and each other with the running `node.exe`, never by name through `cmd.exe`, and every child gets one `Path` key (`cleanEnv` in `scripts/win-spawn.cjs`): on the owner's PC `cmd.exe` found neither `vite` nor `node`. The electron-builder tools (NSIS) and the Electron checksums are fetched ahead into `.cache/electron-builder` and `.cache/electron`, so a dropped line cannot break the pack in the middle.

### What the EXE unpacks, and what stays out of it

`scripts/pack-plan.cjs` holds the packed folders against the list of files FRIDAY brings: the Git index, or in a folder without `.git` what the last update laid down (`system/update-archive.json`).

- A file of the owner's between them is left out by name, and a shipped file he changed is named. `scripts/electron-pack.cjs` gives electron-builder one exclusion for each.
- What an older FRIDAY brought and an update left lying (`plan.old`, known by its print) is left out too and called that, not his. `config/wheelhouse.lock.json`, which setup and the build write, is no edit of his.
- A folder that was unzipped and never updated has no list, and a list of another version counts as none: a foreign file in a shipped folder cannot be told apart then, and the build says so. `npm run update:root` writes the list.
- `builtins.json` records size and SHA-256 of every file beside `app.asar` and names only items the plan packs; "FRIDAY's own files" are checked and repaired against it. `scripts/verify-build.cjs` fails when a packed place holds something the plan does not name.
- `node scripts/pack-plan.cjs` shows what this folder would pack. The table is written by `npm run docs:sync`.

<!-- pack-table:start -->

| Unpacked to | Comes from | What it is |
| --- | --- | --- |
| `App/FRIDAY.exe` | `built` | the program itself, with Electron beside it |
| `App/Uninstall FRIDAY.exe` | `installer/build/` | written by Setup |
| `App/resources/app.asar` | `dist-desktop/, electron/, package.json, scripts/release-engine.cjs` | the window and the Windows program |
| `App/resources/app.asar.unpacked/` | `electron/` | the four files other programs start |
| `App/resources/kernel/` | `kernel/` | the service in Python: tools, memory, database, voice |
| `App/resources/modules/automation/` | `modules/automation/` | built-in modules |
| `App/resources/modules/communication/` | `modules/communication/` | built-in modules |
| `App/resources/modules/developer/` | `modules/developer/` | built-in modules |
| `App/resources/modules/repo-import/` | `modules/repo-import/` | built-in module |
| `App/resources/modules/system/` | `modules/system/` | built-in modules |
| `App/resources/skills/core/` | `skills/core/` | built-in skills |
| `App/resources/skills/system/` | `skills/system/` | built-in skills |
| `App/resources/tools/applications/` | `tools/applications/` | built-in toolkits |
| `App/resources/tools/automation/` | `tools/automation/` | built-in toolkits |
| `App/resources/tools/browser/` | `tools/browser/` | built-in toolkits |
| `App/resources/tools/data/` | `tools/data/` | built-in toolkits |
| `App/resources/tools/developer/` | `tools/developer/` | built-in toolkits |
| `App/resources/tools/devices/` | `tools/devices/` | built-in toolkits |
| `App/resources/tools/documents/` | `tools/documents/` | built-in toolkits |
| `App/resources/tools/filesystem/` | `tools/filesystem/` | built-in toolkits |
| `App/resources/tools/knowledge/` | `tools/knowledge/` | built-in toolkits |
| `App/resources/tools/math/` | `tools/math/` | built-in toolkits |
| `App/resources/tools/media/` | `tools/media/` | built-in toolkits |
| `App/resources/tools/network/` | `tools/network/` | built-in toolkits |
| `App/resources/tools/productivity/` | `tools/productivity/` | built-in toolkits |
| `App/resources/tools/system/` | `tools/system/` | built-in toolkits |
| `App/resources/tools/text/` | `tools/text/` | built-in toolkits |
| `App/resources/tools/time/` | `tools/time/` | built-in toolkits |
| `App/resources/agents/core/` | `agents/core/` | built-in agents |
| `App/resources/agents/system/` | `agents/system/` | built-in agents |
| `App/resources/plugins/core/` | `plugins/core/` | built-in plugins |
| `App/resources/workflows/core/` | `workflows/core/` | built-in workflows |
| `App/resources/config/tool-sources/` | `config/tool-sources/` | where the tools are published |
| `App/resources/config/training-envs/` | `config/training-envs/` | packages of each training kit |
| `App/resources/config/voice/` | `config/voice/` | pronunciation and voice test tables |
| `App/resources/config/*` | `config/*` | defaults, catalogues and lists; only the files PATHS names one by one |
| `App/resources/CHANGELOG.md` | `CHANGELOG.md` | what is new, for the phone page |
| `App/resources/docs/FRIDAY_MCP.md` | `docs/FRIDAY_MCP.md` | the guide FRIDAY gives to a connected program |
| `App/resources/samples/` | `resources/samples/` | files for the Try buttons |
| `App/resources/speech/` | `resources/speech/` | speech parts packed into the EXE |
| `App/resources/toolchain/` | `resources/toolchain/` | programs packed into the EXE |
| `App/resources/wake/` | `resources/wake/` | place of a wake word model; none ships yet |
| `App/resources/build-channel.json, build-info.json, builtins.json, icons/friday.ico` | `resources/build-channel.json, resources/build-info.json, resources/builtins.json, resources/icons/friday.ico` | facts of this build; icon of FRIDAY, in all sizes |
| `App/resources/character/` | `public/character/` | second copy of the picture of FRIDAY, to repair it |
| `App/resources/installer/build/` | `installer/build/` | Setup itself and its helpers |
| `App/resources/scripts/` | `scripts/` | setup, build, update, Doctor and documents |
| `App/resources/testing/evals/` | `testing/evals/` | the questions of the self-test of the brain |
| `App/resources/updater/` | `updater/` | update commands |
| `App/resources/builder/` | `builder/` | build commands |

<!-- pack-table:end -->

More rules of the content:

- The lists of `electron-builder.yml` are positive and written from `PATHS` (`npm run arrange`), so a place of the owner's is never on them.
- Only `undici` is a production dependency: the window is bundled by Vite, so its packages are `devDependencies`. `verify-build.cjs` fails an archive that carries far more.
- A shipped script never requires `../electron/*` directly: it goes through `scripts/electron-module.cjs`, because in the installed app those files lie inside `app.asar`. A module in `electron/` that needs a folder outside the archive goes through `electron/resource-paths.cjs`. `scripts/packaged-requires.cjs` fails a pack that breaks either rule. electron-builder drops from the archive what an extra resource copies, so `electron/release-engine-loader.cjs` finds `release-engine.cjs` in both places.
- The only weight in the EXE is ggml-base, the offline floor. The wheelhouse holds the wheels of three Python series (3.12 to 3.14), so an offline install on any of them works.
- `pruneStaged` removes pack folders the plan does not name; `assertPackagedLayout` fails one that is left or a `pack.bin` of another size.
- Fuses: `grantFileProtocolExtraPrivileges` and `enableNodeCliInspectArguments` are off; `runAsNode` stays on, because FRIDAY starts her own program as Node for the MCP launcher, the tool sandbox and the in-app builder. `verify-build.cjs` reads them back.

### Build id and the shared update record

`build-info.json` is written twice: `resources/build-info.json` before packing, so that every form carries it, and `release/build-info.json` after packing with the SHA-256 of Setup. Fields: `commit`, `branch`, `dirty`, `buildId` (12 characters of the commit, a dash, the UTC time, such as `3f9a1c0b2d4e-20261211T102030Z`; `nogit-...` without a commit), `version`, `builtAt`, `installerSha256`, `packages`. A folder without `.git` takes the commit from its last archive. The version never moves: two builds of one version differ by build id alone.

- The same facts go to `<root>/system/update-record.json`. Only `electron/update-record.cjs` writes that file and `<root>/system/update.lock`. The build that `update:root:build` starts is told its holder by `FRIDAY_UPDATE_LOCK_PID`.
- `staleBuild()` compares the commit of the folder with the commit of the build: `current`, `stale` or `unknown`. It is information only: the closing of `update:root`, one `Info:` line of Doctor, one line in the app's log.
- A rebuild of the same version is installed with the local Setup EXE. electron-updater never installs an equal version, and the in-app update needs a higher one.
- `scripts/verify-update-path.cjs` proves on every built installer that the block map describes exactly that file, that the manifest and `SHA256SUMS.txt` name it, and that a differential download rebuilds a changed copy byte for byte.

### The build record `friday-bundle.json`

`scripts/release-manifest.cjs` writes `release/friday-bundle.json` through `electron/build-bundle.cjs`, its only reader and writer: `schema`, `product`, `channel`, `version`, `commit`, `caller` (`cmd`, `test`, `release`), `app[]` (name, kind, bytes, sha256), `inExe`, and `models[]`, which only the `cmd` caller fills (`FRIDAY_BUNDLE_MODELS=0` leaves it empty). It carries no time, so two runs of one build give the same hash. The pins in the config win over a bundle: a mismatch means "not adoptable". `friday-update.json` names the bundle, and `scripts/verify-published-release.cjs` checks both and refuses an asset over 2 GiB. What the workflows upload: [FRIDAY_GITHUB_ACTIONS.md](FRIDAY_GITHUB_ACTIONS.md).

### CMD placement

After a green CMD build `scripts/place-build.cjs` copies Setup, Portable, `friday-update.json` and `friday-bundle.json` to `<root>\installer\installers\<version>\`. Every file is copied as `.part`, checked by size and SHA-256, and renamed only when all are good; a replaced file is parked as `.old` and comes back when a rename fails, so the folder never holds a mix. Other versions and foreign files are not touched. `<root>\installer\manifests\local-build.json` records the place. The table row `placed` says PASS, or why not; a copy that failed is a notice, never a failed build. `FRIDAY_PLACE_BUILD=0` turns it off.

### Local builds

`electron/local-sources.cjs` and `electron/staged-assets.cjs` let the installed app use what a local build holds. For every pinned model the order is: a local build, the official upstream, ModelScope, hf-mirror.

- **Where she looks:** the folder Setup was started from (`InstallSourceDir` in the registry), `<root>\installer\installers\<app version>` and then the newest other one, `<root>\release` in a checkout, the folder of the portable EXE, recorded build roots (`%APPDATA%\FRIDAY\staged-assets.json`). A network or device path is refused. A folder counts only with a `friday-bundle.json` that is valid.
- **How she takes it:** the build's own root is used in place; another one is copied, never moved, into a free or empty place, with 2 GiB to spare, and only when the item matches both the bundle and the pin. Nothing is overwritten, a link is refused, a stale partial of her own is swept after ten minutes. One adoption runs for each root, and a download waits for it.
- **Switches:** the setting `install.useLocalBuilds` (on) and `FRIDAY_LOCAL_BUNDLES=0`.
- A model folder with a missing or wrong file is `Incomplete` in Install Manager and is repaired from a local build without the network.

### When 7-Zip fails in the middle of packing

`System ERROR: Internal Error: The failure in hardware (RAM or CPU), OS or program` comes from 7-Zip's multithreaded match finder while it packs the Portable payload (64 MB dictionary, two threads); it is no out-of-memory message, and `compression: normal|maximum` does not avoid it. `scripts/electron-pack.cjs` sees the message and packs once more with `ELECTRON_BUILDER_COMPRESSION_LEVEL=3`: still LZMA2 with the filter the installer reads, so the result is valid, a little larger, and the next differential update downloads in full once. Exit 75 means it failed again; the closing table then names what to do. `FRIDAY_PACK_RETRY=0` turns the retry off.

### The small helpers

Each does one thing for setup, Doctor, the build or the updates. Look here before a new script is written.

| Subject | File |
| --- | --- |
| Proof of life for a long step that prints nothing; a spinner that turns while the main thread is busy | `electron/activity.cjs`, `scripts/with-activity.cjs`; `scripts/spinner-thread.cjs` |
| The progress lines of winget and msiexec made fit for a log | `electron/installer-output.cjs` |
| The look of `update:root` and `update:app` on a real console | `scripts/update-console.cjs` |
| When setup looks for a newer release | `scripts/update-policy.cjs` |
| Whether `node_modules` already fits the lockfile | `scripts/node-modules-current.cjs` |
| A `require()` in the main process that `dependencies` does not name | `scripts/verify-deps.cjs` |
| An interpreter named in `FRIDAY_PYTHON`, used only while it exists | `scripts/explicit-python.cjs` |
| How many cores a build, a pack or a training setup may use | `scripts/core-env.cjs` |
| What the setup ledger already vouches for, as Doctor reads it | `scripts/doctor-ledger.cjs` |
| Whether every tool source still answers (`npm run sources:probe`) | `scripts/sources-probe.cjs` |
| The list of what ships (`resources/builtins.json`), and what the app seeds from it | `scripts/builtins-manifest.cjs`, `src/lib/friday/capability-seed.ts` |
| Changes to stored data when a newer build opens an older folder | `electron/data-migrations.cjs` |
| The long-path setting and the versions of Windows parts, read without blocking | `electron/windows-path-limit.cjs`, `electron/windows-versions.cjs` |
| Every file of a release, listed and downloaded one by one; the Release page of the app | `electron/github-assets.cjs`; `electron/github-release.cjs` |
| Emptying every build cache after a build that broke half-way | `scripts/clean-build-cache.cjs` |

## 7. Setup, Doctor and the installed app

### The Windows CMD chain (setup, doctor, build)

The owner ran the chain on his PC and locked it ([AGENTS.md](../AGENTS.md), Locked and verified). `config/cmd-chain-lock.json` records the files this section names, by SHA-256 with line ends normalised.

The files that make it up: `scripts/setup-windows.ps1`, `scripts/build-windows.cmd`, `scripts/build-pipeline.cjs`, `scripts/doctor.cjs`, `scripts/check-environment.cjs`, `scripts/setup-python.cjs`, `scripts/prefetch-toolkit.cjs`, `scripts/prefetch-models.cjs`, `scripts/ensure-electron.cjs`, `scripts/stage-toolchain.cjs`, `scripts/electron-pack.cjs`, `scripts/verify-build.cjs`, `scripts/live-console.cjs`, `scripts/console-bar.cjs`, `scripts/download-board.cjs`.

When you change them:

- Keep the shape of the output: `Step N of 11` in setup (and none inside the build), `doctor N/10`, `build N/13`, the closing lines `SETUP PASS`, `DOCTOR PASS` and the `FRIDAY BUILD READY` table with `PASS`, `NOTICE` and `SKIP` rows.
- Keep the look of the console: a green `√` (a red `×` on failure), grey detail text in purple, progress bars as a green row of `▬` (red when failed, dark grey for the rest), white and cyan text as they are, and plain text bars where there is no real console.
- Keep what the build leaves alone on purpose: readiness and the installer smoke are left out of a local build.
- A failed download or an optional install is a notice and never stops setup, Doctor, or the build; only a real blocker fails (Node.js, npm, the dependency install, Electron, the packaging tools, the Python environment with its core packages). `FRIDAY_SETUP_STRICT=1` turns notices back into failures.
- `setup-windows.ps1` stays 7-bit ASCII with CRLF line ends, and glyphs are written as `[char]0x…`; no PowerShell 7 syntax, because Windows PowerShell 5.1 runs it. Check it with the PowerShell parser before the push.
- A script that used the network or children ends through `leave.cjs` (`process.exitCode`), never with `process.exit()`: on Windows Node aborts while sockets are closing (`UV_HANDLE_CLOSING`).
- A phase list in PowerShell is quoted (`--phase 'ollama-models,local-models'`): a bare `a,b` reaches `node` as two arguments.
- The tests and the documents of the chain ([INSTALL.md](../INSTALL.md), this file, `FRIDAY_STATE.md`) move in the same change, and the lock is refreshed: `node scripts/workflow-lock.cjs --cmd-chain --write`.

What needs no edit of the chain, because it is read as data: a new agent tool (an entry of `config/agent-toolkit.json` and its Install Manager row), a kernel package (a line of `kernel/requirements*.txt`; `# import: <module>` at its end when it is imported under another name), a runner or chat model (`config/local-runners.json`, `config/chat-tiers.json`).

### 7.1 Setup order, plan, ledger, stamps and PC records

**The eleven steps** go from what everything needs to what is optional; the person's view is [INSTALL.md](../INSTALL.md) 5.3.

| Step | Name | Script and phase | Stamps |
| --- | --- | --- | --- |
| 1 | Node + Electron | `npm-newest.cjs`, `npm ci`, `ensure-electron.cjs` | `node-deps` |
| 2 | Toolchain | `setup-windows.ps1` with `toolchain-newest.cjs` | `toolchain` |
| 3 | Agent tools | `prefetch-toolkit.cjs` | `agent-tools` |
| 4 | Python packages and runtimes | `setup-python.cjs --phase runtimes`, `init-runtime.cjs`, the graphics driver | `runtimes`, `voice-runtimes` |
| 5 | GPU libraries | `--phase gpu-libs` | `gpu-libs` |
| 6 | Model runners: llama.cpp (the main one), then Ollama and the Hugging Face tools | `--phase engines` | `engines` |
| 7 | Chat models (fast + best) as files for llama.cpp | `--phase ollama-models,local-models` | `ollama-models`, `local-models` |
| 8 | Voice packs and models | `--phase voice-packs`, then `voice-models`; GPU speech proof, voice smoke | `voice-packs`, `voice-models` |
| 9 | Packs for the EXE | `stage-toolchain.cjs` | `exe-packs` |
| 10 | Tuning kits | `setup-training.cjs`; then `--phase deferred-pulls`: what a slow line held back (the GPU build of llama.cpp, the larger chat model) | `training-envs` |
| 11 | Final check | `check-environment.cjs --summary --in-setup`: a report, no download, no repair | `environment` |

`setup-python.cjs --phase <csv>` and `prefetch-models.cjs --phase <csv>` take the phase names; no flag runs all, an unknown name exits 2, a model phase without a Python environment exits 1. Before step 1 the PC check runs without a number: Windows build, RAM, free disk, the TEMP drive, the folder path, administrator state, whether nodejs.org answers. It installs Node.js when it is missing. `config/setup-thresholds.json` holds the numbers: Windows build 22000 and 8 GB of installed RAM as the floor, 64 GB as the planning ceiling, stop below 8 GB of free disk (`FRIDAY_SETUP_ALLOW_LOW_DISK=1` goes on), notice below 25 GB.

**The FRIDAY folder.** `scripts/friday-root.cjs` finds one root for every script: `FRIDAY_WORKSPACE_ROOT`, then on Windows the folder whose setup, Doctor or build is run (any name), then the saved pointer, then an installed own checkout, then `.friday-dev` where the checkout cannot be a home. The CMD folder beats a saved pointer, also one that holds data: the pointer is rewritten once with one line that names the old folder, and nothing there is moved or deleted. `FRIDAY_USE_CMD_FOLDER=0` keeps the pointer. A pointer whose drive is there and whose folder is gone is re-pointed; a missing drive keeps it. A sandbox folder of the smoke or readiness run is never adopted. The rules stand in the [storage contract](FRIDAY_STORAGE_CONTRACT.md), section 1. `scripts/run-state.cjs begin` makes the whole folder tree and `FRIDAY-FOLDERS.txt` before Python is there.

**The PC is measured once.** `runtime/pc-measure.json` belongs to the machine: `electron/hardware.cjs` measures, `electron/pc-identity.cjs` names what makes this PC (processor, cores, instruction sets, RAM, cards with memory and driver, CUDA level, Windows build and edition, virtual machine, the drive of the folder). Free disk, free memory, line and power never belong to the identity and are read live.

- It is measured again after a driver, Ollama or runtime install, when a part of the identity moves, or with `--remeasure` or `FRIDAY_REMEASURE=1`. Doctor asks `nvidia-smi` once in a run for a changed card.
- Each probe group (processor, GPU, NVIDIA, system, abilities, administrator) keeps its own state; a failed one is tried again after ten minutes and never replaces a good record. A record with no NVIDIA card is final.
- The offline verdict is never kept: the setup hosts are asked anew.

**One plan.** `electron/setup-plan.cjs` with `electron/plan-platform.cjs` decides chat, runner, GPU, voice, toolkit, training, driver and disk budgets from TOTAL RAM and TOTAL video memory; free memory is only a guard in the loaders. `runtime/setup-plan.json` keeps it; `readPlanSync` returns it without planning while the PC identity and the installed state match. Doctor and the build read it and never replace it by a fixed list; Doctor plans again when the PC changed (`--record --replan`). A plan recorded offline is trusted for two minutes.

- What this PC does not get is a **decision** `{id, role, reason}` in the plan and in `runtime\setup-decisions.log`: no row, no count and no line prints it.
- `node scripts/prefetch-models.cjs --plan` prints it and downloads nothing; `--record`, `--delta`, `--scope runtimes|gpu|engines|models`, `--json`, `--quiet-plan`. A plan table prints once in a run, later steps print only their own rows.
- Sizes are decimal GB; memory fit uses GiB. What is installed counts as `present` with nothing to download. Offline the total says `size not read (offline)`, never `0 GB`.

**Ledger and inventory** (`scripts/setup-ledger.cjs`). `runtime/setup-ledger.json` holds one item for each thing a step handled: state (`planned`, `installing`, `installed`, `verified`, `failed`, `skipped`, `reboot-required`), stage, version, reason, attempts, and the one version check of the run (`action`, `newest`, `checkedAt`, `runId`). `runtime/install-inventory.json` holds place and change time; a deleted or moved thing is never called verified, and a thing outside its home reads `wrong-place`. A stopped setup continues from the ledger, in a new window or after a restart. Both start over on another PC. All records are written by `scripts/atomic-json.cjs` (temporary file, flush, rename, a `.bak`, a lock folder for shared ones).

**Verified stamps** (`scripts/verified-stamp.cjs`, `runtime/verified-stamps.json`). Only the step that did the work writes one, and only on success; it is bound to the PC and to its inputs (`node-deps`, `toolchain`, `exe-packs` also to the lock and the pin files). A fresh one lets the next command check that the files are there and print one line. It counts for 360 minutes (`FRIDAY_VERIFIED_MINUTES`), for Doctor 15 minutes unless the ledger vouches for every item. It is ignored when an input moved, a file is missing, a notice of that kind is open, or `FRIDAY_FORCE=1`; a failed step or a deferred pull leaves none.

**Notices and one verdict.** `runtime/setup-notices.json` keeps each open item as `<kind>:<id>` (`tool`, `model`, `package`, `pack`, `voice`, `runtime`, `other`); a later success clears exactly that one. `scripts/setup-readiness.cjs` gives setup, Doctor and the build the same answer, with `config/setup-requirements.json` as its table:

- **required**: Node.js, npm, Electron, Python, Git, PowerShell, FFmpeg, the Visual C++ runtime, the service's packages, the voice runtimes, the CUDA libraries the plan names, llama.cpp, Ollama (in Doctor only a recommendation while llama.cpp works), the packs of the EXE;
- **later**: agent tools, Tesseract, optional voice packages, the GPU build of ONNX Runtime, every model, the tuning kits.

An open required item is FAILED with the command of its own step and exits 1 (`NOT READY FOR BUILD`); a later one is a notice with `later: install from FRIDAY > Install Manager / Models`. An item only the owner can finish (a restart, free disk) is worded so and counted apart. `scripts/setup-categories.cjs` maps an item to its step. The app shows open notices through `installer:catalog`.

**Newest once.** `scripts/npm-newest.cjs` brings `package-lock.json` to the newest stable versions inside the ranges of `package.json` before the install (never on a hosted run, offline, or with updates off); it needs no `node_modules` itself (`electron/net-fetch.cjs` falls back to `node:https`). `scripts/toolchain-newest.cjs` compares each PC tool with its official source by number. One answer serves setup, Doctor and the build for the run and for six hours.

### 7.2 Downloads, sources, mirrors and the network

**One downloader for each kind, one allow-list.** `config/download-hosts.json` is the only list of hosts and chains, with path prefixes for open hosts. `electron/model-download.cjs` fetches files and models, `scripts/fetch-file.cjs` is its command line for setup, `electron/resilient-download.cjs` and `electron/segmented-download.cjs` fetch updates, `electron/pin-resolver.cjs` fetches what it resolved. HTTPS only, every hop checked.

- **The digest decides, never the size alone, never the host.** A mirror is only another road to the same bytes. A file with the wrong SHA-256 is deleted and fetched once more cleanly. A file with no published digest installs only when it carries a valid signature of the named publisher, or a digest pinned in the repository for an unchangeable address (`knownGood`), or a git blob id; an optional file without any of these records the hash seen first, with a notice.
- **Ranges.** A file over 24 MB is cut into 8 MB pieces; a pool pulls them (connections by line tier, at most 16 for a file and 32 in all) and grows while the speed rises. The fastest official host gets most pieces, one in eight goes to the runner-up; a connection that crawls is cut and its piece asked elsewhere, the bytes kept.
- **Resume.** `.part` and `.part.json` (which bytes each range wrote) belong together; a part without its table is dropped, because a size says nothing about holes. A cut in the middle is asked again on the same host after 1, 3 and 9 s; an attempt that adds bytes starts the count again, 24 at most. A part is locked by the process that writes it, and left-overs older than seven days are swept.
- **Which failure moves on.** A stall, 429, 5xx, a DNS or TLS fault or a wrong hash goes to the next host at once. 404 and 410 are not tried again on the same host. A redirect to a repository that is not a listed alias is refused and never retried, also not through a mirror.
- **Credentials.** The Hugging Face token goes to `huggingface.co` and `hf.co` only; every credential is dropped when a redirect leaves the first host, and a mirror never gets one.
- **Hugging Face.** Its own client (`huggingface_hub` with `hf_xet`, `electron/hf-hub-download.cjs`) goes first on a fast or ok line: a plain link to a Xet file runs through a slower bridge. It reports its own byte count, because it writes late and in one jump. When it fails, FRIDAY's downloader takes over. `FRIDAY_HF_ENGINE=own|hub|auto`.
- **Order of roads.** Hugging Face file: Hugging Face, ModelScope, then hf-mirror with `FRIDAY_HF_MIRROR=1`. Chat model: the maker's own GGUF with its picture part (from Hugging Face, else ModelScope), then the Ollama registry when Ollama answers. Without a working llama.cpp, the Ollama tag as before: registry, `hf.co`, ModelScope, the pinned GGUF registered under the tag; a pull through a mirror is held against the pinned digest before the official tag is copied. PyPI wheel: files.pythonhosted.org, then the mirrors of `pypiMirrors`, always hashed; the unhashed index mirror only with `FRIDAY_PYPI_MIRROR=1`, never with `--extra-index-url`. GitHub asset: GitHub, then FRIDAY's own release copy; a proxy only with `FRIDAY_GH_PROXY=1` and never for a program.
- **aria2** is only an optional accelerator behind the same engine: one plain file from one address, no torrent, one try.
- **Tools.** Each row in `config/tool-sources/*.json` names home, ordered sources, download recipe, silent switches, mirrors and, where a page sends on, the one host it may send to (`hosts`). Every installable row has two roads or a `singleSourceReason`. A digest from a community list (endoflife.date, a Scoop manifest) only says "update available". A program from a data row is always signature-checked; the few unsigned ones say `allowUnsigned` with the reason. `npm run sources:probe` asks every row live.

**Refreshing a `knownGood` entry.** Take the file from its unchangeable address (a commit or tag path, never a branch), compute its SHA-256 and git blob id, compare with a second host or the vendor's page, then change version, address, size and hashes together and keep the output as evidence. Never copy a hash from the download you are about to check.

**GitHub without a token.** FRIDAY reads no `GITHUB_TOKEN`, no gh login and no git credential. An anonymous API read is limited to 60 an hour. `electron/vendor-sources.cjs` asks `api.github.com` once; on a real limit (429, or a 403 that GitHub marks as one) it stores "limited until" in `<root>/cache/github-limit.json`, and every process then reads the public pages at once: `releases.atom`, the `/releases/latest` redirect, `expanded_assets/<tag>` with the digests GitHub prints, `commits/<branch>.atom`. Any other 403 is a refusal and leaves the gate open. A page size is rounded, so it is never used. These pages are no documented API; they are read tolerantly. `requireDigest` sources never answer without one.

**Network resilience.** A name that does not resolve is not an offline PC. `nslookup` asks the DNS server, npm, pip and Node ask Windows, so one can work while the other fails, and npm never retries `ENOTFOUND`.

| Area | Owner | Behaviour |
| --- | --- | --- |
| DNS gate | `scripts/net-env.cjs` | Before each `npm ci` source the name is resolved the way npm does it, with waits of 1 to 30 s (60 s in all) and one `ipconfig /flushdns`; when only IPv4 answers, npm runs with `--dns-result-order=ipv4first`. `FRIDAY_NET_GATE=0` turns it off |
| Offline verdict | `electron/net-status.cjs`, `prefetch-models.cjs` | Offline only when every setup host fails HTTPS and a TCP connect, asked twice; "online" is remembered 90 s, "offline" 15 s, nothing on disk |
| Cause | `electron/net-cause.cjs` | Certificate, DNS, timeout, reset, IPv6, refused, proxy and HTTP status are told apart from the error code; the message names the cause |
| Doctor | `scripts/doctor-probes.cjs` | A failed name is asked again and never cached; a host that was not asked never reads as offline |
| GitHub no-answer gate | `electron/vendor-sources.cjs` | A network fault closes it for 30 s, an unclassified one for 10 minutes; a passing DNS check opens it |
| Proxy | `scripts/net-env.cjs` | The Windows proxy becomes `HTTPS_PROXY` only when it accepts a connection (`FRIDAY_PROXY_CHECK=0` skips that); the owner's own value wins; `FRIDAY_NO_SYSTEM_PROXY=1` ignores the Windows one. SOCKS is not supported |
| Certificates | `scripts/net-env.cjs` | Node trusts the Windows store (`NODE_USE_SYSTEM_CA=1`) unless the owner chose another source in `NODE_OPTIONS` or `NODE_EXTRA_CA_CERTS`: both together end `node.exe` with code 9 |
| Waits | the same | pip 120 s and 10 retries, uv 300 s and 8, a resolver 25 s, an own value always wins |

**Python packages.** `setup-python.cjs` lets pip resolve once (`--dry-run --report`), writes every wheel with the SHA-256 the index names, and installs with `--require-hashes --no-deps`; a failed hashed install is never repeated without hashes. A package that publishes no wheel (PyAutoGUI and its helpers) is set aside, installed by plain pip and named as not hash-checked. The declared dependencies of a pinned bundle are read from PyPI and closed at run time (`closeBundle` in `electron/engine-install.cjs`), so no dependency is missing and none is typed. Steps 4 and 5 end with `pip check` and one repair of exactly what it named. `pip` without progress for 30 minutes is stopped with its children (exit 124) and continues at the next run.

**The wheelhouse** (`scripts/wheelhouse.cjs`, `config/wheelhouse.lock.json`) is a generated cache of the PyPI answer for the floors in `kernel/requirements*.txt`. A local build with a network refreshes it when the last read is a day old; a hosted run, an offline run, `FRIDAY_WHEELHOUSE=0` and `FRIDAY_WHEELHOUSE_REFRESH=0` do not. Wheels already in pip's cache are taken from there after the hash check. It is held against staged wheels only, never against the Python environment.

### 7.3 Models, voice, runners and training kits

FRIDAY makes, hosts, packs and checks no weights of her own (the owner's order, 2026-12-05): she uses models from their own upstream and cloud models. Setup, Doctor and the build carry no row and no repair for FRIDAY Core, the recall embedder or `bge-m3`; the Models page and the Install Manager package `friday-core` fetch them on demand (`node scripts/prefetch-models.cjs --core`). The storage contract, "No weights record", keeps the rule for the disk.

**Chat models** (step 7). The tiers, the pair of a fast and a best model, the fit rule and the runtime window belong to [FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md), Hardware plan, and to `config/chat-tiers.json`. What setup adds:

- **Files for llama.cpp.** Each model lies in `models/chat/<tag>` with its picture part and a `.friday-model.json` record; one bar, resumable, SHA-256 checked. The next run asks for the newest file and neither downloads nor hashes what is right. A file that is already here, also in Ollama's store, is used where it lies. Ollama gets a hard link on the same drive, never a copy, and one line says so or why not.
- **Without Ollama** the chat models still come; without llama.cpp they are pulled through Ollama.
- **Space:** the size times 1.3 plus 1 GB on the drive of the FRIDAY folder, or on Ollama's own (`OLLAMA_MODELS`, else the user profile) when Ollama pulls.
- **Proof.** Each model answers one short prompt on llama.cpp (`scripts/llama-proof.cjs`), and on Ollama when llama.cpp cannot run it: a note and never a failure. The speed it shows is the measure: a best model under its floor moves one step down (`runtime/chat-speed.json`).
- An installed older or other model is never deleted. An Ollama pull without progress for 60 s (`FRIDAY_OLLAMA_PULL_IDLE_S`) takes the next road; what Ollama holds is counted from its manifests and blobs when its server does not answer. Pulls run one after the other.
- `FRIDAY_PREFETCH_LLAMACPP=0` goes back to the Ollama road; `FRIDAY_PREFETCH_OLLAMA=0` still fetches the files.

**Ollama** (step 6), the second runner. One already on the PC is reused as it is; setup updates it only when it is under the floor the plan needs or an update is due, and Doctor's runner step updates a full run. A missing one comes from the official update feed, then GitHub, with the published digest and a valid Authenticode signature, installs per user and silently, and its models folder stays Ollama's own. `electron/ollama-env.cjs` gives the plan's `OLLAMA_*` values only to a server FRIDAY starts; the owner's own variables win and a running server is never restarted.

**llama.cpp** (step 6), the main runner. `installPinnedLlama` in `electron/engine-install.cjs` installs the build the plan names from the newest official release: the highest `b` number that has its Windows zips and digests. Each step is proved by `llama-server --version` (exit 0 and a version); a step that fails is removed and the next one down is tried (CUDA, Vulkan, CPU). Setup says whether the build can serve several models; one that lost that never replaces one that has it, in setup, Doctor and the Install Manager alike.

- On a slow line the CPU build comes first and the GPU build waits for the last step; the CPU build stays beside it.
- Doctor's thorough check (`FRIDAY_DOCTOR_FULL=1`) lets it answer once (row `llama-answers`).

- A release whose CUDA zips are not uploaded yet: a GPU step looks at the 10 releases below it (5 when the pages answer) and takes the newest one that has the pair; the CPU step never walks back.
- It is compared with its newest release once a day (topic `llamacpp` in `.cache/setup-update.json`); `FRIDAY_SETUP_UPDATE=1` checks now, `FRIDAY_LLAMACPP_UPDATE_DAYS=N` is the owner's hold. A missing or broken build and a change of backend are never held.
- The cudart files (426 MB) are reused: a kept zip by its SHA-256, else the DLLs of the installed build when each matches the hash its marker recorded. The new build's health check proves them; a failure fetches the zip and tries once more. Setup drops both zips after a healthy install.
- `scripts/runners-status.cjs --update` (Doctor step 10) updates on the same backend, checks the health for up to 20 s, sets a bad build aside and proves the old one again. A release that failed is remembered in `runtime/runner-update-failed.json` until a newer one appears or `FRIDAY_FORCE=1`. `npm run runners:status` shows installed and newest.
- A setup build, an own build and a build elsewhere on the PC are chosen by [FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md), Local engines.

**Voice** (step 8). The plan of ears and voices belongs to [FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md). Setup fetches one model for each job: the speech size Auto picks on this PC (`FRIDAY_PREFETCH_STT_FALLBACKS=1` adds the spare sizes), FRIDAY Voice Live (146 MB, the first local voice; when it cannot be fetched it is a notice and Supertonic 3 speaks), Supertonic 3, the Hindi and Hinglish ears the plan carries, the small helpers. `moonshine-en` comes only on a lite or low-end PC; the optional streaming ear only where the plan allows it. Doctor reads the same plan, so a model that is not in it is an INFO row, never a repair. Afterwards the voice files prove themselves: the speech detector scores a clip, the voice speaks a line into a temporary file and the planned ear hears it back (`scripts/voice-smoke.cjs`), and a card must run a speech model (`scripts/gpu-speech-proof.cjs`).

**Pinned models.** `electron/voice-pins.cjs`, `config/friday-core.json` and `config/chat-tiers.json` keep the choice (repository, file, tag); commit, size and SHA-256 are read at run time, once in a run. An installed file is held against its install record, hashed once when it has none, and swapped when the commit moved; the old revision stays until the new one is whole. When the newest commit lacks a file the engine needs, the installed model stays with a KEPT notice. A renamed repository works only when its new name is listed as an alias.

#### Tuning kits

`scripts/setup-training.cjs` runs in step 10 and alone as `npm run setup:training` (`--envs`, `--plan-only`, `--strict`). `config/training-envs.json` holds the environments, their floors, the trainers and the converter pin.

| Kit | Needs | Holds |
| --- | --- | --- |
| Lite | about 2.2 GB free; every PC | jiwer, ctranslate2, gguf; no torch |
| Voice, Memory | 16 GB of RAM, 25 GB free; no card | the CPU torch of the lock, or the CUDA torch of this PC |
| Brain | NVIDIA with 6 GB, compute capability 7.5, a CUDA 12 driver, 60 GB free | Unsloth, TRL, PEFT, bitsandbytes |
| LLaMA-Factory | the Brain kit in place, 12 GB of video memory, 80 GB free | its own environment, newest stable, binary wheels, no lock |

- The kits live in `<root>/training/envs`, on the Python each lock names (3.13 for brain, voice and memory, so the CUDA torch is downloaded once). `FRIDAY_SETUP_TRAINING=0` leaves the big ones out, `=1` forces them, `FRIDAY_SETUP_LLAMAFACTORY=0` leaves that one out. A kit this PC does not carry is a decision, not a row.
- The locks install with `--require-hashes --no-deps --only-binary :all:`; a newer closure is compiled on the PC and the committed lock is the fallback. A kept kit is one whose pins and CUDA tag match, not its text.
- **One CUDA tag for the PC** (`electron/cuda-tags.cjs`): the newest PyTorch index the driver covers, the card has kernels for and that holds torch for every Python of the kit. Without a card or a wheel the CPU torch stays.
- **One fetch.** Every large wheel is planned over all kits, fetched once side by side into `<root>/cache/wheels/_shared`, hashed, and installed from there. Wheels no kit names any more are removed with the size said.
- uv uses `<root>/cache/uv`, so it links instead of copying, and is told not to register its Python in Windows.
- **The GGUF converter** of llama.cpp is not one file: script and modules are pinned one by one in `ggufConvert`, and `kernel/finetune_lora.py` refuses a missing, changed or extra file. `node scripts/gguf-converter-lock.cjs` shows what the newest tag would record, `--write` moves config and service together.

### 7.4 Agent toolkit and tools

`scripts/prefetch-toolkit.cjs` installs the `prefetch` list of `config/agent-toolkit.json` through the jobs of the Install Manager (`electron/toolchain.cjs`); it has no installer of its own. `onDemand` rows (the model runners, PyTorch, CUDA Toolkit, Vulkan SDK, aria2, Podman, the big IDEs) are Install Manager rows and no part of setup.

- **Fit.** An entry names what it needs: `minRamGb`, `minDiskGb` on the drive of its `home`, `requires` (virtualization, a Pro, Enterprise or Education edition, Edge missing, the voice plan's word). One that does not fit is a decision; a fact that was not measured lets it in; an installed tool is never held back. `FRIDAY_PREFETCH_TOOLKIT_OPTIONAL=1` installs everything.
- **Newest once.** The version comes from the row's official source, else the vendor feed, else winget; one comparator reads a packaging revision (`3.4.13-1`) as the same release and a pre-release as older. A tool that is already the newest prints no row.
- **Costly updates.** `updatePolicy` decides: a patch or minor release of a supported copy (`supported-ok`) moves only under 150 MB on a fast or ok line; a security fix, a copy under `minVersion` or, on a good line, a new major always moves. `FRIDAY_SETUP_UPDATE=1` or `FRIDAY_PREFETCH_TOOLKIT_UPDATE_NEWEST=1` takes the newest whatever it costs. Doctor and the build install what is missing and look for no update (`--no-update`).
- **Order of roads.** `winget show` first says whether its catalogue holds anything newer; then winget (source `winget`, no Store prompt), the vendor's checked download, then Chocolatey (only elevated) and Scoop when they are already there; FRIDAY installs neither. Rust goes to the official `rustup-init` first; Git falls back to the portable MinGit. winget code `0x8A15002B` means nothing newer and `0x8A150061` already installed: then the vendor road runs. 3010 and 1641 are success plus a restart.
- **Shadowed copies.** After an install the file PATH finds first is asked for its version. When an older one stands there, the newer folder goes first through `runtime\managed-path.json` for FRIDAY alone; the other copy stays.
- **Where a tool is** has one description: the toolkit entry is laid over the catalogue row (`syncExtensions`), a program must exist (a `winget list` line is not enough), and `electron/windows-path.cjs` is the one reader of PATH. The registry is read again before every scan and after every job.
- **Limits.** Installers run with stdin closed, so no question can wait. One tool ends after 30 minutes, an administrator one after 45 (`FRIDAY_PREFETCH_TOOLKIT_TIMEOUT_MIN`). A restart is a notice. Only a winget road exists for Android Platform Tools: Google publishes no SHA-256.
- Tools that are held at one series, and why, stand in `config/version-caps.json`; a new major of PostgreSQL installs beside the older one and never rewrites its data.
- Tesseract always installs with Hindi (`/LANGUAGES=hin`). Setup never writes `TESSDATA_PREFIX`: it would replace the data folder of every Tesseract on the PC. Where the language data goes stands in the [storage contract](FRIDAY_STORAGE_CONTRACT.md).
- The Install Manager runs each job through `planUpdate` in the main process with the stored autonomy dial; an autonomy or a root sent by the page is ignored. Notify-only rows (Electron, the packed Node, Python embed, pip bootstrap, whisper.cpp, CUDA Toolkit) are only shown.

### 7.5 Doctor, console output and closing tables

**The ten checks**, in this order: dependencies; environment check and repair; runtime folders and database; speech, voice and chat models; voice files load and speak; voice stack; packs inside the EXE; main-process dependencies; environment registry; local runners. A step waits for the one it needs (folders, models and voice wait for Python). `doctor --once` is one probe, one repair pass, one look again, exit 0; plain Doctor exits 1 only when a blocker is still broken, Ctrl+C gives 130.

**Repair** (`scripts/doctor-fix.cjs`). Each kind of item has a ladder of different ways ([INSTALL.md](../INSTALL.md) 5.4 lists them); two ways never share command and environment. After each way the item is checked again; the ways used are kept in `runtime/doctor-run.json`, so setup, build and Doctor of one run never repeat one. A cause that will not change (a refused redirect: `permanent`) ends the ladder.

- The words are exact: FIXED, STILL BROKEN (a blocker), NOTICE, NEEDS YOU, KEPT, LATER. After an attempt the next action is never "run Doctor" or "run setup" again (`isCircular`).
- A child that crashed is told by its own first error (`scripts/step-reason.cjs`), never by Node's last line.
- A lock error is named: a running FRIDAY, a sync client, Controlled folder access, an administrator's folder, plain permission, or a scan.
- A broken model file is moved to `<name>.bad-<time>` and fetched again. The clean-up removes only `.venv.old-*` and `.part` files older than seven days. Doctor never runs `npm install`.
- At the end the PC is looked at once more; a row that is fine then is settled before the verdict. If Doctor itself crashes it first writes a not-ready record.

**One console.** `scripts/live-console.cjs` runs a child under one live row and gives it limits; `scripts/console-bar.cjs` draws every bar; `scripts/download-board.cjs` is the only board of downloads; `scripts/console-table.cjs` draws tables by width; `scripts/console-probe.cjs` says what the console can. No fifth format.

| Kind of step | Without any sign of life | At most |
| --- | --- | --- |
| default | 90 s | none |
| `npm-ci` | 90 s | 20 min |
| Electron | 90 s | 10 min |
| winget, vendor installer | 90 s | 15 min |
| pip | 90 s | 30 min |
| Ollama install | 90 s | 10 min |
| agent toolkit as a whole | none | 45 min |
| model download | the stall rule of 7.2 | none |

A sign of life is output, growth of the watched folders, or processor time of the whole tree. While no processor reading exists, pip, npm and winget get ten minutes. Packing gets 15 minutes idle and 90 in all; Doctor's step 10 has 120 minutes, each runner update 15. These are starting values, not measured on a PC. A step that ends this way ends with its whole tree (`taskkill /T /F`).

- **Numbers.** 1 MB is 1,000,000 bytes and a disk GB 1e9 bytes everywhere; memory is in GiB. A running row never reads 100 percent, a time left appears only once it can be known, a file under 1 MB shows no speed, and nothing invents a total. `Downloaded this run` is the network counter of the run (`runtime/run-bytes.json`), what was unpacked is said apart.
- **A log, CI, `NO_COLOR`, `FRIDAY_LIVE_LINE=0`:** the same words as plain lines, a step still running says so every 15 s. `FRIDAY_VERBOSE=1` shows the hidden tables and winget's own lines.
- **Ctrl+C** stops the children with their trees, says at which step setup continues, and exits 130. A running winget is let finish; a second Ctrl+C stops it. QuickEdit, which freezes a printing program on a click, is off while the three commands run. The cursor comes back on every way out.
- **Closing tables.** Setup ends with `STAGE | DONE | KEPT | FAILED | NEEDS YOU` from the tally of the run (`runtime/setup-run.json`) and one small table for each step that has something to say; Doctor with `STATE | STEP | WHAT HAPPENED`; the build with its ready table. An item is listed once, a step that passed prints its row alone, and the count above equals the rows below. No table row or count names what this PC does not get.
- Only errors of npm and pip reach the console; an owner's own `npm_config_*` or `PIP_*` value wins.

### 7.6 Installer, uninstall and the installed app

What Setup and the uninstaller keep, take and refuse is the [storage contract](FRIDAY_STORAGE_CONTRACT.md), sections 1, 3 and 4; the steps and exit codes are in [INSTALL.md](../INSTALL.md) 14 and 16.9. The rules of the code:

- **Per user only.** `customInstallMode` forces it, `allowElevation` is false, `/allusers` is refused before anything could elevate.
- **Never without a program.** Before the old uninstaller runs, Setup copies the program to `<root>\backup\App.previous`, checked by size and count. It comes back when the unpack is incomplete (exit 3), when Setup fails, or at the start of the next Setup.
- **The Python repair** (`repair-runtime.ps1`, `kernel/runtime_fill.py`) never leaves less than there was: a moved environment gets its path put right; one that starts gets only the missing packages; only then a new one is built beside the old, checked and exchanged. The GPU build of ONNX Runtime is never replaced by the CPU one. Held by a program it ends with 12 (`venv-in-use`) and changes nothing. It never fails Setup: `PythonSetupPending` stays in the registry and the app or Doctor finishes the work.
- `install-python.ps1` looks at FRIDAY's own Pythons first, takes 64-bit ones only, and runs a downloaded installer only when its signature is `Valid` and the signer is the Python Software Foundation. get-pip runs only when it equals the size and SHA-256 the build recorded.
- **Closing FRIDAY** (`close-friday.ps1`) stops what runs from the program folder or stands in it; it never stops the owner's consoles, Explorer or editors. A path with an apostrophe travels in the environment, not on a command line.
- **Outside the folder** an uninstall takes the sign-in entry and its approval flag, three run markers and the graphics choice FRIDAY herself wrote (`GpuPreference=2;`); an update leaves them.
- The marks `OwnedRoot`, `AdoptedRoot` and `OwnedRootPending` are written by Setup alone; FRIDAY Test writes none.

**The app:**

- **Ending children.** On Windows `kill()` ends one process, and a virtual environment's `python.exe` can be a launcher over the real one. Everything FRIDAY started ends by its tree (`stopChild`, `killProcessTree` in `electron/app-lifecycle.cjs`). SIGINT, SIGTERM, SIGHUP and SIGBREAK run the ordered shutdown, a second one ends the process.
- **Start at sign-in** (`electron/login-item.cjs`): the entry carries `--friday-login`, because Electron's own "opened at login" is macOS only; it is written only when the choice changed, and a restart drops the mark.
- **Portable.** It is a program, not an installation: `PORTABLE_EXECUTABLE_FILE` turns off sign-in, tray and hide-on-close. `electron/portable-data.cjs` gives it `FRIDAY-Portable-Data` beside the file (else in `%LOCALAPPDATA%`), port 8766, its own taskbar id, and no registry; it ignores `FRIDAY_WORKSPACE_ROOT`. It unpacks itself into a temporary folder at every start, and helpers that stand in that folder would keep it locked, so they start in the temp folder. Its first start prepares its own Python.
- **Bundled packs** (`python-embed`, `get-pip`, `node-win`, `whisper-cpp`, `ggml-base`) are refreshed after an update by one background pass after the first paint. The swap only moves and never copies; a pack in use is noted in `runtime\.friday-refresh-pending.json` and tried at the next start.
- **Packages after an update.** `electron/kernel-deps.cjs` installs what `kernel/requirements.txt` newly asks for once (`updates/kernel-deps.json` holds the hash setup and the app share). Every pip road of the app goes through `withGpuOnnxRuntimeKept`: pip does not know that a GPU build provides `onnxruntime` and would put the CPU wheel over it.
- **Saving never blocks the window:** settings and state go through `electron/write-queue.cjs`, one waiting save for each file, flushed at shutdown. Electron 45 starts `package.json` `main` at `electron/bootstrap.cjs`; the order of the start is in [ARCHITECTURE.md](../ARCHITECTURE.md), Starting FRIDAY.
- **The page scheme.** `friday://` is registered with `standard` and `codeCache`; hashed files are cached for a year, `index.html` is not, a path out of the bundle answers 404.
- **First launch in a checkout** leaves `git status` clean: what the app writes there is in `.gitignore` and kept out of the pack. A new file of that kind goes into both.
- An uninstalled or installed copy in a workspace: a workspace item wins over a built-in one unless the built-in is strictly newer, then the old one is shown as `staleOverride`. The shipped defaults of `config` reach the root through `electron/config-seed.cjs`; a file the owner changed stays and the new one lies beside it as `<name>.new`.

### 7.7 Updates: the app, the CMD tools and the folder

The steps, options, exit codes and the way back for a person: [INSTALL.md](../INSTALL.md) section 12. What an update may touch, what it copies first and how a file is judged: [storage contract](FRIDAY_STORAGE_CONTRACT.md), section 3. All roads ask `electron/friday-contract.cjs` which file may be laid where, share `electron/update-record.cjs` (one record, one lock) and end with the same answers.

| Road | Entry | Updates |
| --- | --- | --- |
| App update | Settings, Updates; `electron/github-sync.cjs`, `electron/update-safety.cjs` | The installed program from a release |
| Portable update | The same page; `electron/portable-update.cjs` | The new file beside the running one |
| CMD for the program | `npm run update:app`, `scripts/update-app.cjs` | The same engine as the app, eight steps |
| Folder with `.git` | `npm run update:root`, `scripts/update-root.cjs` | Sources by fast-forward |
| Folder without `.git` | The same command, `scripts/update-root-archive.cjs` | Sources from the archive of a commit |
| Folder from the app | Settings, Updates, Update the folder; `electron/root-update.cjs` | The two rows above in a worker |
| Source zip of a release | Releases, Apply source; `electron/source-update.cjs` | A source checkout without `.git` only |

The files of `update:root` and `update:app`, their tests and ten command strings of `package.json` are recorded in `config/update-flow-lock.json` (`UPDATE_FLOW_FILES` in `scripts/workflow-lock.cjs`). After a deliberate change: `node scripts/workflow-lock.cjs --update-flow --write`.

**Finding an update.**

- The repository is the saved one, else the official one. The main process checks about 15 seconds after start and every six hours (`intervalHours`); a failed check is stored with its cause and asked again after 1, 2, 5 and 15 minutes, at the reset of a limit, or at once when the line is back. 401, 403 and 404 wait the normal interval. No failure is ever shown as "no update".
- `api()` asks the API first and answers from the public pages at once when it is limited or down (7.2), marked `viaWeb`. A release newer than GitHub's own "latest" counts as a prerelease; when that cannot be read, nothing is offered as official. When prereleases fill the first pages, `/releases/latest` is asked.
- The installed version is the program's own; when it can be read it wins over a stored `appliedRef`. A folder counts the commit of the update record. npm's version is never an update identity.
- A repeat sends `If-None-Match`, kept in memory only.

**Tokens.** The only credential is the owner's own, stored with `safeStorage` (`github.update.token`, read-only); the write token of the Friday Hub is another one. It goes to `https://api.github.com` alone: a redirect to another host or to http drops it for good, and no answer, event, log or record holds it. A refused token never stops a public repository: the read is repeated without it and the panel says so. The CMD tools take a token typed hidden, in memory, three tries; git gets it only through the environment of its child (`GIT_CONFIG_COUNT`, git 2.31 or newer, credential helper emptied).

**Downloading.**

- Ordered sources; the first failure moves on at once, the first cause is the one named. With a token the API address goes first, without one github.com.
- The digest comes from `friday-update.json`, `SHA256SUMS.txt` and the one GitHub prints; two that disagree mean nothing is trusted. A release with no checksum installs only after a native question. A file on disk is used again only with a proven digest.
- Files from 16 MB use 4 to 8 ranged connections with a part table; anything else one stream that resumes with `If-Range`, six tries, a stall limit of 45 seconds. The drive is checked first.
- Only the changed blocks are fetched when the earlier installer and its block map are there (`electron/differential-download.cjs`); the rebuilt file must match the published digest, else the whole file is fetched.
- With automatic updates on, the installer is fetched and checked in the background, never on a metered line (`respectMetered`), never for TEST. **Installing always waits for the owner.**
- `installerAsset` (`electron/github-sync.cjs`) chooses by Setup or Portable, not by processor. Before an ARM64 file is ever published it has to choose by `process.arch`, with a test; else an x64 PC may be offered the wrong one.

**Installing.** Main keeps its own record of the download: in memory, 30 minutes, one use, inside `updates\installers`. It hashes the file again right before it runs. An unsigned installer stands on its checksum; a signature that is there must be `Valid` and name the owner. It refuses a Setup file for a portable run and a portable file for an installed one, a version that is not higher (a channel switch and a downgrade ask natively), and an unpackaged source run.

1. Work that would be cut short is named and asked about (tuning, downloads, jobs, runs, chats, a voice session).
2. The data is copied (storage contract), with the space checked first.
3. The pending record is written, then Setup starts from `<root>\updates\run-update.cmd`, which writes the exit code to `last-setup-exit.txt` and opens the old app again when Setup refused. The lock is handed over (`handoff`), at most 15 minutes.
4. The new version counts as healthy when its service answers and its data migrations were clean (twelve looks of 15 seconds). Then the backups are pruned to two and the page shows **Update complete** once (`updates/last-update-result.json`).
5. If not, the page offers the restore, the previous installer and keeping it. The offer comes back at every start until the owner answered it. A version that dies before any check is caught by a counter: the second start asks before any window opens. A rollback moves what it replaces to `backup\rolled-back`.

The page's flags never answer for the owner: every such question is a native dialog of main, and without a dialog the answer is no.

**The whole folder** (eight steps, `update N/8`; exit codes 0 to 8). The engine is one for CMD and the app; the app runs it in a worker, with the service stopped, and sees the same events as `--json-events`.

- **Before anything changes:** a snapshot in `backup/update-<UTC>/`. The data is checked before and after by kind: chats, memory, database, settings and the like by content (up to 8 MiB a file; one that went missing or short comes back), models and downloads by size and time, caches by name.
- **Git:** fast-forward only. Two histories are refused (exit 3) unless the owner says `--merge` or `--rebase`; the old head stays as `refs/friday/pre-update-<time>`, a conflict is ended by Git's own `--abort`, and nothing uses reset, clean or stash. The remote is found by its address. With a token and an `ssh` remote the fetch goes to the https address of the same repository, and nothing is written to `.git/config`; without a token it stays on `ssh`. A check never writes and never refuses for edits.
- **Archive:** asked for by commit, so its content is fixed; every entry is checked (names Windows cannot hold, case twins, links, `..`, size, CRC-32) and `.ps1`, `.cmd` and `.nsh` keep CRLF. `system/update-archive.json` remembers what was laid down, so the next run knows an edit from an old file. What FRIDAY brought once and no longer brings is moved into the snapshot (`scripts/retired-files.json`), never deleted. An older archive is refused unless `--force`; with long paths off in Windows a file past 259 characters stops the run before anything changes. Even when the commit is current, the sources on disk are held against that list, and a missing one is fetched again.
- **Packages:** `npm ci` runs only when the installed packages do not match the lock. A folder without `.git` takes the newest stable versions inside the ranges first; a Git checkout keeps the committed lock (`FRIDAY_UPDATE_LATEST` 1 or 0). The two machine-written locks are never counted as the owner's edits. Python packages are left to the next build, and the closing line says what is still to do (`pendingSetup`).
- **A running FRIDAY** is found by its path in this folder. Only a program that uses Node.js from the folder stops `npm ci`. With `--build` the console asks to close it; a copy running from `release\` that stays open refuses before anything changes.
- **Held files** are waited for (0.1 to 4 seconds), then the file is put back and the programs of the folder are named. A run cut in the middle is put right by the next one, with Node alone.
- **Undo** (`scripts/update-root-snapshots.cjs`) puts the last one back, SQLite files as a set; `npm run update:backups` lists every saved copy of every road.

**The page and main.** All channels are handled in `electron/main.cjs` and exposed in `electron/preload.cjs`: `github:*` for the program, `root-update:*` for the folder; `electron/ipc-budget-table.cjs` holds their time budgets. One folder job runs at a time; status and the pure GitHub reads answer during it. Paths never come from the page: a zip is picked in a native dialog and named by an id. `src/lib/friday/update-store.ts` is the one store behind the page and the notices.

**Update content** may merge skills, agents, plugins, modules, workflows, resources and docs into an installed app (`CONTENT_AREAS`), never program code and never over an owner's change. A feed must be newer, https and carry a SHA-256.

### 7.8 Node.js safety, progress protocol, line profile and deferral

#### Node.js safety

Setup never removes Node.js or npm and never upgrades them with `winget upgrade`: that is an uninstall and then an install, and a stop between them once left the owner's PC with none. `upgradePolicy` in `config/toolchain-versions.json` names the road for each tool: `safe-helper` for Node.js and npm, `guarded` for the rest (the release is noted, read again afterwards, and installed again when the tool vanished), `guarded-not-self` for PowerShell 7.

- A supported Node.js is used as it is. A newer release is fetched and checked while setup still runs (SHA-256 of nodejs.org and the signature of the OpenJS Foundation). When setup ends, a visible helper window waits for every `node.exe` of that folder, copies the folder aside, waits for the Windows Installer to be free, and runs the MSI as one upgrade with one UAC prompt. Then it asks the installed `node.exe` and `npm.cmd` themselves.
- If they do not answer: the copy goes back, then the same MSI once more, then a per-user copy from the official zip into `%LOCALAPPDATA%\Programs\nodejs`. The PC always ends with a Node.js.
- The helper's lock is `%TEMP%\friday-running-tools-upgrade.lock`. A command that runs on Node.js never waits for it (the update replaces `node.exe`): it says the window is open and ends with 75. Only the `.cmd` files wait, for 15 minutes at most. The result is told once by the next command (`scripts/running-tools-upgrade.cjs`).
- No helper starts under `npm run build:win`. `FRIDAY_SETUP_UPDATE_RUNNING_TOOLS=0` leaves the copy as it is. A Node.js behind a link (nvm-windows) is not touched.
- `scripts\update-node.cmd` repairs or updates only Node.js, and `scripts\setup-windows.cmd` is the way back from `'npm' is not recognized`; neither needs Node.js.

#### One progress protocol

A child under the live host has a pipe and draws nothing: it writes `FRIDAYPROG<TAB>id<TAB>bytesDone<TAB>bytesTotal<TAB>speedBps<TAB>phase<TAB>source<TAB>percent` (once a second at most for an id), `FRIDAYPLAN<TAB>[rows]` to open one board, and `FRIDAYDONE<TAB>id<TAB>{json}`; the host draws. `scripts/download-board.cjs` owns both ends. Three modes: `tty` redraws in place, `protocol` writes records, `log` prints a line at each quarter and one closing row. A malformed line is never drawn.

#### One line profile

`electron/net-line.cjs` turns the measured speed of this PC's line into a tier, `config/net-line-tiers.json`: `fast` from 8 MB/s, `ok` from 1 MB/s, `slow` from 250 KB/s, `crawl` below; nothing measured counts as `ok`. The tier gives every downloader its waits, retries and connections, and says whether the Hugging Face client is used (not on a slow line). A reading is a sustained transfer: files of at least 8 MB, overlapping ones joined, the 0.8 quantile of the newest twelve, and one of 100 MB sets the floor, so a slow host never makes a fast line look slow. `FRIDAY_LINE_TIER` and `FRIDAY_LINE_MBPS` are the owner's word. `electron/run-bytes.cjs` counts what a run really fetched, resumed parts not twice.

#### Deferral

On a line whose tier says so, the second, larger chat model waits for the end of the run (`runtime/deferred-pulls.json`), and a big tuning kit is not built inside setup, nor when the disk would be left tight; the note names the estimate and `npm run setup:training`. Offline, on battery and on a metered line the big optional parts wait; battery alone does not hold the chat model. Nothing deferred leaves a "verified" stamp.

### 7.9 GPU libraries, drivers and every kind of PC

**One CUDA family in one environment: the ear's.** CTranslate2 (faster-whisper) is built for CUDA 12 only, and the cuDNN wheels of CUDA 12 and CUDA 13 write the same ten files with different content: the last one installed wins, and removing one takes the files of the other. `gpuStackFor` in `electron/engine-install.cjs` therefore gives every NVIDIA driver from 576 the CUDA 12 libraries and the newest CUDA 12 build of ONNX Runtime from its official feed; below that, or with an unknown driver, DirectML.

- A set counts as present only when its files have the size their own record names. An environment with both families is put right by setup step 5, Doctor or the Install Manager, not by a mere start of the app, and only what was written over is fetched.
- The CUDA 12 and DirectML builds have version lines of their own, so the floor of the plain wheel is not held against them.
- The GPU build is proved by a real session, not by its list of providers. One that fails in two runs is reinstalled once; then the notice names the driver.
- `cuda-12-family` in `config/version-caps.json` names what ends the rule; `npm run caps:check` watches it.

**Drivers.** `config/gpu-driver-floors.json` holds the floors (NVIDIA's CUDA release notes), `electron/gpu-driver.cjs` judges. A Windows driver text is turned into the vendor's number (`32.0.15.8088` is 580.88) before it is compared; the CUDA level `nvidia-smi` prints wins, under its old and its new label (`CUDA UMD Version`, from series 610). FRIDAY asks for 570.65; below 551.61 llama.cpp has no CUDA build and Vulkan is used; below 527.41 no CUDA works.

- **NVIDIA:** `scripts/ensure-gpu-driver.cjs` installs a missing or old driver, only from an administrator window, on an open unmetered line, never a downgrade and never over a PC maker's driver. It takes the newest WHQL driver for exactly this card from NVIDIA's own service, makes a restore point, requires a valid NVIDIA signature (NVIDIA publishes no digest, so none is claimed), and installs the display driver alone and silently. Exit 0 done or nothing to do, 10 a restart is needed, 20 a notice. A restart is never forced; the next setup continues.
- **AMD, Intel, a PC maker's driver:** one notice with the page. winget has no display drivers, and no silent switch of theirs is confirmed.

**Every kind of PC.** What setup does where a simple rule would be wrong:

| PC | Rule |
| --- | --- |
| Windows on ARM | The x64 Node.js reads `x64`, so the probe's own architecture counts: capped models, no CUDA, the native ARM64 llama.cpp when one exists |
| A card with no driver | The Microsoft Basic Display Adapter with an NVIDIA, AMD or Intel PCI id is a card without a driver, and the row says so; chat stays on the CPU |
| An 8 GB laptop with an APU | The floor judges the RAM installed, the plan the usable one |
| Integrated graphics, a virtual machine | No GPU plan. The Vulkan device type tells integrated from dedicated; Vulkan counts only when its probe answered yes |
| Two NVIDIA cards | Speech opens the one with the most video memory (`CUDA_DEVICE_ORDER=PCI_BUS_ID`) |
| A big AMD or Intel card beside a small NVIDIA one | Vulkan first, CUDA next |
| 32-bit PowerShell | Setup starts itself again in the 64-bit one |
| A 32-bit or ARM64 Python | Named and passed over; only 64-bit x64 ones are used |
| An environment on a Python below the floor | Moved to `.venv.old-<time>` and built again |
| A folder in a sync client, over 80 characters, or not plain ASCII; long paths off | One notice (`scripts/folder-advice.cjs`, `scripts/long-paths.cjs`); nothing is changed |
| A slow or scanned disk | An Electron that only timed out at its first start is kept |

**A folder that moved.** An environment writes the absolute path of its Python. `scripts/setup-python.cjs` puts the path right in every environment of the root before it judges one (`repairMovedEnvironments`), so a rename or a move fetches nothing again. Models of Ollama and browsers of Playwright that FRIDAY fetches lie in the root; what was elsewhere is used there and never removed.

## 8. Python series for the build environment

`pythonMinimum` in `config/toolchain-versions.json` is the floor. `scripts/python-fit.cjs` chooses the series in use: it reads PyPI for every package of `kernel/requirements*.txt` and their dependencies and takes the newest series of `pythonPrefer` on which each has a Windows wheel. Today that is 3.14; 3.15 follows by itself the day its last packages allow it (`node scripts/python-fit.cjs --json` names what blocks it). A newest release that ships no Windows file does not block a series: the newest older one that fits is judged, as pip would. No list refuses a series.

- The answer is cached for six hours in `<root>/cache/python-fit.json`; offline the last answer or `pythonFallback` counts. Setup, the training kits, the cloud scripts and CI ask the same script. `FRIDAY_PYTHON` and an existing environment are never second-guessed.
- `pythonSeries()` and `pythonNames()` in `electron/toolchain-pack.cjs` derive every name (winget id, Chocolatey, Scoop, embed file, folder) from it. No Python minor is typed in code.
- Roads (`scripts/python-runtime.cjs`): python.org per user, checked by its `.spdx.json` or the signature of the Python Software Foundation; winget `Python.Python.<series>`; `uv python install` into `<root>\runtime\python-uv`. An update stays inside the installed series. `node scripts/python-runtime.cjs --inventory` lists every Python and who uses it.

## 9. Toolchain reference

### Versions at run time

Nothing is pinned. Setup, Doctor and the build read the newest stable version from the official source when they run (`electron/pin-resolver.cjs` on `electron/vendor-sources.cjs`) and reuse, install or update. There is no age rule.

- **Cache.** One answer for a tool in a run; `<root>/cache/resolved.json` keeps it six hours with its ETag, `pin-stamps.json` what was installed, `<root>/logs/pin-resolver.jsonl` every download. Offline or limited, the installed copy stays and one notice says it was not checked again.
- **Integrity.** The digest of the official source (7.2). The version is resolved once and its own address downloaded, never a moving `latest`. Prereleases, drafts, yanked and deprecated releases are skipped; llama.cpp, whose releases are all prereleases, goes by its highest build number.
- **Rollback.** An update runs with a health probe (`withRollback`); one that fails restores the recorded version. A new major is allowed under the same rule, one above a cap is only reported.
- **Minimums** say where a copy cannot run: `engines` in `package.json`, `kernel/requirements*.txt`, `config/toolchain-versions.json` (with the reason of each). They stay `>=`.
- **Caps.** `config/version-caps.json` is the only place a version is held back. Each entry names the blocker, the official source, the one edit that ends it, and a condition `scripts/cap-watch.cjs` checks: `npm run caps:check`, also in Health Weekly. Lifted only means the owner may move it. The caps hold TypeScript 6's API for ESLint, Electron 45, `elkjs`, `nitro`, some Python packages and wheels, the CUDA 12 family, the training locks and the converter tag, the Node.js line, and the series of a few winget ids.
- **Risk accepted.** Without a waiting time a hijacked release could be installed at the next run. The digest guards against damage and a swapped mirror, not against a publisher whose account was taken. The host list, the publisher check and the log are the counterweight.

Held or handled apart, for reasons that are no cap:

| Item | Rule | Reason |
| --- | --- | --- |
| Moonshine files | One fixed set with hashes | It belongs to the package version; no digest feed |
| Electron, packed Node, Python embed, pip bootstrap, whisper.cpp, CUDA Toolkit | Notify only | A packed runtime never changes at run time; NVIDIA publishes no digest for the toolkit |
| GPT4All | Signature "Nomic" and the first hash with a notice | No official digest |
| Lua zip | Refused | Neither digest nor signature |
| `electron-builder` | The highest stable version, never the npm tag | The tag lags |

**Packs of the EXE.** `config/toolchain-manifest.json` keeps only the choice of packs (Python embed, pip bootstrap, Node, whisper.cpp, ggml-base) and two size budgets. The build resolves each, writes `<root>/cache/toolchain-packs.json` and ships a copy; `friday-update.json` lists them under `packed`. Two builds on different days can differ, and the record says what shipped. get-pip comes from a versioned address, because the content of the rolling one changes.

**Generated locks.** `package-lock.json`, `config/wheelhouse.lock.json` and `config/training-envs/*.lock.txt` are generated caches. Whether the last two stay in the repository is the owner's decision ([FRIDAY_STATE.md](../FRIDAY_STATE.md)).

### npm

- npm 12 runs an install script only when `allowScripts` in `package.json` names the package: `electron` yes, `electron-winstaller` no (FRIDAY builds no Squirrel installer). `scripts/ensure-electron.cjs` fetches the Electron binary itself, checked against the checksums the package ships.
- `overrides` clear advisories on the packing and lint path (`global-agent`, `@electron/asar`, `minimatch`, `glob`, `tar`, `rimraf`, `semver`). The old Squirrel path would not run on them and is never built. The `minimatch` alert and Dependabot: [FRIDAY_GITHUB_ACTIONS.md](FRIDAY_GITHUB_ACTIONS.md).
- `core/__tests__/project-governance.test.ts` fails a new package with an install script or from git without a decision.
- `chunkSizeWarningLimit` and the two switched-off checks in the Vite configs change reporting only.

### Workflow lint tools

`scripts/run-actionlint.cjs` resolves actionlint and shellcheck the same way, reuses a verified copy in `<root>/tools/lint-tools`, and stops only when neither the feed nor such a copy is there.

### FRIDAY's own engine builds (optional)

Two scripts build an engine from its official source. The owner runs them; setup, Doctor, the build and the workflows never do, and FRIDAY runs on the official engines until a verified own build is there.

- **ONNX Runtime:** `node scripts/build-friday-runtime.cjs --work <new folder outside the repo> [--timebox-min 90] [--dry-run]`. It clones the newest final release (`--tag vX.Y.Z` names one; a branch or a commit is refused), builds the full CPU provider, tests the wheel with a small model in a throwaway environment, and only then writes `config/friday-runtime.json`. On Windows: Visual Studio 2022 with C++, CMake 3.28 or newer, 64-bit Python 3.12 or newer, in a Developer PowerShell. `kernel/friday_runtime.py` says "own build" only when the installed wheel is the recorded one.
- **llama.cpp:** `scripts/build-friday-runtime-llm.cjs` with `config/friday-runtime-llm.json`. A build dropped into `<root>/runtime/own-build/friday-runtime-llm/` is offered by the Install Manager row `friday-runtime-llm`. `electron/llm-engine-select.cjs` lets it win only after a passed test, an equal start of the answer and at least 1.05 times the speed; two failed health checks give the official engine back. The setting is `brain.engine.prefer` (auto, own, official).

No build has run yet and both records are empty.

### Trained adapters and trainers

FRIDAY makes no weights, but an owner may tune an adapter on his own PC. It is off by default (`brain.learn.adapters`), never enters a release and is never shared. The screens are in [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md); here stands the machinery.

- **Loading** (`electron/llama-runtime.cjs`). Core loads `models/adapters/active.json` and the per-skill `stack.json`, each file only as `<root>\models\adapters\<id>\adapter.gguf`: four at most, scales up to 2 together. They load at scale 0 and `/lora-adapters` switches them without a restart; a server without that endpoint starts again with fixed scales; an adapter that fails never stops the base. One trained on another base is skipped with that reason.
- **Trainers** (`trainers.backends` in `config/training-envs.json`): `friday-own` (`kernel/finetune_lora.py`, the default), `unsloth` (a description only, no script ships; part of it is LGPL), `llamafactory`, `friday-embed` (memory search), `friday-voice` (the owner's voice), `custom` (his own command). The owner names one, or `auto` takes the first that can run; one he named is refused with its reason, never swapped.
- **Methods.** SFT, and `dpo`, `orpo`, `kto` on the owner's own feedback (8 rows at least; KTO needs liked and disliked ones). A row of another model trains only when its provider is allowed; every text is scrubbed of personal data, SENSITIVE rows are dropped, and made-up canary rows go through the same scrub.
- **Before a run** the memory must cover the job (factors measured on no PC), an unknown size refuses, and the owner approves.
- **Afterwards** `settleRun` scores base and adapter with `scripts/brain-selftest.cjs` on a second short-lived server. **Active** only when no score fell, no canary came back and the GGUF exists; **rejected** when one did; **candidate** when anything could not be measured. The main process checks again before it activates (`activationGate`), and the replaced adapter stays for the way back.
- **At night** main looks every 15 minutes at most and only proposes (`finetune:due`): learning on, mains power, no chat or voice, a calm governor, quiet hours, no job this night, none rejected in three days. Approval still comes first.
- **The self-test** runs one fixed suite of probes against a loopback endpoint and writes a record outside the repository; a remote endpoint is refused. Exit 0 written, 1 usage, 2 refused, 3 no data. Its two scripts and the probe files of `testing/evals` ship as real files, and `verify-build.cjs` checks that.
- **Processor cores.** `electron/cpu-topology.cjs` is the one rule for threads: heavy work on performance cores, one physical core left for the window.

## 10. Research decisions

ADOPT means built as described, ADAPT built in reduced form on the existing path, REJECT deliberately not built. A date in the topic is the day the source was read. A row marked unread rests on what was known, because the page could not be opened.

### Packaging, install root, versions

| Topic | Source | Decision | Reason | Where |
| --- | --- | --- | --- | --- |
| One script owns the pack steps | [Signal Desktop CI](https://github.com/signalapp/Signal-Desktop/blob/main/.github/workflows/ci.yml), [Electron release.ts](https://github.com/electron/electron/blob/bae71626/script/release/release.ts), [VS Code product-build](https://github.com/microsoft/vscode/blob/51924fa6/build/azure-pipelines/product-build.yml) | ADOPT | Three copied step lists drift; CMD, Test, and Official share phases. | `scripts/build-pipeline.cjs` |
| Composite action as the recipe | [Contexts reference](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts) | REJECT | A composite action cannot read `secrets`, and the CMD pack could not call it. | recipe stays a script |
| Reusable workflow for prepare and publish | [Reusing workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations) | ADAPT | PR Validation and Safe Merge stay `workflow_call`; prepare and publish are ordinary jobs; concurrency `friday-release`, no cancel. | `.github/workflows/release.yml` |
| `actions/attest` provenance; hosted attestations; SBOM | [Artifact attestations](https://docs.github.com/en/actions/concepts/security-for-github-actions/artifact-attestations) | REJECT | The Actions allow-list permits only actions owned by `devendrarj25`; checksums stay the provenance record. | `scripts/release-manifest.cjs` |
| Release asset ceiling | [About releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) | ADOPT | Each asset under 2 GiB; floor 70 percent of the bundled packs' size sum. | `installerBounds` |
| Optional OV signing; SmartScreen | [electron-builder signing](https://www.electron.build/docs/features/code-signing/code-signing-win), [SmartScreen reputation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) | ADAPT | Sign only when a certificate exists; EV and Azure Artifact Signing (formerly Trusted Signing) do not skip SmartScreen; a new public certificate cannot be a PFX (section 5). | sign hook |
| npm cache of the lockfile, never `release/` | [Dependency caching](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching) | ADOPT | `npm ci` retries once after `npm cache verify`; outputs are deleted before the pack. | `prepare-environment` |
| NSIS updates; silent install-on-next-launch | [auto-update](https://www.electron.build/docs/features/auto-update), [NSIS](https://www.electron.build/docs/nsis) | ADOPT / ADAPT | Windows update stays on NSIS; the owner still approves an update. | `electron/update-safety.cjs` |
| MSIX as primary installer; a second app/current plus versions tree; a second release-script set | [MSIX overview](https://learn.microsoft.com/en-us/windows/msix/overview) | REJECT | Not a second installer or root. The update record stays `updates/pending-update.json` plus `updates/stable.json`. | none |
| `extraResources` with `to` omitted; no `asarUnpack` for packs | [Application contents](https://www.electron.build/docs/contents) | ADOPT / REJECT | `to: resources` nests `resources/resources`; omitting it lands `resources/<dest>/<id>/pack.bin`. | `electron-builder.yml`, `electron/runtime-layout.cjs` |
| Pure-Node archive extraction with zip-slip checks | [electron-builder PR 9891](https://github.com/electron-userland/electron-builder/pull/9891) | ADOPT | Absolute paths, drive letters, `..`, NUL, and reserved names are refused; Expand-Archive is not used for tar. | `electron/archive-safe.cjs` |
| Retry directory replace on EPERM / EBUSY | [fs.rmSync](https://nodejs.org/api/fs.html#fsrmsyncpath-options) | ADOPT | A scanner can hold a folder on Windows; the backup is copied back, not consumed. | `replaceDirectory` |
| Embeddable `._pth`; get-pip; no venv wrapper | [sys.path init](https://docs.python.org/3/library/sys_path_init.html), [Windows embeddable](https://docs.python.org/3/using/windows.html) | ADOPT / ADAPT | The file names the library zip, `.`, `Lib\site-packages`, `import site`; the resolved get-pip runs once; an existing venv or `FRIDAY_PYTHON` still wins. | `embedPthText`, `electron/bundled-runtime.cjs`, `electron/python.cjs` |
| Flatten the Node zip; whisper.cpp entry; ggml-base as a file | [Node downloads](https://nodejs.org/en/download/archive/v22.22.2) (the line of that date), [whisper.cpp v1.9.2](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.2) | ADOPT | One top folder is flattened; a missing entry fails closed; a zip header is not a model. | `electron/runtime-layout.cjs` |
| Doctor Ready only after a successful run | First-run proof record | ADOPT | A file on disk with no successful run stays Warning. | `electron/diagnostics.cjs` |
| Deny `electron-winstaller` install scripts | [npm approve-scripts](https://docs.npmjs.com/cli/v11/commands/npm-approve-scripts/) | ADOPT | FRIDAY packs NSIS and Portable, not Squirrel. | `package.json` |
| Source maps out of the asar | Vite `sourcemap` | ADOPT | The window boots without them. | `electron-builder.yml` |
| PowerShell null path | [Test-Path](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.management/test-path?view=powershell-7.6) | ADOPT | Smoke uses `RUNNER_TEMP` only when non-blank. | `scripts/windows-installer-smoke.ps1` |
| Per-machine silent NSIS / UAC change | [electron-builder 9644](https://github.com/electron-userland/electron-builder/issues/9644) | REJECT | Per-user Setup, `asInvoker`, unsigned output stay. | none |
| Pin exact versions (floors are minimums only) | [Node download](https://nodejs.org/en/download), [Node release schedule](https://github.com/nodejs/release) | REJECT | A pin goes stale; the newest stable is read at run time and only the minimums stay `>=`. | `config/toolchain-versions.json` |
| Cap Python with a maximum | PyPI wheel files for `ctranslate2` | REJECT | Would refuse a newer Python that is the only one installed. | none |
| Boot probe without stdout; exit through `app.exit` | [Electron issue 4552](https://github.com/electron/electron/issues/4552), [app.exit](https://www.electronjs.org/docs/latest/api/app#appexitexitcode), [app.whenReady](https://www.electronjs.org/docs/latest/api/app) | ADOPT | A Windows GUI process does not deliver stdout to a redirected pipe; `app.quit` can be aborted by `before-quit`. | `electron/boot-selftest.cjs`, `electron/app-lifecycle.cjs` |
| Single-instance lock in probes | [Electron issue 33736](https://github.com/electron/electron/issues/33736) | ADOPT skip | The lock can wait on a named pipe on a runner; smoke stops install-folder processes first. | boot and readiness paths |
| Lazy `safeStorage` and `userData` | [safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) | ADOPT | Both wait on `ready`, which waits on the main file returning. | `electron/lazy-electron.cjs` |
| Packaged resource lookup | [extraResources](https://www.electron.build/docs/contents), [process.resourcesPath](https://www.electronjs.org/docs/latest/api/process#processresourcespath-readonly) | ADOPT | `config/` sits beside `app.asar`, not inside it. | `electron/resource-paths.cjs` |
| Mirror fallback for the packs | Python and Node mirror indexes | ADOPT | The official digest makes any mirror safe; the primary is always tried first. | `scripts/stage-toolchain.cjs` |
| Ollama installed during setup | [Ollama Windows](https://docs.ollama.com/windows) | ADAPT | An installed Ollama is reused and never downloaded again; a missing one comes from the newest official release with GitHub's own digest, a valid signature, per user, without an administrator, and never fails the build. The silent switches are the standard ones of its installer (2026-10-23, unread). | `scripts/prefetch-models.cjs` |
| Agent toolkit prefetch, no size cap | [Docker Desktop install](https://docs.docker.com/desktop/setup/install/windows-install.md), [Docker Sandboxes isolation](https://docs.docker.com/ai/sandboxes/security/isolation.md), [winget packages](https://learn.microsoft.com/windows/package-manager/winget/) | ADAPT | 2026-10-24: Docker Desktop, WSL 2 and Windows Sandbox come with setup on a PC that fits them, because the container and sandbox features need them; the split is by kind (tools now, models and model-only runners later), not by size. No source gave a size or winget's silent flags. Sandboxes for agents share only the workspace, drop capabilities and have no network by default, which `docker.run` follows. | `scripts/prefetch-toolkit.cjs`, `kernel/toolchain_gate.py` |
| Pack-toolchain advisories | [GHSA-ch52-4w7c-c8xp](https://github.com/advisories/GHSA-ch52-4w7c-c8xp), [GHSA-hp3w-g68c-fv3c](https://github.com/advisories/GHSA-hp3w-g68c-fv3c) | ADAPT / ADOPT / REJECT | `overrides.global-agent` drops `roarr` and `sprintf-js`; a direct `sprintf-js` bump and an `app-builder-lib` bump do not help. | `package.json`, lockfile |
| `chunkSizeWarningLimit` finite; `bundlerTimings` and `moduleLevelDirective` off | [Vite build options](https://vite.dev/config/build-options), [rolldown checks](https://rolldown.rs/reference/InputOptions.checks) | ADOPT | Reporting only; `Infinity` parsed as 0 in an older reporter. | `vite.electron.config.ts` |
| Packaging research 2026-11-28: asar and `extraResources` | [electron-builder scheme](https://github.com/electron-userland/electron-builder/blob/master/packages/app-builder-lib/scheme.json), [asar integrity](https://www.electronjs.org/docs/latest/tutorial/asar-integrity) | ADOPT | The kernel and the speech weights must be real files outside `app.asar`. | `electron-builder.yml` |
| Packaging research 2026-11-28: NSIS 2 GB limit | [NSIS big installer](https://nsis.sourceforge.io/Failure_when_compiling_a_big_installer) | ADOPT | The installer is well under the compiler limit; the ceiling check stays. | `installerBounds` |
| Packaging research 2026-11-28: `nsis-web`, NSISBI | [NSISBI](https://sourceforge.net/projects/nsisbi/), [electron-builder scheme](https://github.com/electron-userland/electron-builder/blob/master/packages/app-builder-lib/scheme.json) | REJECT | A separate NSIS fork, or an installer that downloads its payload and loses the offline install. | none |
| Packaging research 2026-11-28: differential updates | [electron-builder scheme](https://github.com/electron-userland/electron-builder/blob/master/packages/app-builder-lib/scheme.json) | ADAPT | Keep the versioned `artifactName` and host every release's blockmap; `store-asar` gains little against such a payload. | `electron-builder.yml` |
| Packaging research 2026-11-28: user data outside the app folder | [Electron app paths](https://www.electronjs.org/docs/latest/api/app) | ADOPT | Weights and data live in the FRIDAY folder, so an update replaces only `App`. | `docs/FRIDAY_STORAGE_CONTRACT.md` |
| Packaging research 2026-11-28: portable data folder | [electron-builder scheme](https://github.com/electron-userland/electron-builder/blob/master/packages/app-builder-lib/scheme.json) | ADOPT | Keep `FRIDAY-Portable-Data` beside the file; do not set `portable.unpackDirName` to false (it would unpack the whole app on every launch). `portable.useZip` is unmeasured and unchanged. | `electron/portable-data.cjs` |
| Packaging research 2026-11-28: asar integrity fuses | [asar integrity](https://www.electronjs.org/docs/latest/tutorial/asar-integrity) | ADAPT later | It covers only `app.asar`, not the kernel or the weights, and needs a Windows-verified step first (Next priorities). | none |
| Install root research 2026-11-28: never `RMDir /r` a folder the user chose | [NSIS RMDir](https://nsis.sourceforge.io/Docs/Chapter4.html#rmdir), [electron-builder NSIS](https://www.electron.build/docs/nsis) | ADOPT (the avoidance) | A user-chosen folder can be Documents or a project; delete-all erases a whole folder only for a root Setup itself created, otherwise only FRIDAY's named data folders. The NSIS wiki was unreachable from the build machine, so this line rests on search summaries and the local electron-builder templates. | `installer/build/installer.nsh` |
| Install root research 2026-11-28: HKCU registry for the root | [NSIS WriteRegStr](https://nsis.sourceforge.io/Docs/Chapter4.html#writeregstr) | ADOPT | A per-user install writes no file into the owner's folder to remember it; same source caveat as above. | `HKCU\Software\FRIDAY` |
| Install root research 2026-11-28: `/D=` must be the last parameter and unquoted | [NSIS command line](https://nsis.sourceforge.io/Docs/Chapter3.html#installerusagecommandline) | ADAPT | Setup reads the real `/D=` value only; a folder with spaces still works because the value runs to the end. Same source caveat. | `FridayDetectCmdRoot` |
| Install root research 2026-11-28: `MAX_PATH` | [Maximum path length](https://learn.microsoft.com/en-us/windows/win32/fileio/maximum-file-path-limitation) | ADOPT (cap 120) | The program tree is deep; a folder over 120 characters is refused in both the wizard and a silent run. | `FridayValidateRoot` |
| Install root research 2026-11-28: sync folders | owner-chosen rule, no external source | ADAPT | A OneDrive folder only warns (default answer No); it is never refused, because the owner may still want it. | `FridayWarnSynced` |
| Install root research 2026-11-28: portable data beside the EXE | [electron-builder portable](https://www.electron.build/docs/nsis#portable-options) | ADOPT | The portable file keeps `FRIDAY-Portable-Data` next to itself and never writes the registry. | `electron/friday-paths.cjs` |
| Always-latest resolver 2026-12-04: GitHub release asset digest and list, filter prerelease and draft | [GitHub REST releases](https://docs.github.com/en/rest/releases/releases) | ADOPT | the digest is computed at upload, which also stops a post-publish asset swap; live read UNVERIFIED (403 from the sandbox) | `electron/pin-resolver.cjs` |
| Always-latest resolver 2026-12-04: Python packages | [PyPI JSON](https://pypi.org/pypi/httpx/json) and [Simple API](https://pypi.org/simple/httpx/) (PEP 691 JSON) | ADOPT | per-file sha256, `requires-python` and yanked flags in one answer | `electron/pin-resolver.cjs` |
| Always-latest resolver 2026-12-04: npm packages | [npm registry](https://registry.npmjs.org/electron-builder), [npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci) | ADAPT | the highest stable version in `versions`, not the `latest` tag (electron-builder's lags); the lock stays a generated cache because `npm ci` needs it | `electron/pin-resolver.cjs` |
| Always-latest resolver 2026-12-04: Node and Python runtimes | [Node index](https://nodejs.org/dist/index.json), [Python Windows feed](https://www.python.org/ftp/python/index-windows.json) | ADOPT | both publish the digest or sums beside the file | `electron/pin-resolver.cjs` |
| Always-latest resolver 2026-12-04: Hugging Face and ModelScope | [Hugging Face model API](https://huggingface.co/api/models/ggerganov/whisper.cpp), [ModelScope file list](https://www.modelscope.cn/api/v1/models/iic/SenseVoiceSmall/repo/files?Revision=master&Recursive=true) | ADOPT | per-file `lfs.oid` and `Sha256`; resolve the commit, then download from it | `electron/pin-resolver.cjs` |
| Always-latest resolver 2026-12-04: Ollama | [update feed](https://ollama.com/api/update?os=windows&arch=amd64&version=0.0.0), [registry manifest](https://registry.ollama.ai/v2/library/) | ADOPT | the installer feed and the manifest digest decide whether to download again | `electron/pin-resolver.cjs` |
| Always-latest resolver 2026-12-04: Java, Vulkan SDK, LibreOffice, ffmpeg, 7-Zip | [Adoptium API](https://api.adoptium.net/v3/info/available_releases), [LunarG](https://vulkan.lunarg.com/sdk/latest/windows.json), [LibreOffice](https://download.documentfoundation.org/libreoffice/stable/), [gyan.dev](https://www.gyan.dev/ffmpeg/builds/release-version), [7-Zip](https://www.7-zip.org/download.html) | ADAPT | each is read from its own feed; 7-Zip publishes no sums, so it follows the no-digest rule | `electron/pin-resolver.cjs` |
| Always-latest resolver 2026-12-04: a cooling-off period before install | owner decision | REJECT | the owner wants the newest stable; the risk and its mitigations are recorded in Versions at run time | `electron/pin-resolver.cjs` |
| Always-latest resolver 2026-12-04: release attestation and immutable releases | GitHub immutable releases | REJECT | adoption by upstream projects is unverified; the digest and publisher check stay | `electron/pin-resolver.cjs` |
| Minimums 2026-12-04: latest stable of every Python and npm requirement | live PyPI and npm registry reads, resolver run with `uv pip compile` for Windows on Python 3.12, 3.13 and 3.14 | ADOPT | no conflict on the three series; 3.15 blocked by `onnxruntime` and `markitdown` (now decided by `scripts/python-fit.cjs`, not a list); an `npm install` resolve was not run here (UNVERIFIED), the peer check used registry metadata | `electron/pin-resolver.cjs` |

### Build, setup and the engines

| Topic | Source | Decision | Reason |
| --- | --- | --- | --- |
| 2026-10-25: Hugging Face's own client for Xet files | [storage backends](https://huggingface.co/docs/hub/en/storage-backends), [downloading](https://huggingface.co/docs/hub/en/models-downloading), [Xet](https://huggingface.co/blog/xet-on-the-hub) | ADOPT first, REJECT as the only road | The documented fast path; its partial file cannot be continued by our engine, so ours is the fallback |
| 2026-11-19: Electron from a mirror | Electron download docs, `@electron/get` | ADAPT | A checksum and a documented mirror, no second downloader |
| 2026-11-19: Electron fuses | [Electron](https://www.electronjs.org/docs/latest/tutorial/fuses), [electron-builder](https://www.electron.build/docs/tutorials/adding-electron-fuses) | ADOPT two, wait with three | The asar check, cookie encryption and the Node options fuse need a run on Windows first: branding rewrites the EXE, cookies would be lost, a company proxy may need `NODE_EXTRA_CA_CERTS` |
| 2026-11-19: window packages in `devDependencies` | [electron-vite](https://electron-vite.org/guide/dependency-handling) | ADOPT | The archive fell from 187 MB to 16 MB; the measure is a Linux pack |
| 2026-11-19: `winget upgrade` and unknown versions | [winget upgrade](https://learn.microsoft.com/en-us/windows/package-manager/winget/upgrade) | ADOPT `--include-unknown`; REJECT a second update poller | Without it a package of unknown version is never offered, and an update that changed nothing looked done |
| 2026-11-19: start at sign-in | [getLoginItemSettings](https://www.electronjs.org/docs/latest/api/app) | ADOPT an argument of our own | `wasOpenedAtLogin` exists on macOS only |
| 2026-11-20: npm 12 and install scripts | [npm 12](https://github.blog/changelog/2026-06-24-upcoming-breaking-changes-for-npm-v12/), [approve-scripts](https://docs.npmjs.com/cli/v12/commands/npm-approve-scripts), [npm run](https://unpkg.com/npm@12.0.2/docs/output/commands/npm-run.html) | ADOPT | Scripts named in `allowScripts`; our own scripts start with the running Node, because npm goes through `cmd.exe` |
| 2026-11-20: text size and weight | [Windows typography](https://learn.microsoft.com/windows/apps/design/signature-experiences/typography), [dark mode](https://designshack.net/articles/typography/dark-mode-typography), [Shoptet](https://designsystem.shoptet.cz/Accessibility/ForDesigners/Typography), [CSS-Tricks](https://css-tricks.com/?p=330342) | ADAPT | 12 px is the floor; Rajdhani runs small, so body is 16 px at weight 500, and headings are bold; fonts are bundled (SIL Open Font License) |
| 2026-11-20: keep drawing under a covering window | [native occlusion](https://chromium.googlesource.com/chromium/src/+/master/docs/windows_native_window_occlusion_tracking.md), [Mozilla 1712854](https://bugzilla.mozilla.org/show_bug.cgi?id=1712854) | ADAPT | The voice timers need it; decoration stands still while the window has no focus |
| 2026-11-20: process priority | [os.setPriority](https://nodejs.org/api/os.html) | ADOPT | The service below normal, the window above while in use, no administrator rights; `FRIDAY_PRIORITY=0` turns it off |
| 2026-11-20: a splash that shows at once | [splash patterns](https://dev.to/nicolalc/slack-gitkraken-discord-electron-loading-screen-tutorial-3k5n), [compile cache](https://nodejs.org/api/module.html#moduleenablecompilecachecachedir) | ADOPT | One inline page without a script; the code cache cuts the later starts |
| 2026-11-21: a stored ETag; a hash for the source zip | GitHub | REJECT both | A stored tag needs the stored body and saves one request; GitHub builds archives on demand, their bytes are not stable |
| 2026-11-29: models for the 16 GB PC | model cards | ADOPT Qwen3.5 4B and 9B, bge-m3; ADAPT large-v3-turbo and the Hinglish Apex ear; REJECT a merge across roles, jina-v3, Nemotron in the default set | No source measured Hindi or Hinglish; a "best" model becomes the default only when it wins the own evaluation |
| 2026-12-05: preference training and LLaMA-Factory | TRL 1.15.0 source; LLaMA-Factory `data/README.md`, `converter.py`, `finetuning_args.py` | ADOPT TRL and the tool as an optional command; REJECT one shared environment and a hash lock for it | It caps transformers, peft and trl below the lock; its version floats on purpose |
| 2026-12-06: CUDA builds of PyTorch | PyTorch wheel indexes | ADAPT `--index <tag> --default-index pypi` for torch alone | With an extra index uv took PyPI's CPU torch or an old llamafactory |
| 2026-12-06: the Moonshine model set | publisher's Hugging Face copy | REJECT the newest folder, ADOPT a cap | The installed package asks for its own set |
| 2026-12-06: processor facts | `Win32_Processor`, `GetLogicalProcessorInformationEx`, `/proc/cpuinfo` | ADOPT | A split into fast and slow cores exists only when Windows says so |
| 2026-12-07: uv as a road to Python | [uv](https://docs.astral.sh/uv/concepts/python-versions/) | ADOPT as the third road | Newest patch into our folder; that it checks a hash was not on the page |
| 2026-12-07: which wheel fits | [wheel names](https://packaging.python.org/en/latest/specifications/binary-distribution-format/) | ADOPT | A lock lists every platform; the hash alone once took a Python 3.10 wheel |
| 2026-12-07: the python.org installer's `.spdx.json` | python.org | ADAPT | Used when published, else the signature |
| 2026-12-07: a crash that says its cause | [Node process](https://nodejs.org/api/process.html) `uncaughtExceptionMonitor` | ADOPT | It keeps the default crash and lets a preload write the reason |
| 2026-12-07: a second home for the wake embedding | Hugging Face `davidscripka/openWakeWord`, its git tree | REJECT | The page lists no model, the tree holds pointers; the first hash is recorded |
| 2026-12-07 and 2026-12-11: one folder and one plan for big wheels | uv | ADOPT | The same file name is the same bytes; uv's own cache is not filled from folders |
| 2026-12-11: ranged HTTP/1.1 or HTTP/2 | unread | REJECT HTTP/2 for big files | One TCP window; several ranged connections fill a fast line |
| 2026-12-11: `pip check` finds a missing dependency | PyPI JSON, PEP 508, PEP 440 | ADOPT the declared set, ADAPT `--dry-run --report`, REJECT a typed name | It is exactly what `pip check` judges, and a typed list goes stale |
| 2026-12-11: keep the CPU ONNX Runtime out | pip, unread | ADOPT `--no-deps` after resolving; REJECT a constraint file and a stand-in package | A constraint cannot exclude a package |
| 2026-12-11: update a Python | winget return codes, unread | ADOPT the two codes; REJECT uv or NuGet for the same series | python.org is already the official source of that series |
| 2026-12-11: reads before `npm ci` | Node | REJECT the built-in `fetch`, ADAPT `node:https` | It takes no proxy and no extra roots without `undici` |
| 2026-12-11: PHP and ExifTool | their own pages | ADOPT one named host for each row; ADAPT SourceForge, limited to its paths | An unknown host stays refused |
| 2026-12-15: signing without a PFX | [CA/Browser Forum](https://cabforum.org/working-groups/code-signing/requirements/), [CSC-31](https://cabforum.org/2025/11/17/ballot-csc-31-maximum-validity-reduction) | ADAPT the optional PFX, REJECT an Azure road | Section 5 |
| 2026-12-15: page scheme with a code cache | [CustomScheme](https://www.electronjs.org/docs/latest/api/structures/custom-scheme) | ADOPT `codeCache`; REJECT caching bytecode ourselves | One flag; the other needs a window without its sandbox |
| 2026-12-16: 7-Zip's "Internal Error" | [7-Zip source](https://github.com/ip7z/7zip) (`LzmaEnc.c`, `LzFindMt.c`, `ErrorMsg.cpp`), electron-builder 26 | ADOPT level 3 as the retry; REJECT another 7-Zip and `store` | Its own supported switch; a foreign binary is unchecked, unpacked it is 800 MB |

| Date | Source | Decision | Reason |
| --- | --- | --- | --- |
| 2026-12-07 | [pypi.org JSON](https://pypi.org/pypi/nvidia-cudnn-cu12/json) and [PEP 691 index](https://pypi.org/simple/nvidia-cudnn-cu12/), sizes measured (cudnn-cu12 JSON 159,529 B, index 115 KB; onnxruntime-gpu JSON 334,639 B, index 237 KB; largest wheel-bearing JSON about 1.1 MB) | ADOPT surfacing the reason and the second index road | every document is far under the 4 MiB cap, so the cap stays (REJECT raising it); a reset or a failed cache write was the hidden cause |
| 2026-12-07 | `pip download` then `pip hash` | REJECT | a hash must come from index metadata; hashing a downloaded file proves nothing |

| Finding | Decision | One reason |
| --- | --- | --- |
| CTranslate2 needs CUDA 12.x ([installation](https://opennmt.net/CTranslate2/installation.html), [PyPI](https://pypi.org/pypi/ctranslate2/json)) | ADOPT one family, CUDA 12 | the ear decides; a 580 driver runs CUDA 12 programs too |
| The cuDNN wheels share their file names ([cu12](https://pypi.org/pypi/nvidia-cudnn-cu12/json), [cu13](https://pypi.org/pypi/nvidia-cudnn-cu13/json)) | REJECT CUDA 13 beside it | until CTranslate2 ships a CUDA 13 build |
| Drivers of 580 and newer and their CUDA builds ([NVIDIA release notes](https://docs.nvidia.com/cuda/cuda-toolkit-release-notes/index.html), [uv](https://raw.githubusercontent.com/astral-sh/uv/main/crates/uv-torch/src/backend.rs)) | ADAPT `cu132` | `cu130` ended at torch 2.14.1; a newer minor only when the driver names it |
| An environment writes the absolute folder of its Python ([launcher](https://raw.githubusercontent.com/python/cpython/3.14/PC/venvlauncher.c)) | ADOPT one step that puts the path right | the folder may be moved or renamed, and gigabytes are not fetched again |
| uv registers its Python in Windows ([environment](https://docs.astral.sh/uv/reference/environment/)) | ADAPT: switched off | an entry would stay behind after a move or an erase |
| Python's own Windows page on the embeddable package ([Python on Windows](https://docs.python.org/3/using/windows.html)) | REJECT it as the base of the environment | `pip` is not supported there; it stays the last fallback |
| `HF_HOME`, `OLLAMA_MODELS`, `PLAYWRIGHT_BROWSERS_PATH` ([Hugging Face](https://huggingface.co/docs/huggingface_hub/package_reference/environment_variables), [Ollama](https://docs.ollama.com/windows)) | ADOPT for what FRIDAY fetches | it lies in the root; what was elsewhere is used there and never removed |

### Tools and runtimes (2026-12-06)

| Item | Verdict | Reason |
| --- | --- | --- |
| Tesseract Hindi data `hin` | ADOPT (already installed) | `scripts/setup-windows.ps1` already installs it next to `eng` (the `Tesseract data best hin` row on a 16 GB PC, else `fast`, both in `config/tool-sources/microsoft-gpu-ai.json`); Doctor reports it as `tool:tesseract-language-pack-hindi-hin`. Nothing duplicated. |
| SQLite CLI `sqlite3` | ADOPT | The `SQLite` row and its portable zip source existed; it is now a default toolkit entry (probe `sqlite3 --version`). |
| `ffprobe` | ADOPT | Ships in the FFmpeg package; the FFmpeg toolkit entry also probes `ffprobe -version` (`probe.also`), and the environment check keeps an `ffprobe` row repaired through FFmpeg. |
| just, hyperfine, qpdf, Tectonic, delta, fzf | ADOPT | GitHub release zip with the release asset `digest`, Install Manager rows from `config/install-extensions.json`. Tectonic downloads its TeX bundle files from the network the first time it runs. |
| ImageMagick (`magick -version`) | ADOPT | Uses the installer of the `ImageMagick` source row; the portable 7z has no published digest. |
| zoxide, sd, curl and wget, OpenSSL, mkcert, Ghostscript (AGPL), scoop and choco, axolotl, torchtune, distilabel | REJECT | Overlap with tools FRIDAY has, a licence FRIDAY keeps out of its install path, or a second package manager and trainer beside the existing ones. |
| llama.cpp draftless speculative decoding `ngram-mod` | ADAPT, off by default | `electron/llama-runtime.cjs` `speculativeDecision` turns it on (`--spec-type ngram-mod`) only from a decode speed measured on this PC with at least a 10 percent gain; a foreign draft model is refused (it does not fit a 6 GB card beside the main model). A model's own draft head: [FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md), Research decisions. |
| 6 GB card note for the unsloth kit | ADAPT | `scripts/setup-training.cjs` prints a note when a card of 6 GB or less plans the brain kit: the display uses part of the video memory. Printed only, nothing is skipped. |

When Unsloth lifts its ceilings (`torch<2.15`, `trl<=1.15`, `transformers<=5.17`), resolve the lock of the brain kit anew.

### Display drivers (2026-12-06)

| Vendor or route | Verdict | Reason |
| --- | --- | --- |
| winget for display drivers | REJECT | winget has no display-driver package for NVIDIA, AMD or Intel. |
| NVIDIA | ADAPT | Floor check, then the silent install of `scripts/ensure-gpu-driver.cjs` on an elevated, open, non-OEM PC; otherwise a notice with the vendor page. |
| AMD | ADAPT | No CUDA, Vulkan needs only the graphics driver; no silent switch is confirmed, so a notice only. |
| Intel (Arc and iGPU) | ADAPT | Same as AMD; the installer flags must be read from `--help` at run time before any later install. |
| OEM or laptop driver | ADOPT (never overwrite) | A PC-maker driver is left alone and the notice points at the maker; a hybrid iGPU plus dGPU PC judges each adapter and reports the discrete one. A brand matches as a whole word of the maker text, and a listed iGPU counts as a laptop only when the PC did not say (a measured no-battery desktop is never OEM-protected); the driver provider is not probed yet, so that branch is unfired. |

### Owner log of 2026-12-13

| Topic | Source | Decision | Reason |
| --- | --- | --- | --- |
| Tesseract installer from the upstream release | [tesseract-ocr/tesseract 5.5.3 assets](https://github.com/tesseract-ocr/tesseract/releases/expanded_assets/5.5.3), [winget manifest](https://github.com/microsoft/winget-pkgs/tree/master/manifests/t/tesseract-ocr/tesseract) | ADOPT | winget `tesseract-ocr.tesseract` first, `UB-Mannheim.TesseractOCR` second; the asset carries a published digest equal to winget's and Scoop's, and that digest is the gate |
| Tesseract signature of the 5.4.0 and 5.5.3 files | the installer's own certificate table | ADAPT | the signing certificate expired on 2023-12-09, before the files were signed, so the signature can never be Valid; the rule stays "published SHA-256 or valid signature" |
| Tesseract data folder | [tesseract.cpp](https://raw.githubusercontent.com/tesseract-ocr/tesseract/main/src/tesseract.cpp) | ADOPT | `--list-langs` lists the `*.traineddata` of the folder it uses; a `TESSDATA_PREFIX` without data lists nothing, so setup stops writing the user variable and clears its own old one |
| Tessdata pinned by commit | [tessdata_best](https://github.com/tesseract-ocr/tessdata_best/commits/main), [tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast/commits/main) | ADOPT | both repositories are frozen; a commit-addressed raw address is immutable and the SHA-256 is pinned |
| Ollama server console windows | [ollama/ollama#18954](https://github.com/ollama/ollama/issues/18954), [libuv process.c](https://github.com/libuv/libuv/blob/v1.x/src/win/process.c) | ADAPT | a detached start has no console, so its GPU-discovery children open windows; FRIDAY starts the server in a hidden console; the upstream fix is open |
| Ollama tray app as the hidden start | [ollama/ollama#18415](https://github.com/ollama/ollama/issues/18415) | REJECT | the desktop app has its own flash bug and adds a tray icon |
| SQLite digest | [sqlite.org download](https://www.sqlite.org/download.html) | ADOPT | the page lists a SHA3-256 per file; Node's `crypto` computes it |
| get-pip bootstrap | [pypa/get-pip](https://github.com/pypa/get-pip) | ADAPT | two hosts agree on the bytes and the git blob; a PyPI-wheel bootstrap is left as a next priority |
| Declined permission prompt | [winget return codes](https://learn.microsoft.com/windows/package-manager/winget/returncodes) | ADOPT | exit code `0x8A15010C` and PowerShell's "canceled by the user" give one line and no second prompt for the same tool |
| Whole-folder update and generated lock files | `scripts/update-root.cjs` | ADAPT | `config/wheelhouse.lock.json` is machine-written like `package-lock.json`: saved in the snapshot, restored to the commit, never merged |

### Node.js upgrade (2026-12-18)

| Finding | Source | Decision |
| --- | --- | --- |
| `winget upgrade` of an MSI package is an uninstall of the old release followed by an install of the new one, and `--uninstall-previous` "depends on the individual package"; the manifest value for `OpenJS.NodeJS.LTS` was not readable here (unverified) | [winget upgrade](https://learn.microsoft.com/en-us/windows/package-manager/winget/upgrade) | REJECT for Node.js and npm: two transactions, so a failure between them leaves no Node.js |
| The Node.js MSI is a WiX major upgrade (`AllowSameVersionUpgrades`, one UpgradeCode), so `msiexec /i` over the old release is the vendor's in-place upgrade | [nodejs `product.wxs`](https://github.com/nodejs/node/blob/main/tools/msvs/msi/nodemsi/product.wxs) | ADOPT: one Windows Installer upgrade of an already checked MSI |
| Windows Installer removes the old product inside the install and rolls back on failure; the exact rollback wording is second-source only | [RemoveExistingProducts](https://learn.microsoft.com/en-us/windows/win32/msi/removeexistingproducts-action), [WiX MajorUpgrade](https://docs.firegiant.com/wix/schema/wxs/majorupgrade/) | ADAPT: rely on the transaction, but still copy the folder aside and ask `node` and `npm` afterwards |
| Exit codes: 1602 user cancelled, 1603 fatal, 1618 another installation running, 1638 other version installed, 1641 and 3010 restart (both success) | [error codes](https://learn.microsoft.com/en-us/windows/win32/msi/error-codes) | ADOPT: 1602 is a declined prompt, 1618 waits and retries |
| `msiexec /qn` shows no UAC prompt and a per-machine package then fails (1925, 1603) unless elevated (vendor and community answers, no Microsoft page) | [Advanced Installer](https://www.advancedinstaller.com/user-guide/qa-silent-install.html) | ADAPT: elevate `msiexec` explicitly (`Start-Process -Verb RunAs`) from a visible window, one prompt |
| Several winget Node ids share `C:\Program Files\nodejs`; install the new one, verify, then remove (non-authoritative write-up) | [write-up](https://claudskills.com/skills/node-winget-collision/SKILL.md), [winget-pkgs issue 151935](https://www.github.com/microsoft/winget-pkgs/issues/151935) | ADAPT as a second opinion only |
| Use the `.msi` for system-wide Windows installs; keep archive installs where untrusted users cannot write | [nodejs.org download](https://nodejs.org/en/download) | ADOPT the MSI for the machine copy; the per-user zip only as the last fallback in the user's own profile |

REJECT: nvm-windows and fnm (a second Node manager that replaces the owner's copy), `winget --uninstall-previous` or a package pin (still two transactions), a per-user Node.js alone (it breaks the install contract of `core/__tests__/clean-install-contract.test.ts`).

### Updates

| Topic | Source | Decision | Reason |
| --- | --- | --- | --- |
| 2026-10-24: a read-only token and conditional requests | [release assets](https://docs.github.com/en/rest/releases/assets), [best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api) | ADOPT both; REJECT `x-poll-interval` | A 304 is free only when it is authorized; FRIDAY asks hours apart |
| 2026-10-24: electron-updater's ways | [AppUpdater](https://www.electron.build/docs/api/electron-updater.Class.AppUpdater), [install options](https://www.electron.build/docs/api/electron-updater.Interface.QuitAndInstallOptions) | ADOPT the background download, ADAPT differential downloads, REJECT install-on-quit and staged rollout | The owner says when it installs, and there is one owner |
| 2026-12-06: the signed storage address, `resolveProxy`, zip extraction | GitHub, Electron, unread | ADOPT ranges and the proxy; REJECT `tar.exe` or PowerShell first | They cannot hold FRIDAY's limits; they stay as checked fallbacks |
| 2026-12-11: anonymous limit and the public pages | [rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), [releases](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases) | ADOPT the gate and the pages; REJECT a token | The owner's decision: GitHub works anonymously |
| 2026-12-11: the archive of a branch and its commit comment | GitHub "Downloading source code archives" | ADOPT; REJECT `git clone`, gh and `Expand-Archive` | They need another tool or guard nothing |
| 2026-12-12: fine-grained permissions, asset digests | [permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens), [digests](https://github.blog/changelog/2025-06-03-releases-now-expose-digests-for-release-assets/) | ADOPT Contents: read and the digest; REJECT attestations | They need gh or a Sigstore client and a login |
| 2026-12-12: own update engine | [electron-updater](https://www.electron.build/docs/features/auto-update) | ADAPT | It already has block maps, signer checks and the portable swap |
| 2026-12-12: joining two histories | `git merge`, `git rebase` | ADOPT with `--abort` | It restores the state before; no reset, no stash |
| 2026-12-12: portable launcher options | electron-builder, unread | REJECT for now | A Windows run must first measure the extraction |
| 2026-12-15: an authorized check for `update:root` | [best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api) | REJECT | It reads anonymously, and the newest commit is asked at every run anyway |

| Topic | Verdict | Reason |
| --- | --- | --- |
| `git fetch` then `git merge --ff-only` for the folder | ADOPT | git-merge: fast-forward only, non-zero exit when not a descendant, stops when local edits overlap; the two explicit steps let the script record the fetched commit first |
| `git rebase --autostash`, `git stash` as the strategy | REJECT | git-rebase: autostash can leave non-trivial conflicts and rewrites commits; a stash is easy to forget |
| `assume-unchanged` / `skip-worktree` to hide local edits | REJECT | git-update-index: "does not work as expected", edits can be silently missed |
| `gh repo sync` | REJECT | syncs a remote fork, not this folder; needs a login (not checked on an official page) |
| Zip archive of a commit | ADAPT, only without `.git`, already the in-app source update | archives have no published checksum; a commit-id archive keeps its contents |
| One JSON record plus an exclusive-create lock with a heartbeat | ADOPT | `electron/update-record.cjs`: record of the last 10 updates, pid and heartbeat, takeover of a dead or silent holder (ten minutes) |
| `build-info.json` with commit, dirty flag and build id; compare with git HEAD at start | ADOPT | the only way to tell two builds of one version apart without touching the version authority |
| A local branch the assistant commits its own edits to | ADAPT | `npm run update:root --keep-local` supports edits that are already there (patch and byte copies are saved first); the app never commits anything by itself |
| Same-version rebuild through electron-updater (`allowDowngrade`) | REJECT | allowDowngrade installs lower versions from any channel; the local Setup EXE and the build id do the job |
| Reboot-delayed replacement of a running app (`MOVEFILE_DELAY_UNTIL_REBOOT`) | REJECT | MoveFileEx: needs admin, the result is not reported; close FRIDAY, then install |
| NSIS `/S` semantics, same-version overwrite by NSIS, equal-version differential download, OneDrive behaviour, submodules, the exact "untracked files would be overwritten" text | UNVERIFIED | no official page could be read; test on the owner's PC |

| Topic | Source | Decision | Reason |
| --- | --- | --- | --- |
| Rollback of an interrupted update | [SQLite atomic commit](https://www.sqlite.org/atomiccommit.html) | ADOPT | roll a hot journal back only while no other process holds the lock |
| Windows names in an archive | [Naming a file](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file) | ADOPT | reserved characters, a colon (stream), trailing space or dot and case twins are refused; the real main archive has none |
| Member integrity | [APPNOTE 4.4.7](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT), [zlib.crc32](https://nodejs.org/api/zlib.html) | ADOPT | CRC-32 against the central directory (bit 3 leaves the local header at 0) |
| Files the source no longer has | [rsync --delete, --backup-dir](https://download.samba.org/pub/rsync/rsync.1) | ADAPT | moved aside into `removed/`, never deleted; Undo returns them; `--keep-extra` opts out |
| Newest stable packages after an update | [npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci), [npm update](https://docs.npmjs.com/cli/v11/commands/npm-update) | ADAPT | the clean install is frozen; a folder with no `.git` takes the newest inside the ranges first, a checkout keeps its committed lock |
| Minimum release age | [npm min-release-age](https://dev.classmethod.jp/articles/npm-v11-min-release-age/), [Renovate](https://docs.renovatebot.com/key-concepts/minimum-release-age/) | REJECT | the owner's order is the newest of everything; integrity hashes stay checked; an optional `FRIDAY_MIN_RELEASE_AGE_DAYS` is not built |
| Python packages inside the update | [pip secure installs](https://pip.pypa.io/en/stable/topics/secure-installs/) | ADAPT | no pip run in the update (the kernel may hold the venv); `setup-python` upgrades once per run with hashes |
| Build inputs beyond the package lock | [npm ci](https://docs.npmjs.com/cli/v10/commands/npm-ci) | ADOPT | content hashes per derived artifact: py, packs, python pins and the Electron pin |
| Local build equals the in-app update file | [electron-builder auto update](https://www.electron.build/auto-update) | REJECT | the installed app reads the release assets; the local installer is proven by `verify-update-path.cjs`, not swapped in |
| CRLF of Windows scripts in the archive | [git archive](https://git-scm.com/docs/git-archive) | ADAPT | the archive carries `.gitattributes` CRLF for `.ps1`, `.cmd`, `.nsh`; the engine keeps it and checks it before step 7 |
| Long paths during extract and copy | [Node path.cc](https://raw.githubusercontent.com/nodejs/node/main/src/path.cc), [MAX_PATH](https://learn.microsoft.com/en-us/windows/win32/fileio/maximum-file-path-limitation) | REJECT | Node already adds the `\\?\` namespace to every fs call; only a path over the guard length gets a notice |
| Integrity of the main archive | [GitHub archive stability](https://blog.github.com/open-source/git/update-on-the-future-stability-of-source-code-archives-and-hashes/) | ADAPT | no published digest; download by commit sha so the bytes are fixed, then the entry checks above |
| Held files during the merge | [Restart Manager](https://learn.microsoft.com/en-us/windows/win32/rstmgr/restart-manager-portal), [Git for Windows](https://raw.githubusercontent.com/git-for-windows/git/main/compat/mingw.c) | ADAPT | bounded back-off and a read-only list of the programs that run from the folder; Restart Manager itself is next |
| Ollama pulls in parallel | [ollama server/download.go](https://raw.githubusercontent.com/ollama/ollama/main/server/download.go) | REJECT | 16 parts per blob already fill the line; under 2 minutes to gain |
| Hiding a detached helper | [libuv process.c](https://raw.githubusercontent.com/libuv/libuv/v1.x/src/win/process.c) | REJECT | `DETACHED_PROCESS` makes `CREATE_NO_WINDOW` void; a Windows test is needed first |
| Low free disk | `scripts/setup-windows.ps1`, `electron/setup-plan.cjs` | ADAPT | a stop below 8 GB before any download, the smaller plan from 8 to 25 GB, a per-pull check afterwards |
| Tuning kit by default | the owner's rule | ADOPT | stays capability-driven, last and `later`; `FRIDAY_SETUP_TRAINING=0` leaves it out |

### Names and networks (2026-12-14)

| Finding | Source (read 2026-12-14) | Decision | Reason |
| --- | --- | --- | --- |
| `dns.lookup` is `getaddrinfo`; `ENOTFOUND` also means "the lookup failed for another reason" | [Node dns](https://nodejs.org/api/dns.html) | ADOPT | a lookup the way npm does it is the right readiness test; `nslookup` is not |
| npm does not retry `ENOTFOUND` | [make-fetch-happen remote.js](https://raw.githubusercontent.com/npm/make-fetch-happen/main/lib/remote.js) | ADOPT | the retry has to be FRIDAY's own, around `npm ci` |
| npm defaults: 2 retries, 10 s first wait; `prefer-offline` | [npm config](https://docs.npmjs.com/cli/v12/using-npm/config) | ADAPT | 4 retries, 1 s first wait, cache first; they help resets and timeouts, not names |
| `WebExceptionStatus.NameResolutionFailure` is a DNS fault, not a closed route | [WebExceptionStatus](https://learn.microsoft.com/en-us/dotnet/api/system.net.webexceptionstatus) | ADOPT | the PC check tells names from timeouts |
| NCSI: probes in parallel, either wins, DNS failure and HTTP failure are separate, a false negative is corrected | [NCSI overview](https://learn.microsoft.com/en-us/windows-server/networking/ncsi/ncsi-overview) | ADAPT | the design lesson (re-probe, never keep a negative), not msftconnecttest as the judge |
| `ipconfig /flushdns` discards negative cache entries | [ipconfig](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/ipconfig) | ADAPT | tried once without elevation; whether it needs rights on Windows 11 is unverified |
| `ipv4first` only reorders results | [Node dns](https://nodejs.org/api/dns.html), [Node CLI](https://nodejs.org/api/cli.html) | ADAPT | only on a retry after the IPv4-only question answered; never a global default (DNS64 networks need AAAA) |
| Public resolvers over plain UDP 53 as an automatic fallback | none | REJECT | hotspots and offices block or redirect it, and it leaks every name |
| DNS-over-HTTPS to a fixed list of public toolchain hosts | [RFC 8484](https://www.rfc-editor.org/rfc/rfc8484), [Cloudflare](https://developers.cloudflare.com/1.1.1.1/encryption/dns-over-https/make-api-requests/dns-json/), [Google](https://developers.google.com/speed/public-dns/docs/doh/json) | REJECT for now | moves name lookups to a third party and needs a pinned address with SNI; the owner decides |
| Patching DNS or proxies inside npm, pip or Electron | none | REJECT | fragile, wide blast radius |
| npm ignores the Windows system proxy; a stale proxy value breaks installs | [npm config](https://docs.npmjs.com/cli/v12/using-npm/config), [Node env proxy](https://nodejs.org/docs/latest-v26.x/api/http.html) | ADAPT | the system proxy is exported only after a connection test |

### Dependency records

What FRIDAY brings from outside, or decided against. Versions, sizes and digests are read when a tool is installed; a size here is the last one read. A copyleft part is installed on demand, runs as a separate program or an optional import, and is never in the EXE. Optional model candidates come only with `FRIDAY_SETUP_CANDIDATES=1`, file by file with size and SHA-256, never with a script or a pickle file.

| Item | Source and licence | Verdict | Reason | Kind and size |
| --- | --- | --- | --- | --- |
| Qwen3.5-4B Q4_K_M and mmproj (`ggml-org/Qwen3.5-4B-GGUF`) | Hugging Face, Apache-2.0 | ADOPT | the fast-model candidate, same runner as today | installed on demand, about 3.4 GB |
| Qwen3-Embedding-0.6B and Qwen3-Reranker-0.6B | Hugging Face `Qwen/`, Apache-2.0 | ADAPT | weights for a separate optional torch process (no GGUF exists) | installed on demand, 1.2 GB each |
| Qwen3-ASR-0.6B | Hugging Face `Qwen/`, Apache-2.0 | ADAPT | speech candidate for the own evaluation; torch runner, not the live ear | installed on demand, about 1.9 GB |
| `moorlee/qwen3-asr-0.6b-hinglish` | Hugging Face, Apache-2.0 | ADAPT | Hinglish fine-tune of the same model; the card's error rates are unreproduced | installed on demand, about 1.6 GB |
| `maya-research/maya-transcribe` (weights only) | Hugging Face, Apache-2.0 | ADAPT | weights only; its `transcribe.py` is untrusted code and is not fetched | installed on demand, about 1.6 GB |
| `nikh360pro/capsbro-hinglish-ct2` | Hugging Face, Apache-2.0 | ADOPT | CTranslate2 runner FRIDAY already has | installed on demand, about 1.6 GB |
| `istupakov/parakeet-tdt-0.6b-v2-onnx` | Hugging Face, CC-BY-4.0 | ADOPT | ONNX Runtime ear FRIDAY already runs (English only) | installed on demand, about 0.66 GB |
| Nemotron streaming ear (`soniqo/Nemotron-3.5-ASR-Streaming-Multilingual-0.6B-ONNX-INT8`) | Hugging Face, licence "other" (custom text) | ADAPT | read the licence before any use; optional download only, never bundled, never the default | installed on demand, about 0.75 GB |
| `Indus-Labs/indus-pocket-tts` (weights only) | Hugging Face, weights CC-BY-4.0 | ADAPT | Hindi and Hinglish voice candidate; weights only, its code needs torch and is not fetched | installed on demand, about 0.44 GB |
| `ai4bharat/IndicF5` | Hugging Face, MIT, gated | REJECT | gated download needs an account; torch only | not fetched |
| `Turtlemint-India/Hindi_Text_To_Speech` | Hugging Face, CC-BY-4.0 | REJECT | 10.7 GB of pickle (`.pt`) files | not fetched |
| Pipecat and LiveKit as controllers | upstream repositories | REJECT | a second voice controller beside FRIDAY's own; the single-owner local-first path stays | not installed |
| Axolotl beside Unsloth | upstream repository | REJECT | two trainers in one stack; Unsloth is the one (Axolotl is not recommended on native Windows) | not installed |
| vLLM | upstream docs | REJECT | does not run natively on Windows (WSL2 only) | not installed |
| argilla, dvc, mergekit | PyPI, Apache-2.0 and LGPL-3.0 (mergekit) | REJECT | not in the setup environments: argilla is stale, dvc optional, mergekit is LGPL | not installed |
| Training kit: Lite kit (jiwer, ctranslate2, gguf) on every PC and Full kit (three `uv` environments: brain, voice, memory) under `training\envs` | PyPI and the PyTorch `cu126` index, mostly Apache-2.0/MIT | ADOPT | isolates the older caps Unsloth forces; hash-locked files are generated caches (regenerated at build time); Full kit only on NVIDIA from 6 GB with 60 GB free | Lite about 150 MB (estimate); Full installed by default on that hardware, about 12 GB (estimate; torch `cu126` wheel 2.62 GB) |
| `unsloth-zoo` (LGPL) | PyPI | ADAPT | required by Unsloth; installed on demand into the brain environment only, never bundled | installed on demand, small |
| KoboldCpp | GitHub `LostRuins/koboldcpp` release | ADOPT | newest official release, read at run time; digest from the release | installed on demand, 659,164,749 bytes |
| llama.cpp: CUDA 13.5 build and cudart-13.5, Vulkan, ROCm, SYCL, OpenVINO, OpenCL and ARM64 builds (14 Windows assets) | GitHub `ggml-org/llama.cpp` release, MIT | ADOPT | the newest official build, digests read from the release at run time; CUDA 13.5 on driver 580 or newer, else CUDA 12.4 | installed, 227 MB and 426 MB CUDA 13.5 zips; CPU zip 25 MB |

| Item | Source and licence | Verdict | Reason | Kind and size |
| --- | --- | --- | --- | --- |
| llama.cpp and Ollama | GitHub `ggml-org/llama.cpp`, MIT; `ollama/ollama`, MIT | ADOPT | newest official builds, resolved at run time; no age rule | installed |
| Playwright and its Chromium headless shell | PyPI and `cdn.playwright.dev`, Apache-2.0 | ADAPT | browser tool for the agent; the installed Edge channel is used while it works | optional, about 281 MB |
| yt-dlp | GitHub `yt-dlp/yt-dlp` release, Unlicense | ADOPT | media download tool; SHA-256 from the vendor sums file | optional, 23.6 MB |
| ExifTool | `exiftool.org`, Perl Artistic or GPL | ADOPT | file metadata; the zip is the author's SourceForge file that exiftool.org links to, checked against the SHA-256 list on exiftool.org (checked 2026-12-11) | optional, about 11 MB |
| LibreOffice | `download.documentfoundation.org`, MPL-2.0 | ADOPT | office file conversion; size and SHA-256 from the vendor | fit-gated (8 GB, 15 GB), about 376 MB |
| Vulkan SDK | LunarG rolling URL, Apache-2.0 | ADAPT | GPU developer SDK, dropped from setup (llama.cpp's Vulkan build needs only the driver); digest from the vendor feed at install time, silent flags UNVERIFIED | Install Manager row, not part of setup, about 303 MB |
| CUDA Toolkit | NVIDIA, NVIDIA EULA | ADAPT | Install Manager row, dropped from setup (nothing runs nvcc); runtime libraries come from pip, so the toolkit is not needed to run; stays unpinned (`officialOnly`: official host only, no mirror) | Install Manager row, about 3.5 GB; installer hash not pinned |
| Noto Sans Devanagari | `notofonts/devanagari`, OFL-1.1 | ADAPT | clean Devanagari text in the app and on a screen; no vendor digest: installs only with a named publisher, first-seen SHA-256 kept with a notice; copied for the current user only (`%LOCALAPPDATA%\Microsoft\Windows\Fonts` plus an HKCU registration, never machine-wide) and skipped when Nirmala UI exists | built-in Install Manager row, 19.7 MB |
| fd and bat | GitHub `sharkdp/fd`, `sharkdp/bat`, MIT or Apache-2.0 | ADOPT | fast file finder and viewer; digest from the release asset at install time | installed, 1.6 MB and 3.6 MB |
| scrcpy | GitHub `Genymobile/scrcpy` release, Apache-2.0 | ADOPT | optional Android phone mirror and control; digest from the release asset (the project doc lists the same SHA-256, read 2026-12-06), unpacked under the FRIDAY folder | optional, about 11 MB |
| Android Platform Tools (adb) | Google, Apache-2.0 | ADOPT | device tools for the agent; the vendor publishes no SHA-256, so winget is the only road | installed, 8.2 MB |
| aria2 | GitHub `aria2/aria2`, GPL-2.0 | ADAPT | optional download accelerator behind the one downloader (no torrent, metalink, DHT or config file, one try); separate process, on demand only; no vendor digest: installs only with a named publisher, first-seen SHA-256 kept with a notice | on demand, about 2 MB |
| eSpeak NG | GitHub `espeak-ng/espeak-ng`, GPL-3.0 | ADAPT | offline speech fallback and phonemes; separate process, on demand only; no vendor digest: installs only with a named publisher, first-seen SHA-256 kept with a notice | on demand, about 25 MB |
| `espeak-ng-data` (data files) | Hugging Face, GPL-3.0-or-later | ADAPT | the Kokoro voices read it; optional GPL-3 data job fetched by setup next to the Kokoro weights (`FRIDAY_PREFETCH_ESPEAK=0` turns it off), unpacked by `scripts/unpack-data-archive.py` (standard library, safe extraction), never bundled | optional, 7.25 MB |
| Tesseract (newest installer that exists; a tag alone is not enough) | `github.com/tesseract-ocr/tesseract`, Apache-2.0 | ADAPT | 5.5.x installers live in the upstream release with a published GitHub digest (the gate: the UB Mannheim certificate expired 2023-12-09, before they were signed); the resolver takes the newest installer that exists | installed, about 50 MB |
| MinGit | GitHub `git-for-windows`, GPL-2.0 | ADOPT | portable Git fallback, also used by setup when no Git can be installed (`gitFallback`, a separate process, never linked); digest from the GitHub asset, npmmirror and a FRIDAY release copy as other roads | installed, 52.7 MB |
| Temurin JDK zip | Adoptium, GPL-2.0 with Classpath exception | ADOPT | portable Java; hash from the Adoptium API; the Tsinghua mirror is a second road (replaces the Huawei Cloud one), checked against the same hash | installed, 205 MB |
| pdfplumber and pypdfium2 | PyPI, MIT and Apache-2.0 or BSD-3 | ADOPT | the default PDF reading path, no copyleft | installed, small wheels |
| PyMuPDF (`pymupdf`) | PyPI, AGPL-3.0 | ADAPT | moved from default to on demand: only PDF merge, split and the scanned-page render need it | on demand, from `kernel/requirements-ondemand.txt` |
| `sherpa-onnx` (with `sherpa-onnx-core` 2.0.4) | PyPI, Apache-2.0 | ADAPT | runs the Kokoro voices; setup installs it with the voice runtimes, FRIDAY works without it | installed by setup, wheel about 17 MB core |
| `pymicro-wakeword` | PyPI, Apache-2.0 | ADOPT | the "Friday" wake runtime, no torch; the wake model itself is a next priority | installed, 1.9 MB wheel |
| `indic-transliteration` and `indic-num2words` | PyPI, MIT and Apache-2.0 | ADOPT | Roman Hinglish to Devanagari and digits to Hindi words in the speech front end | installed, small pure Python |
| `sounddevice` 0.5.6 or newer | PyPI, MIT | ADOPT | microphone and speaker access with a PortAudio-bundled win_amd64 wheel; optional at runtime | installed, 1.0 MB wheel |
| `rapidocr` 3.10.0 or newer (with `opencv-python-headless`, `pyclipper`, `Shapely`, `omegaconf`) | PyPI, Apache-2.0 (the dependencies are Apache-2.0, MIT and BSD) | ADAPT | Hindi OCR fallback: PP-OCR ONNX models run on the onnxruntime already installed, no torch; optional at runtime; the dependency set is larger than the wheel | installed, 27 MB wheel with the models inside (dependencies not summed) |
| `markitdown` 0.1.9 or newer (with `magika`) | PyPI, MIT (`magika`: Apache-2.0) | ADAPT | Office, HTML and PDF files to Markdown; the base install only, converters that need more packages stay off; `magika` runs on the onnxruntime; optional at runtime | installed, 90 KB wheel |
| `tessdata_best` `hin` and `eng` (revision `e12c65a9`) | GitHub `tesseract-ocr/tessdata_best`, Apache-2.0 | ADOPT | better Hindi and English OCR data than `tessdata_fast`, used on a PC with 15 GB of RAM or more; commit and digest resolved at run time (tree listing), `config/toolchain-versions.json` keeps only the choice | installed, 11.9 MB and 15.4 MB |
| Python standalone, series from `scripts/python-fit.cjs` (release and digest resolved at run time) | GitHub `astral-sh/python-build-standalone`, PSF-2.0 | ADOPT | the interpreter of the training kit when no matching Python is found (`UV_PYTHON`, FRIDAY Python, `uv` search come first); release and digest resolved at run time from the GitHub asset (`electron/python-bootstrap.cjs`) | installed on demand, 46.5 MB |
| Lekhani Hindi (`udgamlabs/Lekhani`) | Hugging Face, Apache-2.0 | ADAPT | transliteration data and rules (no pip package); commit and SHA-256 resolved at run time | installed with the voice packs, about 1 MB |
| Kokoro-82M ONNX (`onnx-community/Kokoro-82M-v1.0-ONNX`) | Hugging Face, Apache-2.0 | ADOPT | second voice of the chain through sherpa-onnx; q8f16 or fp16 by tier | installed, 88 MB or 165 MB |
| FRIDAY Voice Live: `btxev3/pocket-tts-onnx`, the int8 ONNX export of `Thanushttk/pocket-tts-multilingual`, a fine-tune of [Pocket TTS](https://huggingface.co/kyutai/pocket-tts) by Kyutai (2026-12-26) | Hugging Face, [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/); converted by its publisher, used unchanged | ADOPT | the first local voice, spoken while it is being made; runs on the ONNX Runtime already here, no torch. The credit text: [FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md) | installed by the voice models step, 146 MB, never in the EXE |
| `kernel/voices/` (FRIDAY's own voice and her sisters) | made with VoxCPM2 from written descriptions, no recording of a person | ADOPT | ships with FRIDAY | packed, small |
| FRIDAY Voice Designer: `openbmb/VoxCPM2` and the `voxcpm` package (2026-12-26) | Hugging Face and PyPI, Apache-2.0 | ADAPT | makes a new voice from words; needs PyTorch, so it has an environment of its own and nothing else depends on it | optional, about 7 GB down and 14 GB of disk, 16 GB of RAM |
| FRIDAY Speaker: `Wespeaker/wespeaker-ecapa-tdnn512-LM` (2026-12-26) | Hugging Face, CC-BY-4.0 | ADOPT | tells the owner's voice from another; it never approves anything | installed by the voice models step, 25 MB |
| `onnxruntime-genai` (the ONNX runner, 2026-12-27) | PyPI, MIT | ADAPT | chat folders in ONNX, which llama.cpp and Ollama cannot open | optional, from the Install Manager |
| Supertonic 3 voice | Hugging Face, OpenRAIL-M (use-restricted) | ADAPT | the voice behind FRIDAY Voice Live, and the voices F1 to F5, M1 and M2; accepted for the single private owner, the licence file travels with the weights, never bundled in the EXE | installed on demand by the voice models step |
| `abhayhadez/anchor-hinglish-apex-ct2` | Hugging Face, Apache-2.0 | ADAPT | Hinglish ear installed only from this pinned community conversion on Hugging Face; quality unmeasured until the A/B check | installed, about 818 MB |
| Lite tuning kit lock: `jiwer`, `ctranslate2`, `gguf` | PyPI, Apache-2.0, MIT and MIT | ADOPT | small kit for error rates, GGUF and CTranslate2 files on every PC, no torch | installed, about 150 MB (estimate) |

The licence of Supertonic 3 restricts uses; it was accepted for the one private owner.

## 11. Open points

What no run on Windows has shown yet: an in-app update from the real repository, a private one, a rollback, a Setup cut in the middle, an adopted or linked folder, a file an antivirus holds; the diverged Git route; signing and SmartScreen; the driver install and its UAC prompt; the Node.js helper window; ARM64, two cards, AMD and Intel cards; a real slow line, a stale proxy, a hotspot; Windows PowerShell 5.1 and an old console host; a real training run. Speeds, memory factors and time limits are starting values. The hosted jobs that changed after 2026-12-16 are in [FRIDAY_STATE.md](../FRIDAY_STATE.md).

Not built, or known and left:

- **Drivers and cards.** The CUDA libraries for speech ask compute capability 7.5; whether 6.1 (Pascal, Volta) works was not checked (the owner decides). Not checked either: the Visual C++ runtime of ARM64, chromadb without AVX, the Vite build on 8 GB, a folder path with `&` in CMD.
- **Setup's own Ollama install** checks that a signature is valid, not whose it is; Doctor's updater demands `Ollama Inc.`. GPT4All's expected signer `Nomic` was never held against a real installer.
- **A runner download that failed for a passing reason** counts as failed until a newer release or `FRIDAY_FORCE=1`.
- **cudart.** The board shows no row while a stale zip is fetched anew; the Install Manager keeps its zip; a marker without recorded hashes is proved by the health check alone.
- **The plan** does not yet say 0 bytes when a GPU ONNX Runtime is put back from disk (`onnxruntimeVersions` is not passed on), and the app's own restore opens no GPU session.
- **The GGUF converter** runs without `-B`, and `kernel/finetune_lora.py` refuses a `__pycache__` beside it, so a second conversion may be refused.
- **Byte counts** leave out winget, npm and the Electron download, so "downloaded" can read low.
- **Updates.** Setup asks before an older version goes over a newer one, but not in its own `--updated` run: there the app's updater refuses it first; a hand-installed FRIDAY has no earlier program to go back to at its first update; Restart Manager is not used for held files; Setup's progress is not shown while FRIDAY is closed.
- **Not built on purpose:** a base Python in the EXE (a large pack that changes a verified road), one folder for the packed Node and the Install Manager's, DNS over HTTPS (the owner decides), a waiting time for new releases, a per-step parallel fetch of kits and models.
