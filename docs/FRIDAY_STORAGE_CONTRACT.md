# FRIDAY — Storage, Installation, Update & Uninstall Contract (v1.3.5.7)

Where FRIDAY keeps what, whose it is, and what Setup, an update, a rollback and an uninstall may replace or delete. It is for anyone who changes an installer, an updater or anything that writes to disk, and for the owner who wants to know what happens to his data. How the EXE is packed: [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md). The steps he follows: [INSTALL.md](../INSTALL.md). The list of every folder and file: [ARCHITECTURE.md](../ARCHITECTURE.md#21-every-folder-and-file), Every folder and file.

**The guarantees in one place** (detailed below, each held by tests):

- **One table decides.** `PATHS` in `electron/friday-contract.cjs` gives every place in the root exactly one class. Setup, update, packing, uninstall, Git, the kernel and FRIDAY's own answers read it.
- The root is the folder the owner chose, or in which he runs the CMD commands. Its name and place can be anything.
- `<root>\App` is the only program folder. An update or reinstall replaces it whole. In a root that is also the source folder an update also replaces FRIDAY's own files, and only those.
- User data under `<FRIDAY_ROOT>` is never destroyed by an install, an update, a rollback or an app-only uninstall.
- A rollback deletes nothing: what it replaces moves to `<root>/backup/rolled-back/<stamp>/` first.
- Keeping the data is the default of every uninstall, and a silent `/S` uninstall always keeps it. Deleting needs a ticked box; the whole folder goes only for a root FRIDAY made or proved, after its own confirmation.
- FRIDAY Test has its own program folder and profile, never erases, and is left alone by FRIDAY's Delete all.

**What was really checked.** The owner checked installing, uninstalling with keep data, and uninstalling with erase all data on his Windows PC on 2026-12-15, and installing, uninstalling and the CMD update again on 2026-12-16, with the release published that day (below: **the release of 2026-12-16**; this text does not name its number, because the release engine rewrites the shipping number here). Everything else, in particular the guards, the edge cases and what came after that release, is held by Linux tests and by runs of the real Setup and uninstaller under Wine: **UNVERIFIED on Windows**. This holds for the whole document and is not repeated below.

**Contents:** [1. The root folder](#1-the-root-folder) · [2. Whose a place is](#2-whose-a-place-is) · [3. What lies where](#3-what-lies-where) · [4. What each phase does with each place](#4-what-each-phase-does-with-each-place) · [5. Setup](#5-setup) · [6. Update, backup and rollback](#6-update-backup-and-rollback) · [7. Uninstall](#7-uninstall) · [8. Durable stored state](#8-durable-stored-state) · [9. FRIDAY checks her own folder](#9-friday-checks-her-own-folder) · [10. Research decisions](#10-research-decisions)

## 1. The root folder

`FRIDAY_ROOT` is one visible folder that holds everything of FRIDAY's on this PC. Nothing lasting is stored in AppData, IndexedDB or `process.cwd()`; only the choices named under Files outside the root (section 3) are.

### Finding the root

Each asks in this order and takes the first answer. No folder is ever invented.

| Who | Order |
| --- | --- |
| The installed app (`resolveWorkspaceRoot` in `electron/main.cjs`, `electron/friday-paths.cjs`) | `FRIDAY_WORKSPACE_ROOT` · the folder its own program lies in, when it holds FRIDAY data (`root.json`, `database`, `config`, `memory` or `models` beside `App`), or the one he moved his data to from there (`system/root-move.json`) · `HKCU\Software\FRIDAY\WorkspacePath` · the pointer in the settings · the first run asks |
| Setup command, Doctor, build (`scripts/friday-root.cjs`) | `FRIDAY_WORKSPACE_ROOT` · the folder CMD was opened in · the saved pointer · the development folder |
| Setup EXE (`installer.nsh`) | a real `/D=` · the build folder it lies in · `WorkspacePath` · `%USERPROFILE%\FRIDAY-AI-ASSISTANT` (`FRIDAY_DEFAULT_ROOT_NAME`) |
| The kernel (`kernel/paths.py`, its one place that finds folders) | `FRIDAY_ROOT` and `FRIDAY_PROFILE`, given by the app |

A portable EXE and a development run never use the "own folder" rule.

### One rule for the folder name

The name and depth of the folder never matter: `FRIDAY`, `my friday`, a Hindi name or a nested path all work, and an existing root is never renamed. A CMD folder is found from where `scripts\` lies and is refused only for its place (a drive root, a network share, Windows, Program Files, inside `node_modules`), never for a parent folder that happens to be called `Windows`.

### Root resolution for a repo build

- The folder CMD was opened in beats every saved pointer, also one with real data. The pointers (`HKCU` and the settings' `workspaceRoot`) are rewritten to it once in a run, and a note names the old folder, which is never moved or deleted.
- `FRIDAY_WORKSPACE_ROOT="<old>"` keeps the old one; `FRIDAY_USE_CMD_FOLDER=0` keeps the pointer.
- **A pointer to a folder that is gone:** when its drive is there, the folder was deleted and the pointer is rewritten. When the drive is missing or the folder cannot be read now, the CMD folder serves this run only and the pointer stays (`folderGone`).
- The run prints `FRIDAY folder: <path> (<source>)`; the sources are `env`, `registry`, `settings`, `own-checkout`, `cmd-override`, `cmd-folder` and `dev`.

### Making the folders

`ensureStructure` in `electron/friday-paths.cjs` is the one implementation, run at the first step of setup and at every start of the app. It makes the places marked "made", also the empty ones, only adds what is missing, and makes nothing through a link.

- **Older names.** In a root that is also the source folder a folder is renamed only from the closed list of names it once had. Everywhere a `src`, `kernel`, `server`, `ui`, `tests` or `documentation` is his and stays; `db` is FRIDAY's only with her database in it, `temp` or `tmp` only beside the `workspace.json` of an older FRIDAY.
- **The source trees stay.** `kernel/` and `src/` are not aliases of a data folder; `scripts/setup-python.cjs` finds `requirements.txt` through `resolveKernelSource`.
- **No placeholder files.** An empty folder has none in Git, because setup makes the folders.
- `FRIDAY-FOLDERS.txt` in the root says in plain words what lies where. `root.json` and `permissions.json` describe the root and are written at build time.

### A source checkout as the root

FRIDAY's source and the owner's things lie side by side then. `.gitignore` carries a block written from the table (`npm run arrange`) that names his places, the downloads and what can be made again, so nothing of his is a change to Git, and nothing of his is packed into the EXE. Where you can, pack from a clone that is not the installed FRIDAY data root.

**Before a folder is chosen** setup and the build put models into `.friday-dev` of the checkout. On start and on `workspace:set` the app moves each staged speech weight, model and installer into the root (`electron/staged-assets.cjs`), only to a free place; a staged database, memory or setting is never moved. `FRIDAY_ADOPT_STAGED=0` turns it off.

**Local builds** lie under `installer\installers\<version>\`, `installer\manifests\local-build.json` and, when asked, `installer\packs\<tag>\`. They are data to every phase. The app adopts them by the rules in [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md): in place, copied and never moved, never overwriting, the pins of the configuration first. Not adopted: `runtime\installers` and `runtime\engines`, which carry no hash a bundle or catalog knows.

### Changing the FRIDAY folder

"Change FRIDAY folder > Copy my data" copies, it never moves (`electron/root-move.cjs`, `core/__tests__/root-move.test.ts`).

1. The kernel stops and the free space is checked.
2. Each file of a class that is his (`move` in `KINDS`) is written as `.copy.partial` beside its new name and compared by size and SHA-256, weights and installations by size. A database is asked whether it is whole. A file of another content with that name goes to `backup/before-copy-<time>/`.
3. Only then the folder in use changes. A cut, a full disk or a locked file leaves the old folder in use, and a second try goes on from there (`system/root-move.json` in the old folder).

The old folder is always kept. His items between FRIDAY's own and an edited `kernel.yaml` or `models.yaml` go along. Named at the end and not copied: a name nobody listed, a file in a folder of hers this root does not use, a shipped item he changed, links, the safety copies and the source code. A setup or build run in the old folder makes it the FRIDAY folder again; who works from CMD too moves the whole folder by hand, or sets `FRIDAY_USE_CMD_FOLDER=0`.

**When the recorded folder cannot be reached at start** (a disk not connected), the folder page says so with a Retry that opens that same folder; the pointer changes only when he chooses another one.

### The portable EXE has its own root

It is not an installation: it never uses the installed FRIDAY's root, `%APPDATA%\FRIDAY` or the registry pointer, and writes none. `electron/portable-data.cjs` gives it `FRIDAY-Portable-Data` beside the file, with `userData` and its own `FRIDAY` root. Inside a source checkout it is `%LOCALAPPDATA%\FRIDAY-Portable-Data`, because the next build deletes `release\`. `FRIDAY_PORTABLE_DATA` names another home and `FRIDAY_PORTABLE_ROOT` another root; `FRIDAY_WORKSPACE_ROOT` is ignored. Removing the portable file removes nothing else.

### FRIDAY Test

FRIDAY Test (app id `dev.friday.desk.test`) installs into `<root>\TestApp`, shares models, voices and runtime with FRIDAY and keeps its own data, database, memory and settings under `<root>\profiles\test`, also its downloaded installers and its backups. Its uninstaller removes only `TestApp` and `HKCU\Software\FRIDAY Test`; the profile goes only when the owner deletes it by hand. A FRIDAY Test older than that rule lies in `<root>\App`: uninstall it first, then install FRIDAY again over the same folder, then the new FRIDAY Test.

## 2. Whose a place is

`classOf(path)` answers for any path. The longest path that fits decides, so `skills/custom/` is his inside `skills/`. The older names (`OWNERSHIP`, `OWNER_SEGMENTS`, `DATA_SUBPATHS`, `UPDATE_EXTRAS`, `isOwnerData`, `isNeverPlaced`) are views of the same table. The generated list of every place, its class and the file that makes it: [ARCHITECTURE.md](../ARCHITECTURE.md#21-every-folder-and-file), Every folder and file. Held by `core/__tests__/path-classes.test.ts`, `core/__tests__/ownership-contract.test.ts` and `core/__tests__/protected-data-one-source.test.ts`.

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
2. **What an update may lay down** (`mayPlace`): the archive's own `config/project-structure.json` calls the file FRIDAY's, **and** the place is none of the owner's in the table here. An archive without that table is judged by the table here alone. So a new file, category or top folder arrives, and a package can never write into his places, whatever it claims. All of `models/` is his.
3. **An item is judged by itself.** One in a shipped folder that no release list knows is his.
4. **Packing is a positive list.** `electron-builder.yml` gets its lists from the table; the build names what it leaves out (`scripts/pack-plan.cjs`).
5. **No false alarm.** In the source folder a changed file is his edit. Only the files in `App\resources` are held to their recorded hashes (`files` in `builtins.json`).

**A new file of FRIDAY's** goes only into a place that is hers. A new name in `config/` or `resources/`, a new top folder or a new place for a download needs its row in `PATHS` first; without the row Git ignores a file in `config/` or `resources/` and it is not packed. The commands and their order: [ARCHITECTURE.md](../ARCHITECTURE.md#5-where-a-new-thing-goes), Where a new thing goes. `npm run arrange:check` fails on a tracked file without a class or in a place of his, a double, a dead or stray file, a bad name, a row whose file is gone, and a generated part that is out of date. In the owner's own folder only what would break the build stops it; the rest is a notice.

**His folders stay at the top of the root** (weighed twice): the installer, the kernel, the scripts and the release of 2026-12-16, to which he may go back, name them there, and the table gives the same separation without moving a file. A second tree that moves user data was not adopted.

### Whose a capability folder is

`OWNER_SEGMENTS` names the segments that are his alone: `agents/custom`, `agents/installed`, `skills/custom`, `skills/installed`, `tools/custom`, `modules/custom`, `modules/ai`, `plugins/installed`, `plugins/disabled` and `workflows/saved`. No update writes there, no build ships from there, Git ignores them. What FRIDAY ships lies in `plugins/core`, `skills/core`, `workflows/core` and the like. Held by `core/__tests__/owner-folders.test.ts`.

An item of his in a folder of hers (`skills/core/<his>`) is still his: an update leaves it, a build leaves it out and says so, and the tidying offers it its right home. An item FRIDAY ships that this program does not know yet is called "in the app after the next build", never "added by you".

**What the release of 2026-12-16 left behind.** Up to that release FRIDAY's own plugins, skills and workflows lay in `plugins/installed`, `skills/custom` and `workflows/saved`. For that:

- **Old ids work for good.** `FORMER_HOMES` (and `src/lib/friday/moved-ids.ts` in the window) makes `plugins/installed/<name>` an alias of `plugins/core/<name>`. His switch, his yes, tool rules, favourites, trigger switches, times, run history and the plugin's data follow. His stored files are read by both ids and not rewritten.
- **An untouched old file is no item.** `electron/legacy-items.json` holds the fingerprint of every version FRIDAY ever shipped (`npm run arrange` adds today's, `scripts/item-prints.cjs`), the three old modules of `modules/ai` included. Such a file is not listed, never on, never packed. No update moves it; the tidying does, after his yes, with Undo.
- **What is his stays his.** A copy he changed waits beside the shipped one until he tests it. A fork stands in the place of the shipped one under both ids. His own item with the name of a shipped one is listed beside it and keeps its data; the shipped one then uses `plugins/data/core__<name>` (step `0003-plugin-data`).
- **Going back to it loses nothing.** A switch or a tool rule that release knows is also kept under its old id. When the two differ the old id wins, because only the older version could have changed it; of two marks of a workflow's last start the later one counts, so no day runs twice.
- **His copy keeps what he said.** A fork takes the switch, pin, stopped triggers, plugin times and a no in the tool rules along, never an Allow. A bare name means his own item before a shipped one.
- **What he adds goes to his folder,** also when it names `core`.

**Update content and the sync of shipped items** keep his files too: a release mark carries a content hash, and a mark without one is his; a repository file with no item is kept as "your own file"; a flat manifest id counts only inside `<tree>/manifests/`. The owner record is read from its `.bak` when the main file is missing, and a reset returns a `backupId`, from which the main process works out the paths itself.

## 3. What lies where

`<root>\App` is only the program, so replacing it touches no data. Everything else is a folder beside it that an update never touches: after an update the program is new and the models, libraries, memory and files are the old ones, and nothing is fetched again.

### Downloads, installations and FRIDAY's records

All of this survives an update, a reinstall and a normal uninstall, with one exception: a normal uninstall empties `cache`, except `cache\stt` and `cache\wheels`. "Delete all FRIDAY data" removes everything here.

| Thing | Where |
| --- | --- |
| Models (downloaded, imported, GGUF) | `models` |
| Chat models for llama.cpp, with their picture part and a `.friday-model.json` record that names the files | `models\chat\<tag>` |
| Own models the owner added; the note beside them says the kind and where they came from | `models\imported\<name>`, `.friday-import.json` |
| FRIDAY Voice Live | `models\friday-live-voice` |
| The optional voice designer: its Python environment and its model | `runtime\FRIDAY_Voice_Designer`, `models\voice-designer` |
| FRIDAY Core's weights (`config/friday-core.json`, `diskDir`) | `models\friday-core` |
| Which source served a pinned model (official, ModelScope, hf-mirror, a local build) | `<folder>.source.json` beside the model folder, so the pin never sees it |
| Candidate models (opt-in `FRIDAY_SETUP_CANDIDATES=1`; pinned revision, bytes, SHA-256, licence; never made active) | `models\candidates\<kind>\<id>` |
| Learned adapters (`adapter.gguf`, `eval.json`, `manifest.json`, `active.json`, optional `stack.json` of up to 4) | `models\adapters\<id>` |
| Tuned memory embedders (used only with `brain.learn.embedder`, off by default) | `models\embedders\<id>` |
| Models of Ollama and Hugging Face that FRIDAY fetches herself | `models\ollama`, `models\huggingface` |
| Speech weights | `cache\stt` |
| The memory's search model (Chroma all-MiniLM, about 79 MB) | `cache\chroma` |
| Python packages (faster-whisper, torch, …) | `runtime\.venv` |
| Tools FRIDAY unpacks herself (Node, MinGit, …), browsers | `runtime\<tool>`, `runtime\browsers` |
| FRIDAY's own llama.cpp, the drop folder of a local build | `runtime\own-build\friday-runtime-llm` |
| Training environments (hash-locked; Lite kit on every PC, Full kit when it can train, `FRIDAY_SETUP_TRAINING=0` turns the Full kit off) and the optional unlocked `friday-train-llamafactory` | `training\envs\<env>` |
| Training tools (`convert_lora_to_gguf.py` with its modules, kept only when the SHA-256 matches; repair: `npm run setup:training`) | `training\tools` |
| Linters that a check fetched | `tools\lint-tools` |
| Broken things set aside: `.venv.old-*`, `<name>.bad-<time>`, abandoned `.part` files. Doctor removes only `.venv.old-*` and `.part` files older than 7 days, shows the size first, and never deletes a `.bad-<time>` file | beside the original |

**Records FRIDAY can make again** (safe to delete; the next run checks again):

| Record | Where | Written by |
| --- | --- | --- |
| Root index: what is installed, where, which version | `inventory.json` | `electron/install-inventory.cjs` |
| Setup plan of this PC, with the download total | `runtime\setup-plan.json` | `scripts/prefetch-models.cjs` |
| Setup ledger: planned, installing, installed, verified, failed, skipped or reboot-required, bound to this PC | `runtime\setup-ledger.json` | `scripts/setup-ledger.cjs` |
| What setup installed (a deleted or changed path is not trusted) | `runtime\install-inventory.json` | `scripts/setup-ledger.cjs` |
| When each phase last passed, and the counts of the last run | `runtime\verified-stamps.json`, `runtime\setup-run.json` | `scripts/verified-stamp.cjs` |
| What setup could not finish | `runtime\setup-notices.json` | `scripts/setup-notices.cjs` |
| Ready, ready with later items, or not ready | `runtime\readiness.json` | `scripts/setup-readiness.cjs` |
| Planned chat window | `runtime\chat-ctx.json` | `electron/models.cjs` |
| What llama.cpp is told of each model, and which file its build could not read | `runtime\llama\presets.ini`, `runtime\llama\verdicts.json` | `electron/llama-service.cjs` |
| What a slow line held back for the last step of setup | `runtime\deferred-pulls.json` | `scripts/prefetch-models.cjs` |
| Folders and variables FRIDAY gives the programs she starts | `runtime\managed-path.json` | `electron/managed-path.cjs`, `electron/windows-path.cjs` |
| Speed of her own engine against the official one | `cache\llm-engine-auto.json` | `electron/llm-engine-select.cjs` |
| Output of `ollama serve` when Doctor started it | `runtime\logs\ollama-serve.log` | `scripts/doctor-fix.cjs` |

The programs, running apps, ports and devices of the PC (`electron/pc-inventory.cjs`) stay in memory only and are never written to disk. Nothing writes or reads `models\friday-weights.json`; a copy of an older version is an ordinary file of `models`. The folder names under `models\` and `cache\` do not change, because the loaders open fixed names.

### His things

| Thing | Where |
| --- | --- |
| Chats, memory, database, settings, keys | `state` and `database`, `memory`, `config`, `preferences`, `security` |
| His own skills, agents, tools, plugins, modules, workflows | the segments of section 2 |
| Uploads and generated files | `library` |
| His voice: recordings, wake template, encrypted voiceprint | `preferences\voice-enrollment`, `security\voiceprint.json` |
| Voices he made or uploaded for FRIDAY: the clip, the voice, and the consent he gave | `voices\library\<id>` (`voice.wav`, `voice.npy`, `voice.json`) |
| Corrections and habits the brain learned (`friday.brain.intent-memory.v1`) | the state files (section 8) |

**Deleting voice data** (Settings, Voice, or "Forget my voice") clears the voiceprint in every place it was ever kept, his recordings, the voice caches, the temporary clips (also those a crash left while a voice was checked or made), the spoken replies, the hearing log (`debug\reports\voice-hearing.jsonl`) and every library voice made from his own voice. Both buttons delete the same things. It removes only files named the way FRIDAY names them, follows no link out of its folder, removes no folder but those of his own voices, and reports the counts. A voiceprint an older FRIDAY kept in `%APPDATA%\FRIDAY` was copied once (step `0002-voiceprint-home`); the old file stays for a way back to that version.

### What the toolkits keep

No package carries these files. A `*.private.json` is plain text on this PC: no toolkit and no kernel file tool reads it, but it is not encrypted.

| What | Where | Note |
| --- | --- | --- |
| Tools the owner added | `tools\custom\<name>` | the pack, its test result and the hash of the tested files |
| Settings of added tools and which keys were given | `config\security\tool-settings.json` | never a key value; an older `config\tool-settings.json` moves here once |
| Runs of every kind | `logs\tool-runs.jsonl`, `logs\tool-runs.1.jsonl` | item, starter, result, time; no input, no output. Clear history on the pages removes it |
| Answers of web toolkits | `cache\toolkits\<toolkit>` | safe to delete |
| Sample files for Try | `samples` | written on the first Try; an existing file is never replaced |
| Contacts; snippets, links and prompts; UPI id and name; fund holdings | `memory\contacts.private.json`, `memory\snippets.private.json`, `memory\money-desk.private.json`, `memory\mutual-funds.private.json` | private; a `.bak` beside each |
| Study cards | `memory\study-cards.json` | up to 20,000 cards |
| Work setups, radio favourites, reading list | `config\work-setups.json`, `config\radio-favourites.json`, `config\reading-list.json` | a damaged file is reported and left as it is |
| Undo steps and profiles of environment variables | `state\dev-env.json` | encrypted in the packaged app |
| Two-step sign-in keys | the secrets store, ids `otp.<name>` | encrypted |
| Undo of the last 50 renames | `backup\toolkits\bulk-rename` | |
| Presentations before an edit | `backup\toolkits\slides-studio\<stamp>` | never cleaned up by FRIDAY |
| Where deleted and overwritten files came from | `.friday-trash\origins.jsonl` | the last 2,000; Recycle Bin puts FRIDAY's own copies back from it |
| Copies whose old place is unknown | `Restored` | written by Recycle Bin, restore_backup |
| Bank branch list | `cache\india-codes` | about 33 MB, only when downloaded |
| Last results of Windows repairs, QR codes of a share | `cache\toolkits\windows-repair\last-results.json`, `cache\toolkits\local-share` | the QR picture is deleted when the share ends |

Tasks and books have no second store: Tasks & Day Planner and Money Desk use the rows of the Tasks page and of Hisab-kitab.

### What the other capabilities and sections keep

| What | Where | Note |
| --- | --- | --- |
| Which added item may run | `config\security\capability-trust.json` | the exact hash that passed; damaged with no `.bak`, every added item is off |
| Switches of all six kinds | `config\capabilities.json` | an old id counts for the item that took it over until he switches that one |
| His yes to a plugin, and the times plugins set | `config\security\plugin-grants.json`, `config\security\plugin-schedule.json` | an older file in `config\` moves here once; the newer copy wins |
| What a plugin keeps | `plugins\data\<slug>\` (`storage.json`, `memory.json`, `insight.json`) | a plugin outside `plugins\installed` uses `<segment>__<slug>`; 200 values, 64 KB each, 1 MB in all |
| Records of a module | `data\modules\<segment>-<slug>.json` | at most 8 MB; stay when the module is removed, unless he says otherwise |
| Runs of workflows | `logs\workflow-runs\<run id>.json` | newest 20 of each workflow, 90 days; private answers never arrive here |
| Undo of agent runs | `logs\agent-undo` | the last 50 |
| Kept versions of an item, tools included | `backup\capabilities\<id>-v-<stamp>` | the newest 5, with switches and settings, and the data after a removal with data |
| Shipped items an older FRIDAY had copied | `backup\capabilities` | moved at the first start after the release of 2026-12-16 when untouched; nothing is deleted |
| Collections | `library\collections.json`, `library\collections\<key>.json` | the export file carries the sets, never the words or the files |
| Packs of his own, and what each switched | `config\capability-packs.json` | |
| Channels, paired people, what a service may do without him | `config\connectors.json` | no message text is written to disk; keys are in the encrypted secrets store |
| Outside MCP servers | `config\mcp-servers.json` | names of secret values only |
| Minutes and uploads of the cloud ears | `config\voice-ear-usage.json` | counted against his limits |
| Working copies of added plugins | `temporary\processing\plugin-packs` | safe to delete |

Stores of the window are state files (section 8), each under its key:

| Key | Holds |
| --- | --- |
| `friday.agent-runs.v1` | the last 60 agent runs, private results left out |
| `friday.agent-memory.v1`, `friday.agent-schedule.v1` | notes, folder and time of each agent; when it last came |
| `friday.workflow-triggers.v1`, `friday.workflow-trigger-switches.v1` | when a trigger last fired, failures in a row; the switch of each trigger |
| `friday.background-jobs.v1` | jobs switched off, the pause, last times |
| `friday.personal-desk.v1` | to-dos (an older store; the Tasks page is the same one) |
| `friday.brain.identity.v1` | the rule book |
| `friday.skill-trials.v1` | how a learned skill did before it came into use |
| `friday.terminal.v1` | his saved commands, at most 200; a line with a key is refused |
| `friday.n8n.settings.v1`, `friday.n8n.runs.v1` | four settings; the last 50 runs |
| `friday.work-setup-before.v1` | what was set before a work setup, to put it back |
| `friday.upgrade-options.v1` | choices of the Import page |
| `friday.composer.draft.v1` | the unsent draft of the chat box; never one that holds a password or a key |

**Export everything** (Settings, Backup & Restore) is one file with preferences, memory, rules, paired people, collections, automation settings, to-dos, n8n switches, saved commands, prompts, packs and work setups. It does not hold the n8n address, model favourites, routing or the autonomy dial. A restore adds what is missing and leaves what is there; paired people come back paused.

### Files outside the root

| Thing | Where | Delete all |
| --- | --- | --- |
| Programs of winget and of vendors (Git, Go, Docker, CUDA, FFmpeg, …) | Windows' own folders and PATH | stay: they belong to the PC |
| npm global packages | the user's npm prefix | stay |
| Models of Ollama or Hugging Face and browsers that were there before FRIDAY | their own stores | stay |
| Hindi data for Tesseract when its own folder is not writable | `%LOCALAPPDATA%\FRIDAY\tools\tessdata` | goes |
| Graphics choice, GPU state, live thread limit, "Not now" of the permission guide | `gpu-mode.json`, `gpu-state.json`, `runtime-budget.json`, `permission-guide.json` in Electron's `userData` | go; an app-only uninstall keeps them. They hold no secret |

**Tesseract.** Setup never writes `TESSDATA_PREFIX`: it would replace the data folder of every Tesseract on the PC. `hin.traineddata` goes into the engine's own `tessdata` when that is writable, else into the folder above, which `kernel/control.py` and `electron/diagram-ocr.cjs` give to the programs they start. The uninstaller clears a user `TESSDATA_PREFIX` only when it points into that folder; an older setup's value is merged and cleared by the next setup.

### Recorded destinations and the install inventory

Every row of the setup plan carries `destination: { home, where, rel }` (`destinationOf` in `electron/plan-platform.cjs`): `system` for a thing of the PC, `friday-root` for a thing of FRIDAY's. Doctor's `Install destinations` row checks that each of hers lies there.

**Models and browsers that other programs fetch** (Ollama, Playwright, Hugging Face; `electron/tool-places.cjs`) follow one rule, in this order:

1. A variable the owner set wins (`OLLAMA_MODELS`, `PLAYWRIGHT_BROWSERS_PATH`, `HF_HOME`).
2. What already lies in the FRIDAY folder is used there.
3. What already lies in the program's own place is used there: never moved, never fetched twice, never removed with FRIDAY. An Ollama that starts itself at sign-in keeps its own store even while that is empty, because a second one would hide the models from it.
4. With nothing anywhere FRIDAY fetches it into `models\ollama`, `runtime\browsers` or `models\huggingface`.

The variables live in FRIDAY's own process and the programs she starts; nothing is written into Windows. Doctor names what lies outside (`Stores outside the FRIDAY folder`).

**Python** (`electron/python-places.cjs`, the one list of places): packages go into an environment, `runtime\.venv` or another one in the root, and `pip` never writes into a Python of the PC. An environment records the absolute folder of its base in `pyvenv.cfg`; after a move, a rename or a copy of the root that one path is put right when the same base lies in the new place, and put back when the environment then does not start. The mark `.friday-kernel-deps` says which packages it holds.

**`inventory.json`** (`electron/install-inventory.cjs`, schema 2) is the one index of what is installed, read through `inventory:read`: one row for each tool, model folder, speech size, engine, training kit, Python environment, Ollama model and OCR language, with its home (`friday-python-env`, `friday-runtime`, `friday-training`, `friday-models`, `friday-speech`; `machine`, `ollama-store`, `npm-global` outside the root), path, version and state.

- Only a whole model or speech folder is Ready. The others are Incomplete, Downloading, Untrusted (an engine build) or Unverified (`installed: null`: neither installed nor missing).
- Setup's ledger and install record are merged into each row as `row.setup`; there is no third file. A ledger of another PC is ignored.
- An index of another root or of schema 1 is rebuilt. A kept row starts from what the last scan itself found, so a setup record that is gone never leaves it Ready.
- It is written only when it changed. The copy for the page and the chat names no absolute path.
- An install job records its place (`recordedOutcome` in `toolchain.cjs`), so the next look finds it without a download.
- Voice takes the largest speech size on disk that is not larger than the wanted one (`preferredSpeechSize`). On a full graphics card the kernel steps down only to a small ear already on disk, else to the CPU at int8; nothing is downloaded for that (`small_ear_target` in `kernel/stt.py`).

## 4. What each phase does with each place

The table is for a root that is also the source folder, so every place is in it; in a pure data root the source rows are absent, and what ships lies in `App\resources`. "Update" joins its three routes: `npm run update:root` replaces FRIDAY's own files in the folder, the build and Setup replace `App`. `core/__tests__/uninstall-contract.test.ts` holds the uninstaller to the two uninstall tables, `core/__tests__/update-brings-everything.test.ts` the update to its own.

<!-- docs-engine: generated phase tables. Edit scripts/docs-engine.cjs, not this. -->

Made from `phaseTable()` in `electron/friday-contract.cjs`. A place inside another is named only when something else happens to it than to the place around it.

**Install into a folder**

| What happens | Places |
| --- | --- |
| stays as it is | `.cache/`, the files of the project in the root (documents, `package.json`, tool settings), `.env*`, `.friday-boot-probe`, `.friday-dev/`, `.git/`, `.github/`, `.output/`, `.ruff_cache/`, `.tanstack/`, `.venv/`, `agents/`, `ai/`, `backend/`, the records in the root (`root.json`, `inventory.json` and the like), `builder/`, `cache/downloads/`, `cache/wheels/`, `Character/`, `config/.seed-state.json`, every file and folder in `config/` that comes with FRIDAY, your settings files in `config/`, `config/builtins-last.json`, `config/connector-imports/`, `conversations/`, `core/`, `dist-desktop/`, `dist/`, `docs/`, `electron/`, `engines/`, `experimental/`, `FRIDAY-FOLDERS.txt`, `frontend/`, `installer/`, `kernel/`, `knowledge/`, `library/imported/`, `memory/vectors/`, `models/adapters/`, `models/candidates/`, `models/chat/`, `models/embedders/`, `models/friday-core/`, `models/huggingface/`, `models/ollama/`, `models/voice-designer/`, `modules/`, `modules/system/usage-analytics/`, `node_modules/`, `plugins/`, `providers/`, `public/`, `release-notes.md`, `release/`, `releases/`, `reports/`, `resources/`, `runtime/.venv.*`, `runtime/.venv/`, `runtime/browsers/`, `runtime/FRIDAY_Node/`, `runtime/FRIDAY_Python/`, `runtime/FRIDAY_Python_embed/`, `runtime/FRIDAY_Voice_Designer/`, `runtime/Hugging_Face_runner/`, `runtime/installers/`, `runtime/llama/`, `runtime/logs/`, `runtime/node/`, `runtime/python-uv/`, `runtime/python/`, `samples/`, `scripts/`, `skills/`, `src/`, `system/update-archive.json`, `system/update-archive.json*`, `system/update-record.json`, `system/update.lock*`, `tasks/`, `TestApp/`, `testing/`, `tools/`, `tools/developer/log-tailer/`, `tools/filesystem/fs-archive/`, `tools/filesystem/fs-search/`, `tools/network/http-client/`, `tools/system/clipboard/`, `updater/`, `voice-eval/`, `workflows/`, every name FRIDAY does not know |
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
| is removed | `.cache/`, the files of the project in the root (documents, `package.json`, tool settings), `.env*`, `.friday-boot-probe`, `.friday-dev/`, `.friday-trash/`, `.git/`, `.github/`, `.output/`, `.ruff_cache/`, `.tanstack/`, `.venv/`, `agents/`, `App/`, `assets/`, `backup/`, `backups/`, the records in the root (`root.json`, `inventory.json` and the like), `brain-data/`, `browser/`, `builder/`, `cache/`, `Character/`, `config/`, `conversations/`, `core/`, `data/`, `database/`, `debug/`, `dist-desktop/`, `dist/`, `docs/`, `downloads/`, `electron/`, `engines/`, `FRIDAY-FOLDERS.txt`, `glossary/`, `installer/`, `kernel/`, `knowledge/`, `library/`, `logs/`, `memory/`, `models/`, `modules/`, `node_modules/`, `plugins/`, `preferences/`, `projects/`, `public/`, `release-notes.md`, `release/`, `releases/`, `reports/`, `resources/`, `Restored/`, `runtime/`, `samples/`, `sandbox/`, `scripts/`, `security/`, `skills/`, `src/`, `state/`, `system/`, `tasks/`, `temporary/`, `testing/`, `tools/`, `training/`, `updater/`, `updates/`, `voice-eval/`, `voices/`, `workflows/`, `workspace/` |
| is removed while it is empty; a file in it is yours | `ai/`, `backend/`, `core/config/`, `core/event_bus/`, `core/orchestrator/`, `core/security/`, `core/services/`, `experimental/`, `frontend/`, `providers/` |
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

## 5. Setup

`installer/build/installer.nsh` is the owner file; `core/__tests__/single-root-install.test.ts`, `core/__tests__/clean-install-contract.test.ts` and `core/__tests__/setup-exe-lifecycle.test.ts` hold its rules. How the wizard looks: [INSTALL.md](../INSTALL.md).

### Which folder, and which it refuses

Setup puts the program into `<chosen root>\App` and writes `WorkspacePath`. The order in which it finds the root is in section 1. The build folder is found by walking up from the folder Setup runs in (`<X>\installer\installers\<version>\` or `<X>\release\`, where `X` holds `scripts\build-windows.cmd` or `installer\manifests\local-build.json`). An update keeps the registered root. A remembered folder that is missing while its drive is there is skipped in a silent run and named in the wizard; a folder that holds the program but no mark asks `Keep using it?`.

One check (`FridayValidateRoot`) serves the wizard and a silent `/S /D=`. Refused:

- UNC, device and relative paths, forward slashes, a drive root, a drive that is not local, a path over 120 characters;
- a folder that is itself Desktop, Documents, Downloads, Pictures, Music, Videos, OneDrive, ProgramData, Public, the user profile, Program Files or Windows;
- a folder that is, holds or lies inside FRIDAY's own app folders (`%APPDATA%\FRIDAY`, `%LOCALAPPDATA%\FRIDAY`, the FRIDAY Test ones, `%LOCALAPPDATA%\Programs\FRIDAY`, `friday-cache`, `friday-updater`, `%TEMP%\friday-bootstrap`);
- a folder inside another program folder (one with `FRIDAY.exe` and `resources\app.asar`). A folder inside `<root>\App` or `TestApp` becomes `<root>`.

A folder in OneDrive only warns. `/D=` counts anywhere on the command line, either case, even inside quotes; an empty one is refused. `/allusers` is refused: FRIDAY installs for one Windows account. A silent refusal removes only the empty folders this same run created, told by their creation time. An update of an install that already lies in an unsafe folder goes on there with a warning, and that folder is adopted, never owned.

| Exit code | Meaning |
| --- | --- |
| 0 | done |
| 2 | refused or stopped, nothing changed; the reason stands in `%TEMP%\friday-setup-refusal.txt` |
| 3 | the new program could not be written whole, and the previous one was put back |

### What it writes and checks

- **Free space** before anything is removed: about 6 GB for a first install, 3 GB when `runtime\.venv` exists, plus the size of the installed program; and a probe file.
- **One line for each install** in `logs\setup.log`, with the exit code and reason of the Python repair. `PythonSetupPending` tells the next start that Python is not ready; the start logs it and clears it once the kernel answers.
- **`runtime\.venv` in the root** survives an update and a normal uninstall. The program folder's own `runtime` goes with the program and is rebuilt without internet from the packages inside the EXE. `install-python.ps1` writes the interpreter's path as UTF-8 without a mark, so a Hindi user name survives.
- **Runtime packs** unpack when needed under `runtime`; the lock of an unpack ends with its process or after 10 minutes, and left-over `.partial-*` folders go.
- **`WorkspacePath` is read three ways** (UTF-8 console, PowerShell Base64, the plain query) within about 5 seconds, so a Hindi or accented user name survives. With a real Hindi user name: unverified.
- **An older version over a newer one** is guarded by the higher of the installed `DisplayVersion` and `DataVersion` (`DataVersionTest`), the newest version that wrote the data. `DataVersion` goes only with a complete removal.

### An interrupted Setup

Before the old program goes, Setup writes a provisional mark (`OwnedRootPending=1`) and copies the program folder to `backup\App.previous` (`TestApp.previous`), checked by size and number of files. When the install ends without a whole new program, the copy is put back, at the latest by the next Setup. `App.previous.extracted` marks a whole new program; a successful install deletes the copy. A later Setup takes a folder with no program and no pointer as its own only when the pending mark names it and the stamp matches.

### FRIDAY and FRIDAY Test in one folder

FRIDAY Test refuses a root other than the one an installed FRIDAY uses and never rewrites `WorkspacePath`. FRIDAY's own Setup asks (default No), or refuses in a silent run without `/ALLOWTESTSPLIT`, when FRIDAY Test is installed in another root. The first update of an old FRIDAY Test sets its profile aside to `profiles\.test-keep-<tick>` and its runtime to `TestApp-runtime-old-<tick>`; Setup, or the next start (`restoreTestProfile`), puts the profile back when `profiles\test` is missing or empty. No uninstall deletes a `.test-keep-*` folder.

### A wrong pointer, repaired

Rule: a packaged resources folder is program files, never a FRIDAY folder. `scripts/friday-root.cjs` once took `<root>\App\resources` for a checkout and wrote it as the root; the uninstaller then read the program's own files as "data inside the program folder". So:

- A pointer through the program's packaged resources, or to a program folder without data (`POINTER_DATA_MARKS`), means `<root>`. `programPointerRoot` is the same in `scripts/friday-root.cjs` and `electron/friday-paths.cjs`, and a test holds them equal. Scripts loaded by the installed app use the app's own root before any pointer.
- The app at its start, a CMD run in that root, the uninstaller (`un.FridayRepairPointer`) and Setup (`FridayPointerHeal`, before the old uninstaller runs) repair it. Only the pointer changes; nothing is moved.

## 6. Update, backup and rollback

Three routes, one lock, one record. What each does with every place is the table "Update" in section 4. How a download is chosen and proved: [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md).

| Route | Changes | Saved copy before it |
| --- | --- | --- |
| In the app, or `npm run update:app`: a release Setup or the portable EXE | `App`, or the portable file | `backup/releases/<version>-<stamp>` |
| `npm run update:root` (`scripts\update-root.cmd`): the source folder | FRIDAY's own files in the folder | `backup/update-<UTC>` |
| Source update or import in the app (a source checkout only) | the files the archive brings | `backups/import-<stamp>` |

A Setup downloaded and run by hand keeps the data, replaces only `App` and makes no backup of its own.

### Every update

- **Never writes into a place of his** (`mayPlace`, section 2), nor over `.env*`, `config/*.local.*`, `config/github.json`, `.git` or `node_modules`, and never places, records or moves a file the archive's own `.gitignore` names. So another, used FRIDAY folder cannot overwrite his keys or settings.
- **An edited file of FRIDAY's** is copied first, then replaced and named.
- **SQLite.** A `-wal`, `-shm` or `-journal` file belongs to its database and is never restored alone. A missing or empty database comes back only together with the working files of its own copy. A live working file of another moment first moves to `set-aside\` in the snapshot; when that fails, the database is not put back and the run says so.
- **One at a time.** `system/update.lock` holds the process, the start and a heartbeat. A lock whose process is gone, or silent for ten minutes, is taken over, one taker at a time; a lock written on another PC is judged by its heartbeat alone. When the app hands over to Setup, the lock is held for that process, fifteen minutes at most, and the first healthy start of the new version releases it.
- **The kernel is stopped** for a folder update, a build, an Undo and a setup retry, and started again after the last one. Quitting in between asks first.

**The record** `system/update-record.json` (with its `.bak`; `electron/update-record.cjs`) holds the commit, the version, the installer with its SHA-256, who updated and the last ten updates. `pendingVersion` is the version handed over to Setup; the next start settles it, so the command line, the app and the EXE read one truth. A missing or damaged record is rebuilt and never fatal. `updates/last-update-result.json` is the one record of a finished in-app update.

### The update in the app

1. Verify the download, then `backupState` (`electron/update-safety.cjs`), then install, then the health check, then a rollback if it failed.
2. `backup.json` says `copied`, `absent`, `keptInPlace` (large content an update never touches and a rollback does not restore) and `complete`. A copy that fails is an error with nothing left behind, never half a backup. A folder in `backup/releases` without `backup.json` was cut short and goes after ten minutes.
3. After a rollback the previous installer can be started in one step, only when its file is still there and its SHA-256 matches.

FRIDAY and FRIDAY Test keep separate downloads, records and backups; one without a product name is never offered as a rollback.

`npm run update:app` reads the version of the installed app, not of the sources, closes FRIDAY before the backup and starts it again when Setup was never reached. `--portable` works in the portable EXE's own data folder. The portable update leaves the old and the new file side by side; `updates/portable-update.json` names the one to go back to.

### What is copied, and what a rollback puts back

A folder that is also the source folder holds FRIDAY's files beside his. So neither goes by top folders: each file is asked for its class (`filesToCopy`, `rollbackSteps`; `core/__tests__/safe-update.test.ts`).

| Class | Copied before an update | Put back by a rollback |
| --- | --- | --- |
| Settings, memory, brain data, databases, plugin data | yes | as they were at the backup; what was made since lies in `backup/rolled-back/<stamp>/` |
| Chats and page state (`state`), voice choices (`preferences`), corrected words (`glossary`), module data (`data`) | yes | a file only when it is gone or damaged, so newer chats are never replaced by older ones |
| His agents, skills, plugins, modules, workflows, tools | yes | each item the backup holds; one he made since stays |
| Library, projects, workspace, voices, pictures, weights, downloads, installations | no: too big; an update never touches them | no |
| FRIDAY's own files, caches, safety copies | no | no |

A rollback moves each current folder aside before it puts the copy in (a rename, tried again when an antivirus holds it, undone when it fails). A backup an older FRIDAY made is read through the same filter, so an old version file never comes back beside a newer rest.

### Updating the whole folder (`npm run update:root`)

In a Git checkout it fast-forwards the branch; it never cleans, resets or stashes. A folder with no `.git` is updated from a source archive (`scripts/update-root-archive.cjs`). A new file, category or top folder of FRIDAY's arrives, because the archive brings its own table.

- **The data guard.** `PROTECTED_AREAS` in `scripts/update-root.cjs`, held equal to `PATHS`, and every file Git does not track are measured before and after. The small ones are copied to the snapshot first; a changed one is put back. An update that would write over one of them stops (exit code 4).
- **Checked before the first change:** the archive's entries (names Windows allows, CRC-32, doubles, names that differ only in case), the free space, and programs that run from the folder. `.ps1`, `.cmd` and `.nsh` keep CRLF.
- **A file another program holds** is waited for, then put back as it was.
- **A cut** leaves a journal (`electron/source-update.cjs`); the next run finishes or takes back the half-done files, and the build refuses until then.
- **Files that left FRIDAY** go to `removed/` of the snapshot, when unedited. A folder never updated before has no list of what the last archive laid down; there only a file whose name and content FRIDAY once shipped goes (`scripts/retired-files.json`, written by `npm run arrange`). Every other file stays and is named. `--keep-extra` leaves them all.
- **Package locks.** In a folder with no `.git`, `package-lock.json` moves to the newest stable versions inside the ranges before the install; the committed one stays in the snapshot.
- **At the end** it says what it brought and what of his stayed, and keeps that as `system/update-summary.json`, from which FRIDAY answers "what did the last update change". A file of his with the name of a new one of hers is copied and named under NEEDS YOU.

**The snapshot** `backup/update-<UTC>/` holds `files/` (his small files), `manifest.json`, his edits (`local-changes.patch`, `local-files/`) and, for an archive, `replaced/`, `removed/`, `incoming/` and the earlier baseline. **Undo** works from it, can be started again after a cut, and deletes nothing: a file the update brought goes to `added/`, or stays when he edited it since. `system/update-archive.json` is the baseline of what the last archive laid down; Undo of a first archive update sets it aside, so the next one saves every file it replaces.

### Source updates and imports in the app

They extract to `updates/import-<id>`, check the free space (the copies plus the new files, times 1.1), copy **each file** before it is replaced, and record every step in `updates/source-apply.journal.json`, so a crash is taken back at the next start. A rollback puts those files back, removes the files and empty folders the update made, and never a file he added since. A source folder is staged without its data, weights, installs and ignored files, and a file that cannot be read fails the scan instead of being left out.

### The safety copies

| Copy | Made by | Kept |
| --- | --- | --- |
| `backup/update-<UTC>` | the folder update | newest 3 finished ones |
| `backup/releases/<version>-<stamp>` | an update by Setup or the portable EXE | newest 2 |
| `backups/import-<stamp>` | the source update and imports in the app | newest 2, and every one that holds the only copy of something of his |
| `backup/tidy-<time>` | the tidying (section 9) | until he deletes it |
| `backup/rolled-back/<stamp>` | a rollback | until he deletes it |
| `backup/database/friday-<date>.sqlite3` | the kernel, once a day | newest 7 |
| `backup/memory/` | the kernel, once a day, only when `memory.store.mode` is `dual` or `sqlite` (default `json`: none) | newest 7 |
| `state/friday.memory.backup.v1.json` and `state/friday.memory.backup.prev.v1.json` | Memory upkeep every 30 minutes, Snapshot by hand, and before a repair, a tidying or a reset of the memory | the newest and the one before |

`npm run update:backups` lists the first three with their restore command, `-- --restore "<id>"` puts one back, and Updates > History and safety shows the same list with a button. Removing works only inside `backup/update-<UTC>/` and refuses the newest successful one. A conversation he deleted and a memory he forgot leave the daily copies too. Which daily copy is the newest is told by a running number in the file (`PRAGMA user_version`), not by its date, so a wrong clock neither throws a new copy away nor brings an old one back.

**Downloads** lie in `updates/installers`, `updates/release-files/<tag>` and `updates/sources`, each with a `.sha256` beside it, so a file is used again only when proven. A large one keeps `.segments.part` or `.etag` files while it runs. After a healthy update the newest two installers and staged trees stay; `.part` files older than a day go.

**Going back to the release of 2026-12-16** keeps the data: its code opened a root this build had used, on Linux. The first update from it still runs the old script, so the table begins with the one after it; what that script moved into `removed/` and is his, the next update copies back once ("yours again").

## 7. Uninstall

Owner files: `installer/build/installer.nsh`, `uninstall-steps.ps1`, `close-friday.ps1` and `remove-source-root-data.ps1` beside it, and `electron/app-uninstall.cjs` for Settings, Updates, Repair and remove. The lists come from `phaseTable` in `electron/friday-contract.cjs`. Tests: `core/__tests__/uninstall-*.test.ts`.

### What each choice does

The page says all of this before he chooses. The box is not ticked, so keeping the data is what happens by itself.

| Step | Keep my data | Erase everything |
| --- | --- | --- |
| Stopped first | FRIDAY, her kernel and everything that runs from `App`; scheduled tasks, services, sign-in entries and start-up links that point into `App` | the same for the whole FRIDAY folder |
| Removed | `App`, and what is in the caches and scratch folders | everything FRIDAY knows as hers or as his data with her, then the folder itself |
| Stays | everything else, also downloaded speech models and Python packages; FRIDAY installed into this folder again finds and uses it | the source code, when he keeps it; FRIDAY Test while it is installed there; programs elsewhere on the PC |
| Not FRIDAY's | stays | named, and gone only after a yes of its own; without it these files and the folder they lie in stay |
| Still held by a program | asked again, exit code 2 | named, tried again for some minutes and once more at the next sign-in |

| Silent switch | Meaning |
| --- | --- |
| `/S` | keeps the data; closes a running FRIDAY first |
| `/S /DELETEDATA` | erases (a whole word: `/DELETEDATAX` is not it) |
| `/DELETEROOT` | the yes to a folder FRIDAY proves but did not make |
| `/DELETESOURCE` | takes the source code too |
| `/DELETEOTHERS` | takes the names no class knows, and the folders an older FRIDAY only made (`ai`, `backend`, `experimental`, `frontend`, `providers`; without the source also `core`, `docs`, `releases`, `testing`) once a file of his is in them |

FRIDAY Test ignores every one of them except `/S`. The app asks the same questions in its own windows and passes the same switches; its hidden helper runs a copy of the uninstaller from `%TEMP%`, waits for the exit code and says when the uninstall stopped early. `electron-builder.yml` keeps `nsis.deleteAppDataOnUninstall: false`.

### Uninstall root guards

Before anything is deleted, the recorded root is normalised (long-path prefixes, junctions followed) and refused, in both modes, when it is a drive root, the root of a network share, the user profile, a folder inside Windows, a Program Files folder, a folder above the parent of the install folder, a folder inside `App`, or a folder that is or holds Documents, Downloads, Pictures, Music, Videos, Desktop, OneDrive, ProgramData, Public or an application data folder. A refused root keeps the data; the box is shown but cannot be ticked. The uninstaller also checks its own folder: a path ending in `\App` or `\TestApp` that holds `FRIDAY.exe` or the uninstaller.

**Data inside the program folder** (an old layout) moves out first, with one rename that fails when the destination exists and never crosses drives; when it cannot move, nothing is moved and the message says where the data is (`DataMoveNote`, `DataMoveFrom`).

### Ownership marks

What Delete all may remove depends on what FRIDAY can say about the folder (`HKCU\Software\FRIDAY`):

| The root is | How it is known | Delete all removes |
| --- | --- | --- |
| **owned** | Setup made it (new or empty): `OwnedRoot` names it, equals `WorkspacePath`, is the parent of the install folder, is no link, and `OwnedRootStamp` (creation time, volume, file index) matches, or the program is still in it | the whole folder, after its confirmation |
| **proven** | Setup adopted it because it held something (setup and a build fill the root before the first install), and the program, the root, `WorkspacePath`, Setup's record and this uninstaller all name one folder that is no link (`un.FridayProveRoot`) | the same, but only after a second question that names up to ten things FRIDAY did not make, default No; silent only with `/DELETEROOT` |
| **neither** | a link, no record, a pointer to another folder, a record that cannot be read | only the eight folders `memory`, `conversations`, `brain-data`, `database`, `security`, `voices`, `models` and `runtime` that `AdoptedPreexisting` shows were not there before; with no readable record, nothing |

- A folder that only looks like a FRIDAY root is never enough. A folder deleted by hand and made again has another stamp and is adopted, not owned.
- A source checkout keeps its code unless the second box is ticked and confirmed twice; Git's placeholders stay, and in `models` only downloaded weights go. When the code goes too, it counts as a whole delete.
- When FRIDAY Test shares the root, only FRIDAY's own names go; Test's files and his stay and are listed as "(yours, not FRIDAY's)".
- **An install older than the marks** (1.2.5.7 and earlier) is adopted by its first update. Its data counts as FRIDAY's own only when Setup proves that the registered old FRIDAY is the one in this folder and everything at the top of the root is on a closed list. **Accepted risk:** a folder of his own with one of the eight names in such a root is erased by Delete all.
- A keep-uninstall refreshes the stamp, so installing again into the same folder needs no question.
- Pictures imported long ago into `resources/icons` stay when the source code is kept, because they lie beside FRIDAY's own icon.

### Closing, deleting, and what is left

- **Closing.** Setup runs the close helper it ships, the uninstaller its own copy. `close-friday.ps1` answers 0 (closed), 3 (still running, each program named) or something else (it could not run); then an inline closer and a built-in one follow, which end only programs whose file lies under the program folder. For a whole delete `-ReleaseRoot` stops every program that runs from, was started with, or stands in the root, never his shells or editors, and never FRIDAY Test. Cancel ends with exit code 2.
- **No erase follows a link** (`un.FridayUnlinkNested`). Each junction or symbolic link inside a folder is removed as a link before the folder goes; one that cannot be removed keeps its folder, which is named.
- **A held file.** The uninstaller stands in `%TEMP%`, so it does not hold `App` itself. A detached sweeper goes on trying for about five minutes and writes `%TEMP%\friday-uninstall-result.txt`; after that a clean-up at the next sign-in (`RunOnce`) tries once more. Both stand down when FRIDAY is installed again. After a keep-uninstall the sweeper knows only `App`. It deletes with `[IO.Directory]::Delete` and never hands a path to `cmd.exe`, where a name with `&` or `%` would be read as an order.
- **App data and the registry key** go only after a complete removal, never on a link. "Nothing of FRIDAY is left" appears only then. While anything stays, the pointer stays too.
- When `FRIDAY.exe` is still there after an uninstall, the end is exit code 2 with a line in `logs\setup.log`, never 0.

## 8. Durable stored state

**Rule for every store:** write to a temporary file, flush, rename; keep the last good copy; set a damaged file aside; never replace a file that is only locked. A new store is added by copy, never by move. NTFS flush and rename, FTS5, WAL and file locks on the owner's PC: unverified.

| Store | Where | Owner file |
| --- | --- | --- |
| State files of the window and the main process | `state` | `electron/state-store.cjs` through `electron/safe-write.cjs` |
| Kernel database | `database\friday.sqlite3` | `kernel/db.py` |
| Memory index | `memory` (`records.jsonl`) | `kernel/memory.py` |
| Memory store | `memory\memory.sqlite3` | `kernel/memory_store.py`, `src/lib/friday/self/memory-store.ts` |
| Memory mirror, readable text | `memory\OWNER.md`, `MEMORY.md`, `daily\`, `runbooks\`, `imports\` | `kernel/memory_mirror.py`, `src/lib/friday/self/memory-controls.ts` |
| Private facts | `memory\sensitive.vault.json` | `electron/memory-vault.cjs`, `src/lib/friday/self/memory-vault.ts` |
| Nightly tidy-up of the memory | `memory\consolidations\`, `memory\summaries\` | `electron/memory-consolidation-files.cjs`, `src/lib/friday/self/memory-consolidator.ts` |
| Credentials | `security\credentials` | `electron/credentials.cjs` through `electron/safe-write.cjs` |

What each memory is for and how a fact gets in: [ARCHITECTURE.md](../ARCHITECTURE.md), Memory.

- **State files.** The last good body is a rolling `<file>.bak`, never copied from an empty or damaged file. A file that is empty or does not parse is set aside as `<file>.corrupt-<stamp>` and the `.bak` comes back. Chats, voice notes, voice choices and the count of cloud voice use are mirrored here, so a move, a new Windows profile or a cleared browser store loses none of them. Tests: `core/__tests__/state-store-durability.test.ts`, `src/lib/friday/__tests__/persist-mirror.test.ts`.
- **Kernel database.** WAL, a busy wait, then `PRAGMA quick_check`. Only a malformed file counts as damaged; a locked one is healthy. A damaged file is set aside with its `-wal` and `-shm`, and the newest sound daily copy comes back; nothing is put back while a journal of that name remains. On a full disk, or when the file cannot be opened, the kernel runs in memory (`unavailable`), says so and never writes an empty database over it. `migrate()` copies the file before new columns. Doctor shows waiting steps and repairs from the newest good copy. Tests: `kernel/tests/test_db_integrity.py`, `kernel/tests/test_db_locked_not_corrupt.py`.
- **Memory index.** `records.jsonl.bak` is read only when the main file is missing or unreadable. A removal rewrites it and a merge deletes it, so a forgotten id never comes back. Test: `kernel/tests/test_memory_store_safety.py`.
- **Memory store.** The mode `memory.store.mode` is `json` (default, writes nothing here), `dual` (writes both) or `sqlite` (also reads back at boot); `sqlite` is refused until count, ids and checksum equal the old copy, and the old JSON state stays. Schema 2 adds `people`, `commitments` and `runbooks` beside the rows of schema 1, and a repeat of the step changes nothing. The desktop reads it only through the governed recall (`src/lib/friday/brain/memory-recall.ts`) and keeps its own copy in the state (`src/lib/friday/self/memory-tables.ts`: `friday.memory.people.v1`, `friday.memory.commitments.v1`, `friday.memory.runbooks.v1`, `friday.memory.owner-facts.v1`); a write the kernel did not take waits as keys, never as text. A search has a hard time limit and says `timedOut`. Tests: `kernel/tests/test_memory_store.py`, `kernel/tests/test_memory_store_search.py`, `kernel/tests/test_memory_store_v2.py`, `core/__tests__/memory-store-client.test.ts`, `core/__tests__/memory-commitments.test.ts`.
- **Memory mirror.** The database stays the truth and the mirror is rebuilt from it, every 5 minutes and after a forget. `OWNER.md` is a digest of at most 2000 characters; each line of `MEMORY.md` ends with its id. A private row is a stub, never its words. A hand edit is found by hash, kept beside the file as `.edited` and offered on the Memory page; a file in `imports\` waits for review as quoted data, never as instructions. `.mirror-state.json` keeps the hashes and the open proposals. Nothing is stored without his yes. Tests: `kernel/tests/test_memory_mirror.py`, `kernel/tests/test_memory_mirror_dispatch.py`.
- **Private facts** (health, religion, politics, sexuality, money, identity) are sealed with the key store of Windows (`electron/secret-box.cjs`), one entry for each fact. Every other copy holds `(sensitive)`. Without a key store such a fact is not stored at all. Test: `core/__tests__/memory-sensitivity-vault.test.ts`.
- **The nightly tidy-up** writes the full "before" copy of every row it touches before the first change, and keeps it after an undo. Its IPC accepts only the two folders and a plain file name. Tests: `core/__tests__/memory-consolidation-files.test.ts`, `core/__tests__/memory-consolidator.test.ts`.
- **Recall benchmark.** The committed corpus `testing/memory-bench/synthetic.json` holds no owner data; his own approved file stays in local state (`friday.memory-bench.owner.v1`) or as `testing/memory-bench/owner*`, which Git ignores.

**Forgetting a memory** (`purgeMemory` in `src/lib/friday/brain/memory-fabric.ts`, IPC `state:scrub`) takes the row out of the state file, its `.bak`, every `.corrupt-*` copy, both snapshots, the knowledge file, the store with its search index and every daily copy, the vault and the mirror, which is read back to prove it. Only the id and a one-way fingerprint of the sentence stay, so it is never learned again. A damaged copy that names the id and cannot be filtered is removed. The upkeep skips a snapshot when the memory shrank by more than a quarter without him. Tests: `core/__tests__/state-scrub.test.ts`, `core/__tests__/memory-purge-funnel.test.ts`, `core/__tests__/memory-forget-verify.test.ts`.

**Two copies a forget does not reach:** a `.corrupt-*` copy of `memory.sqlite3`, which is kept as evidence, and the snapshot an update made before the forget. Cleaning the second needs a change of the locked update files, so it needs the owner's yes.

**Records of a run.** Request, task, run, capability, provider, action, observation, verification and evidence records are checked in `src/lib/friday/self/run-receipt.ts` (`acceptRequest`, `backendInvariants`); `secretStaysOutOfMemory` refuses a secret row. The same idempotency key never opens a second task. There is no second task database, model registry, approval store, memory system or connector registry.

## 9. FRIDAY checks her own folder

A look at the folder in the scan worker (`electron/folder-report.cjs`), never before the first window, holds the table against the disk: own files missing or changed in the program, left-overs of an older FRIDAY, items in the wrong place, files that are there twice, names nobody knows. The result stands in `integrity.json`, on the Folders page, in a Doctor row and in her answers. Tests: `core/__tests__/folder-report.test.ts`, `core/__tests__/folder-health.test.ts`.

- **Repair** takes only a copy with the recorded SHA-256; without one she says to run Setup.
- **Tidy** moves what he said yes to into `backup/tidy-<time>/`, or an item to its right home, with a journal and one Undo. Nothing is deleted. Settings, chats, memory, projects, models and unknown files are never moved. A tidying whose copies he deleted counts as settled, so Undo reaches the one before it.
- **Doubles** are looked for only among files that stand for themselves: not in `models/`, `runtime/` and `projects/`, not in a folder of its own in `voices/`, `downloads/` or `assets/`, and a file seen twice through a link is one file.
- The janitor (`cleanTemporary`) empties the scratch folders and never removes a folder of the table.

## 10. Research decisions

Runtimes, CUDA and Python: [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md), the CUDA family and the movable Python. Every page was opened on 2026-12-26 unless the line says otherwise.

| Practice | Decision | One reason |
| --- | --- | --- |
| Program in one place, user data never in it ([Microsoft](https://learn.microsoft.com/en-us/previous-versions/windows/win32/win_cert/certification-requirements-for-windows-desktop-apps)) | ADOPT | `App` holds the program only, so replacing it touches no data |
| Per-user data under AppData (same page) | REJECT | the owner wants one visible folder he picks himself |
| User data kept by the uninstaller by default ([electron-builder NSIS](https://www.electron.build/docs/nsis)) | ADOPT | already the contract |
| Forcing winget installs into the root ([winget install](https://learn.microsoft.com/en-us/windows/package-manager/winget/install), 2026-10-25, from a search snippet only) | REJECT | `--location` works only when a package allows it; Docker, Visual Studio and CUDA need system folders and services |
| Built-in and user extensions in folders of their own ([VS Code](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace)) | ADAPT | separate folders yes; "the higher version wins" would switch off his edited copy |
| The user's component before the built-in one ([Home Assistant](https://contributors.home-assistant.io/core/integrations/file-structure/)) | ADOPT | his copy wins, and he is told that a newer built-in one exists |
| A changed default meets an edited file ([Debian policy](https://www.debian.org/doc/debian-policy/ap-pkg-conffiles.html)) | ADOPT | the content as last shipped decides, never the date |
| A shipped file that goes away ([dpkg-maintscript-helper](https://manpages.debian.org/unstable/dpkg/dpkg-maintscript-helper.1.en.html)) | ADAPT | unedited it is set aside, edited it stays; nothing is deleted |
| Model folders of other programs ([Ollama](https://docs.ollama.com/windows), [LM Studio](https://lmstudio.ai/docs/app/advanced/import-model)) | ADAPT | found and used where they are, never moved or removed |
| Listing Ollama's models from its store without its service ([Ollama FAQ](https://docs.ollama.com/faq), 2026-12-20) | ADOPT | the store is `OLLAMA_MODELS`, else `%USERPROFILE%\.ollama\models`; its tray app reads a changed variable only after Quit and a new start |
| Sharing weights with Ollama (2026-12-27) | ADAPT | its store stays its own, but its blobs are plain GGUF files: llama.cpp reads them where they lie, and Ollama gets a hard link to a file of `models\chat` on the same drive, never a copy |
| Backup of a live database ([SQLite: how to corrupt](https://www.sqlite.org/howtocorrupt.html), [WAL](https://www.sqlite.org/wal.html)) | ADOPT | the online backup, checked, then renamed; a journal file never outlives its database |
| Moving a folder ([MoveFileEx](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexa)) | ADAPT | copy, compare, then change, and keep the old one: a rename works only within one drive |
| Uninstaller in `%TEMP%` plus a detached retry (2026-12-12, from evidence in this repository, not from a vendor page) | ADOPT | Windows deletes a folder only when no program stands in it, and it needs no dependency |
| A mark for caches ([CACHEDIR.TAG](https://bford.info/cachedir/)) | REJECT | no backup program reads this folder today |
| The root in OneDrive ([limits](https://support.microsoft.com/en-us/office/restrictions-and-limitations-in-onedrive-and-sharepoint-64883a5d-228e-48f5-b3d2-eb39e07630fa)) | REJECT | FRIDAY warns: sync and a live database do not go together |

Found and not built: restarting a running tray Ollama with the plan's settings ([FRIDAY_STATE.md](../FRIDAY_STATE.md), Next priorities).
