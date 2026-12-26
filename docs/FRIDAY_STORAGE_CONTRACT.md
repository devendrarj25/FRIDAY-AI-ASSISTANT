# FRIDAY — Storage, Installation, Update & Uninstall Contract (v1.3.5.7)

💾 **What this document is.** The contract for the one disk root: where FRIDAY keeps what, what Setup, update, rollback and uninstall may replace or delete, and what they must never touch. It is written for contributors who change an installer, an updater or anything that writes to disk, and for the owner who wants to know what happens to his data. Pack steps: [INSTALL.md](../INSTALL.md). Stable versus Test in the running app: [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md). Layout and drift detectors: [FRIDAY_ARCHITECTURE_BASELINE.md](FRIDAY_ARCHITECTURE_BASELINE.md). Status lines say what ran: "UNVERIFIED" means no Windows run exists, and current facts are in [FRIDAY_STATE.md](../FRIDAY_STATE.md).

**The guarantees in one place** (each is detailed and tested below):

- **One table decides.** `PATHS` in `electron/friday-contract.cjs` gives every place in the root exactly one class: whose it is, what it is for, what each phase does with it. Setup, update, packing, uninstall, Git, the service and FRIDAY's own answers read it (the map in section 2, the rules in section 4a).
- The root is the folder the owner chose or in which he runs the CMD commands. Its name and place can be anything. All its folders exist after the first step of setup, and `FRIDAY-FOLDERS.txt` in it says in plain words what lies where.
- `<root>\App` is the only program folder. An update or reinstall replaces it wholesale. In a root that is also the source folder an update also replaces FRIDAY's own files, and only those.
- User data under `<FRIDAY_ROOT>` is never destroyed by install, update, rollback or an app-only uninstall (sections 1 and 3).
- A rollback deletes nothing: each current folder is moved to `<root>/backup/rolled-back/<stamp>/` before the backup copy is swapped in (section 3).
- Keep data is the default of every uninstall. A silent `/S` uninstall always keeps data. Deleting data needs a ticked box, and the whole folder goes only for a root FRIDAY made or proved, after its own confirmation (section 4).
- FRIDAY Test has its own program folder (`<root>\TestApp`) and profile (`<root>\profiles\test`), never erases, and is left alone by FRIDAY's Delete all (sections 2 and 4).
- Verified by the owner on Windows on 2026-12-15: installing, uninstalling with keep data, and uninstalling with erase all data. Everything else marked UNVERIFIED below stays unverified until he runs it.

**Contents**

- [1. `FRIDAY_ROOT`](#1-friday_root)
- [2. What lives under the root](#2-what-lives-under-the-root)
- [3. Update backup / rollback](#3-update-backup--rollback)
- [4. Uninstall](#4-uninstall)
- [4a. Who owns each folder (`PATHS` in `electron/friday-contract.cjs`)](#4a-who-owns-each-folder-paths-in-electronfriday-contractcjs)
- [4b. What each phase does with each place](#4b-what-each-phase-does-with-each-place)
- [5. Layout boundary](#5-layout-boundary)
- [5a. Durable stored state](#5a-durable-stored-state)
- [6. Logical records](#6-logical-records)

## 1. `FRIDAY_ROOT`

### Finding the root

The app finds it in this order (`resolveWorkspaceRoot` in `electron/main.cjs`, applied by `electron/friday-paths.cjs`): `FRIDAY_WORKSPACE_ROOT`; the folder the program itself lives in (`<root>\App\FRIDAY.exe`), or the one the owner moved its data to from there (`system/root-move.json`); `HKCU\Software\FRIDAY\WorkspacePath`; the pointer in FRIDAY's settings; none, and the first run asks. No folder is ever invented. Setup, Doctor and the build (`scripts/friday-root.cjs`) take the folder CMD was opened in before any saved pointer and write it down. The service gets the root as `FRIDAY_ROOT` and the profile as `FRIDAY_PROFILE`, and `kernel/paths.py` is its one place that finds folders. Persistent data is not stored in AppData, IndexedDB, or `process.cwd()`.

When that root is also the source folder, `kernel/` (FastAPI `main.py` + `requirements.txt`) and `src/` (renderer `routes/` + `lib/friday`) stay as source trees. They are not data aliases of `backend` / `frontend`. `ensureStructure` restores them if they were already renamed, then makes every folder with "made" in the map of section 2 beside them, through no link and without renaming anything new. `scripts/setup-python.cjs` uses `resolveKernelSource` so `npm run build:win` still finds `requirements.txt` if a rename cannot run. Pack from a clone that is not the installed FRIDAY data root when you can. Walkthrough: [INSTALL.md](../INSTALL.md).

Setup `$INSTDIR` is `<chosen root>\App`. Normal upgrade replaces `App` wholesale. User folders beside it stay.

### Where Setup takes the root from

_Status and evidence: `installer/build/installer.nsh`; Linux tests only, UNVERIFIED on Windows._

In order: a real `/D=`, then the build folder found by walking up from the folder Setup runs in (`<X>\installer\installers\<version>\` or `<X>\release\`; `X` is the folder holding `scripts\build-windows.cmd` or `installer\manifests\local-build.json`; the registry key is not needed), then `HKCU\Software\FRIDAY\WorkspacePath`, then the default `%USERPROFILE%\FRIDAY-AI-ASSISTANT`. A drive-root `EXEDIR` never becomes the build folder. A remembered folder that is missing while its drive is present is skipped in a silent run (the next source decides) and noted in the wizard; a FRIDAY folder that holds the program but carries no ownership mark asks `Keep using it?`. A fresh PC (Setup downloaded alone, no checkout and no CMD folder) gets the default `<profile>\FRIDAY-AI-ASSISTANT`, the one default name (`FRIDAY_DEFAULT_ROOT_NAME` in `installer.nsh`); an existing install keeps its recorded `WorkspacePath` and is never renamed or moved. The default: it is validated, created at install, the program goes to `<root>\App` and `WorkspacePath` is written. A built folder is adopted as it is (nothing is deleted or re-created). An update keeps the registered root; the portable EXE keeps its own data folder and never writes the registry. The first step of setup and every start of the app make the folders marked "made" in section 2, also the empty ones, and only add what is missing; Setup itself makes the top ones. The bundled runtime packs unpack lazily under `<root>\runtime` and are replaced on update; an unpack lock expires when its process is gone or after 10 minutes, and leftover `.partial-*` folders are removed. The app reads `WorkspacePath` three ways (a UTF-8 console `reg query`, PowerShell Base64, the plain query) under one wait of about 5 seconds, so a Hindi or accented Windows user name survives (UNVERIFIED with a real Hindi user name). The storage janitor (`cleanTemporary`) empties the scratch folders and never removes a folder of the map.

### One rule for the folder name

_Status and evidence: unit tests only, unverified on Windows._

The name and depth of the FRIDAY folder never matter: `FRIDAY`, `FRIDAY-AI-ASSISTANT`, `my friday`, a Unicode name or a nested path all work. The root is found by where things are, in this order: `/D=` or `FRIDAY_WORKSPACE_ROOT`, the folder CMD was opened in (found from where `scripts\` lives, so the zip's top folder name, such as `FRIDAY-AI-ASSISTANT-main`, is irrelevant), the recorded pointer, then the default above. A CMD folder is refused only for its place (a drive root, a network share, `<drive>:\Program Files`, `<drive>:\Windows`, the `ProgramFiles` and `SystemRoot` folders, or any `node_modules`), never for a parent folder that happens to be called `Windows`. The first run states which folder is the root and why (`cmd-folder` or the default).

### Folder rules

One validation (`FridayValidateRoot`) serves the wizard page and a silent `/S /D=` run. Refused: UNC, device and relative paths, forward slashes, a drive root, a shell folder itself (Desktop, Documents, Downloads, Pictures, Music, Videos, OneDrive, ProgramData, Public, the user profile, Program Files, Windows), a drive that is not local, a path over 120 characters, and a folder that is, holds or lies inside FRIDAY's own app folders (`%APPDATA%\FRIDAY`, `%APPDATA%\FRIDAY Test`, `%LOCALAPPDATA%\FRIDAY`, `%LOCALAPPDATA%\FRIDAY Test`, `%LOCALAPPDATA%\Programs\FRIDAY`, `friday-cache`, `friday-updater`, `%TEMP%\friday-bootstrap`). A OneDrive folder only warns (the check also reads `%OneDrive%`, `%OneDriveCommercial%` and `%OneDriveConsumer%`). An empty `/D=` ends a silent Setup with `Please choose a folder.` and exit code 2. `/D=` or `/d=` anywhere in Setup's parameters, either case, even inside quotes, is checked exactly like a plain `/D=`. A silent refusal exits with code 2 and removes only the empty folders this same run created (creation time after the Setup process started, read with `GetProcessTimes` and `GetFileTime` without following a link; nothing is removed when Windows cannot tell), never a pre-existing folder such as an empty Music folder. An update of an install that already lives in an unsafe folder, or in one of FRIDAY's own app folders, continues in place with a warning and is adopted, not owned.

## 2. What lives under the root

### The map of the folders

Every place FRIDAY knows, whose it is, and the file that makes or uses it. The longest path that fits a file decides about it, so `skills/custom/` is the owner's inside `skills/`. A name that stands nowhere here is his. The same map goes to the owner as `FRIDAY-FOLDERS.txt` in the root, to the service and the updater as `config/project-structure.json` (`npm run arrange` writes it), and to the Folders page, where FRIDAY also answers "whose is this file".

**A new file of FRIDAY's** goes only into a place that is hers. A new name in `config/` or `resources/`, a new top folder or a new place for a download needs its row in `PATHS` first, then `npm run arrange`; without the row Git ignores the file and it is not packed. `npm run arrange:check` fails on a tracked file without a class or in a place of the owner's, a double, a dead or stray file, a bad name, a row whose file is gone, and a generated part that is not up to date. In the owner's own folder the build runs the same check, but there only what would break the build stops it; the rest is a notice.

<!-- docs-engine: generated folder map. Edit scripts/docs-engine.cjs, not this. -->

Made from `PATHS` in `electron/friday-contract.cjs`. A name ending with `*` stands for every name that begins so. **Made** = setup and the first start make the folder, also when it is empty. **File** = the code that makes or uses it.

**FRIDAY's own: every update replaces it, never edit here**

| Place | What | Whose | Made | File |
| --- | --- | --- | --- | --- |
| `.editorconfig` | document or setting of the project | FRIDAY's own |  |  |
| `.gitattributes` | document or setting of the project | FRIDAY's own |  |  |
| `.github/` | workflows, actions and templates of the repository | FRIDAY's own |  |  |
| `.gitignore` | document or setting of the project | FRIDAY's own |  |  |
| `.gitleaksignore` | document or setting of the project | FRIDAY's own |  |  |
| `.npmrc` | document or setting of the project | FRIDAY's own |  |  |
| `.prettierignore` | document or setting of the project | FRIDAY's own |  |  |
| `.prettierrc` | document or setting of the project | FRIDAY's own |  |  |
| `AGENTS.md` | document or setting of the project | FRIDAY's own |  |  |
| `agents/core/` | built-in agents | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `agents/index.ts` | list of the folder for the tests | FRIDAY's own |  |  |
| `agents/system/` | built-in agents | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `App/` | the installed FRIDAY; Setup replaces it whole | The installed program |  |  |
| `ARCHITECTURE.md` | document or setting of the project | FRIDAY's own |  |  |
| `AUDIT.md` | document or setting of the project | FRIDAY's own |  |  |
| `builder/` | build commands | FRIDAY's own |  |  |
| `CHANGELOG.md` | document or setting of the project | FRIDAY's own |  |  |
| `CLAUDE.md` | document or setting of the project | FRIDAY's own |  |  |
| `components.json` | document or setting of the project | FRIDAY's own |  |  |
| `config/advisory-allow.json` | known advisories and why they do not apply | Comes with FRIDAY |  |  |
| `config/agent-toolkit.json` | programs setup installs for the work of an agent | Comes with FRIDAY |  |  |
| `config/agents-lock.json` | lock of the rulebook | Comes with FRIDAY |  |  |
| `config/app-profiles.json` | how to drive well-known Windows programs | Comes with FRIDAY |  |  |
| `config/brain-wiring-ledger.json` | parts of the brain that nothing uses yet | Comes with FRIDAY |  |  |
| `config/capability-ttl.json` | how long an idle item keeps running | Comes with FRIDAY |  |  |
| `config/chat-tiers.json` | which model answers which question | Comes with FRIDAY |  |  |
| `config/cmd-chain-lock.json` | lock of setup, Doctor and build | Comes with FRIDAY |  |  |
| `config/cognitive-baseline.json` | expected results of the brain test | Comes with FRIDAY |  |  |
| `config/download-hosts.json` | hosts FRIDAY may download from | Comes with FRIDAY |  |  |
| `config/format-atlas.json` | file formats and what opens them | Comes with FRIDAY |  |  |
| `config/friday-core.json` | FRIDAY's own language model | Comes with FRIDAY |  |  |
| `config/friday-runtime-llm.json` | engines that run a language model here | Comes with FRIDAY |  |  |
| `config/friday-runtime.json` | engines that run speech here | Comes with FRIDAY |  |  |
| `config/friday-version.json` | the version and What's New | Comes with FRIDAY |  |  |
| `config/gpu-driver-floors.json` | graphics drivers that are new enough | Comes with FRIDAY |  |  |
| `config/hinglish-lexicon.json` | Hinglish words | Comes with FRIDAY |  |  |
| `config/install-extensions.json` | what the Install Manager offers | Comes with FRIDAY |  |  |
| `config/kernel.yaml` | defaults of the service | Comes with FRIDAY |  |  |
| `config/local-runners.json` | programs that run models on this PC | Comes with FRIDAY |  |  |
| `config/mcp-surface.json` | tools other programs may ask FRIDAY for | Comes with FRIDAY |  |  |
| `config/memory-consolidation.json` | when memory is tidied | Comes with FRIDAY |  |  |
| `config/memory-cues.json` | words that point to a memory | Comes with FRIDAY |  |  |
| `config/models.yaml` | defaults of the model choice | Comes with FRIDAY |  |  |
| `config/net-line-tiers.json` | how fast a line is | Comes with FRIDAY |  |  |
| `config/production-capability-map.json` | what the installed app must be able to do | Comes with FRIDAY |  |  |
| `config/project-structure.json` | this table as data (generated) | Comes with FRIDAY |  |  |
| `config/quarantine-rules.json` | orders in a foreign text that are taken out | Comes with FRIDAY |  |  |
| `config/runner-matrix.json` | which model runs in which program | Comes with FRIDAY |  |  |
| `config/sensitive-markers.json` | words that keep a text on this PC | Comes with FRIDAY |  |  |
| `config/setup-requirements.json` | what setup installs | Comes with FRIDAY |  |  |
| `config/setup-thresholds.json` | limits of the PC check | Comes with FRIDAY |  |  |
| `config/test-literals-allow.json` | values a test may write out | Comes with FRIDAY |  |  |
| `config/tool-sources/` | where the tools are published | Comes with FRIDAY |  |  |
| `config/toolchain-manifest.json` | programs packed into the EXE | Comes with FRIDAY |  |  |
| `config/toolchain-versions.json` | which versions of Node, Python and Git fit | Comes with FRIDAY |  |  |
| `config/training-envs.json` | the training kits | Comes with FRIDAY |  |  |
| `config/training-envs/` | packages of each training kit | Comes with FRIDAY |  |  |
| `config/update-flow-lock.json` | lock of the update | Comes with FRIDAY |  |  |
| `config/version-caps.json` | versions held back, and until when | Comes with FRIDAY |  |  |
| `config/voice-audio-tuning.json` | tuning of the microphone | Comes with FRIDAY |  |  |
| `config/voice-hardware-validation.json` | voice measurements | Comes with FRIDAY |  |  |
| `config/voice/` | pronunciation and voice test tables | Comes with FRIDAY |  |  |
| `config/wheelhouse.lock.json` | Python packages packed into the EXE | Comes with FRIDAY |  |  |
| `config/workflow-lock.json` | lock of the GitHub workflows | Comes with FRIDAY |  |  |
| `CONTRIBUTING.md` | document or setting of the project | FRIDAY's own |  |  |
| `core/` | contracts and tests of the whole project | FRIDAY's own |  |  |
| `docs/` | documents | FRIDAY's own |  |  |
| `electron-builder.yml` | document or setting of the project | FRIDAY's own |  |  |
| `electron/` | the Windows program: windows, files, updates, keys | FRIDAY's own |  |  |
| `eslint.config.js` | document or setting of the project | FRIDAY's own |  |  |
| `FRIDAY_STATE.md` | document or setting of the project | FRIDAY's own |  |  |
| `INSTALL.md` | document or setting of the project | FRIDAY's own |  |  |
| `installer/` | sources of Setup | FRIDAY's own |  |  |
| `installer/build/` | Setup itself and its helpers | FRIDAY's own |  |  |
| `kernel/` | the service in Python: tools, memory, database, voice | FRIDAY's own |  |  |
| `LICENSE` | document or setting of the project | FRIDAY's own |  |  |
| `modules/automation/` | built-in modules | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `modules/communication/` | built-in modules | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `modules/developer/` | built-in modules | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `modules/index.ts` | list of the folder for the tests | FRIDAY's own |  |  |
| `modules/repo-import/` | built-in module | Comes with FRIDAY |  |  |
| `modules/system/` | built-in modules | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `package-lock.json` | document or setting of the project | FRIDAY's own |  |  |
| `package.json` | document or setting of the project | FRIDAY's own |  |  |
| `plugins/core/` | built-in plugins | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `plugins/index.ts` | list of the folder for the tests | FRIDAY's own |  |  |
| `public/` | static files of the window | FRIDAY's own |  |  |
| `pyrightconfig.json` | document or setting of the project | FRIDAY's own |  |  |
| `README.md` | document or setting of the project | FRIDAY's own |  |  |
| `RELEASE.md` | document or setting of the project | FRIDAY's own |  |  |
| `releases/notes/` | published release notes | FRIDAY's own |  |  |
| `requirements.txt` | document or setting of the project | FRIDAY's own |  |  |
| `resources/icons/friday.ico` | icon of FRIDAY, in all sizes | Comes with FRIDAY |  |  |
| `resources/samples/` | files for the Try buttons | Comes with FRIDAY |  |  |
| `resources/speech/` | speech parts packed into the EXE | Comes with FRIDAY |  |  |
| `resources/toolchain/` | programs packed into the EXE | Comes with FRIDAY |  |  |
| `resources/wake/` | the wake word of FRIDAY | Comes with FRIDAY |  |  |
| `ruff.toml` | document or setting of the project | FRIDAY's own |  |  |
| `scripts/` | setup, build, update, Doctor and documents | FRIDAY's own |  |  |
| `SECURITY.md` | document or setting of the project | FRIDAY's own |  |  |
| `skills/core/` | built-in skills | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `skills/index.ts` | list of the folder for the tests | FRIDAY's own |  |  |
| `skills/system/` | built-in skills | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `src/` | the window: pages, components and the part of the brain in it | FRIDAY's own |  |  |
| `TestApp/` | the installed FRIDAY Test; it has an uninstaller of its own | The installed program |  |  |
| `testing/` | material the tests and measurements read | FRIDAY's own |  |  |
| `tools/applications/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/automation/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/browser/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/data/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/developer/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/devices/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/documents/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/filesystem/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/index.ts` | list of the folder for the tests | FRIDAY's own |  |  |
| `tools/knowledge/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/math/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/media/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/network/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/productivity/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/system/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/text/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tools/time/` | built-in toolkits | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `tsconfig.json` | document or setting of the project | FRIDAY's own |  |  |
| `updater/` | update commands | FRIDAY's own |  |  |
| `VERSIONING.md` | document or setting of the project | FRIDAY's own |  |  |
| `vite.config.ts` | document or setting of the project | FRIDAY's own |  |  |
| `vite.electron.config.ts` | document or setting of the project | FRIDAY's own |  |  |
| `vitest.config.ts` | document or setting of the project | FRIDAY's own |  |  |
| `workflows/core/` | built-in workflows | Comes with FRIDAY | made | `electron/capabilities.cjs` |
| `workflows/index.ts` | list of the folder for the tests | FRIDAY's own |  |  |

**Your settings, memory, chats and data: no update writes here**

| Place | What | Whose | Made | File |
| --- | --- | --- | --- | --- |
| `.env*` | keys for the command window | Your settings |  |  |
| `.friday-trash/` | files FRIDAY put aside, for Undo | Your data | made | `electron/agent-files.cjs` |
| `brain-data/` | who FRIDAY is for you | Your data | made | `electron/main.cjs` |
| `brain-data/personality/` | her character, as you wrote it | Your data | made | `kernel/router.py` |
| `browser/` | profile of FRIDAY's browser | Your data | made | `electron/browser-live.cjs` |
| `config/` | your settings; the files FRIDAY brings lie beside them | Your settings | made | `electron/friday-paths.cjs` |
| `config/build-root.json` | where this PC builds | Your settings |  |  |
| `config/capabilities.json` | what you switched on and off | Your settings |  |  |
| `config/capability-packs.json` | packs you installed | Your settings |  |  |
| `config/companion-features.json` | what the phone may do | Your settings |  |  |
| `config/companion.json` | your phone | Your settings |  |  |
| `config/connectors.json` | your connections | Your settings |  |  |
| `config/dev-changesets.json` | changes FRIDAY proposed | Your settings |  |  |
| `config/feeds.json` | your news feeds | Your settings |  |  |
| `config/first-run.json` | that the first start is done | Your settings |  |  |
| `config/friday-camera.json` | your camera choice | Your settings |  |  |
| `config/friday-preferences.json` | how FRIDAY speaks and looks | Your settings |  |  |
| `config/friday-screen-vision.json` | whether FRIDAY may see the screen | Your settings |  |  |
| `config/friday-settings.json` | your settings | Your settings |  |  |
| `config/friday-storage.json` | where the browser part keeps things | Your settings |  |  |
| `config/friday.json` | your choices from an older FRIDAY | Your settings |  |  |
| `config/github.json` | your GitHub connection | Your settings |  |  |
| `config/http-collections.json` | your saved requests | Your settings |  |  |
| `config/install-extensions.user.json` | programs you added to the Install Manager | Your settings |  |  |
| `config/mcp-servers.json` | other tools you connected | Your settings |  |  |
| `config/models.json` | your model choices | Your settings |  |  |
| `config/paths.json` | folders you chose | Your settings |  |  |
| `config/permissions.json` | what you allowed | Your settings |  |  |
| `config/provider-access.json` | paid access, on or off | Your settings |  |  |
| `config/provider-endpoints.json` | addresses of your providers | Your settings |  |  |
| `config/provider-keys.json` | your API keys, encrypted | Your settings |  |  |
| `config/providers.json` | your providers | Your settings |  |  |
| `config/radio-favourites.json` | your radio stations | Your settings |  |  |
| `config/reading-list.json` | your reading list | Your settings |  |  |
| `config/security/` | what you allowed and trust | Your settings | made | `electron/safe-write.cjs` |
| `config/services.json` | services you run | Your settings |  |  |
| `config/user/` | your own rules for the build desk | Your settings | made | `electron/dev-workflow.cjs` |
| `config/voice-ear-usage.json` | how much cloud listening was used | Your settings |  |  |
| `config/window-layouts.json` | your window layouts | Your settings |  |  |
| `config/work-setups.json` | your work setups | Your settings |  |  |
| `data/` | what modules and tools keep | Your data | made | `electron/module-data.cjs` |
| `data/modules/` | what each module keeps | Your data | made | `electron/module-data.cjs` |
| `database/` | friday.sqlite3: chats, tasks and settings of the service | Your data | made | `electron/friday-paths.cjs` |
| `database/backups/` | database files you imported | Your data | made | `electron/import-classify.cjs` |
| `debug/reports/` | reports and kept voice clips | Your data | made | `electron/voice-privacy.cjs` |
| `glossary/` | words you corrected | Your data | made | `kernel/glossary_learn.py` |
| `logs/agent-undo/` | files an agent changed, for Undo | Your data | made | `electron/agent-files.cjs` |
| `memory/` | what FRIDAY remembers | Your data | made | `kernel/main.py` |
| `memory/consolidations/` | memory, tidied | Your data | made | `electron/memory-consolidation-files.cjs` |
| `memory/daily/` | memory day by day | Your data | made | `kernel/memory_mirror.py` |
| `memory/imports/` | chats you imported | Your data | made | `electron/import-classify.cjs` |
| `memory/permanent/` | memory files you imported | Your data | made | `electron/import-classify.cjs` |
| `memory/runbooks/` | how a task was done | Your data | made | `src/lib/friday/self/runbooks.ts` |
| `memory/semantic/` | tables you imported | Your data | made | `electron/import-classify.cjs` |
| `memory/summaries/` | short summaries | Your data | made | `electron/memory-consolidation-files.cjs` |
| `memory/vectors/` | search index of the memory | Your data |  | `kernel/main.py` |
| `models/adapters/` | trained on your data | Your data |  | `electron/finetune.cjs` |
| `models/candidates/` | trained on your data | Your data |  | `electron/finetune.cjs` |
| `models/embedders/` | trained on your data | Your data |  | `electron/finetune.cjs` |
| `plugins/data/` | what each plugin keeps | Your data | made | `electron/plugins.cjs` |
| `preferences/` | your voice samples and voice privacy | Your settings | made | `electron/voice-enroll.cjs` |
| `profiles/` | data of FRIDAY Test | Your data | made | `electron/friday-paths.cjs` |
| `Restored/` | files you brought back | Your data | made | `tools/filesystem/recycle-bin/index.cjs` |
| `security/` | encrypted keys, trust and your voiceprint | Your settings | made | `electron/credentials.cjs` |
| `security/credentials/` | your keys, encrypted | Your settings | made | `electron/credentials.cjs` |
| `state/` | your chats, and where each page was left | Your data | made | `electron/state-store.cjs` |
| `voice-eval/` | your labelled recordings for a voice test | Your data |  | `kernel/ears_eval.py` |

**Your own things: put your files here**

| Place | What | Whose | Made | File |
| --- | --- | --- | --- | --- |
| `agents/` | agents | Yours |  |  |
| `agents/custom/` | agents you made or imported | Yours | made | `electron/capabilities.cjs` |
| `agents/installed/` | agents you added | Yours | made | `electron/capabilities.cjs` |
| `assets/` | pictures and recordings FRIDAY made for you | Yours | made | `electron/image-generation.cjs` |
| `brain-data/knowledge/` | documents you gave her | Yours | made | `electron/import-classify.cjs` |
| `config/connector-imports/` | connection files you imported | Yours |  | `electron/import-classify.cjs` |
| `library/` | files you uploaded and files FRIDAY made for you | Yours | made | `electron/library.cjs` |
| `library/imported/` | what you imported | Yours |  | `electron/import-classify.cjs` |
| `library/imported/fonts/` | fonts you imported | Yours | made | `electron/import-classify.cjs` |
| `library/imported/images/` | images you imported | Yours | made | `electron/import-classify.cjs` |
| `library/imported/sounds/` | sounds you imported | Yours | made | `electron/import-classify.cjs` |
| `library/items/` | the files themselves | Yours | made | `electron/library.cjs` |
| `modules/` | modules | Yours |  |  |
| `modules/ai/` | modules FRIDAY set up for you at the first start | Yours | made | `electron/capabilities.cjs` |
| `modules/custom/` | modules you made or imported | Yours | made | `electron/capabilities.cjs` |
| `modules/system/usage-analytics/` | starter item FRIDAY placed for you | Yours |  |  |
| `plugins/` | plugins | Yours |  |  |
| `plugins/disabled/` | plugins you put aside | Yours | made | `electron/capabilities.cjs` |
| `plugins/installed/` | plugins you added | Yours | made | `electron/capabilities.cjs` |
| `projects/` | your projects | Yours | made | `electron/project-workspaces.cjs` |
| `resources/` | pictures, fonts and sounds an older FRIDAY imported here | Yours |  |  |
| `resources/assets/` | pictures you imported (old place) | Yours |  |  |
| `resources/fonts/` | fonts you imported (old place) | Yours |  |  |
| `resources/icons/` | icons you imported; FRIDAY's own lie beside them | Yours |  |  |
| `resources/sounds/` | sounds you imported (old place) | Yours |  |  |
| `resources/voices/` | recorded voices (old place) | Yours |  |  |
| `sandbox/` | experiments | Yours | made | `electron/sandbox-lab.cjs` |
| `skills/` | skills | Yours |  |  |
| `skills/custom/` | skills you made or imported | Yours | made | `electron/capabilities.cjs` |
| `skills/installed/` | skills you added | Yours | made | `electron/capabilities.cjs` |
| `testing/memory-bench/owner*` | your own memory test | Yours |  |  |
| `tools/` | toolkits | Yours |  |  |
| `tools/custom/` | toolkits you made or imported | Yours | made | `electron/capabilities.cjs` |
| `tools/developer/log-tailer/` | starter item FRIDAY placed for you | Yours |  |  |
| `tools/filesystem/fs-archive/` | starter item FRIDAY placed for you | Yours |  |  |
| `tools/filesystem/fs-search/` | starter item FRIDAY placed for you | Yours |  |  |
| `tools/network/http-client/` | starter item FRIDAY placed for you | Yours |  |  |
| `tools/system/clipboard/` | starter item FRIDAY placed for you | Yours |  |  |
| `voices/` | voices and voice files | Yours | made | `electron/import-classify.cjs` |
| `workflows/` | workflows | Yours |  |  |
| `workflows/saved/` | workflows you saved | Yours | made | `electron/capabilities.cjs` |
| `workspace/` | FRIDAY's work for you | Yours | made | `kernel/main.py` |

**Downloads and installations**

| Place | What | Whose | Made | File |
| --- | --- | --- | --- | --- |
| `cache/stt/` | models that hear | Downloaded | made | `electron/hardware.cjs` |
| `cache/wheels/` | Python packages, kept to repair without the net | Downloaded |  | `scripts/setup-training.cjs` |
| `downloads/` | files you downloaded | Downloaded | made | `electron/friday-paths.cjs` |
| `installer/installers/` | the Setup and portable EXE you built | Installed on this PC | made | `scripts/place-build.cjs` |
| `installer/manifests/` | which build is the newest | Installed on this PC | made | `scripts/place-build.cjs` |
| `installer/packs/` | weights packed for another PC | Installed on this PC | made | `scripts/place-build.cjs` |
| `models/` | models: language, speech, hearing, wake word | Downloaded | made | `electron/friday-paths.cjs` |
| `models/friday-core/` | FRIDAY's own language model | Downloaded |  | `electron/friday-core.cjs` |
| `models/huggingface/` | models from Hugging Face | Downloaded |  | `electron/hf-runner.cjs` |
| `models/local/` | models you imported | Downloaded | made | `electron/import-classify.cjs` |
| `models/manifests/` | facts of the models you imported | Downloaded | made | `electron/import-classify.cjs` |
| `models/ollama/` | models of Ollama that FRIDAY downloads | Downloaded |  |  |
| `runtime/` | Python, engines and tools of FRIDAY | Installed on this PC | made | `electron/friday-paths.cjs` |
| `runtime/.venv.*` | an environment while it is changed for a new one | Installed on this PC |  |  |
| `runtime/.venv/` | the Python environment of the service | Installed on this PC |  | `scripts/setup-python.cjs` |
| `runtime/browsers/` | the browser for web tasks | Installed on this PC |  |  |
| `runtime/engines/` | engines: llama.cpp, pictures, FFmpeg | Installed on this PC | made | `electron/engine-install.cjs` |
| `runtime/FRIDAY_Python/` | the Python all environments are built on | Installed on this PC |  | `electron/toolchain.cjs` |
| `runtime/Hugging_Face_runner/` | runner for models of Hugging Face | Installed on this PC |  | `electron/hf-runner.cjs` |
| `runtime/installers/` | installers and packages that were fetched | Installed on this PC |  | `electron/engine-install.cjs` |
| `runtime/logs/` | logs of setup | Installed on this PC |  | `scripts/friday-root.cjs` |
| `runtime/node/` | the Node.js packed into the EXE | Installed on this PC |  | `electron/runtime-layout.cjs` |
| `runtime/python-uv/` | a Python uv fetched | Installed on this PC |  | `scripts/python-runtime.cjs` |
| `runtime/python/` | the Python packed into the EXE | Installed on this PC |  | `electron/runtime-layout.cjs` |
| `training/` | training kits | Installed on this PC | made | `scripts/setup-training.cjs` |
| `updates/` | fetched versions and records of updates | Downloaded | made | `electron/update-safety.cjs` |
| `updates/pending/` | a version that waits for you | Downloaded | made | `electron/storage-manager.cjs` |

**Can be made again, and safety copies**

| Place | What | Whose | Made | File |
| --- | --- | --- | --- | --- |
| `.cache/` | cache of the build | Can be made again |  |  |
| `.friday-boot-probe` | that the folder can be written | Can be made again |  |  |
| `.friday-dev/` | FRIDAY folder of a developer without one | Can be made again |  |  |
| `.git/` | history of the repository | Safety copies |  |  |
| `.output/` | build output | Can be made again |  |  |
| `.ruff_cache/` | check cache | Can be made again |  |  |
| `.tanstack/` | build cache | Can be made again |  |  |
| `.venv/` | Python environment of a checkout | Can be made again |  |  |
| `backup/` | copies made before an update or a change | Safety copies | made | `electron/update-safety.cjs` |
| `backup/memory/` | copies of the memory | Safety copies | made | `kernel/memory_store.py` |
| `backup/releases/` | settings and memory before each update | Safety copies | made | `electron/update-safety.cjs` |
| `backups/` | copies made before an import or a repair | Safety copies | made | `electron/import-transaction.cjs` |
| `boot.json` | record FRIDAY rebuilds | Can be made again |  |  |
| `cache/` | cache | Can be made again | made | `electron/friday-paths.cjs` |
| `cache/downloads/` | downloads that are not finished | Can be made again |  | `electron/storage-manager.cjs` |
| `Character/` | the figure of FRIDAY | Can be made again |  | `electron/character/runtime.cjs` |
| `config/.seed-state.json` | which starter items were placed | Can be made again |  |  |
| `config/builtins-last.json` | which built-in items the last start saw | Can be made again |  |  |
| `debug/` | diagnosis | Can be made again | made | `scripts/env-registry.cjs` |
| `debug/diagnostics/` | results of Doctor | Can be made again | made | `scripts/env-registry.cjs` |
| `dist-desktop/` | the window, built | Can be made again |  |  |
| `dist/` | build output | Can be made again |  |  |
| `FRIDAY-FOLDERS.txt` | this map in plain words | Can be made again |  |  |
| `friday.json` | record FRIDAY rebuilds | Can be made again |  |  |
| `installer/logs/` | logs of Setup | Can be made again | made | `electron/storage-manager.cjs` |
| `integrity.json` | record FRIDAY rebuilds | Can be made again |  |  |
| `inventory.json` | record FRIDAY rebuilds | Can be made again |  |  |
| `logs/` | logs | Can be made again | made | `electron/friday-paths.cjs` |
| `manifest.json` | record FRIDAY rebuilds | Can be made again |  |  |
| `node_modules/` | packages of Node.js | Can be made again |  |  |
| `permissions.json` | record FRIDAY rebuilds | Can be made again |  |  |
| `registry.json` | record FRIDAY rebuilds | Can be made again |  |  |
| `release-notes.md` | notes of the release being made | Can be made again |  |  |
| `release/` | the EXE, built | Can be made again |  |  |
| `releases/` | build output of older commands | Can be made again |  |  |
| `reports/` | results of voice measurements | Can be made again |  | `scripts/voice-bench.cjs` |
| `resources/build-channel.json` | facts of this build | Can be made again |  |  |
| `resources/build-info.json` | facts of this build | Can be made again |  |  |
| `resources/builtins.json` | facts of this build | Can be made again |  |  |
| `root.json` | record FRIDAY rebuilds | Can be made again |  |  |
| `samples/` | copies of the Try files | Can be made again |  | `electron/tool-samples.cjs` |
| `storage.json` | record FRIDAY rebuilds | Can be made again |  |  |
| `system/` | records of updates | Can be made again | made | `electron/update-record.cjs` |
| `system/update-archive.json` | what the last update laid down | Can be made again |  |  |
| `system/update-archive.json*` | what the last update laid down | Can be made again |  |  |
| `system/update-record.json` | record of the last update | Can be made again |  |  |
| `system/update.lock*` | that an update runs | Can be made again |  |  |
| `temporary/` | scratch | Can be made again | made | `electron/friday-paths.cjs` |
| `temporary/downloads/` | scratch of downloads | Can be made again | made | `electron/toolchain.cjs` |
| `temporary/processing/` | scratch of imports | Can be made again | made | `electron/capabilities.cjs` |
| `transfers.json` | record FRIDAY rebuilds | Can be made again |  |  |
| `version.json` | record FRIDAY rebuilds | Can be made again |  |  |
| `workspace.json` | record FRIDAY rebuilds | Can be made again |  |  |

**Old places.** Not made any more, still known and protected; what lies there stays.

| Place | What | Whose |
| --- | --- | --- |
| `agents/manifests/` | agents of yours from an older FRIDAY | Yours |
| `ai/` | empty folder of an older FRIDAY | Your data |
| `backend/` | empty folder of an older FRIDAY | Your data |
| `conversations/` | old place of chats; they are in state and database | Your data |
| `core/config/` | empty folder of an older FRIDAY | Your data |
| `core/event_bus/` | empty folder of an older FRIDAY | Your data |
| `core/orchestrator/` | empty folder of an older FRIDAY | Your data |
| `core/security/` | empty folder of an older FRIDAY | Your data |
| `core/services/` | empty folder of an older FRIDAY | Your data |
| `engines/` | old place of engines; they are in runtime/engines | Installed on this PC |
| `experimental/` | empty folder of an older FRIDAY | Your data |
| `frontend/` | empty folder of an older FRIDAY | Your data |
| `knowledge/` | old place of documents; they are in brain-data/knowledge | Your data |
| `modules/manifests/` | modules of yours from an older FRIDAY | Yours |
| `modules/ui/` | modules of yours from an older FRIDAY | Yours |
| `plugins/manifests/` | plugins of yours from an older FRIDAY | Yours |
| `plugins/marketplace/` | plugins of yours from an older FRIDAY | Yours |
| `plugins/sandbox/` | plugins of yours from an older FRIDAY | Yours |
| `plugins/updates/` | plugins of yours from an older FRIDAY | Yours |
| `providers/` | empty folder of an older FRIDAY | Your data |
| `runtime/FRIDAY_Node/` | Node.js of the Install Manager (old place of runtime/node) | Installed on this PC |
| `runtime/FRIDAY_Python_embed/` | Python of the Install Manager (old place of runtime/python) | Installed on this PC |
| `skills/experimental/` | skills of yours from an older FRIDAY | Yours |
| `skills/manifests/` | skills of yours from an older FRIDAY | Yours |
| `tasks/` | old place of tasks; they are in database | Your data |
| `tools/manifests/` | toolkits of yours from an older FRIDAY | Yours |
| `workflows/active/` | workflows of yours from an older FRIDAY | Yours |
| `workflows/history/` | workflows of yours from an older FRIDAY | Yours |
| `workflows/manifests/` | workflows of yours from an older FRIDAY | Yours |
| `workflows/schedules/` | workflows of yours from an older FRIDAY | Yours |
| `workflows/templates/` | workflows of yours from an older FRIDAY | Yours |

<!-- docs-engine: end generated folder map -->

### Whose a capability folder is

`OWNER_SEGMENTS` in `electron/friday-contract.cjs` names the segments that belong to the owner alone: `agents/custom`, `agents/installed`, `skills/custom`, `skills/installed`, `tools/custom`, `modules/custom`, `modules/ai`, `plugins/installed`, `plugins/disabled` and `workflows/saved`. No update places a file there, so nothing that ships may lie there either. A build ships none of them, `builtins.json` lists none, and Git ignores them, like his running workflows, chats and learned notes, so a commit made in the checkout takes none of it along. `core/__tests__/owner-folders.test.ts` and `core/__tests__/path-classes.test.ts` hold all of this.

An item of his that lies in a folder of hers (`skills/core/<his>`) is still his: no list of a release knows it. An update leaves it, a build leaves it out and says so, and the tidying offers it its right home (`skills/custom`). An item FRIDAY ships that this program does not know yet is called "in the app after the next build", never "added by you".

Up to 1.3.5.7 FRIDAY's own plugins, skills and workflows lay in `plugins/installed`, `skills/custom` and `workflows/saved`, so an update of a folder without `.git` could not bring a new or changed one. They ship in `plugins/core`, `skills/core` and `workflows/core`:

- **Old ids work for good.** One rule (`FORMER_HOMES`, and `src/lib/friday/moved-ids.ts` for what the window keeps) makes `plugins/installed/<name>` an alias of `plugins/core/<name>`. His switch, his yes to a plugin, tool rules, favourites, trigger switches, times, run history and the plugin's data folder (`plugins/data/<name>`) follow. His stored files are read by both ids and are not rewritten.
- **What an update left behind is no item.** The old files stay in those folders, because an update never deletes there. `electron/legacy-items.json` holds the fingerprint of every version of every item FRIDAY ever shipped (`npm run arrange` adds those of today, `scripts/item-prints.cjs`); an untouched one is passed by in the list, is never on and is never packed. So are the three modules it shipped in `modules/ai`, whose work a module of today does. No update deletes or moves it. The tidying on the Folders page moves it to `backup/tidy-<time>/` after his yes, with Undo.
- **What is his stays his.** A copy he changed by hand waits beside the shipped one until he tests it. His recorded copy (a fork) stands in the place of the shipped one under both ids. His own item with the name of a shipped one is listed beside it, and its plugin data stays its own (the shipped one then uses `plugins/data/core__<name>`; what a plugin of another segment kept under its bare name is copied to its own folder, step `0003-plugin-data`, and read in the old place until the copy is whole).
- **Going back to 1.3.5.7 loses nothing.** A switch or a tool rule of an item that release knows is also kept under its old id, so what is off stays off there. When the two differ, the old id wins: only the older version could have changed it. Of two marks of a workflow's last start the later one counts, so no day runs twice.
- **His copy keeps what he said.** A fork takes the switch, pin, stopped triggers and plugin times of the shipped one along, and a no in the tool rules, but never an Allow. A bare name ("goal-planner") means his own item before a shipped one of that name.
- **What he adds goes to his folder.** An install or a copy that names `core` of these three trees lands in his segment.

Python live venv: `<root>\runtime\.venv` when a folder is chosen.

### Tesseract language data

_Status and evidence: 2026-12-13; PowerShell and NSIS parts UNVERIFIED on Windows, Linux source-pin tests only._

Setup never writes the user variable `TESSDATA_PREFIX`: it replaces the data folder of every Tesseract on the PC. `hin.traineddata` goes into the engine's own `tessdata` folder when that is writable (setup's toolchain step normally runs elevated), otherwise into `%LOCALAPPDATA%\FRIDAY\tools\tessdata`, the per-user FRIDAY folder that `kernel/control.py` and `electron/diagram-ocr.cjs` already read and give to their own child processes per process. That folder lies under `%LOCALAPPDATA%\FRIDAY`, which a full uninstall removes; the uninstaller then clears a user `TESSDATA_PREFIX` that points into it and no longer exists (any other value is the owner's and stays). An older setup's value pointing at a FRIDAY-owned folder is merged from the engine's tessdata (no download) and cleared by the next setup.

### Model weights

FRIDAY Core's weights live in `<root>\models\friday-core\` (manifest `config/friday-core.json`, `diskDir`); every file is checked by size and SHA-256 before it is put in place and none is committed or bundled in the EXE. A copy taken from a local build is staged in `<model folder>\.cache\local-bundle` and removed once it is joined and checked. Beside each pinned model folder, outside it so the pin never sees it, `<folder>.source.json` records which source served it (a local build, the official source, ModelScope or hf-mirror); Doctor and the Install Manager read it. Update, rollback and app-only uninstall leave these folders alone. UNVERIFIED: Linux tests only; Windows paths, a real download and a real model start were not run.

### Where each thing goes, and why `App` is separate

`<root>\App` is only the program: `FRIDAY.exe` and the files that ship inside it. An update or reinstall replaces it wholesale, which is why nothing FRIDAY downloads or the owner adds is stored there. Everything else is a sibling folder in the root that an update never touches, so the new program finds the same models, libraries, memory and files and nothing is fetched again. After an update the program is new and the data is the old data.

| Thing                                                                                                                                                                                                                                                                                                                                                                                                                                       | Home                                                                                 | Survives update, reinstall, normal uninstall | Removed by "Delete all FRIDAY data"             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------- | ----------------------------------------------- |
| Models (GGUF, imported, downloaded)                                                                                                                                                                                                                                                                                                                                                                                                         | `models`                                                                             | yes                                          | yes                                             |
| Speech weights                                                                                                                                                                                                                                                                                                                                                                                                                              | `cache\stt`                                                                          | yes                                          | yes                                             |
| Semantic-memory model (Chroma all-MiniLM, about 79 MB)                                                                                                                                                                                                                                                                                                                                                                                      | `cache\chroma`                                                                       | yes                                          | yes                                             |
| pip libraries (faster-whisper, torch, ...)                                                                                                                                                                                                                                                                                                                                                                                                  | `runtime\.venv`                                                                      | yes                                          | yes                                             |
| Tools FRIDAY unpacks herself (portable Node, MinGit, ...)                                                                                                                                                                                                                                                                                                                                                                                   | `runtime\<tool>`                                                                     | yes                                          | yes                                             |
| FRIDAY's own llama.cpp, local build drop folder                                                                                                                                                                                                                                                                                                                                                                                             | `runtime\own-build\friday-runtime-llm`                                               | yes                                          | yes                                             |
| Setup notices (what setup could not finish; `scripts/setup-notices.cjs`)                                                                                                                                                                                                                                                                                                                                                                    | `runtime\setup-notices.json`                                                         | yes                                          | yes                                             |
| Setup plan record (`{schema, at, fingerprint, pc}`) and planned chat window (`electron/models.cjs`)                                                                                                                                                                                                                                                                                                                                         | `runtime\setup-plan.json`, `runtime\chat-ctx.json`                                   | yes                                          | yes                                             |
| PC inventory (programs, running apps, ports, peripherals; `electron/pc-inventory.cjs`)                                                                                                                                                                                                                                                                                                                                                      | memory only, nothing is written to disk (cached ten minutes or thirty seconds)       | not stored                                   | not stored                                      |
| Intent memory (`friday.brain.intent-memory.v1`, `src/lib/friday/brain/intent-memory.ts`)                                                                                                                                                                                                                                                                                                                                                    | the same durable renderer state copy as other settings (`src/lib/friday/persist.ts`) | yes                                          | yes                                             |
| Engine bench result (own against official)                                                                                                                                                                                                                                                                                                                                                                                                  | `cache\llm-engine-auto.json`                                                         | yes                                          | yes                                             |
| Verified stamps (when each setup phase last passed on this PC; `scripts/verified-stamp.cjs`; safe to delete, the next run just checks again)                                                                                                                                                                                                                                                                                                | `runtime\verified-stamps.json`                                                       | yes                                          | yes                                             |
| Setup run tally (one entry per setup stage with its counts, bytes and skipped rows; `scripts/verified-stamp.cjs --tally`; the result table reads it first)                                                                                                                                                                                                                                                                                  | `runtime\setup-run.json`                                                             | yes                                          | yes                                             |
| Setup plan download total (`download.totalBytes` and bytes per stage, written by `prefetch-models.cjs --plan --record`; read for `Downloaded this run X GB (plan Y GB)`)                                                                                                                                                                                                                                                                    | `runtime\setup-plan.json` (`download`)                                               | yes                                          | yes                                             |
| Setup ledger (one item per planned thing: planned, installing, installed, verified, failed, skipped or reboot-required, with version, reason and attempts; bound to the PC identity; `scripts/setup-ledger.cjs`; safe to delete, the next run checks again)                                                                                                                                                                                 | `runtime\setup-ledger.json`                                                          | yes                                          | yes                                             |
| Install inventory (id, version, path and modification time of what setup installed; a deleted or changed path is not trusted; `scripts/setup-ledger.cjs`; safe to delete)                                                                                                                                                                                                                                                                   | `runtime\install-inventory.json`                                                     | yes                                          | yes                                             |
| Root index (schema 2: one row per tool, model, speech size, llama.cpp engine, training kit, the Python environment, Ollama model and OCR language with its home, state, path, version and setup's record; `electron/install-inventory.cjs`; rebuilt from the disk, safe to delete)                                                                                                                                                          | `inventory.json`                                                                     | yes                                          | yes                                             |
| Managed environment record (the folders and variables FRIDAY puts on her own PATH and environment: `dirs`, `first`, `registry`, `vars`, `unset`, `programs`; `electron/managed-path.cjs`, `electron/windows-path.cjs`)                                                                                                                                                                                                                      | `runtime\managed-path.json`                                                          | yes                                          | yes                                             |
| Ollama serve log (the output of `ollama serve` started by Doctor; its last lines become the reason when the service does not answer; `scripts/doctor-fix.cjs`)                                                                                                                                                                                                                                                                              | `runtime\logs\ollama-serve.log`                                                      | yes                                          | yes                                             |
| Set-aside leftovers (`.venv.old-*` broken Python environments, `<name>.bad-<time>` model files Doctor quarantined, abandoned `.part` files; Doctor removes only the `.venv.old-*` folders and `.part` files older than 7 days, with the size shown first, and never deletes a `.bad-<time>` file)                                                                                                                                           | next to the original, under `<root>`                                                 | yes                                          | yes                                             |
| Readiness verdict (`ready`, `ready-with-later-items` or `not-ready` with the required items still open, bound to the PC identity; `scripts/setup-readiness.cjs`; safe to delete, the next setup or Doctor writes it again)                                                                                                                                                                                                                  | `runtime\readiness.json`                                                             | yes                                          | yes                                             |
| Candidate models (opt-in `FRIDAY_SETUP_CANDIDATES=1`; one folder per catalog id with `manifest.json`: repo, pinned revision, files with bytes and SHA-256, licence, source, fetchedAt; never made active)                                                                                                                                                                                                                                   | `models\candidates\<kind>\<id>` (kind: brain, stt, tts, memory)                      | yes                                          | yes                                             |
| Training environments (planned by default in setup step 10, Lite kit on every PC and Full kit when the PC can train; `FRIDAY_SETUP_TRAINING=0` turns the Full kit off, `npm run setup:training` runs it alone; `friday-train-brain`, `-voice`, `-memory`, hash-locked, Python from `scripts/python-fit.cjs`, and the optional `friday-train-llamafactory`, installed unlocked by `uv pip install llamafactory`; apart from `runtime\.venv`) | `training\envs\<env>`                                                                | yes                                          | yes                                             |
| Tuned memory embedders (`friday-embed` output: model files and `embedder.json` with accepted or rejected, recall before and after; used only with `brain.learn.embedder` on, default off)                                                                                                                                                                                                                                                   | `models\embedders\<id>`                                                              | yes                                          | yes                                             |
| Training tools (the pinned `convert_lora_to_gguf.py` and the `conversion` and `gguf-py` modules it imports, downloaded by `scripts/setup-training.cjs` and kept only when its SHA-256 matches; repair: `npm run setup:training`)                                                                                                                                                                                                            | `training\tools`                                                                     | yes                                          | yes                                             |
| Learned adapters (adapter.gguf, eval.json, manifest.json, active.json and the optional stack.json that lists up to 4 adapters for FRIDAY Core)                                                                                                                                                                                                                                                                                              | `models\adapters\<id>`                                                               | yes                                          | yes                                             |
| Skills, agents, plugins, modules, workflows (the owner's own: `OWNER_SEGMENTS`)                                                                                                                                                                                                                                                                                                                                                             | their own folders                                                                    | yes                                          | yes                                             |
| Owner uploads and generated files                                                                                                                                                                                                                                                                                                                                                                                                           | `library`                                                                            | yes                                          | yes                                             |
| The owner's own voice (recordings of the owner, the encrypted voiceprint and wake template)                                                                                                                                                                                                                                                                                                                                                 | `preferences\voice-enrollment`; the voiceprint `security\voiceprint.json`            | yes                                          | yes (and "Forget my voice" in Settings → Voice) |
| Chats, memory, database, settings, keys                                                                                                                                                                                                                                                                                                                                                                                                     | `state` and `database` (chats), `memory`, `config`, `preferences`, `security`        | yes                                          | yes                                             |
| winget and vendor installs (Git, Go, Rust, Docker, CUDA, FFmpeg, ...)                                                                                                                                                                                                                                                                                                                                                                       | Windows' own folders and PATH                                                        | yes                                          | no (they belong to the PC)                      |
| npm global packages                                                                                                                                                                                                                                                                                                                                                                                                                         | the user's npm prefix                                                                | yes                                          | no                                              |
| Models of Ollama that were there before FRIDAY (what she fetches from now on: `models\ollama`, in the root)                                                                                                                                                                                                                                                                                                                                 | `%USERPROFILE%\.ollama`                                                              | yes                                          | no                                              |

### What the toolkits keep

_Linux tests only, UNVERIFIED on Windows._ All paths are inside the FRIDAY folder. A package carries none of these files, so an update, a reinstall and a normal uninstall leave them; "Delete all FRIDAY data" removes them. Files marked private are plain text on this PC: no toolkit and no kernel file tool reads a `*.private.json`, but they are not encrypted.

| What                                                         | Where                                                                                                                                | Note                                                                                                             |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Tools the owner added                                        | `tools\custom\<name>`                                                                                                                | the pack, its test result and the hash of the tested files                                                       |
| Older versions of an added tool                              | `backup\capabilities\<name>-v-<stamp>`                                                                                               | the newest 5; they stay when the tool is removed                                                                 |
| Settings of added tools and which keys were given            | `config\security\tool-settings.json`                                                                                                 | never a key value; keys are in the encrypted secrets store. An older `config\tool-settings.json` moves here once |
| Runs of every kind                                           | `logs\tool-runs.jsonl`, and the part before it in `logs\tool-runs.1.jsonl`                                                           | one row per run: item, starter, result, time; no input and no output. Clear history on the pages removes it      |
| Answers of web toolkits                                      | `cache\toolkits\<toolkit>`                                                                                                           | safe to delete                                                                                                   |
| Sample files for Try                                         | `samples`                                                                                                                            | written on the first Try; an existing file is never replaced                                                     |
| Contacts, snippets and links, UPI id and name, fund holdings | `memory\contacts.private.json`, `memory\snippets.private.json`, `memory\money-desk.private.json`, `memory\mutual-funds.private.json` | private; a `.bak` beside each                                                                                    |
| Study cards                                                  | `memory\study-cards.json`                                                                                                            | up to 20,000 cards                                                                                               |
| Work setups, radio favourites, reading list                  | `config\work-setups.json`, `config\radio-favourites.json`, `config\reading-list.json`                                                | a damaged file is reported and left as it is                                                                     |
| Undo steps and profiles of environment variables             | `state\dev-env.json`                                                                                                                 | encrypted in the packaged app                                                                                    |
| Two-step sign-in keys                                        | the secrets store, ids `otp.<name>`                                                                                                  | encrypted                                                                                                        |
| Undo of the last 50 renames                                  | `backup\toolkits\bulk-rename`                                                                                                        |                                                                                                                  |
| Presentations before an edit                                 | `backup\toolkits\slides-studio\<stamp>`                                                                                              | never cleaned up by FRIDAY                                                                                       |
| Where deleted and overwritten files came from                | `.friday-trash\origins.jsonl`                                                                                                        | the last 2,000; lets Recycle Bin put FRIDAY's own copies back                                                    |
| Copies whose old place is unknown                            | `Restored`                                                                                                                           | written by Recycle Bin, restore_backup                                                                           |
| Bank branch list                                             | `cache\india-codes`                                                                                                                  | about 33 MB, only when downloaded                                                                                |
| Last results of Windows repairs, QR codes of a share         | `cache\toolkits\windows-repair\last-results.json`, `cache\toolkits\local-share`                                                      | the QR picture is deleted when the share ends                                                                    |

Tasks and books have no second store: Tasks & Day Planner and Money Desk use the rows of the Tasks page and of Hisab-kitab.

### What the other capabilities and sections keep

_2026-12-26, Linux tests only, UNVERIFIED on Windows._ The same rules as above: inside the FRIDAY folder, in no package, left by an update and a normal uninstall. What the copy made before an update holds is decided file by file (section 3): settings, chats, memory, databases and his items are copied; `library`, `projects`, `logs` and `backup` stay in place and are not.

| What                                                       | Where                                                                                    | Note                                                                                               |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Which added item may run                                   | `config\security\capability-trust.json`                                                  | the exact hash that passed; damaged with no `.bak`, every added item is off                        |
| Switches of all six kinds                                  | `config\capabilities.json`                                                               | an old id counts for the item that took it over until he switches that one                         |
| The owner's yes to a plugin, and the times plugins set     | `config\security\plugin-grants.json`, `config\security\plugin-schedule.json`             | an older file in `config\` moves here once; the newer copy wins                                    |
| What a plugin keeps                                        | `plugins\data\<slug>\` (`storage.json`, `memory.json`, `insight.json`)                   | a plugin outside `plugins\installed` uses `<segment>__<slug>`; 200 values, 64 KB each, 1 MB in all |
| Records of a module                                        | `data\modules\<segment>-<slug>.json`                                                     | at most 8 MB; stay when the module is removed, unless he says otherwise                            |
| Runs of workflows                                          | `logs\workflow-runs\<run id>.json`                                                       | newest 20 of each workflow, 90 days; private answers never arrive here                             |
| Undo of agent runs                                         | `logs\agent-undo`                                                                        | the last 50                                                                                        |
| Kept versions of an item                                   | `backup\capabilities\<id>-v-<stamp>`                                                     | the newest 5, with switches and settings, and the data after a removal with data                   |
| Shipped items an older FRIDAY had copied                   | `backup\capabilities`                                                                    | moved at the first start after 1.3.5.7 when untouched; nothing is deleted                          |
| Collections                                                | `library\collections.json`, words read from a source in `library\collections\<key>.json` | the export file carries the sets, never the words or the files                                     |
| Prompts                                                    | `memory\snippets.private.json`, rows of kind `prompt`                                    | the store of the Snippets toolkit; no second one                                                   |
| Packs of his own, and what each pack switched              | `config\capability-packs.json`                                                           |                                                                                                    |
| Channels, paired people, what a service may do without him | `config\connectors.json`, with the service                                               | no message text is written to disk; keys are in the encrypted secrets store                        |
| Outside MCP servers                                        | `config\mcp-servers.json`                                                                | names of secret values only                                                                        |
| Minutes and uploads of the cloud ears                      | `config\voice-ear-usage.json`                                                            | counted against his limits                                                                         |
| Work setups                                                | `config\work-setups.json`                                                                | now also quiet, sound level and model                                                              |
| Working copies of added plugins                            | `temporary\processing\plugin-packs`                                                      | safe to delete                                                                                     |

Stores of the window are state files (section 5a), each under its key:

| Key                                                                  | Holds                                                                    |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `friday.agent-runs.v1`                                               | the last 60 agent runs, private results left out                         |
| `friday.agent-memory.v1`, `friday.agent-schedule.v1`                 | notes, folder and time of each agent; when it last came                  |
| `friday.workflow-triggers.v1`, `friday.workflow-trigger-switches.v1` | when a trigger last fired, failures in a row; the switch of each trigger |
| `friday.background-jobs.v1`                                          | jobs switched off, the pause, last times                                 |
| `friday.personal-desk.v1`                                            | to-dos (an older store; the Tasks page is the same one)                  |
| `friday.brain.identity.v1`                                           | the rule book                                                            |
| `friday.skill-trials.v1`                                             | how a learned skill did before it came into use                          |
| `friday.terminal.v1`                                                 | his saved commands, at most 200; a line with a key is refused            |
| `friday.n8n.settings.v1`, `friday.n8n.runs.v1`                       | four settings; the last 50 runs                                          |
| `friday.work-setup-before.v1`                                        | what was set before a work setup, to put it back                         |
| `friday.upgrade-options.v1`                                          | choices of the Import page                                               |

**Export everything** (Settings, Backup & Restore) is one file with preferences, memory, rules, paired people, collections, automation settings, to-dos, n8n switches, saved commands, prompts, packs and work setups. It does not hold the n8n address, model favourites, routing or the autonomy dial. A restore adds what is missing and leaves what is there; paired people come back paused.

**Going back to 1.3.5.7** keeps the data: its code opened a root this build had used, on Linux.

### FRIDAY Test has a program folder of its own

_Status and evidence: 2026-11-21._

The FRIDAY Test installer (`PRODUCT_NAME` "FRIDAY Test", app id `dev.friday.desk.test`) installs into `<root>\TestApp`, not `<root>\App`: `installer/build/installer.nsh` sets `FRIDAY_APP_DIR` and its length `FRIDAY_APP_TAIL` once per product, before the installer-only block, so both passes use it. Test still shares the FRIDAY folder (models, voices, runtime) and keeps its own data under `<root>\profiles\test`; its uninstaller removes only `<root>\TestApp` and `HKCU\Software\FRIDAY Test`. `profiles\test` survives every Test uninstall (keep or silent: Test has no delete choice), every update and FRIDAY's own Delete all (see "FRIDAY Test and FRIDAY in one folder" below); it goes only when the owner deletes it by hand (unverified on Windows). **One-time step on a PC that had FRIDAY Test before this change:** the old FRIDAY Test lives in `<root>\App`, the official program folder, and its uninstaller (old code, run by the new Test Setup before it installs) removes that folder. Uninstall the old FRIDAY Test first, then install the official FRIDAY again over the same folder (data is kept), then install the new FRIDAY Test. Compiled with NSIS 3.09 on Linux in both passes for both products, 0 warnings. The FRIDAY Test Build run of 2026-11-21 (run 4) proved the Test installer on a hosted Windows runner puts the program in `<root>\TestApp` and records `HKCU\Software\FRIDAY Test\InstallPath`; it failed only because `scripts/windows-installer-smoke.ps1` still looked in `<root>\App`, and the smoke now takes the program folder from `-Product` the same way.

### Recorded destinations and the install inventory

_Status and evidence: R12; Linux unit tests only, unverified on Windows._

Every row of the setup plan (`platform`, `toolkit`, `required`) carries `destination: { home, where, rel }` from `electron/plan-platform.cjs` (`destinationOf`): `home` is `system` for a PC thing (driver, VC++, WebView2, Node, Python, Git, the Electron cache, winget tools, Ollama's store) or `friday-root` for a FRIDAY thing, `rel` being its folder under `<FRIDAY_ROOT>` as the table above names it. Doctor's `Install destinations` row checks that each FRIDAY item exists at that folder; a PC item keeps its own probe.

**Models and browsers that other programs fetch for FRIDAY** (Ollama, Playwright, Hugging Face; `electron/tool-places.cjs`, 2026-12-26; UNVERIFIED on Windows) follow one rule, in this order: a variable the owner set wins (`OLLAMA_MODELS`, `PLAYWRIGHT_BROWSERS_PATH`, `HF_HOME`); what already lies in the FRIDAY folder is used there; what already lies in the program's own place on the PC is used there, never moved, never fetched twice and never removed with FRIDAY, because other programs may use it; with nothing anywhere FRIDAY fetches it into `models\ollama`, `runtime\browsers` or `models\huggingface`, so it moves and goes with her folder. The variables live in FRIDAY's own process and the programs she starts; nothing is written into Windows. Doctor names what lies outside (`Stores outside the FRIDAY folder`).

**Python** (`electron/python-places.cjs`, the one list of places for the app and the scripts): an environment (`runtime\.venv` and the others in the root) is where packages go, and `pip` never writes into a Python of the PC; a base is only what an environment is built on, FRIDAY's own ones in the root first. An environment writes the absolute folder of its base into `pyvenv.cfg`, so after a move, a rename or a copy of the root that one path is put right when the same base lies in the new place; `pyvenv.cfg.before-move` exists only while that runs, and is put back when the environment does not start. The mark `.friday-kernel-deps` inside the environment says which packages it holds. UNVERIFIED on Windows.

`<root>\inventory.json` (`electron/install-inventory.cjs`, schema 2, 2026-12-20; Linux unit tests only, UNVERIFIED on Windows) is the one root index of what is installed, read by the app through `inventory:read`. It has one row per Install Manager tool, model folder, speech size, FRIDAY llama.cpp engine, training kit, the Python environment, Ollama model (read offline from the manifests of Ollama's store) and OCR language data, each with its home (`friday-python-env`, `friday-runtime`, `friday-training`, `friday-models`, `friday-speech` inside the root; `machine`, `ollama-store`, `npm-global` outside it), path, version and update flag, and totals per home. Rules:

- Only a whole model or speech folder counts as Ready; the other states are Incomplete, Downloading, Untrusted (an engine build that is not trusted) and Unverified (`installed: null`, neither installed nor missing).
- Ollama's store is its own home, `ollama-store`: `OLLAMA_MODELS`, else the user's `.ollama\models`. Delete all FRIDAY data does not remove it unless `OLLAMA_MODELS` points inside the root.
- Setup's ledger and setup's install inventory (`runtime\setup-ledger.json`, `runtime\install-inventory.json`) are merged into each row as `row.setup` with setup's note; there is no third file. A ledger written on another PC is ignored.
- An index written for another root, or of schema 1, is rebuilt; the tool rows of the last Install Manager scan are kept (a schema 1 row is kept when it is not a folder row). A kept row starts again from what that scan itself found, so a setup record that is gone or changed never leaves it Ready.
- It is written only when it changed and hashed in `integrity.json`; the copy sent to the page and to chat has root-relative or scrubbed paths only and names no absolute path. It adds no second detector or installer.
- An Install Manager job that installs or updates a tool also records its place (`toolchain.cjs` `recordedOutcome`), so the next probe finds it without a download.
- Voice reads the speech sizes on disk from this index: with the wanted size missing it uses the largest size on disk that is not larger (`preferredSpeechSize`), and the kernel's CUDA ear steps down on a full card only to a small ear already on disk (`<root>\cache\stt\small`, or faster-whisper's own cache), else it opens on the CPU at int8; nothing is downloaded for a step-down (`kernel/stt.py` `small_ear_target`).

Research record (2026-12-20): the Ollama FAQ (https://docs.ollama.com/faq) says the store is `OLLAMA_MODELS`, else `%USERPROFILE%\.ollama\models`, and that the tray app reads changed variables only after Quit and a restart. ADOPT: list Ollama models offline from the store's manifests. Not built: restarting a running tray Ollama with the plan's settings (FRIDAY_STATE.md, Next priorities, M4).

### Deleting voice data

The voiceprint lies in `<root>\security\voiceprint.json`. One an older FRIDAY kept in `%APPDATA%\FRIDAY` is copied there once (step `0002-voiceprint-home`, compared byte by byte) and read in the old place until then; the old file stays for a way back to that version.

Deleting voice data (Settings, Voice) clears the voiceprint in every place it was ever kept in, the voice caches and the temp clips, and also the local reply clips in the spoken-reply cache. It removes only files named the way FRIDAY names them (a 16-hex clip, or a 40-hex `.mp3` or `.wav` reply), never follows a link out of its root, removes no folder, and reports the counts it removed. Linux unit tests only; Windows unverified.

### Research record: program and data apart (2026-10-25)

Program and data apart: [electron-builder NSIS](https://www.electron.build/docs/nsis) keeps `deleteAppDataOnUninstall` off by default and identifies the install by its GUID, so ADOPT (already the contract). Forcing winget installs into the root: [winget install](https://learn.microsoft.com/en-us/windows/package-manager/winget/install) `--location` only works when the package manifest exposes a location to the installer, and Docker, Visual Studio and CUDA need system folders, services and PATH, so REJECT; they stay on the PC and are recorded. Ollama keeps models in `%USERPROFILE%\.ollama` (`OLLAMA_MODELS` changes it) and its uninstaller leaves a custom folder alone ([Ollama on Windows](https://docs.ollama.com/windows)); moving it would change the owner's own Ollama, so REJECT, and the inventory lists Ollama and the models page reads its tags. The electron-builder and the Ollama page were read on 2026-12-26 and say this; the winget page was known from a search snippet only. Since then FRIDAY sends what she fetches herself into the root (Recorded destinations, above).

### Source checkout used as the FRIDAY root

The root holds FRIDAY's source and the owner's things side by side then; the map above says which is which, and nothing of his is a change to Git. `.gitignore` carries a block written from the same table (`npm run arrange`): it names his places, the downloads and what can be made again. An empty folder has no placeholder file in Git, because setup makes the folders. `scripts/run-state.cjs begin`, the first step of setup and of the build, calls `ensureStructure`, before Python or anything else is there. Unit tests and real runs in folders with odd names (Hindi, spaces, `&`, brackets) on Linux; nothing run on Windows.

The owner's items, chats and downloads in such a root are never packed into the EXE (`scripts/pack-plan.cjs`, [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md)).

### Downloads staged before a folder exists

Setup and the build write models to `.friday-dev` in the checkout when no folder is selected and record that location. On boot and on `workspace:set` the app moves each staged speech weight (`cache/stt/*`), model (`models/*`) and installer (`runtime/installers/*`) into the root through `electron/staged-assets.cjs`, only into a place that is still free, so nothing is overwritten and nothing is downloaded twice. The staged database, memory and settings are never moved. `FRIDAY_ADOPT_STAGED=0` turns it off.

### Root resolution for a repo build and for the installed app

Root resolution order for a repo build on Windows: `FRIDAY_WORKSPACE_ROOT`, then the folder CMD was opened in (`cmd-override`, whatever its name; `FRIDAY_USE_CMD_FOLDER=0` opts out), then the registry or settings pointer, then the development folder. FRIDAY adopts a folder and never moves it: a differing older folder and everything in it stay where they are, and no install, update, rollback or app-only uninstall destroys user data under the root. The folder a repo build uses is printed as `FRIDAY folder: <path> (<source>)` (`env`, `registry`, `settings`, `own-checkout`, `cmd-override`, `cmd-folder`, `dev`). On Windows, from a checkout, the folder CMD was opened in is the FRIDAY root whatever its name and beats any other saved pointer, also one that holds real data (`database`, `config`, `models`, `memory` or `runtime` not empty). The saved pointers (`HKCU` and the settings `workspaceRoot`) are rewritten to it once per run and a plain note names the old folder; the old folder and its data are never deleted or moved, and `FRIDAY_WORKSPACE_ROOT="<old>"` keeps using it. Only `FRIDAY_USE_CMD_FOLDER=0` keeps the pointer; a folder Setup made for itself gives way too. A saved pointer to a folder that no longer exists is checked against its drive. When the drive (or network share) is present and the folder is really absent (not found), the folder was deleted, so Setup, Doctor and the build re-point `HKCU` `WorkspacePath` and the settings `workspaceRoot` to the CMD folder once (one line, nothing deleted or moved; not with `FRIDAY_USE_CMD_FOLDER=0` or on CI). When the drive itself is missing (unplugged, locked or disconnected), or the folder is there but cannot be read now (access refused or busy), the CMD folder is used for that run only and the pointer is kept (`scripts/friday-root.cjs` `folderGone`; Linux unit tests only, unverified on Windows). `FRIDAY_WORKSPACE_ROOT` still wins over everything. Unit tests only, unverified on Windows. The root descriptors `root.json` and `permissions.json` are written at build time. The package ships only `installer\build`, never the other `installer` folders, so a rebuild never packs the previous EXE. Unit tests only; nothing run on Windows.

The installed app recognises its own root the same way: when `App\FRIDAY.exe` (`TestApp` for FRIDAY Test) sits beside the folder's own data (`root.json`, `database`, `config`, `memory` or `models`), that parent folder is the root and beats a different `HKCU` or settings pointer (`friday-paths.ownRoot`, used by `resolveWorkspaceRoot`). The pointers are rewritten to it, the log says the other folder is left as it is, and its data is never moved or deleted. The portable EXE, a development run and a program folder with no data beside it keep using the recorded pointer. Setup adopts the folder a CMD build left it in before any recorded `WorkspacePath`, writes `WorkspacePath` and the `OwnedRoot` or `AdoptedRoot` mark to it, and keeps the uninstall guards. Unit tests only, unverified on Windows.

### Local builds

A CMD build places its outputs under `<root>\installer\installers\<version>\`, `<root>\installer\manifests\local-build.json` and, when asked, `<root>\installer\packs\<tag>\` ([FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md), "CMD placement"). All three are data folders that an update, a rollback and an app-only uninstall never delete. The app finds and adopts such builds by the rules written there (in place, copy and never move, never overwrite, never delete the source, config pins win). The first start after a CMD build runs in this order: `ensureStructure`, adopt staged downloads and local builds, discover local builds, `localSource` marks on `inventory.json` (rows may carry the additive `localSource {origin, dir}`; adoption by hash compares size, then SHA-256). `ensureStructure` is the one implementation of the layout: aliases are matched case-insensitively with exact spellings first, nothing is created through a link, `verifyRoot` lists links that leave the root or dangle under `outside`, and a root that is also the source folder (package name `friday`, read with a UTF-8 byte-order mark tolerated) gets the same folders, but there an older name is renamed only for the closed list of names it was renamed for before, so a `tests` or `tmp` of the owner's stays what it is; `backend/` and `frontend/` are not made any more. Not adopted from a build root: `runtime\installers` and `runtime\engines` (no bundle entry or catalog SHA-256), and `config/friday-core.json` pins are not consulted.

### Changing the FRIDAY folder

_Status and evidence: `electron/root-move.cjs`, `core/__tests__/root-move.test.ts` and real runs on Linux, a cut in every phase included; UNVERIFIED on Windows._

"Change FRIDAY folder > Copy my data" copies, it never moves. The service stops; the free space is checked; each file of a class that is his (`move` in `KINDS`) is written beside its new name as `.partial` and compared with the old one by size and SHA-256 (weights and installations by size); a database is asked whether it is whole; a file of another content with that name in the new folder goes to `backup/before-copy-<time>/`. Only then the folder in use changes. A cut, a full disk or a locked file leaves the old folder in use and untouched, and a second try goes on from where it stopped (`system/root-move.json` in the old folder). The old folder is always kept. A name nobody listed at the top of the root is his: it is named and not copied. The installed app, which otherwise belongs to the folder it lies in, follows the owner's choice through the same record.

### The portable EXE has its own root

The portable EXE is not an installation, so it never uses the installed FRIDAY's root, its settings folder (`%APPDATA%\FRIDAY`) or its registry pointer. `electron/portable-data.cjs` gives it `FRIDAY-Portable-Data` beside the portable file (else `%LOCALAPPDATA%\FRIDAY-Portable-Data`, also when the file sits inside a source checkout whose `release\` the next build deletes; `FRIDAY_PORTABLE_DATA` names another home and `FRIDAY_PORTABLE_ROOT` another FRIDAY root; a `FRIDAY_WORKSPACE_ROOT` in the shell is ignored): `userData` for Electron's settings and single-instance lock, and `FRIDAY` as its FRIDAY root. It never writes `HKCU\Software\FRIDAY\WorkspacePath`. Removing the portable file removes nothing else; deleting `FRIDAY-Portable-Data` removes its data.

### GPU choices and state (userData; 2026-12-12, Linux unit tests only, UNVERIFIED on Windows)

`gpu-mode.json` (the owner's Graphics acceleration and Compute choice), `gpu-state.json` (the live state the kernel re-reads before each model load), `runtime-budget.json` (the live thread ceiling the kernel re-reads when it builds a speech session, only while the PC is stressed) and `permission-guide.json` (per-item "Not now" and the first-run popup's "seen") live in Electron's `userData` folder (for the portable EXE, `<FRIDAY-Portable-Data>\userData`), never in the page's storage. App-only uninstall keeps them; they hold no secret and no path outside the FRIDAY folders. The portable EXE reads and writes no Windows graphics preference.

## 3. Update backup / rollback

What happens to each place when the program or the folder is updated stands in section 4b, table "Update".

### Backup and rollback follow the class of each file

_Status and evidence: `filesToCopy` and `rollbackSteps` in `electron/update-safety.cjs`, `core/__tests__/safe-update.test.ts`; proven on Linux with folders of 1.3.5.7; UNVERIFIED on Windows._

A folder that is also the source folder holds FRIDAY's files beside his in `config`, `skills` or `plugins`. So neither the copy before an update nor the rollback goes by top folders: each file is asked for its class.

| Class | Copied before an update | Put back by a rollback |
| --- | --- | --- |
| Settings, memory, brain data, databases, plugin data | yes | as they were at the backup; what was made since lies in `backup/rolled-back/<stamp>/` |
| Chats and page state (`state`), voice choices (`preferences`), corrected words (`glossary`), module data (`data`) | yes | a file only when it is gone or damaged, so newer chats are never replaced by older ones |
| His agents, skills, plugins, modules, workflows, tools | yes | each item the backup holds; one he made since stays |
| Library, projects, workspace, voices, pictures, weights, downloads, installations | no: too big; an update never touches them | no |
| FRIDAY's own files, caches, safety copies | no | no |

A backup an older FRIDAY made holds whole folders, her files among them; it is read through the same filter, so an older version file never comes back beside a newer rest.

### Backup, rollback and the in-app update

FRIDAY and FRIDAY Test update separately: the downloaded installers and their records (`updates/`) and the backups (`backup/releases`) are per product, official unchanged and Test under `<root>/profiles/test/{updates,backup/releases}`; every record and backup carries a product id, and one without a product field is never offered as a rollback (it is cleared once and logged). `electron/update-safety.cjs`: verify → `backupState` into `<root>/backup/releases/<stamp>` → install → health → `rollback` if needed. Protected copies exclude bulky `models` / `voices` from the backup set but must not be deleted by an update. Only the in-app update backs up first (`<root>\backup\releases\<version>-<stamp>`); a Setup downloaded and run by hand over an existing install keeps the data, replaces only `<root>\App` and has no backup of its own. The step order and the Setup command line are in [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md) (Update source and install). `updates/last-update-result.json` (written once a new version proved healthy, read by `github:update-state` as `justUpdated`, marked seen after the "Update complete" notice) is the only record of a finished update. A rollback replaces nothing by deletion: each current folder is moved to `<root>/backup/rolled-back/<stamp>/` before the backup copy is swapped in (rename, retried on an antivirus lock, undone if the swap fails), so what the owner made after the update stays on disk. How the FRIDAY folder is changed: section 2, Changing the FRIDAY folder. `config/github.json` is written through `safe-write` and read back from its `.bak`. If the recorded FRIDAY folder is not reachable at start (disk not connected), the folder page says so with a Retry that reopens that same folder, and the stored pointer is not changed until another folder is chosen. Setup's `PythonSetupPending` mark is read at start, logged, and cleared once the AI service answers. UNVERIFIED on Windows.

### Updating the checkout from GitHub (`scripts/update-root.cjs`)

`scripts\update-root.cmd` (or `npm run update:root`) fast-forwards the Git checkout that is also the FRIDAY folder, with no release and no app. It never deletes, overwrites, cleans, resets or stashes your data. Whether a file of a new version may be laid at a place is asked of `mayPlace()` (section 4a). What is measured before and after is `PROTECTED_AREAS` in `scripts/update-root.cjs`, held equal to `PATHS` of `electron/friday-contract.cjs` (`core/__tests__/ownership-contract.test.ts` fails when a folder is missing from either side), with `security` (the credential store, copied into the snapshot like the release backup does), `browser`, and the recorded voices (`voices`, `resources/voices`): `conversations`, `brain-data`, `memory`, `database`, `projects` (`workspace`, `sandbox`), preferences and state (`preferences`, `state`, `tasks`, `knowledge`, `library`, `data`), settings (untracked files under `config`, `.env*`), installed capabilities (`agents`, `plugins`, `skills`, `modules`, `workflows`, `tools` custom and installed folders), downloads (`downloads`, `temporary/downloads`, `updates`), installations (`installer/installers`, `App`, `runtime`, `profiles`), `models`, caches and logs, plus every file Git reports as untracked. A file counts as yours when Git does not track it. Before anything changes the small ones are copied to `backup/update-<UTC time>/files` with `manifest.json`; afterwards every one is compared again by size and SHA-256 and restored from the snapshot on a mismatch. An update that would write over one of them stops (exit 4). UNVERIFIED on Windows.

Snapshots of the whole-folder update live in `backup/update-<UTC>/` (`files/` the small data copies, `manifest.json` with `from`, `to`, `phase`, `finished`, `exitCode`, `undone`, `local-changes.patch` and `local-files/` for your edits, `dependencies.log`). The newest three finished ones are kept after a successful run; **Undo** and the panel's remove action (`scripts/update-root-snapshots.cjs`) work only inside `backup/update-<UTC>/`, and a remove refuses the newest successful one and one that may still be running. A snapshot is never created for a refused run that held none of your edits. Beside a downloaded installer (`updates/installers/<file>.exe`) the engine keeps `<file>.exe.sha256` (the digest recorded by the verified download, so the file is reused only when proven) and, for a download in progress, `<part>.etag` (the strong ETag the `If-Range` resume checks; removed when the file is committed). A backup folder under `backup/releases` without its `backup.json` is a copy that was cut short: it is not counted and is removed once ten minutes old.

**A folder with no `.git`** is updated from a source archive (`npm run update:root`, the archive route in `scripts/update-root-archive.cjs`; the source and token rules are in `docs/FRIDAY_BUILD_AND_RELEASE.md`). A new file, a new category and a new top folder of FRIDAY's arrive because the archive brings its own table; nothing lands in a place of yours. A file of yours that has the name of a new one of hers is copied first and named under NEEDS YOU. `system/update-archive.json` (with its `.bak`) is a state file like the record: the baseline `{ commit, branch, at, files: { path: sha256 } }` of what the last archive laid down. `.gitignore` lists it, the data guard skips it, and an update never replaces it except by writing the new baseline. A snapshot of this route has `route: "archive"` in its manifest and the folders `replaced/`, `local-files/`, `incoming/`, `removed/` and `baseline-before.json`; Undo works from them and never deletes a file: a file the update brought new goes to `added/`, unless you edited it since; then it stays and is named. Undo and an update that were cut (power, a closed window) can be started again and go on.

At the end the update says in plain words what it brought (items, defaults, packages, steps of the data) and what of yours stayed, and keeps it as `system/update-summary.json`; FRIDAY answers "what did the last update change" from it. The first update from 1.3.5.7 still runs the old script, so the table begins with the one after it.

### What the whole-folder update touches and keeps

_Status and evidence: 2026-12-14; Linux unit tests only, UNVERIFIED on Windows._

Data under the root is never changed: the data guard compares every protected file before and after, and a changed one is put back from the snapshot. Around it: (1) **Files that left FRIDAY.** With the record of the last update (`system/update-archive.json`) an unedited file the new version does not bring any more goes to `backup/update-<UTC>/removed/`. A folder unzipped and never updated has no such record: there only a file whose name and content FRIDAY once shipped goes (`scripts/retired-files.json`, written by `npm run arrange` in a clone), and every other file stays and is named, because it may be yours. Undo brings all of it back; `--keep-extra` leaves everything. (2) **Machine locks** (`package-lock.json`, `config/wheelhouse.lock.json`) that the archive moved are taken from it, the old copy goes to `replaced/`; a folder with no `.git` also brings `package-lock.json` to the newest stable versions inside the ranges before the install, keeping the committed copy as `package-lock.committed.json` in the snapshot. (3) **An interrupted apply** leaves the journal of `electron/source-update.cjs`; the next run puts the half-applied files back from the per-file backups once it holds the lock, and the build refuses while a `running` journal has no live lock. (4) **Held files**: a file another program holds is waited for with a bounded back-off before that file is rolled back, and the pre-flights (free space before the snapshot, programs running from the folder before the packages are replaced) refuse before anything is changed. The archive entries are checked before the first write (Windows-safe names, CRC-32, duplicates, case twins) and `.ps1`, `.cmd` and `.nsh` keep CRLF. The decisions and sources are in [docs/FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md#update-flow-audit-and-the-setup-disk-rule-2026-12-14-linux-unit-tests-only-unverified-on-windows).

### The update record and lock (`electron/update-record.cjs`)

`<root>/system/update-record.json` (with its `.bak`) and `<root>/system/update.lock` are state files, not source and not data of the owner's making: `.gitignore` lists them, install and uninstall (keep data) never delete them, an update never replaces them, and `PROTECTED_AREAS` of `scripts/update-root.cjs` lists the record as the `update-state` area (copied into the snapshot, compared before and after) while the lock is left out of the guard because its heartbeat changes by design. The record holds `schemaVersion`, `sourceCommit`, `branch`, `builtCommit`, `buildId`, `version`, `installerSha256`, `installerPath`, `updatedAt`, `updatedBy` (`in-app`, `cmd`, `self`, `build`), `localChanges` and the last ten `history` entries, written atomically through `scripts/atomic-json.cjs`; a missing or corrupt record is rebuilt from nothing and is never fatal. The lock is created exclusively with the pid, the start time, who and a heartbeat; a lock whose process is gone (on this PC; a lock written on another PC is judged by its heartbeat alone) or whose heartbeat is older than ten minutes is taken over, one takeover at a time and only of the lock that was judged stale, so the app's update, `npm run update:root` and the assistant's own change never run together. When the app hands over to Setup the lock is rewritten with `handoff: { pid, file, startedAt }` (the launcher process): it stays held while that process lives, for fifteen minutes at most, and the first health result of the new version removes it (`clearHandoff`); `lockStatus()` tells the panel who holds it. The lock's in-process key is the resolved, on Windows lower-cased, folder path. UNVERIFIED on Windows.

### One definition of the owner's data, three kinds of saved copy, one truth for the version

_Status and evidence: final update round; Linux unit tests only, UNVERIFIED on Windows._

`electron/friday-contract.cjs` (`OWNERSHIP.data`, `DATA_SUBPATHS`, `UPDATE_EXTRAS`, `isOwnerData`) is the only source. The CMD update (`PROTECTED_AREAS`), the archive route (`isOwnerPath`), the in-app source update (`isProtectedLocal`, which now also refuses a file under any data folder even when none exists yet), the importer (`isUserData`), the storage manager and the installer's Delete-all and adopted-folder lists all read those names; `core/__tests__/protected-data-one-source.test.ts` fails when one of them drifts. The in-app source update and imports (`electron/importer.cjs`, `electron/import-transaction.cjs`) save a copy **per file** before replacing it (`backups/import-<stamp>/files/<path>` with `import-manifest.json` `kind: "files"`), after a free-space check (the copies plus the incoming bytes, times 1.1; a full disk stops the update before anything is written, naming the need); a rollback puts those files back, removes the files and the now-empty folders the update created, and never removes a live top folder or a file the owner added meanwhile (older whole-folder backups still restore as before). The three kinds of saved copy are `backup/update-<UTC>/` (folder update snapshots), `backup/releases/<name>/` (the data copied before a release installer) and `backups/import-<stamp>/` (the in-app source update); `npm run update:backups` lists all of them with the restore command, `npm run update:backups -- --restore "<id>"` puts one back under the update lock (a release restore moves what it replaces to `backup/rolled-back/`), and the Updates > History and safety tab shows the same list with a restore button each. The record also holds `pendingVersion`: the version handed over to Setup or the Portable file (by the app or `npm run update:app`), written at the hand-over and settled by the next start of the app (`settlePending`: it becomes `version` when that version runs, and is dropped when Setup was refused or failed), so the CLI, the app and the EXE read one truth; a build clears it.

### Source update, portable update and what they leave

_Status and evidence: `electron/source-update.cjs`, `electron/portable-update.cjs`, `electron/github-assets.cjs`; Linux unit tests only, UNVERIFIED on Windows._

A source-archive update (a source checkout only) extracts into `<root>/updates/import-<id>`, backs the touched top-level folders up to `<root>/backups/import-<stamp>` and copies file by file; it records its plan and progress in `<root>/updates/source-apply.journal.json` before each step, so a crash is rolled back from that backup (or its half-extracted folder dropped) at the next start. It never replaces a file of an `OWNERSHIP.data` folder, `.env*`, `config/*.local.*`, `config/github.json`, `.git` or `node_modules`, and never deletes a file that is not in the archive. Downloaded release files live under `<root>/updates/installers` (Setup, Portable and test builds; FRIDAY Test: its own `profiles/test/updates`), `updates/release-files/<tag>` and `updates/sources` (source archives with a `.sha256` sidecar); a large download keeps `<file>.segments.part` and `<file>.segments.part.json` until it is complete (removed with their installer, or after a week). Retention after a healthy update: the newest two staged `import-*`/`stage-*` trees, source zips and import backups stay, plus the backup a rollback would use; `.part` files older than a day go; nothing outside `<root>/updates` and `<root>/backups/import-*` is touched. The Portable update leaves the old and the new Portable file side by side and `<root>/updates/portable-update.json` (`pending`, `done`, `not-started` or `failed`) naming the file to go back to.

### What a backup covers

_Status and evidence: `electron/update-safety.cjs`, unit tests._

`backupState` and `backupStateAsync` return `{ ok, backup, copied, absent, keptInPlace, complete }` and write the same into `backup.json`: `copied` is what was copied (`OWNERSHIP.backedUp` folders that exist), `absent` is a backed-up folder that did not exist (nothing to lose), `keptInPlace` is owner data that exists but is not copied (models, voices, downloads, runtime ... : an update never touches it and a rollback does not restore it), and `complete` is true when every backed-up folder that exists was copied. A copy that fails is an error with nothing left behind, never a partial result. After a rollback, `previousInstaller` (the stable record's installer and SHA-256) can be started in one step (`github:run-previous-installer`) only when the file is still in `updates\installers` and its checksum matches; otherwise the answer names the path.

### Update data safety, audit of 2026-12-19 (Linux tests only, UNVERIFIED on Windows)

**What an update never touches.** A file the archive's own `.gitignore` names is never placed, never entered in the baseline and never moved away as "gone upstream". So a local zip or folder of another, used FRIDAY folder cannot overwrite the owner's `config\friday-settings.json`, provider keys or preferences, and a later GitHub update cannot move them out of `config`. A folder source is staged without its installs, data, weights, backups and gitignored files (`electron/importer.cjs`). A file that cannot be read is still copied, or the scan fails, so no source file is dropped silently.

**SQLite files.**

- A SQLite `-wal`, `-shm` or `-journal` file belongs to its database. It is never restored on its own, by the data check after a folder update or by Undo.
- A missing or empty database comes back only together with the working files from its own snapshot.
- A live working file of another moment is first moved to `backup\update-<UTC>\set-aside\` and kept, never deleted.
- If a live working file cannot be moved, the database is not put back, and the run reports it.

**Undo of a first archive update.** It sets `system\update-archive.json` (and `.bak`) aside as `.stale` and clears the recorded commit. The next update then saves every file it replaces before it writes, and does not keep the restored files as "your edits".

**In-app folder jobs.** A folder update, a build, an Undo and a setup retry each run with the kernel stopped, and the kernel is started again when the last job ends. Quitting during a job asks first.

**`update:app`.**

- It reads the version of the installed app (`<root>\App\resources\config\friday-version.json`), not the version of the folder's sources.
- It closes FRIDAY before it backs up the data, and starts it again if Setup was never reached.
- `--portable` backs up and records in the Portable EXE's own data folder.

## 4. Uninstall

**Verified on Windows (owner, 2026-12-15):** installing, uninstalling with keep data, and uninstalling with erase all data. The notes below marked unverified are the guards and edge cases around them (a refused root, adopted and linked folders, an interrupted Setup, files an antivirus holds, FRIDAY Test beside FRIDAY).

### What each choice does

_Status and evidence: 2026-12-26; the real Setup and uninstaller built with electron-builder and run under Wine on Linux (install, keep, erase, reinstall, the page and its questions by clicks); `core/__tests__/uninstall-contract.test.ts`, `core/__tests__/uninstall-erase-switch.test.ts`. The PowerShell helpers ran in PowerShell 7 on Linux only. UNVERIFIED on Windows._

The page says all of this before he chooses; the box is not ticked, so keeping the data is what happens by itself.

| Step | Keep my data | Erase everything |
| --- | --- | --- |
| Stopped first | FRIDAY, her service and everything that runs from `App`; scheduled tasks, services, sign-in entries and start-up links that point into `App` | the same for the whole FRIDAY folder |
| Removed | `App`, and what is in the caches and scratch folders (`uninstall-steps.ps1 -Step clear`) | everything FRIDAY knows as hers or as his data with her, then the folder itself |
| Stays | everything else, also downloaded speech models and Python packages; FRIDAY installed into this folder again finds and uses it | the source code, when he keeps it; FRIDAY Test while it is installed there; programs elsewhere on the PC |
| Not FRIDAY's | stays | named, and gone only after a yes of its own; without it these files and the folder they lie in stay |
| Still held by a program | asked again, exit code 2 | named, tried again for some minutes and once more at the next sign-in |

Silent forms: `/S` keeps; `/S /DELETEDATA` erases; `/DELETEROOT` is the yes to a folder FRIDAY proves but did not make; `/DELETESOURCE` takes the source code too; `/DELETEOTHERS` takes the names no class knows. Without the last two the code stays, and his files and the folder they lie in stay. Settings, Updates, Repair and remove asks the same questions in the app (`electron/app-uninstall.cjs`) and passes the same switches.

Refused before anything is touched, besides the folders named under Uninstall root guards: the root of a network share, a folder inside Windows, and a folder that holds the Documents, Downloads, Pictures, Music, Videos, Desktop, OneDrive, ProgramData, Public or an application data folder.

A folder FRIDAY can neither prove nor made loses only the eight data folders named under Ownership marks. Pictures imported long ago into `resources/icons` stay when the data goes and the source code is kept, because they lie beside FRIDAY's own icon.

### Uninstall modes and the program folder

One line for each folder: `phaseTable` in `electron/friday-contract.cjs` (`uninstall-keep`, `uninstall-erase`), held to the uninstaller by `core/__tests__/uninstall-contract.test.ts`. NSIS welcome: default keep-data removes `<root>\App` and empties the caches and scratch folders. Tick “Delete all FRIDAY data and resources” (`StrCpy $FridayUnMode "delete"`) to remove the whole root when FRIDAY made it (see "Delete all removes the whole folder FRIDAY made" below). A normal (keep) uninstall also starts the detached retrying sweeper for `<root>\App` only (never the root), so a file Defender still holds no longer leaves a half-removed program folder; the sweeper stands down when `HKCU\Software\FRIDAY\InstallPath` exists again (a new Setup has run), and the old uninstaller of an update neither sweeps nor deletes `InstallPath`, `PythonSetupPending` or `LastInstallMode`. Setup checks free space (about 6 GB on a first install, 3 GB when `<root>\runtime\.venv` exists) and that a probe file can be created before it removes anything, and appends one line per install, with the Python repair's exit code and reason, to `<root>\logs\setup.log` (Linux unit tests and Wine only, UNVERIFIED on Windows). The credential store (`security/credentials`) is written through `safe-write` (fsync, rename retry, rolling `.bak`) and read back from the `.bak` when the main file is torn. A silent uninstall (`/S`) always keeps the data and, unless it is an update's, closes a running FRIDAY first (exit code 2, nothing removed, when it cannot); `Uninstall FRIDAY.exe /S /DELETEDATA` is the scripted form of the ticked box (FRIDAY Test never erases). `electron-builder.yml` `nsis.deleteAppDataOnUninstall: false`. The program folder's removal is checked (`customRemoveFiles`, the stock removal kept as it is): when `FRIDAY.exe` is still there after a real uninstall, Windows is asked to delete the folder at the next restart, a line goes to `<root>\logs\setup.log`, the owner sees what held it, and the uninstall ends with exit code 2 instead of 0 (the detached sweeper keeps retrying on its own). An empty `<root>\backup` is dropped after a successful Setup and after a keep-uninstall, and Delete all in a folder FRIDAY did not make also removes `logs\setup.log` and the folders emptied by it (plain `RMDir`, never `/r`). Wine only, UNVERIFIED on Windows.

TEST installs use `dev.friday.desk.test` so they cannot overwrite Official data. Isolation: [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md).

### Uninstall root guards

_Status and evidence: NSIS, unverified on Windows._

Before anything is deleted the recorded `WorkspacePath` is normalised (the `\\?\` and `\\?\UNC\` prefixes stripped, junctions followed to the final path) and refused, in both modes, when it is a drive root, the user profile or one of its shell folders (Documents, Desktop, application data), the Windows folder, a Program Files folder, or a folder above the parent of the install folder. Delete mode erases the whole folder only for a marked root (see Ownership marks below); a folder that merely looks like a FRIDAY root (a `database` folder, `workspace.json`) is no longer enough. A refused root leaves the data alone and keep-data is the result. Setup records `InstallSourceDir` (the folder Setup ran from, removed on uninstall); when the data folder is moved aside it records `DataMoveNote` and `DataMoveFrom`, and a FRIDAY Test install never drops the note. The data folder is moved with one atomic `Directory.Move` that fails when the destination exists; the move never crosses volumes: when the destination is on another drive nothing is moved, the data stays where it is, and the message says so (no partial move). The installer catalog reads them from the registry and shows a data-move row on Windows (`electron/installer-catalog.cjs`; unverified on Windows). Ledger rows that are damaged or of an unknown shape are tolerated. The program folder's `runtime` is replaced on an update (during an update the old uninstaller leaves `App\runtime` and `app.asar.unpacked` to electron-builder's own move) and the venv is rebuilt offline from the wheelhouse inside the EXE.

### Ownership marks

_Status and evidence: HKCU `Software\FRIDAY`; Linux tests only, UNVERIFIED on Windows._

Setup writes one of two marks for the root. `OwnedRoot` means FRIDAY owns the folder: Setup created it (new or empty folder), or, later, `OwnedRoot` names it AND either the program `App\FRIDAY.exe` is still in it, or `WorkspacePath` still names it AND `OwnedRootStamp` matches. The stamp is the folder's creation time, volume serial and file index, compared as exact text; an old creation-time-only stamp counts as no stamp, so the folder is adopted. A folder deleted by hand and made again with other files is ADOPTED (the wizard asks once, a silent run adopts); a link is never owned. `AdoptedRoot` means any other folder; `AdoptedPreexisting` lists EVERY FRIDAY data folder it already holds, even under an old mark, so Delete all removes only data folders FRIDAY itself added. "Delete all FRIDAY data" removes the whole folder only for an `OwnedRoot` that equals `WorkspacePath` and is the parent of the install folder. Otherwise it removes only FRIDAY's 8 named data folders (`memory`, `conversations`, `brain-data`, `database`, `security`, `voices`, `models`, `runtime`) that the adoption record (`AdoptedRoot` plus `AdoptedPreexisting`) shows were not there before, never through a link; with no record, or an unreadable or half-written one (a value not starting with `,`), nothing is deleted. A data folder holding only `.gitkeep` or `.gitignore` files, or nothing, is FRIDAY's own skeleton and is emptied. In a source checkout FRIDAY did not make, the named data folders are emptied and Git's placeholders stay; in `models` only downloaded weights go. After a keep-uninstall, installing again into the same folder stays owned without a question (the stamp still matches), and the uninstaller refreshes the stamp while the program is still in the folder. The folder and the pointer (`WorkspacePath`) stay, and so do the FRIDAY folders under `%LOCALAPPDATA%` and `%APPDATA%` and the FRIDAY Test ones whenever anything was kept or refused: those app-data sweeps run only after a complete removal, never on a link, never on a folder equal to or holding the FRIDAY folder, and the closing message names what was kept; "Nothing of FRIDAY is left" appears only after a complete removal. A FRIDAY folder reached through a junction or symbolic link is never deleted as a whole. The broad source cleaner (`remove-source-root-data.ps1`, which exits 2 on a link root) runs only for an owned checkout holding `scripts\build-windows.cmd`; if it fails the pointer is kept and a message says so. On the uninstall page a folder FRIDAY did not make shows the box "Delete FRIDAY's own data folders too - the folder and your other files stay" with its own confirmation. FRIDAY Test never writes or deletes these marks. Keep-data is the default. A silent `/S /DELETEDATA` is honoured only as a whole token (`/DELETEDATAX` is not). An install made before the marks existed (the published FRIDAY 1.2.5.7 and earlier) has none, and the first update adopts it. Adopting it as it stands would record every data folder already there as the owner's, so a later "Delete all FRIDAY data" would keep all of them. So, in the update path only (an old FRIDAY is registered: its `InstallLocation` and `UninstallString`, read in `customInit`; never a fresh install, never FRIDAY Test), Setup proves the folder is the one that FRIDAY installed and records it as adopted with `AdoptedPreexisting` = `,` (nothing was there before): `InstallLocation` is `<root>\App`, `WorkspacePath` is the root, `<root>\App\FRIDAY.exe` and the registered uninstaller inside `<root>\App` exist, each path written the way Windows spells it (`GetFullPathNameW`, then `GetLongPathNameW`) before it is compared, the root is not a link, and every entry at the top of the root is on a closed list (the folders of `electron/friday-contract.cjs`, `conversations`, `brain-data`, `profiles`, `TestApp`, `backup`, the capability and data trees of `config/project-structure.json` that are not source folders (`debug`, `resources`, `system`), `engines`, `training`, and the root files the app writes: `root.json`, `permissions.json`, `registry.json`, `integrity.json`, `boot.json`, `inventory.json`, `workspace.json`, `version.json`, `manifest.json`, `friday.json`, `storage.json`, `transfers.json`, and the files the app writes into the root on its first run: `workspace.json.bak`, `README.md`, `CHANGELOG.md`, `.gitignore`, which the named erase of an adopted folder still never takes), a plain folder or file whose reparse-point bit (1024) is clear; the scan stops at the first entry that is not on the list. If any of it fails, the folder is adopted as before and the data folders it holds are kept. Delete all then removes FRIDAY's 8 named data folders and never the root, never `config` or any other file or folder. Residual risk, accepted: a folder of his own that has the name of one of those 8 (for example `models`) in such a root is erased by Delete all, where the previous behaviour kept it. The uninstaller also reads `OwnedRootStamp` again before it calls a root owned, and a stamp that no longer matches the folder leaves it adopted (a keep-uninstall refreshes the stamp while the program is in the folder; no stamp: decided as before). Linux unit tests only; the real update over a published release is run by the installer smoke, UNVERIFIED on Windows until its hosted run is read. `/allusers` anywhere on Setup's command line, either case, is refused with exit code 2 and the line "FRIDAY installs for your own Windows account only; /allusers is not supported."; the in-app update never passes it. The installer is forced per user (the `customInstallMode` macro, no elevation page), and the uninstaller checks its own folder (a `\App` or `\TestApp` tail, plus `FRIDAY.exe` or the uninstaller).

### Delete all removes the whole folder FRIDAY made

_Status and evidence: NSIS; Linux unit tests and a Wine run; the plain run of uninstalling with erase all data was verified by the owner on Windows on 2026-12-15, the proof and edge cases below were not exercised there._

For an `OwnedRoot` (a folder Setup made, equal to `WorkspacePath`, the parent of `App`, stamp matching, not a link) the one confirmation on the uninstall page ("This permanently deletes the WHOLE folder: ... Everything in it goes ... including any of yours ... Delete the whole folder?") covers the entire folder: after `close-friday.ps1 -ReleaseRoot` stops everything that runs from it, the uninstaller runs `RMDir /r /REBOOTOK` on the root (what an antivirus or the indexer still holds is deleted by Windows at the next restart), then the detached sweeper removes the program folder and the root recursively (`FRIDAY_SWEEP_ROOT`, about 90 seconds of retries), and the pointer and the key go with the complete removal. A file still held after the uninstaller is named "(still in use)" and the pointer stays. This REPLACES the earlier names-only rule (`un.FridayEraseOwnData` removed only `FridayUnNames`, kept the owner's files and removed the root only when empty): the sweeper's empty-only path (`FRIDAY_SWEEP_EMPTY`) and the named erase now serve only an owned root that FRIDAY Test shares (`TestApp\FRIDAY.exe` present, or `profiles\.test-keep-*` set aside by an update), where Test's files and every file of the owner's stay and are listed "(yours, not FRIDAY's)". Rules that stay: a folder FRIDAY cannot prove (no Setup record for it, the pointer names another folder, a link) loses only its named data folders that were not there before and keeps the folder, the owner's files and the pointer (a proven install folder is the next paragraph); a source checkout keeps its code unless the owner ticks the second box and confirms twice (`$FridayUnWipeSource`); a link, a drive, a shell folder and a root inside `App` are refused. The scripted form `Uninstall FRIDAY.exe /S /DELETEDATA` is that confirmation itself: whole folder for an owned root, only the named data folders for an adopted root or a checkout, and nothing for FRIDAY Test. Files no class knows need the separate yes described under What each choice does. The page checkbox reads "Delete all FRIDAY data too - the whole folder <folder> (cannot be undone)" (with FRIDAY Test in the folder: "...FRIDAY's own program and data folders in <folder>; FRIDAY Test and your other files stay (cannot be undone)"). A parity test keeps the named list equal to the contract and the legacy list.

### Erase all data removes the complete FRIDAY root, by proof

_Status and evidence: 2026-12-12; Linux source-contract and simulated-NSIS tests; the owner verified uninstalling with erase all data on his Windows PC on 2026-12-15, the PowerShell and Explorer edge cases such as a held file stay unverified._

Setup and the build put runtime, models, logs, installers and often a source checkout into the root before the first install, so the root is never empty and is adopted (`AdoptedRoot`), never marked `OwnedRoot`. Erase all then removed only `<root>\App`, which is the owner's report. Ownership is now decided by proof, not by emptiness (`un.FridayProveRoot`, output `$FridayUnProven`, beside the mark's `$FridayUnOwned`, so the answer is a tri-state: marked `1`, proven, or neither). A root is proven when FRIDAY (never FRIDAY Test) is the program, the root, `HKCU\Software\FRIDAY\WorkspacePath` and the parent of this program folder are one folder, `App\FRIDAY.exe` or the uninstaller is in that program folder, Setup's own record (`AdoptedRoot` or `OwnedRoot`) names the folder, and neither the folder as written, the pointer nor the program folder's parent is a junction or symbolic link. A drive, a profile or shell folder, a Windows or Program Files folder and a folder above App are refused first, exactly as before. Proven is the right to ASK, not to delete: the uninstall page then shows the whole-folder box and, before it deletes, a question that names the top-level files and folders FRIDAY did not make (`un.FridayListForeign`, at most ten names); only its YES (default No) sets `$FridayUnConfirmRoot`, which lifts the proven root to owned for that uninstall and runs the existing whole-folder path. The silent switch for the in-app route is `/DELETEROOT` (a whole word, only with `/S`, never for FRIDAY Test): Settings, Updates, Repair and remove asks the same question natively (`electron/app-uninstall.cjs`, which says "The WHOLE folder ... goes" and, for a source checkout, that the code stays) and then runs `/S /DELETEDATA /DELETEROOT`; the uninstaller proves the root from the registry again and a root that is not proven keeps the named-folders rule. A checkout (`scripts\build-windows.cmd`) keeps its second box "keep my source code" on the page, and a silent run removes the code only with `/DELETESOURCE`. Keep data never reads any of this. Before the delete, `close-friday.ps1 -ReleaseRoot <root>` always runs for a whole delete and now stops every program whose executable, command line or current directory is under the root (python, node, a model server such as llama, whisper or ollama started with a file under the root, a portable FRIDAY whose command line names the root), never the owner's shells and editors; it prints `Still running: <name> (process <id>)` and exits 1 when a holder remains, and the uninstaller prints a warning instead of hiding it (also when the script file is missing). The uninstaller stands in `%TEMP%` (`SetOutPath`) before `RMDir /r /REBOOTOK` so it does not hold `App`. A whole delete that leaves a held file no longer blanks the sweeper: the detached sweeper (`FRIDAY_SWEEP_ROOT`) retries for about five minutes, writes `%TEMP%\friday-uninstall-result.txt` ("FRIDAY was removed completely." or what it could not remove), and with `FRIDAY_SWEEP_FORGET=1` removes `HKCU\Software\FRIDAY` only after the root is gone and no new Setup has run. Delete-on-reboot (`/REBOOTOK`) stays the fallback. A portable FRIDAY unpacked into `%TEMP%` is stopped only when its command line names the root; one that cannot be tied to the root is left alone. Research record, 2026-12-12: NSIS cannot remove its current directory and Windows deletes a folder only when no process has a handle or current directory in it, taken from the existing in-repo evidence and not re-fetched this session (UNVERIFIED against the vendor pages); ADOPT stand-in-temp plus detached retry because it needs no dependency.

### An interrupted Setup

_Status and evidence: NSIS; Linux unit tests and a Wine run with a stub payload, UNVERIFIED on Windows._

Setup writes a provisional mark first: `OwnedRoot` and its stamp with `OwnedRootPending=1`, before the old uninstaller runs or any file is copied (`FridayProvisionalMark`, in `customCheckAppRunning`); the final write at the end of the file copy clears the pending flag. A later Setup treats a non-empty folder with no program and no pointer as its own when `OwnedRootPending` is `1`, `OwnedRoot` names it and the stamp matches (a folder deleted by hand and made again has another stamp and is adopted). Wine derives the creation time from ctime, so the stamp comparison itself ran only in unit tests with injected stamps. Before the old uninstaller runs, the installed program folder is copied to `<root>\backup\App.previous` (`TestApp.previous`), verified by size and file count, and put back by `FridayAppSettle` when the install ends without a whole new program (`.onInstFailed`, `.onGUIEnd`, the old uninstaller's failure, an incomplete unpack: exit code 3, and the start of the next Setup); `App.previous.extracted` marks a whole new program, and a successful install deletes the copy. The free-space floor adds the program folder's size when a program is installed. Exit codes: 0 done, 2 refused with nothing changed, 3 the new program could not be written completely and the previous one was put back.

### FRIDAY Test and FRIDAY in one folder

_Status and evidence: Linux tests only, UNVERIFIED on Windows._

FRIDAY Test refuses a root other than the one an installed FRIDAY uses (a silent run exits with code 2) and never rewrites `WorkspacePath`. FRIDAY's own Setup asks (wizard, default No) or refuses (silent, exit code 2 unless `/ALLOWTESTSPLIT`) when FRIDAY Test is installed in another root and the pointer does not already name the chosen folder. FRIDAY's Delete all leaves FRIDAY Test alone: `TestApp`, its profiles and the Test key stay and are named in the kept list; an entry that is a link is removed as a link only. The first FRIDAY Test update from an older build sets the Test profile aside to `profiles\.test-keep-<tick>` (value `HKCU\Software\FRIDAY Test\PendingProfile`) and `TestApp\runtime` to `<root>\TestApp-runtime-old-<tick>` (`PendingRuntime`) before the OLD uninstaller runs, and `customInstall` restores or removes them. The app restores the newest `.test-keep-*` into `profiles\test` at boot, before the folders are created, only when `profiles\test` is missing or only an empty skeleton (`restoreTestProfile` in `electron/friday-paths.cjs`); a keep or erase of FRIDAY Test never deletes a `.test-keep-*` folder.

### Uninstall and update, hardened

_Status and evidence: Linux tests only, UNVERIFIED on Windows._

`DataVersion` (`DataVersionTest` for FRIDAY Test) records the newest version that wrote the data; it survives a keep-uninstall and a Delete all that keeps anything, and goes only with a complete removal; the downgrade guard uses the higher of the uninstall key's `DisplayVersion` and `DataVersion`. An owned Delete all checks what remained and keeps the pointer, the key and the app data if anything stays. A root that is, or lies inside, `App` is refused in delete mode; the delete box is shown but disabled for a refused root, and the stock `--delete-app-data` switch is guarded the same way. The sweeper never passes a path to `cmd.exe` (it uses `[IO.Directory]::Delete`). `customUnInstallCheck` (and the current-user variant) ends a silent update whose old uninstaller failed with exit code 2 and a `/SD IDOK` message. `install-python.ps1` writes the interpreter path file as UTF-8 without a BOM, so a Hindi user name survives. `core/__tests__/single-root-install.test.ts` holds these rules.

### Pointer repair, safe closing and link-safe deletes (2026-12-19; Linux tests and an electron-builder makensis `-WX` compile of both installer passes only, UNVERIFIED on Windows)

From the owner's report: the uninstaller of a CMD-built install (`D:\FRIDAY-AI-ASSISTANT\App`) stopped with "FRIDAY could not move your data out of its program folder ... Your data is still in: D:\FRIDAY-AI-ASSISTANT\App\resources".

**Cause.** `scripts/friday-root.cjs`, loaded by the installed app from `<root>\App\resources\scripts`, took the packaged resources folder for a CMD checkout. It rewrote `HKCU\Software\FRIDAY\WorkspacePath` (and `workspaceRoot` in the settings) to `<root>\App\resources`. The uninstaller trusted that pointer, read the program's own files as "data inside the program folder", and tried to move them to `%USERPROFILE%\FRIDAY`:

- on another drive, the move stopped (the screenshot);
- on the same drive, the program files would have been moved and the real root cut off from the pointer.

**What changed.**

The root rules:

- A packaged resources folder (`app.asar` in it, or `process.resourcesPath`) is program files, never the CMD folder: `isPackagedResources` and `isUsableHome` in `scripts/friday-root.cjs`.
- Scripts loaded by the installed app use the app's own root, the folder beside `App` that holds `root.json`, `database`, `config`, `memory` or `models` (`fromPackagedProgram`, source `own-program`). That root comes ahead of every pointer.
- One rule reinterprets a saved pointer, with the same copy in `scripts/friday-root.cjs` and `electron/friday-paths.cjs` (`programPointerRoot`, pinned equal by a test):
  - a pointer reached through the program's packaged resources, or the program folder itself when it holds no data (`POINTER_DATA_MARKS`: `root.json`, `database`, `memory`, `conversations`, `brain-data`, `models`, `config`, `security`, `voices`), means `<root>`;
  - any other folder inside `App` is left to the keep guard below;
  - a portable run's temp resources names no folder.

Who repairs a bad pointer (only the pointer changes; nothing is moved):

- the app at start (`healed()` in `resolveWorkspaceRoot`, `electron/main.cjs`);
- a CMD run in that root;
- the uninstaller (`un.FridayRepairPointer`, called in `customUnInit`, the page and `customUnInstall` before every root guard);
- Setup (`FridayPointerHeal`, after FRIDAY is closed and before the old uninstaller runs). It writes a `pointer-repaired:` note, so reinstalling over an install with the old pointer works even with the older uninstaller already on the PC.

Setup never takes a FRIDAY folder inside a FRIDAY program folder:

- A remembered, typed or `/D` folder inside `<root>\App` (or `TestApp`) becomes `<root>`, with a `root-repaired:` note.
- A folder inside any other program folder (one that holds `FRIDAY.exe` and `resources\app.asar`) is refused, in the wizard and in silent runs (exit 2).

Closing:

- Setup runs the close helper it ships, extracted to `$PLUGINSDIR`, not the older copy in the program folder. The uninstaller runs its own copy.
- `close-friday.ps1` exit codes: 0 closed, 3 still running (each process named), anything else means the helper could not run. A helper that cannot run falls back to an inline PowerShell closer, then to a built-in closer that ends only programs whose image path is under the program folder (never a tree, never itself, never an `Uninstall *.exe`).
- A failed close names what still runs and offers Retry. The uninstaller says "run the uninstaller again"; Setup says "run Setup again". Cancel and silent runs end with exit 2.
- The process-directory cache is cleared on every read, so a reused process ID cannot get another program stopped.
- An elevated FRIDAY is found through the same `Win32_Process` list as every other rule (by name, with an unreadable path) and is named once.
- The in-app update's own `FRIDAY.exe` ancestor is ended only by exact path, and only in the forced pass.
- `-ReleaseRoot` skips FRIDAY Test in the same root.
- `-HelperRoot` stops only FRIDAY's own helpers (the kernel Python, a model server or runner, a FRIDAY from a build) before the source-checkout cleaner, never the owner's shells, editors or Node tools.

Deletes:

- An erase never follows a junction or symbolic link. `un.FridayUnlinkNested` walks a folder before every NSIS `RMDir /r` and removes each link as a link. A folder whose link cannot be removed is kept and named in the closing message.
- The detached sweeper cuts links on every pass and never uses PowerShell's recursive `Remove-Item` while a link remains.
- The delete-at-restart fallback, which a per-user uninstaller cannot use, is replaced by a next-sign-in clean-up (`HKCU RunOnce`), which stands down if FRIDAY is installed again.
- `remove-source-root-data.ps1` checks again after removing and exits 1 with `Still present:` lines when data it should remove remains. The uninstaller then keeps the pointer and names what stayed.
- A complete removal of a source checkout (the "keep my source code" box left unticked) counts as a whole delete, so the key, the pointer and the app data are cleaned too.

The in-app "Repair and remove" (`electron/app-uninstall.cjs`):

- The hidden helper runs a `%TEMP%` copy of the uninstaller with `_?=<App>`, from `%TEMP%` as its working directory.
- It waits for the exit code. On a non-zero code it adds a line to `<root>\logs\setup.log` and shows that the uninstall stopped before it finished.

## 4a. Who owns each folder (`PATHS` in `electron/friday-contract.cjs`)

Section 2 shows the table; these are its rules. `classOf(path)` answers for any path, and Setup, the update, the importer, the backup, the packing, the uninstaller, Git, `kernel/paths.py`, Doctor, the Folders page and the chat read the same rows. The older names (`OWNERSHIP`, `OWNER_SEGMENTS`, `DATA_SUBPATHS`, `UPDATE_EXTRAS`, `isOwnerData`, `isNeverPlaced`) are views of it. `core/__tests__/path-classes.test.ts` and `core/__tests__/ownership-contract.test.ts` hold it.

| Kind | Whose | An update | Copied before an update | Carried by "Copy my data" | Packed in the EXE |
| --- | --- | --- | --- | --- | --- |
| `source`, `shipped` | FRIDAY's | replaces it; an edited file is copied first and named | no | no | by the positive list only |
| `program` (`App`, `TestApp`) | FRIDAY's | Setup replaces it whole | Setup keeps `App.previous` until the new one stands | no | it is the EXE |
| `settings`, `data`, `custom` | the owner's | never writes there | yes, but large content only by name and size | yes | never |
| `download`, `install` | the owner's | never writes there | by name and size | yes | never |
| `generated` | nobody's: it can be made again | makes it again | no | no | never |
| `backup` | the owner's | never writes there | no | no | never |
| no row (`unknown`) | the owner's | never writes, moves or sweeps it | no | no, it is named | never |

1. **A name nobody listed is his.** It is never written, moved, swept or packed. The uninstaller names it and asks for it alone.
2. **What an update may lay down** (`mayPlace`): the archive's own `config/project-structure.json` calls the file FRIDAY's, and the place is none of the owner's in the table here. An archive without that table (an older FRIDAY) is judged by the table here alone. So a new file, a new category and a new top folder arrive, and a package can never write into his places, whatever it claims.
3. **An item is judged by itself.** One in a shipped folder that no release list knows is his (section 2, Whose a capability folder is).
4. **Packing is a positive list.** `electron-builder.yml` gets its lists from the table; the build names what it leaves out.
5. **No false alarm.** In the source folder a changed file is his edit. Only the files in `App\resources` are held to their recorded hashes (`files` in `builtins.json`).

Safety copies lie in four places, none of which is moved: `backup/update-<UTC>` (the folder update, newest three), `backup/releases/<version>-<stamp>` (before a Setup, newest two), `backups/import-<time>` (the source update in the app, newest two) and `backup/tidy-<time>` (the tidying). The database has seven daily copies in `backup/database/friday-<date>.sqlite3`, the memory seven in `backup/memory`; a conversation he deleted and a memory he forgot leave the copies too.

Update content and the built-ins sync keep the owner's files: a release mark carries a content hash, a mark without one is the owner's, a repo file with no item is never overwritten (kept as "your own file"), and a flat manifest id counts only inside `<tree>/manifests/`. The owner record is read from its `.bak` when the main file is missing, and a reset returns a `backupId` from which the main process re-derives the paths.

The owner's folders were not moved into parent folders of their own (weighed on 2026-10-25 and again on 2026-12-26): the installer, the service, the scripts and FRIDAY 1.3.5.7, to which he may go back, name them at the top of the root. The table gives the same separation without moving a file.

### FRIDAY checks her own folder

_Status and evidence: 2026-12-26; `electron/folder-report.cjs`, `core/__tests__/folder-report.test.ts`, `core/__tests__/folder-health.test.ts`; the page used in the real app from source on Linux; UNVERIFIED on Windows and in the packaged app._

A look at the folder in the scan worker, never before the first window, holds the table against the disk: own files missing or changed in the program, left-overs of an older FRIDAY, items in the wrong place, files that are there twice, names nobody knows. The result stands in `integrity.json` (schema 2), on the Folders page, in a Doctor row and in her answers. **Repair** takes only a copy with the recorded SHA-256; without one she says to run Setup. **Tidy** moves what the owner said yes to into `backup/tidy-<time>/`, or an item to its right home, with a journal and one Undo. Nothing is deleted, and settings, chats, memory, projects, models and unknown files are never moved. Doubles inside `models/`, `runtime/` and `projects/` are not looked for.

### Research record: program, data and one movable folder (2026-12-26)

Every page below was opened on 2026-12-26 unless the line says otherwise. Runtimes, CUDA and Python: [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md), "One CUDA family, one movable Python".

| Practice | Decision | One reason |
| --- | --- | --- |
| Program in one place, user data never in it ([Microsoft](https://learn.microsoft.com/en-us/previous-versions/windows/win32/win_cert/certification-requirements-for-windows-desktop-apps)) | ADOPT | `App` holds the program only, so replacing it touches no data |
| Per-user data under AppData (same page) | REJECT | the owner wants one visible folder he picks himself |
| Built-in and user extensions in folders of their own ([VS Code](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace)) | ADAPT | separate folders yes; "the higher version wins" would switch off his edited copy |
| The user's component before the built-in one ([Home Assistant](https://contributors.home-assistant.io/core/integrations/file-structure/)) | ADOPT | his copy wins, and he is told that a newer built-in one exists |
| A changed default meets an edited file ([Debian policy](https://www.debian.org/doc/debian-policy/ap-pkg-conffiles.html)) | ADOPT | the content as last shipped decides, never the date |
| A shipped file that goes away ([dpkg-maintscript-helper](https://manpages.debian.org/unstable/dpkg/dpkg-maintscript-helper.1.en.html)) | ADAPT | unedited it is set aside, edited it stays; nothing is deleted |
| Model folders of other programs ([Ollama](https://docs.ollama.com/windows), [LM Studio](https://lmstudio.ai/docs/app/advanced/import-model)) | ADAPT | found and used where they are, never moved or removed |
| Backup of a live database ([SQLite: how to corrupt](https://www.sqlite.org/howtocorrupt.html), [WAL](https://www.sqlite.org/wal.html)) | ADOPT | the online backup, checked, then renamed; a journal file never outlives its database |
| Moving a folder ([MoveFileEx](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexa)) | ADAPT | copy, compare, then change, and keep the old one: a rename works only within one drive |
| A mark for caches ([CACHEDIR.TAG](https://bford.info/cachedir/)) | REJECT | not built: no backup program reads this folder today |
| The root in OneDrive ([limits](https://support.microsoft.com/en-us/office/restrictions-and-limitations-in-onedrive-and-sharepoint-64883a5d-228e-48f5-b3d2-eb39e07630fa)) | REJECT | FRIDAY warns: sync and a live database do not go together |

### No weights record

_Status and evidence: 2026-12-05; owner's order; Linux unit tests only, UNVERIFIED on Windows._

Nothing writes or reads `models\friday-weights.json` any more (the assembler and the `weights` phase were removed). A copy left on disk by an earlier version is an ordinary file of `models` that install, update, rollback and uninstall treat like any other, and `.gitignore` still lists it. The folder names under `models\` and `cache\` do not change (the loaders open fixed names; FRIDAY names are labels, see FRIDAY_STATE.md, Deliberate design decisions). Ollama keeps its own blob store and FRIDAY does not share blobs with it (deliberate: a Models-page fetch brings the GGUF on demand). A language model, an embedder and the speech models are different architectures and cannot be merged tensor-wise.

## 4b. What each phase does with each place

The table for a root that is also the source folder, so every place is in it; in a pure data root the source rows are simply absent, and what ships lies in `App\resources`. "Update" joins its three routes: `npm run update:root` replaces FRIDAY's own files in the folder, the build and Setup replace `App`. `core/__tests__/uninstall-contract.test.ts` holds the uninstaller to the two uninstall tables, `core/__tests__/update-brings-everything.test.ts` the update to its own.

<!-- docs-engine: generated phase tables. Edit scripts/docs-engine.cjs, not this. -->

Made from `phaseTable()` in `electron/friday-contract.cjs`. A place inside another is named only when something else happens to it than to the place around it.

**Install into a folder**

| What happens | Places |
| --- | --- |
| stays as it is | `.cache/`, the files of the project in the root (documents, `package.json`, tool settings), `.env*`, `.friday-boot-probe`, `.friday-dev/`, `.git/`, `.github/`, `.output/`, `.ruff_cache/`, `.tanstack/`, `.venv/`, `agents/`, `ai/`, `backend/`, the records in the root (`root.json`, `inventory.json` and the like), `builder/`, `cache/downloads/`, `cache/wheels/`, `Character/`, `config/.seed-state.json`, every file and folder in `config/` that comes with FRIDAY, your settings files in `config/`, `config/builtins-last.json`, `config/connector-imports/`, `conversations/`, `core/`, `dist-desktop/`, `dist/`, `docs/`, `electron/`, `engines/`, `experimental/`, `FRIDAY-FOLDERS.txt`, `frontend/`, `installer/`, `kernel/`, `knowledge/`, `library/imported/`, `memory/vectors/`, `models/adapters/`, `models/candidates/`, `models/embedders/`, `models/friday-core/`, `models/huggingface/`, `models/ollama/`, `modules/`, `modules/system/usage-analytics/`, `node_modules/`, `plugins/`, `providers/`, `public/`, `release-notes.md`, `release/`, `releases/`, `reports/`, `resources/`, `runtime/.venv.*`, `runtime/.venv/`, `runtime/browsers/`, `runtime/FRIDAY_Node/`, `runtime/FRIDAY_Python/`, `runtime/FRIDAY_Python_embed/`, `runtime/Hugging_Face_runner/`, `runtime/installers/`, `runtime/logs/`, `runtime/node/`, `runtime/python-uv/`, `runtime/python/`, `samples/`, `scripts/`, `skills/`, `src/`, `system/update-archive.json`, `system/update-archive.json*`, `system/update-record.json`, `system/update.lock*`, `tasks/`, `TestApp/`, `testing/`, `tools/`, `tools/developer/log-tailer/`, `tools/filesystem/fs-archive/`, `tools/filesystem/fs-search/`, `tools/network/http-client/`, `tools/system/clipboard/`, `updater/`, `voice-eval/`, `workflows/`, every name FRIDAY does not know |
| is made | `.friday-trash/`, `agents/core/`, `agents/custom/`, `agents/installed/`, `agents/system/`, `assets/`, `backup/`, `backups/`, `brain-data/`, `browser/`, `cache/`, `config/`, `data/`, `database/`, `debug/`, `downloads/`, `glossary/`, `installer/installers/`, `installer/logs/`, `installer/manifests/`, `installer/packs/`, `library/`, `library/imported/fonts/`, `library/imported/images/`, `library/imported/sounds/`, `logs/`, `memory/`, `models/`, `modules/ai/`, `modules/automation/`, `modules/communication/`, `modules/custom/`, `modules/developer/`, `modules/system/`, `plugins/core/`, `plugins/data/`, `plugins/disabled/`, `plugins/installed/`, `preferences/`, `profiles/`, `projects/`, `Restored/`, `runtime/`, `sandbox/`, `security/`, `skills/core/`, `skills/custom/`, `skills/installed/`, `skills/system/`, `state/`, `system/`, `temporary/`, `tools/applications/`, `tools/automation/`, `tools/browser/`, `tools/custom/`, `tools/data/`, `tools/developer/`, `tools/devices/`, `tools/documents/`, `tools/filesystem/`, `tools/knowledge/`, `tools/math/`, `tools/media/`, `tools/network/`, `tools/productivity/`, `tools/system/`, `tools/text/`, `tools/time/`, `training/`, `updates/`, `voices/`, `workflows/core/`, `workflows/saved/`, `workspace/` |
| is unpacked | `App/` |
| outside the root: stays as it is | `%LOCALAPPDATA%\Programs\Python`, `%ProgramFiles%\nodejs`, `%LOCALAPPDATA%\Microsoft\WinGet`, `%LOCALAPPDATA%\ms-playwright`, `%USERPROFILE%\.ollama\models`, `%USERPROFILE%\.cache\huggingface`, `%LOCALAPPDATA%\Programs\Ollama`, `%ProgramFiles%\Tesseract-OCR`, `%LOCALAPPDATA%\FRIDAY\tools\tessdata`, `%ProgramFiles%\Git`, `%APPDATA%\npm` |

**Update**

| What happens | Places |
| --- | --- |
| is made again when needed | `.cache/`, `.friday-boot-probe`, `.friday-dev/`, `.output/`, `.ruff_cache/`, `.tanstack/`, `.venv/`, the records in the root (`root.json`, `inventory.json` and the like), `cache/`, `Character/`, `config/.seed-state.json`, `config/builtins-last.json`, `debug/`, `dist-desktop/`, `dist/`, `FRIDAY-FOLDERS.txt`, `installer/logs/`, `logs/`, `node_modules/`, `release-notes.md`, `release/`, `releases/`, `reports/`, `resources/build-channel.json`, `resources/build-info.json`, `resources/builtins.json`, `samples/`, `system/`, `temporary/` |
| is replaced by the new version | the files of the project in the root (documents, `package.json`, tool settings), `.github/`, `agents/core/`, `agents/index.ts`, `agents/system/`, `App/`, `builder/`, every file and folder in `config/` that comes with FRIDAY, `core/`, `docs/`, `electron/`, `installer/`, `kernel/`, `modules/automation/`, `modules/communication/`, `modules/developer/`, `modules/index.ts`, `modules/repo-import/`, `modules/system/`, `plugins/core/`, `plugins/index.ts`, `public/`, `releases/notes/`, `resources/icons/friday.ico`, `resources/samples/`, `resources/speech/`, `resources/toolchain/`, `resources/wake/`, `scripts/`, `skills/core/`, `skills/index.ts`, `skills/system/`, `src/`, `testing/`, `tools/applications/`, `tools/automation/`, `tools/browser/`, `tools/data/`, `tools/developer/`, `tools/devices/`, `tools/documents/`, `tools/filesystem/`, `tools/index.ts`, `tools/knowledge/`, `tools/math/`, `tools/media/`, `tools/network/`, `tools/productivity/`, `tools/system/`, `tools/text/`, `tools/time/`, `updater/`, `workflows/core/`, `workflows/index.ts` |
| stays as it is | `.env*`, `.friday-trash/`, `.git/`, `agents/`, `ai/`, `assets/`, `backend/`, `backup/`, `backups/`, `brain-data/`, `browser/`, `cache/stt/`, `cache/wheels/`, `config/`, `conversations/`, `core/config/`, `core/event_bus/`, `core/orchestrator/`, `core/security/`, `core/services/`, `data/`, `database/`, `debug/reports/`, `downloads/`, `engines/`, `experimental/`, `frontend/`, `glossary/`, `installer/installers/`, `installer/manifests/`, `installer/packs/`, `knowledge/`, `library/`, `logs/agent-undo/`, `memory/`, `models/`, `modules/`, `modules/system/usage-analytics/`, `plugins/`, `preferences/`, `profiles/`, `projects/`, `providers/`, `resources/`, `Restored/`, `runtime/`, `sandbox/`, `security/`, `skills/`, `state/`, `tasks/`, `TestApp/`, `testing/memory-bench/owner*`, `tools/`, `tools/developer/log-tailer/`, `tools/filesystem/fs-archive/`, `tools/filesystem/fs-search/`, `tools/network/http-client/`, `tools/system/clipboard/`, `training/`, `updates/`, `voice-eval/`, `voices/`, `workflows/`, `workspace/`, every name FRIDAY does not know |
| outside the root: stays as it is | `%LOCALAPPDATA%\Programs\Python`, `%ProgramFiles%\nodejs`, `%LOCALAPPDATA%\Microsoft\WinGet`, `%LOCALAPPDATA%\ms-playwright`, `%USERPROFILE%\.ollama\models`, `%USERPROFILE%\.cache\huggingface`, `%LOCALAPPDATA%\Programs\Ollama`, `%ProgramFiles%\Tesseract-OCR`, `%LOCALAPPDATA%\FRIDAY\tools\tessdata`, `%ProgramFiles%\Git`, `%APPDATA%\npm` |

**Uninstall, keep my data**

| What happens | Places |
| --- | --- |
| is emptied | `.cache/`, `cache/`, `temporary/` |
| stays as it is | the files of the project in the root (documents, `package.json`, tool settings), `.env*`, `.friday-boot-probe`, `.friday-dev/`, `.friday-trash/`, `.git/`, `.github/`, `.output/`, `.ruff_cache/`, `.tanstack/`, `.venv/`, `agents/`, `ai/`, `assets/`, `backend/`, `backup/`, `backups/`, the records in the root (`root.json`, `inventory.json` and the like), `brain-data/`, `browser/`, `builder/`, `cache/stt/`, `cache/wheels/`, `Character/`, `config/`, `conversations/`, `core/`, `data/`, `database/`, `debug/`, `dist-desktop/`, `dist/`, `docs/`, `downloads/`, `electron/`, `engines/`, `experimental/`, `FRIDAY-FOLDERS.txt`, `frontend/`, `glossary/`, `installer/`, `kernel/`, `knowledge/`, `library/`, `logs/`, `memory/`, `models/`, `modules/`, `node_modules/`, `plugins/`, `preferences/`, `profiles/`, `projects/`, `providers/`, `public/`, `release-notes.md`, `release/`, `releases/`, `reports/`, `resources/`, `Restored/`, `runtime/`, `samples/`, `sandbox/`, `scripts/`, `security/`, `skills/`, `src/`, `state/`, `system/`, `tasks/`, `TestApp/`, `testing/`, `tools/`, `training/`, `updater/`, `updates/`, `voice-eval/`, `voices/`, `workflows/`, `workspace/`, every name FRIDAY does not know |
| is removed | `App/` |
| outside the root: stays as it is | `%LOCALAPPDATA%\Programs\Python`, `%ProgramFiles%\nodejs`, `%LOCALAPPDATA%\Microsoft\WinGet`, `%LOCALAPPDATA%\ms-playwright`, `%USERPROFILE%\.ollama\models`, `%USERPROFILE%\.cache\huggingface`, `%LOCALAPPDATA%\Programs\Ollama`, `%ProgramFiles%\Tesseract-OCR`, `%LOCALAPPDATA%\FRIDAY\tools\tessdata`, `%ProgramFiles%\Git`, `%APPDATA%\npm` |

**Uninstall, erase everything**

| What happens | Places |
| --- | --- |
| is removed | `.cache/`, the files of the project in the root (documents, `package.json`, tool settings), `.env*`, `.friday-boot-probe`, `.friday-dev/`, `.friday-trash/`, `.git/`, `.github/`, `.output/`, `.ruff_cache/`, `.tanstack/`, `.venv/`, `agents/`, `ai/`, `App/`, `assets/`, `backend/`, `backup/`, `backups/`, the records in the root (`root.json`, `inventory.json` and the like), `brain-data/`, `browser/`, `builder/`, `cache/`, `Character/`, `config/`, `conversations/`, `core/`, `data/`, `database/`, `debug/`, `dist-desktop/`, `dist/`, `docs/`, `downloads/`, `electron/`, `engines/`, `experimental/`, `FRIDAY-FOLDERS.txt`, `frontend/`, `glossary/`, `installer/`, `kernel/`, `knowledge/`, `library/`, `logs/`, `memory/`, `models/`, `modules/`, `node_modules/`, `plugins/`, `preferences/`, `projects/`, `providers/`, `public/`, `release-notes.md`, `release/`, `releases/`, `reports/`, `resources/`, `Restored/`, `runtime/`, `samples/`, `sandbox/`, `scripts/`, `security/`, `skills/`, `src/`, `state/`, `system/`, `tasks/`, `temporary/`, `testing/`, `tools/`, `training/`, `updater/`, `updates/`, `voice-eval/`, `voices/`, `workflows/`, `workspace/` |
| is removed, unless FRIDAY Test is still installed there | `profiles/`, `TestApp/` |
| is named, and goes only after a yes of its own | every name FRIDAY does not know |
| outside the root: stays as it is | `%LOCALAPPDATA%\Programs\Python`, `%ProgramFiles%\nodejs`, `%LOCALAPPDATA%\Microsoft\WinGet`, `%LOCALAPPDATA%\ms-playwright`, `%USERPROFILE%\.ollama\models`, `%USERPROFILE%\.cache\huggingface`, `%LOCALAPPDATA%\Programs\Ollama`, `%ProgramFiles%\Tesseract-OCR`, `%ProgramFiles%\Git`, `%APPDATA%\npm` |
| outside the root: is removed | `%LOCALAPPDATA%\FRIDAY\tools\tessdata` |

**Install again into the same folder**

| What happens | Places |
| --- | --- |
| is made again when needed | `.cache/`, `.friday-boot-probe`, `.friday-dev/`, `.output/`, `.ruff_cache/`, `.tanstack/`, `.venv/`, the records in the root (`root.json`, `inventory.json` and the like), `cache/`, `Character/`, `config/.seed-state.json`, `config/builtins-last.json`, `debug/`, `dist-desktop/`, `dist/`, `FRIDAY-FOLDERS.txt`, `installer/logs/`, `logs/`, `node_modules/`, `release-notes.md`, `release/`, `releases/`, `reports/`, `resources/build-channel.json`, `resources/build-info.json`, `resources/builtins.json`, `samples/`, `system/`, `temporary/` |
| stays as it is | the files of the project in the root (documents, `package.json`, tool settings), `.env*`, `.friday-trash/`, `.git/`, `.github/`, `agents/`, `ai/`, `assets/`, `backend/`, `backup/`, `backups/`, `brain-data/`, `browser/`, `builder/`, `cache/stt/`, `cache/wheels/`, `config/`, `conversations/`, `core/`, `data/`, `database/`, `debug/reports/`, `docs/`, `downloads/`, `electron/`, `experimental/`, `frontend/`, `glossary/`, `installer/`, `kernel/`, `knowledge/`, `library/`, `logs/agent-undo/`, `memory/`, `models/`, `modules/`, `plugins/`, `preferences/`, `profiles/`, `projects/`, `providers/`, `public/`, `releases/notes/`, `resources/`, `Restored/`, `sandbox/`, `scripts/`, `security/`, `skills/`, `src/`, `state/`, `tasks/`, `TestApp/`, `testing/`, `tools/`, `updater/`, `updates/`, `voice-eval/`, `voices/`, `workflows/`, `workspace/`, every name FRIDAY does not know |
| is replaced by the new version | `App/` |
| stays, is checked and repaired | `engines/`, `installer/installers/`, `installer/manifests/`, `installer/packs/`, `runtime/`, `training/` |
| outside the root: stays as it is | `%LOCALAPPDATA%\Programs\Python`, `%ProgramFiles%\nodejs`, `%LOCALAPPDATA%\Microsoft\WinGet`, `%LOCALAPPDATA%\ms-playwright`, `%USERPROFILE%\.ollama\models`, `%USERPROFILE%\.cache\huggingface`, `%LOCALAPPDATA%\Programs\Ollama`, `%ProgramFiles%\Tesseract-OCR`, `%LOCALAPPDATA%\FRIDAY\tools\tessdata`, `%ProgramFiles%\Git`, `%APPDATA%\npm` |

<!-- docs-engine: end generated phase tables -->

## 5. Layout boundary

The folders under `FRIDAY_ROOT` stay the storage layout. A second tree that moves user data was not adopted. Official payload can be replaced. User components, user runtimes, and user data stay.

## 5a. Durable stored state

- **Desktop state files** (`electron/state-store.cjs` through `electron/safe-write.cjs`) are written to a temporary file, flushed with fsync, then renamed over the old file. The last good body is kept as a rolling `<file>.bak`, never copied from an empty or damaged file. A file that is empty or does not parse is set aside as `<file>.corrupt-<stamp>` (the newest few are kept) and the last good body comes back from the `.bak`. Test: `core/__tests__/state-store-durability.test.ts`.
- **Kernel database** (`kernel/db.py`): WAL journal and a `busy_timeout`, then `PRAGMA quick_check`. Only a malformed or not-a-database error counts as corrupt; a locked or busy file is healthy and is never set aside. A damaged file is set aside as `.corrupt-<time>` together with its `-wal` and `-shm`, then the newest sound one of the seven daily copies in `backup/database/` comes back (made by SQLite's online backup, checked, then renamed); nothing is put back while a journal file of that name remains. FRIDAY Test has a database, a memory and settings of its own in `profiles/test` (`kernel/paths.py`). When the file cannot be opened or repaired the health state is `unavailable`: the kernel runs in memory and never overwrites the file. Tests: `kernel/tests/test_db_integrity.py`, `kernel/tests/test_db_locked_not_corrupt.py`.
- **Memory index** (`kernel/memory.py`): the `records.jsonl.bak` is read only when the main file is missing or unreadable; `remove` rewrites it and a merge deletes it, so a forgotten id is not replayed. Test: `kernel/tests/test_memory_store_safety.py`.
- **Forgetting a memory** (`purgeMemory` in `src/lib/friday/brain/memory-fabric.ts`, IPC `state:scrub`): the state file, its `.bak` (plain or `{ at, body }`) and every `.corrupt-*` copy of `friday.memory.v1`, both snapshots (`friday.memory.backup.v1` and `friday.memory.backup.prev.v1`) and the knowledge file are rewritten through the safe writer without the forgotten rows; a damaged copy that cannot be filtered row by row and mentions the id is removed. `friday.memory-fabric.v1` keeps the forgotten id and a one-way fingerprint of the sentence, never its text. A snapshot taken by the background upkeep is skipped when memory shrank by more than a quarter (the owner's own forgets excepted), and the previous snapshot stays as the second generation. Nothing else in a file is changed. Tests: `core/__tests__/state-scrub.test.ts`, `core/__tests__/memory-purge-funnel.test.ts`. UNVERIFIED on Windows (Linux tests only).
- **Memory store** (`kernel/memory_store.py`, `src/lib/friday/self/memory-store.ts`): `<FRIDAY_ROOT>\memory\memory.sqlite3`, created on the first `memstore.*` call and never under the git checkout (`/memory/**` is ignored). Same open policy as the kernel database (WAL, `busy_timeout`, `quick_check`, a damaged file is renamed `.corrupt-<stamp>` and the newest sound daily copy comes back; with none a fresh one starts and the desktop rebuilds it from its rows). Mode `json` (default) writes nothing; `dual` writes both; `sqlite` also reads back at boot. A rolling `backup\memory\memory-<UTC date>.sqlite3` (online backup, newest 7) is made at most once a day; a forget deletes the row from the database, its FTS index and every backup file (then `VACUUM`) and keeps only the fingerprint tombstone. The state JSON, its `.bak` and the two snapshots are never touched by the migration. A `.corrupt-*` set-aside copy of this file is not rewritten by a forget (it is kept as evidence). `memstore.search` answers best match first (bm25, title weighted), lets a word of three letters or more match a longer word (`prefix`, on by default), can put rows that hold every word within ten words first (`near`), filters by tier, scope, kind, sensitivity and project, and stops at a hard limit (`timeoutMs`, reported as `timedOut`). The desktop reads it only through the governed recall (`src/lib/friday/brain/memory-recall.ts`), inside its time budget. Tests: `kernel/tests/test_memory_store.py`, `kernel/tests/test_memory_store_search.py`, `core/__tests__/memory-store-client.test.ts`. UNVERIFIED on Windows (Linux tests only).
- **Memory mirror** (`kernel/memory_mirror.py`, `src/lib/friday/self/memory-controls.ts`, kernel methods `memmirror.*`): `<FRIDAY_ROOT>\memory\OWNER.md` (the curated digest, hard cap 2000 characters, from permanent, pinned and preference rows and the profile notes), `MEMORY.md` (every other current fact grouped by subject, each line ending `<!--id:...-->` so an edit round-trips), `daily\YYYY-MM-DD.md` (episode digests), `runbooks\<app>.md` (one file per app that has a runbook, written by `memmirror.runbooks`; a demoted or forgotten runbook's file is removed) and `imports\` (files the owner drops there). The database stays the truth and the mirror is rebuilt from it (`memmirror.rebuild`, every 5 minutes by the `memory-mirror` background task and after a forget). Files are written to a temp file and swapped in with `os.replace` (retried), so a failed write leaves the old file. A private (SENSITIVE) row is a stub line, never its words. A hand edit of `OWNER.md` or `MEMORY.md` is found by hash, kept beside the file as `.edited` and offered as a proposed change on the Memory page; nothing is applied without approval. A file in `imports\` is read into a review queue, marked quoted data (tainted), never scanned for instructions and stored only after the owner approves it. `.mirror-state.json` holds the hashes, proposals and import decisions (no memory text beyond a proposed line). Forgetting rebuilds the mirror and `memmirror.verify_absent` reads it back. Tests: `kernel/tests/test_memory_mirror.py`, `kernel/tests/test_memory_mirror_dispatch.py`, `core/__tests__/memory-forget-verify.test.ts`.
- **Memory vault** (`electron/memory-vault.cjs`, `src/lib/friday/self/memory-vault.ts`): `<FRIDAY_ROOT>\memory\sensitive.vault.json`, one `{ enc }` entry per private memory row id (health, religion, politics, sexuality, money, identity), sealed with the OS keystore through `electron/secret-box.cjs`; IPC `memory-vault:status|get|set|delete`. The row in the state file, the SQLite copy, the vector copy, the mirror and every export is a stub (`(sensitive)`, no text, its triple object a one-way key); with no keystore a private fact is not stored (never plain text). Forgetting the row deletes its entry. Never moved or rewritten by an update or an app-only uninstall. Tests: `core/__tests__/memory-sensitivity-vault.test.ts`. UNVERIFIED on Windows (fake keystore in tests).
- **People, commitments and runbooks** (schema v2 of `memory.sqlite3`, `kernel/memory_store.py`; client `src/lib/friday/self/memory-tables.ts`): three tables added beside the v1 ones with `CREATE TABLE IF NOT EXISTS`, so a v1 file keeps every row it had and a repeat of the step changes nothing (`meta.v2_migrated_at`, `schema_version` 2). `people` (`id, name, aliases, relation, role, address_as, last_contact_at, sensitivity, source_ref`), `commitments` (`id, text, who, due_at, expires_at, status open|done|dropped|expired, source_ref, created_at, closed_at, surfaced_at`) and `runbooks` (`app_id, steps, trigger, last_verified_at, fail_count, source_ref`); each also has `updated_at`. Kernel methods `memstore.people|commitments|runbooks.upsert|list|remove`; a remove also deletes the row from every rolling backup file. The desktop keeps the copy it reads at once in its saved state (`friday.memory.people.v1`, `friday.memory.commitments.v1` with an archive key, `friday.memory.runbooks.v1`, `friday.memory.owner-facts.v1`); a write the kernel does not take waits as keys (never text) and is replayed, and `hydrate` adds rows the kernel holds that this PC lost, never one the owner forgot. Forgetting also runs `state:scrub` over the saved-state copies. Tests: `kernel/tests/test_memory_store_v2.py`, `core/__tests__/memory-commitments.test.ts`, `memory-people.test.ts`, `memory-runbooks.test.ts`, `memory-proactive.test.ts`.
- **Memory consolidation** (`electron/memory-consolidation-files.cjs`, `src/lib/friday/self/memory-consolidator.ts`): `<FRIDAY_ROOT>\memory\consolidations\<runId>.json` holds the full "before" copy of every row a nightly tidy-up touched, the knowledge entries it created and its status (`applying`, `done`, `halted`, later `undoneAt`); it is written to a temporary file, flushed and renamed before the first row changes, and kept after an undo. `<FRIDAY_ROOT>\memory\summaries\<UTC date>.json` holds the day's reports. IPC `memory-consolidation:write|read|list` accept only those two folders and a plain file name (no folder part, no dots that climb out, 80 characters, 32 MB). The run index and the last-run time are in `friday.memory.consolidation.v1`. Both folders are in `config/project-structure.json` and `electron/friday-contract.cjs`, are user data, and are never moved or rewritten by an update or an app-only uninstall. Tests: `core/__tests__/memory-consolidation-files.test.ts`, `core/__tests__/memory-consolidator.test.ts`.
- **Recall benchmark** (`src/lib/friday/self/memory-bench.ts`): the synthetic corpus is the committed `testing/memory-bench/synthetic.json` (no owner data; sensitive decoys are built from parts in code). The owner's own approved file is kept only in local state under `friday.memory-bench.owner.v1` and, when he keeps it as a file, as `testing/memory-bench/owner*`, which is ignored by git. Nothing in a run leaves this PC and nothing is written into memory.

- **Memory migration rules** (every memory store above): a new store is added by copy, never by move. The first run copies the stored rows into the new store and records the step (`meta.v2_migrated_at`, `schema_version`); `memory.store.mode` is `json` (default), `dual` (write both) or `sqlite` (also read back at boot), and the flip to `sqlite` is refused until the count, the id set and the body checksum equal the old copy. The old JSON state, its `.bak` and the two snapshots stay in place; only a forget rewrites them, and only to take the forgotten row out. A damaged database is set aside as `.corrupt-<stamp>` and rebuilt from the desktop rows. An update, a rollback and an app-only uninstall leave `memory\`, `backup\memory\` and the vault alone. Locked update files (`electron/update-safety.cjs`, `scripts/update-*.cjs`) are not changed by this: scrubbing a forgotten row out of an update snapshot is reported to the owner as needing his yes, so a row forgotten after a snapshot can still sit in that snapshot. UNVERIFIED on Windows: FTS5, WAL, atomic replace and file locks.
- **Voice notes, voice choices and the count of cloud voice use** (`friday.voice.notes.v1`, `friday.voice.preferences.v1`, `friday.voice.cloudUsage.v1`) are mirrored into `<root>/state` like the other stores, and chats are read back from there, so a move, a new Windows profile or a cleared browser store loses none of them. Test: `src/lib/friday/__tests__/persist-mirror.test.ts`.
- Doctor shows data steps that wait and what happened to the database, and repairs it from the newest good daily copy.
- UNVERIFIED: NTFS fsync and rename behaviour on the owner's PC (Linux tests only).

## 6. Logical records

Request, task, run, capability, provider, action, observation, verification, and evidence records are checked in `src/lib/friday/self/run-receipt.ts` (`acceptRequest`, `backendInvariants`). The task graph calls them when a request is queued and when a run finishes. Secret rows are refused by `secretStaysOutOfMemory` before `memory.remember` writes. The kernel keeps one SQLite file. `kernel/db.py` `migrate()` copies that file before new columns, then stores `schema_version`. The same idempotency key does not open a second task. There is no second task database, model registry, approval store, memory system, or connector registry.

No update archive (CMD archive route, in-app source update) writes a file under an owner-data folder, new or existing; `isNeverPlaced()` in `electron/friday-contract.cjs` is that one rule (all of `models/` is one of them). See `docs/FRIDAY_BUILD_AND_RELEASE.md`.
