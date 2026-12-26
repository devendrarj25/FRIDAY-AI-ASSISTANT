# FRIDAY — Architecture Overview

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Current shipping version: 1.3.5.7**

🏗️ **What this document is.** The map of how FRIDAY is built: which process owns what, how the renderer, the Electron main process and the Python kernel talk to each other, and where the intelligence, the memory and the capability manager sit. It is written for contributors and for the owner when he needs to find the file that owns a behaviour. It is the overview: each deeper subject has one owner document and this file links to it instead of copying it.

| Question | Owner document |
| --- | --- |
| Folder baseline, drift detectors, run-time resource and start-up contracts, performance and animation rules, capability manager | [docs/FRIDAY_ARCHITECTURE_BASELINE.md](docs/FRIDAY_ARCHITECTURE_BASELINE.md) |
| The owner operating loop, stop-everything, closing and starting FRIDAY, the self-model, the intent engine | [docs/FRIDAY_MASTER_FLOW.md](docs/FRIDAY_MASTER_FLOW.md) |
| What lives on disk, install, update, rollback, uninstall | [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md) |
| Local engines, cloud providers, keys, billing and privacy firewalls, routing | [docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md) |
| The MCP server and client | [docs/FRIDAY_MCP.md](docs/FRIDAY_MCP.md) |

**Contents:** [1. Find a thing fast](#1-find-a-thing-fast) · [2. Which document owns what](#2-which-document-owns-what) · [3. Which file owns what work](#3-which-file-owns-what-work) · [4. Repo map](#4-repo-map) · [5. Where a new thing goes](#5-where-a-new-thing-goes) · [6. Locked and verified](#6-locked-and-verified) · [7. The source folders](#7-the-source-folders) · [8. Layers](#8-layers) · [9. IPC](#9-ipc) · [10. Kernel surface](#10-kernel-surface) · [11. Intelligence](#11-intelligence) · [12. Navigation](#12-navigation) · [13. Program and data](#13-program-and-data) · [14. Build output](#14-build-output) · [15. Every folder and file](#15-every-folder-and-file)

Sections 1 to 7 and 15 are the map: where everything is and whose it is. Whoever moves, adds or removes a folder, a file's place or an owner brings them up to date in the same change. Sections 8 to 14 tell how FRIDAY is built.

## 1. Find a thing fast

1. `npm run where -- <words>`, one or two English words (`uninstall`, `wake`): the owner files, the features with file and test, the documents with line numbers, and the files. Fewer words find more.
2. `npm run where -- <path>` before a file is edited: whose it is, what an update does with it, which lock or locked area it belongs to, and the code, tests and documents that name it.
3. The exact text on the screen or in the error: `git grep -n "<text>"`.
4. Then open only the owner, its callers and its tests.

The command reads the live sources and keeps no list of its own.

## 2. Which document owns what

Read and edit the one that owns the subject. The complete list, generated: [README.md](docs/README.md).

| Question | Owner document |
| --- | --- |
| What FRIDAY is today, gaps, next work | [FRIDAY_STATE.md](FRIDAY_STATE.md) |
| What is verified, with the evidence | [AUDIT.md](AUDIT.md) |
| The map and tree of the repository and the root folder; layers, IPC, how processes meet | ARCHITECTURE.md, this file |
| Folder and subsystem baseline | [docs/FRIDAY_ARCHITECTURE_BASELINE.md](docs/FRIDAY_ARCHITECTURE_BASELINE.md) |
| Every feature, its file, its test | [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md) |
| How to use the app | [docs/FRIDAY_USER_GUIDE.md](docs/FRIDAY_USER_GUIDE.md) |
| Install, setup, first launch | [INSTALL.md](INSTALL.md) |
| Import formats | [docs/FRIDAY_IMPORT_FORMAT.md](docs/FRIDAY_IMPORT_FORMAT.md) |
| Providers, keys, billing and privacy firewalls | [docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md) |
| MCP server and client | [docs/FRIDAY_MCP.md](docs/FRIDAY_MCP.md) |
| Where a thing lives, whose it is; data root, install, uninstall | [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md) |
| Operating loop and module owners | [docs/FRIDAY_MASTER_FLOW.md](docs/FRIDAY_MASTER_FLOW.md) |
| Build and packaging | [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md) |
| Version and What's New | [VERSIONING.md](VERSIONING.md) and `config/friday-version.json` |
| Release steps | [RELEASE.md](RELEASE.md) |
| Which workflow runs, and when | [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md) |
| How a pull request reaches `main` | [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md) |
| Branch prefixes a merge will trust | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Security and secrets | [SECURITY.md](SECURITY.md) |
| Published history | [CHANGELOG.md](CHANGELOG.md) |

## 3. Which file owns what work

| Signal | Owner area |
| --- | --- |
| model, routing, fallback, cost, latency | `electron/model-router.cjs` (chooses), `electron/model-access.cjs` (free or paid), `kernel/router.py` (runs and checks again) |
| new cloud provider | `electron/models.cjs` `CLOUD`, `electron/handlers/`, `kernel/router.py`; all places in [FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md) section 2 |
| local engine, local model, download, Ollama | `kernel/local_engines.json`, `electron/models.cjs`, `electron/model-download.cjs`; where the models lie: `electron/tool-places.cjs` |
| GPU, CUDA, torch, graphics driver | `electron/cuda-tags.cjs`, `config/gpu-driver-floors.json`, `electron/gpu-driver.cjs`; callers `electron/toolchain.cjs`, `scripts/setup-training.cjs`, `electron/hf-runner.cjs` |
| memory, recall, personalization | `src/lib/friday/self/memory-engine.ts` |
| memory backup, database copy | snapshot: `src/lib/friday/self/memory-engine.ts`; daily files: `src/lib/friday/self/memory-store.ts`, `kernel/memory_store.py`, `kernel/failure_guard.py`; export: `src/lib/friday/owner-backup.ts` |
| agent, handoff, worker | `src/lib/friday/self/agent-scheduler.ts`, `electron/agents.cjs` |
| Tools, Skills, Plugins, Modules page or item: list, switch, custom item | `electron/capabilities.cjs`, `electron/capability-trust.cjs`; `electron/toolkit-runtime.cjs`, `electron/skills.cjs`, `electron/plugins.cjs`, `electron/modules.cjs` |
| connector, service | `electron/connectors.cjs`, `src/lib/friday/connectors.ts` |
| channel: Telegram, Slack, Discord | `electron/channels.cjs` (rules), `electron/connectors.cjs` (sends), `electron/channel-transports.cjs` (receives), `src/lib/friday/channels-host.ts` (answers) |
| MCP server, MCP tool | `electron/mcp-catalog.cjs` (declares), `electron/mcp-server.cjs` (answers), `electron/mcp-protocol.cjs` (wire); servers she uses: `electron/mcp-servers.cjs` |
| screen, app action, desktop work | `src/lib/friday/self/computer-use.ts`, `kernel/desktop_tools.py`, `electron/screen-vision.cjs` |
| phone, Bluetooth, network device | `src/lib/friday/devices.ts`, `kernel/companion.py`, `electron/remote-access.cjs` |
| browser, web page | `electron/browser.cjs`, `electron/browser-live.cjs`, `src/lib/friday/browser-engine.ts` |
| permission, approval, autonomy | `src/lib/friday/self/autonomy.ts`, `src/lib/friday/self/governance.ts`, `electron/tool-gate.cjs`, `kernel/authority.py` |
| privacy, billing, secret, key | `electron/privacy-firewall.cjs`, `electron/billing-firewall.cjs`, `electron/credentials.cjs`, `electron/secret-box.cjs` |
| a folder, a path, a new file in `config/` | `PATHS` in `electron/friday-contract.cjs`, then `npm run arrange`; map and rules in [FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md) 2, 4a, 4b |
| Folders page | `src/components/friday/folders/folder-view.ts` (its words), `src/routes/workspace.tsx`, `electron/folder-report.cjs` (repair and tidy) |
| change or move the FRIDAY folder | `electron/root-move.cjs`, `electron/friday-paths.cjs` |
| upload, attachment, Library | `electron/library.cjs` (keeps the file), `src/lib/friday/attachments.ts`, `src/lib/friday/library-engine.ts` |
| project, workspace | `electron/project-workspaces.cjs`, `src/lib/friday/project-workspace-engine.ts` |
| import, Hub | `electron/importer.cjs`, `electron/import-classify.cjs`, `src/lib/friday/hub-engine.ts` |
| task, resume, retry, checkpoint | `src/lib/friday/self/task-graph.ts` |
| workflow of the owner, automation, reminder | `src/lib/friday/brain/workflow-engine.ts`, `electron/workflows.cjs`, `src/lib/friday/automations-host.ts`, `src/lib/friday/personal-desk.ts` |
| Flow Studio, diagram | `src/components/friday/FlowStudio.tsx`, `src/lib/friday/flow-graph.ts` |
| chat | `src/lib/friday/chat-turn.ts`, `src/components/friday/ChatDock.tsx`, `src/lib/friday/chat-history.ts` |
| voice, Auto mode, microphone, realtime | `src/lib/friday/assistant-mode.ts` (the one session), `src/lib/friday/voice-engine/`, `electron/stt.cjs`, `kernel/stt.py`; speaking: `electron/neural-voice.cjs`, `kernel/tts_chain.py`; doc [FRIDAY_VOICE_ENGINE.md](docs/FRIDAY_VOICE_ENGINE.md) |
| wake word, hands-free | `src/lib/friday/wake-word.ts` (the name in the transcript), `src/lib/friday/wake-guard.ts`, `src/lib/friday/addressing.ts`; a trained model: `electron/wake-engine.cjs`, `kernel/wake_word.py` |
| a page, its layout, text, colour (locked look) | `src/routes/`, `src/components/friday/`, `src/components/friday/ui.tsx`, `src/styles.css`; `src/components/friday/capability/` serves six pages at once |
| navigation, menu, tray, notification | `src/lib/friday/navigation.ts`, `electron/tray.cjs`, `src/lib/friday/notifications.ts` |
| a setting | `src/lib/friday/preferences.ts`, `src/lib/friday/settings-index.ts`, `src/components/friday/settings/`, `electron/settings-store.cjs` |
| start-up, window, quit | `electron/bootstrap.cjs`, `electron/main.cjs`, `electron/app-lifecycle.cjs` |
| Doctor page in the app: a row, drives, disk space | `electron/diagnostics.cjs` (its rows), `src/components/friday/doctor/`, `src/lib/friday/doctor-engine.ts` |
| Doctor on the command line (hash-locked), disk space | `scripts/doctor.cjs`, `scripts/check-environment.cjs`, `scripts/doctor-probes.cjs`; doc [FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md) |
| setup (hash-locked) | `scripts/setup-windows.ps1`, `scripts/setup-python.cjs`, `scripts/prefetch-models.cjs`, `scripts/prefetch-toolkit.cjs`; doc [INSTALL.md](INSTALL.md) |
| Install Manager, a program or runtime | `electron/installer-catalog.cjs`, `electron/toolchain.cjs`, `electron/vendor-sources.cjs`, `src/lib/friday/installer-engine.ts` |
| build the EXE, packing | `scripts/build-pipeline.cjs`, `scripts/electron-pack.cjs`, `scripts/pack-plan.cjs`, `electron-builder.yml` (its lists come from `PATHS`) |
| install, uninstall | `installer/build/installer.nsh`, `installer/build/uninstall-steps.ps1`; in the app `electron/app-uninstall.cjs`, `src/components/friday/settings/RepairAndRemove.tsx`; tests `uninstall-contract`, `clean-install-contract` |
| update, rollback | in the app `electron/updater.cjs`, `electron/update-safety.cjs`; the folder `scripts/update-root.cjs`; the installed app from CMD `scripts/update-app.cjs`; test `safe-update` |
| self-learning | `src/lib/friday/self/learning-engine.ts`, `src/lib/friday/self/governance.ts` |
| sandbox, terminal | `electron/sandbox-lab.cjs`, `kernel/sandbox_runner.py`, `electron/terminal.cjs` |
| fine-tuning, training kit | `electron/finetune.cjs`, `kernel/finetune_lora.py`, `scripts/setup-training.cjs` |
| awareness, PC inventory, self-model, MCP awareness | `electron/pc-inventory.cjs`, `electron/mcp-awareness.cjs`, `src/lib/friday/brain/self-model.ts`; docs `FRIDAY_FEATURES.md`, `FRIDAY_MCP.md`; tests `pc-inventory`, `mcp-awareness-resources`, `self-model`, `pc-awareness-scrub-adversarial` |
| intent, slots, Devanagari | `src/lib/friday/brain/lexicon.ts`, `src/lib/friday/brain-catalog.ts`; tests `intent-layers`, `intent-eval-replay`, `intent-lexicon-parity`, `devanagari-consequential` |
| self-fix, governance, writable set | `src/lib/friday/self/governance.ts` (`PROTECTED_POLICY_FILES` stays protected); tests `self-fix-loop`, `self-fix-support`, `protected-files-writable-set` |
| GitHub workflow, PR Validation, Actions, merge | `.github/workflows/`, `.github/actions/`, `scripts/merge-engine.cjs`, `scripts/workflow-lock.cjs`; docs `FRIDAY_GITHUB_ACTIONS.md`, `FRIDAY_MERGE_FLOW.md`; tests `ci-workflows`, `merge-engine`, `workflow-lock` |
| version, release, What's New | `config/friday-version.json`, `scripts/release-engine.cjs`; docs `VERSIONING.md`, `RELEASE.md`; tests `version-sync`, `release-engine` |
| documents, registry, provenance | `scripts/docs-engine.cjs`, `scripts/check-provenance.cjs`; tests `docs-registry`, `documentation-contract`, `commit-provenance` |

`core/__tests__/where.test.ts` fails when a path in this table is not there.

**A new item that ships.** First look whether an action does it already (`npm run where -- <words>` reads the manifests). An action belongs in the toolkit of its subject, `tools/<category>/<toolkit>/` (`tool.json` and `index.cjs`). A skill is `skills/core/<id>/skill.json` with its `skill.mjs` or `SKILL.md`; a skill that needs files, the web or the PC also needs its case in `electron/skills.cjs`. Then `npm run docs:sync`, and `npm run arrange` once Git tracks the new files, because it records the shipped items from Git's list (`electron/legacy-items.json`).
| publisher identity (protected) | `scripts/identity.cjs`, `src/lib/friday/brain/identity.ts` (`lockedIdentityFields`) |
| protected policy files | `src/lib/friday/self/governance.ts` (`PROTECTED_POLICY_FILES`) |
| shared test helpers | `core/__tests__/helpers/`: `core/__tests__/helpers/knowledge-clock.ts` (pinned clock), `core/__tests__/helpers/environment.ts` (skip where the environment is missing) |

## 4. Repo map

```text
FRIDAY-AI-ASSISTANT/
├── AGENTS.md CLAUDE.md          working rules for contributors
├── README.md INSTALL.md RELEASE.md VERSIONING.md CHANGELOG.md
├── ARCHITECTURE.md AUDIT.md SECURITY.md CONTRIBUTING.md FRIDAY_STATE.md
├── LICENSE package.json package-lock.json requirements.txt
├── electron-builder.yml vite.config.ts vite.electron.config.ts
├── tsconfig.json eslint.config.js ruff.toml pyrightconfig.json components.json
├── src/                         React UI: routes/, components/, lib/friday/ (brain, models, self)
├── electron/                    Windows main process: windows, IPC, models, updater, credentials
├── kernel/                      Python FastAPI kernel: tools, memory, router, devices, tests/
├── core/                        Vitest contracts (__tests__/), capability-folders.ts — not shipped in the EXE
├── agents/ skills/ tools/ plugins/ modules/ workflows/   capability trees (extra resources)
├── config/                      version identity, toolchain choices, version-caps.json, kernel.yaml, project-structure.json
├── scripts/                     setup, pack pipeline, docs engine, release engine, git-hooks/
├── builder/ installer/ updater/ build commands, sources of Setup and the uninstaller, update commands
├── docs/                        registered documentation set (index: docs/README.md)
├── resources/ public/           icons, Try samples, slot of the wake word, static files
├── testing/ releases/           fixtures, published notes
└── .github/                     eleven workflows, four composite actions, CODEOWNERS, templates
```

Memory, database, chats, models, runtimes, downloads and settings are not in Git: setup and the first start make their folders in the FRIDAY folder, which may be this checkout. Whose every place is stands in one table, `PATHS` in `electron/friday-contract.cjs`; the generated maps are section 7 (the source folders) and section 15 (every folder and file). `npm run arrange:check` holds the repository to it.

Who finds places, one module each: `electron/friday-paths.cjs` for the app and the scripts, `kernel/paths.py` for the service (from `FRIDAY_ROOT` and `FRIDAY_PROFILE`, whose a path is from `config/project-structure.json` beside its own code), `electron/python-places.cjs` for every Python, `electron/tool-places.cjs` for what other programs fetch (Ollama, Playwright, Hugging Face), `kernel/runtime_fill.py` for the packages an environment lacks. No other code joins a folder name of its own. Build output (`dist-desktop/`, `release/`, `.cache/`) and the local environments (`node_modules/`, `.venv/`) are ignored by Git.

The first word says whose a folder is. **Hers** ships with FRIDAY and is replaced by every update. **His** is the owner's and is never written by one.

| Path | Owns |
| --- | --- |
| `src/` | Hers. React UI and `src/lib/friday/` (brain, models, self) |
| `electron/` | Hers. Windows main process: windows, IPC, updates, credentials |
| `kernel/` | Hers. Python FastAPI kernel: tools, memory, SQL, routing, devices |
| `core/` | Hers. Vitest contracts and `core/capability-folders.ts`. Not shipped inside the EXE |
| `scripts/`, `builder/`, `updater/`, `installer/` | Hers. Setup, build, documents, release and update; the sources of Setup. The `installers`, `manifests`, `packs` and `logs` folders of `installer/` are built on his PC |
| `agents/`, `skills/`, `tools/`, `plugins/`, `modules/`, `workflows/` | Hers in `core`, `system` and the named categories; his in `custom`, `installed`, `disabled`, `saved`, `ai` and `data`, and a few old starter items inside a category (`npm run where -- <path>` says which) |
| `config/` | Hers by name: version identity, toolchain choices, `config/version-caps.json`, `config/kernel.yaml`, catalogues, the lock records. Any other file there is his setting or key |
| `resources/` | Hers by name: icons, samples, the place of a wake word model (none ships). Pictures, fonts, sounds, and any other file there are his |
| `public/`, `docs/`, `testing/`, `releases/`, `.github/` | Hers. Static files, the registered documents (index: `docs/README.md`), fixtures, the published notes in `releases/notes/`, the eleven workflows and their composite actions. Add a workflow only when no existing one fits |
| `memory/`, `database/`, `brain-data/`, `glossary/`, `state/`, `data/`, `browser/`, `profiles/` | His. Memory, SQL, chats (`state/` and `database/`), what pages, modules and plugins keep, FRIDAY Test's own data |
| `security/`, `preferences/` | His. Keys, trust, voiceprint, voice choices |
| `library/`, `projects/`, `workspace/`, `sandbox/`, `voices/`, `assets/` | His. Uploads, files made for him, projects and work |
| `downloads/`, `models/`, `updates/`, `runtime/`, `training/` | His. Downloads and installations: models, Python, engines, tools |
| `backup/`, `backups/`, `.friday-trash/`, `Restored/`, `cache/`, `temporary/`, `logs/`, `debug/`, `system/`, `App/`, `TestApp/` | On his PC only: safety copies, caches, logs, update records, the installed programs |
| `node_modules/`, `.venv/`, `dist-desktop/`, `release/` | Made by setup and the build (`release/` holds the EXE). Never committed |
| `AGENTS.md`, `AUDIT.md`, `FRIDAY_STATE.md` | Hers. This rulebook, the evidence tables, and the live briefing, at the repo root |

## 5. Where a new thing goes

Every path has exactly one class in `PATHS` (`electron/friday-contract.cjs`); setup, update, packing, uninstall, backup, Git, the service, Doctor and the Folders page all read it, and `config/project-structure.json` is generated from it.

| New | Do |
| --- | --- |
| A file in a folder that is hers | Nothing to enter. Name it like its neighbours |
| A setting or list FRIDAY brings (`config/`) | A row in `SHIPPED_CONFIG` in `electron/friday-contract.cjs`, then the commands below. It is packed by that row; `electron-builder.yml` is not edited by hand |
| A top folder, a place for downloads, a place for his data | A row in `PATHS`, a row in the Repo map above, then the commands below |
| A built-in skill, tool, agent, plugin, module or workflow | Its own folder in the shipped category, never in `custom`, `installed` or `saved`; `git add` it first (the list of shipped items is made from Git), then the commands below |
| A document | Its row in `scripts/docs-engine.cjs`; only when no existing document owns the subject |

The commands: `npm run arrange`, `npm run docs:sync`, then `npm run arrange:check` and `npm run docs:check`. The checks fail on a file without a class, a file in a place of his, the same content twice, code that nothing calls, a stray or misspelled name, and a map that is not true any more.

## 6. Locked and verified

What [AGENTS.md](AGENTS.md) locks, file by file. The runs behind it, with their dates: [FRIDAY_STATE.md](FRIDAY_STATE.md), Verified on the owner's PC.

| Area | Files | What pins it |
| --- | --- | --- |
| Install, uninstall, reinstall (Setup and portable EXE) | `installer/build/`, `electron/app-uninstall.cjs`, `electron-builder.yml` | `core/__tests__/clean-install-contract.test.ts`, `core/__tests__/uninstall-contract.test.ts`, `core/__tests__/github-release-installer.test.ts` |
| The EXE app: boot and working | `electron/bootstrap.cjs`, `electron/main.cjs` | `core/__tests__/bootstrap-entry.test.ts`, `core/__tests__/clean-install-contract.test.ts` |
| Setup, Doctor, build (the CMD chain) | the files of `config/cmd-chain-lock.json` and the helpers they load; output and rules in [FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md), The CMD chain | `config/cmd-chain-lock.json`, `core/__tests__/cmd-chain-lock.test.ts` |
| Update and rollback | the files of `config/update-flow-lock.json`, `electron/update-safety.cjs` | `config/update-flow-lock.json`, `core/__tests__/safe-update.test.ts` |
| GitHub workflows and the official publish path (FRIDAY Release) | `.github/workflows/`, `.github/actions/`, `scripts/release-engine.cjs` | `config/workflow-lock.json` |
| The look | `src/styles.css`, `src/components/`, `src/routes/`, `src/lib/friday/navigation.ts`, `public/` | `core/__tests__/ui-control-parity.test.ts`, `core/__tests__/navigation-registry.test.ts`, `core/__tests__/ui-live-honesty.test.ts` |
| The rulebook | `AGENTS.md`, `CLAUDE.md` | `config/agents-lock.json` |

The contract tests that always run in `npm test`: `core/__tests__/project-independence.test.ts`, `core/__tests__/ui-live-honesty.test.ts`, `core/__tests__/navigation-registry.test.ts`, `core/__tests__/safe-update.test.ts`, `core/__tests__/github-release-installer.test.ts`, `core/__tests__/clean-install-contract.test.ts`. The lists behind the hash locks stand in `scripts/workflow-lock.cjs`.

## 7. The source folders

<!-- docs-engine: generated source map. Edit scripts/docs-engine.cjs, not this. -->

| Folder | What | Folders in it |
| --- | --- | --- |
| `.github/` | workflows, actions and templates of the repository | `ISSUE_TEMPLATE/`, `actions/`, `workflows/` |
| `builder/` | build commands |  |
| `core/` | contracts and tests of the whole project | `__tests__/`, `ai/`, `brain/`, `context/`, `event-bus/`, `fixtures/`, `lifecycle/`, `orchestration/`, `permissions/`, `synchronization/` |
| `docs/` | documents | `research/` |
| `electron/` | the Windows program: windows, files, updates, keys | `character/`, `collections-guide/`, `handlers/`, `module-kit/` |
| `installer/` | sources of Setup | `build/` |
| `installer/build/` | Setup itself and its helpers |  |
| `kernel/` | the service in Python: tools, memory, database, voice | `tests/` |
| `public/` | static files of the window | `character/` |
| `releases/notes/` | published release notes |  |
| `scripts/` | setup, build, update, Doctor and documents | `git-hooks/` |
| `src/` | the window: pages, components and the part of the brain in it | `assets/`, `components/`, `components/friday/`, `components/friday/agents/`, `components/friday/automations/`, `components/friday/brain/`, `components/friday/browser/`, `components/friday/capability/`, `components/friday/character/`, `components/friday/connectors/`, `components/friday/devices/`, `components/friday/doctor/`, `components/friday/files/`, `components/friday/folders/`, `components/friday/hardware/`, `components/friday/hub/`, `components/friday/icons/`, `components/friday/imports/`, `components/friday/install/`, `components/friday/library/`, `components/friday/log-view/`, `components/friday/memory/`, `components/friday/models/`, `components/friday/modules/`, `components/friday/n8n/`, `components/friday/plugins/`, `components/friday/projects/`, `components/friday/sandbox/`, `components/friday/self/`, `components/friday/settings/`, `components/friday/skills/`, `components/friday/status/`, `components/friday/tasks/`, `components/friday/terminal/`, `components/friday/tools/`, `components/friday/workflows/`, `components/ui/`, `lib/`, `lib/friday/`, `lib/friday/__tests__/`, `lib/friday/brain/`, `lib/friday/character/`, `lib/friday/data/`, `lib/friday/fonts/`, `lib/friday/self/`, `lib/friday/voice-engine/`, `renderer/`, `routes/` |
| `testing/` | material the tests and measurements read | `evals/`, `memory-bench/`, `replay/`, `voice-hardware/`, `wake-fixture/` |
| `updater/` | update commands |  |

<!-- docs-engine: end generated source map -->

## 8. Layers

| Layer | Path | Job |
| --- | --- | --- |
| Renderer | `src/` | React 19 UI, TanStack Router, chat/voice/settings |
| Preload | `electron/preload.cjs` | Allowlisted `window.friday` via `contextBridge` |
| Main | `electron/` | Windows, IPC handlers, models, updater, toolchains |
| Kernel | `kernel/` | FastAPI on loopback (`kernel/main.py`), WebSocket `/bridge` |
| Contracts / tests | `core/` | Vitest suite and typed contracts — not inside the EXE |
| Scripts | `scripts/` | Setup, pack, docs engine, release engine |

Stack as of 2026-12-15, from `package.json`, `kernel/requirements.txt` and `config/toolchain-versions.json`. Those files are the authority and this sentence is a snapshot: the newest stable is read from the official source at run time, and only `config/version-caps.json` holds anything back. Electron 45, React 19, TanStack Router 1.171, Vite 8, Tailwind 4, TypeScript 7 as the type checker (ESLint uses the TypeScript 6 API), Vitest 5, Node 26, Python chosen by `scripts/python-fit.cjs` (3.14 today), FastAPI, uvicorn, httpx, pydantic 2, PyYAML. Voice packages `faster-whisper`, `av` and `edge-tts` are in `kernel/requirements.txt`. Optional extras (numpy, chromadb, pywin32, …) are in `kernel/requirements-capabilities.txt`.

## 9. IPC

The renderer never runs shell. Every call is `ipcRenderer.invoke` or `send` on a named channel (`app:version`, `chat:send`, `workspace:get`, …) that `electron/preload.cjs` exposes as the allowlisted `window.friday`. The main process brokers the rest.

- **Chat stream.** The main process sends chat back as compact events: words of one reply that arrive within a frame are merged into one `chat:delta` (`electron/chat-delta-merge.cjs`), and any other chat event flushes them first so the order holds.
- **Self-model data flow (no new channel).** `src/lib/friday/brain/self-model.ts` reads the renderer registries and, through the existing read-only `self:read-source`, `self:search-source` (answered by a scan-worker job, so it never walks files on the main thread) and `self:index` channels, the rulebook Repo map, `config/project-structure.json` and the registered documents. Nothing is written and nothing leaves the PC.
- **Start-up channels (2026-12-15, UNVERIFIED on Windows).** `ui:first-frame` is a fire-and-forget `ipcMain.on` channel with no budget class: the page sends it once per document through `window.friday.uiFirstFrame` (`electron/preload.cjs`, typed sender `sendFirstFrame` in `src/lib/friday/desktop.ts`, called from `src/renderer/main.tsx`), and only the main window's own page counts. `self:index` stays class `quick` but answers in milliseconds: `selfMaintenance.requestIndex` returns the summary, or `building: true` with empty totals, and the finished index is pushed on the `self:index` event. `self:scan`, `self:apply` and `self:verify` are `long-job` (`electron/ipc-budget-table.cjs`). `gpu:status` and the `system:pressure` push carry a `profile` object (the hardware profile, [docs/FRIDAY_ARCHITECTURE_BASELINE.md](docs/FRIDAY_ARCHITECTURE_BASELINE.md) section 5.24), sent again only when it changes.
- **The boot gate on quick calls.** `electron/ipc-timeout.cjs` `setBootGate(booting, expired)`: while the main process says FRIDAY is still starting, a quick call waits 90 s instead of 30 s, and an expiry in that time is logged by channel and method (never arguments) and waited on again instead of reaching the page as an error. `main.cjs` supplies `stillStarting()`, true only before "FRIDAY ready" and for at most `BOOT_GATE_MAX_MS` (180 s) of uptime, so a start that never gets ready cannot keep the gate open; a failed start also marks FRIDAY ready for this purpose. After the start the 30 s limit is unchanged.
- **PC awareness (read-only).** The channels `system:software`, `system:apps` and `system:peripherals` are cached in `electron/pc-inventory.cjs` (class `quick`) and exposed on the bridge as `pcSoftware`, `pcApps` and `pcPeripherals`; `hardware:facts` stays the source for CPU, GPU, RAM and Windows facts.
- **MCP desk.** The MCP desk server (`electron/mcp-server.cjs`) uses the existing `mcp:desk` channel, with no new channel: its actions include `registry-search`, and `enable` opens the loopback listener that `disable`, `panic` and quit close. Read-only awareness resources (`friday://self`, `capabilities`, `pc`, `models`, `catalog`, `inventory`) are composed by `electron/mcp-awareness.cjs` from owners that `main.cjs` passes in; see [docs/FRIDAY_MCP.md](docs/FRIDAY_MCP.md).
- **Resources and the root index (2026-12-20, UNVERIFIED on Windows).** The resource governor (`electron/resource-governor.cjs`) is the one owner of loads, evictions and idle release; the renderer asks it through `governor:evict` (class `quick`: unload one model, refused for a model a live or paused turn holds) and `governor:relieve` (class `long-job`: free memory or only the graphics card; refused while Stop everything is on), and forwards the owner's idle switches through `models:set-idle-policy`. `inventory:read` (class `quick`, bridge `inventoryRead`) returns the root index `<root>/inventory.json` from `electron/install-inventory.cjs` (`readIndex`, `scrubbedIndex`: root-relative or scrubbed paths only, a 30 s memo, a forced read rebuilds from the disk). `installer:catalog-changed` also carries the reason `environment` (a changed Windows environment, `electron/windows-path.cjs`); the renderer holds one app-wide listener for it in `src/lib/friday/installer-awareness.ts` that forces one index read, and the Install Manager and Models stores hold one more each while a view is open. Contract: [docs/FRIDAY_ARCHITECTURE_BASELINE.md](docs/FRIDAY_ARCHITECTURE_BASELINE.md) section 5.26.

### Staged start of the main process

`electron/main.cjs` shows the first window as soon as Electron is ready and keeps the rest off that path: modules that only act on a request load on first use (`electron/lazy-module.cjs`), and everything after the window is shown is a task of `electron/startup-scheduler.cjs` (stage 3 behind an idle gate, per-tier cost-class caps, back-off while the PC is busy, one `startup:` milestone line per launch). `electron/startup-tasks.cjs` phases wait for the same gates (`setGate`). The last hardware plan is kept in `electron/hardware-plan-store.cjs`; helper processes start at below-normal priority (`electron/process-priority.cjs`); the Chromium switches are listed in `electron/chromium-switches.cjs`; `gpu:status` reports the graphics path (`electron/gpu-status.cjs`).

The 2026-12-15 start-up round added these owners (flow and order: [docs/FRIDAY_MASTER_FLOW.md](docs/FRIDAY_MASTER_FLOW.md); nothing here ran on Windows):

- `electron/perf-profile.cjs`: the pure hardware profile the page draws by. `electron/settings-cache.cjs`: a read-through cache of the small settings files, keyed by path, modified time and size, dropped on every save through `electron/safe-write.cjs`. `electron/slice.cjs`: time-budgeted slicing for long main-thread work (8 ms slices, `setImmediate` between them). The shared rules for these three are in the baseline, section 5.24.
- `electron/architecture-index.cjs`, schema 5: a bounded walk of the source (at most 60,000 files, 4,000 folders and 20 s, `truncated` names the cap that ended it), a skip list (the workspace scan's list plus release and build output, and at the root the program, runtime, memory, cache, logs, backup, temporary, database, updates, sandbox, downloads, toolchain, conversations and brain-data folders, every dot-folder but `.github`; `models` is indexed for parseable files only), one stat per file, the stored hash reused while size and modified time match, one read per file, and an asynchronous save through a temporary file and a rename, only when something changed. A schema 4 file is rejected and rebuilt once. The build and the boot diff run in `electron/scan-worker.cjs`; `electron/self-maintenance.cjs` owns `requestIndex`, the retry after a failed build and the `init({ buildIndex })` test seam.
- `electron/renderer.cjs` and `electron/pre-ready.cjs`: the `friday://app` scheme is registered once, before ready, with `standard` and `codeCache`. The handler lists the bundle once, streams each file through Chromium's loader (`net.fetch`) with a read fallback, refuses a path outside the bundle with 404, sends `Last-Modified` and an `ETag`, marks content-hashed assets `public, max-age=31536000, immutable`, and keeps `index.html` at `no-cache` with its report-only content security policy. The list is registered right after ready. UNVERIFIED: that V8 reuses the cache for a custom scheme, `net.fetch` of files inside `app.asar`, and the cold against warm launch (research: [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md)).
- `electron/startup-trace.cjs` writes `logs/boot-timeline.json` (the newest 10 starts) and `electron/diagnostics.cjs` reads it for the Doctor row "Start-up"; `electron/early-splash.cjs` and `electron/splash-assets.cjs` own the preload window, `electron/boot-plan.cjs` the plan the boot screen lists, and `electron/boot-warm.cjs` the speech and chat-model warm-ups that start beside the kernel.
- `electron/settings-store.cjs` (owner run of 2026-12-20, afternoon) is the one owner of desktop settings saves: runtime saves go through one queue (`electron/write-queue.cjs`) and are written asynchronously, a read answers a copy of the body still being written, and an epoch counter keeps an older save from landing over a newer synchronous one. The userData pointer is rewritten only when it changed or still holds older settings. Unverified on Windows.
- `electron/net-line.cjs` turns the speed this PC really gets into a tier (`fast`, `ok`, `slow`, `crawl`, table `config/net-line-tiers.json`) that the download engines read for waits, retries and connections, and `electron/run-bytes.cjs` counts the network bytes of one setup run (`FRIDAY_RUN_ID`, `<root>/runtime/run-bytes.json`) and keeps the speed samples the tier is read from. Both are setup-time modules with no timer and no IPC; build detail in [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md), section 7.8.

## 10. Kernel surface

`kernel/main.py` mounts `GET /health`, `GET /version`, and `WebSocket /bridge`. Companion HTTP routes come from `kernel/companion.py`. `kernel/router.py` is the **model** router, not FastAPI routes. It executes the ids that `electron/model-router.cjs` already chose, and a non-voice local Ollama generation takes the desktop resource governor's slot first (`take_generation_lease`, hook `ask_desktop_lease` in `kernel/main.py`, answered by `electron/main.cjs` in the `chat` lane for a typed chat turn and the `background` lane for every other owner): only an explicit `halted` refuses a typed chat turn; a spoken turn never asks ([docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md), section 13). Tools: `kernel/tools.py` (80 entries in the `RISK` table; exec-tier tools wait for desktop approval). `/health` and `/version` are the unauthenticated loopback reads. The bridge checks the per-launch token. Companion routes that change state check the phone switch and the pair token. FastAPI's error envelope is `{ "detail": "..." }`.

<!-- docs-engine: generated kernel routes. Edit scripts/docs-engine.cjs, not this. -->

| Method | Path |
| --- | --- |
| GET | `/companion` |
| GET | `/companion/` |
| GET | `/companion/features` |
| GET | `/companion/icon-192.png` |
| GET | `/companion/icon-512.png` |
| GET | `/companion/manifest.json` |
| POST | `/companion/pair` |
| POST | `/companion/speak` |
| GET | `/companion/sw.js` |
| GET | `/companion/whats-new` |
| GET | `/health` |
| GET | `/version` |
| WEBSOCKET | `/bridge` |
| WEBSOCKET | `/companion/ws` |

<!-- docs-engine: end generated kernel routes -->

### Console-free child processes

Console-free children (2026-12-13; UNVERIFIED on Windows): `electron/hidden-process.cjs` is the one place the desktop starts a child without a console window (a hidden console for a background service such as Ollama, `windowsHide` forced on elsewhere), and `kernel/win_console.py` is its twin for the kernel.

## 11. Intelligence

### Conversation path

Conversation goes through `src/lib/friday/brain-engine.ts` → `src/lib/friday/brain/core-brain.ts`. Retrieval: `src/lib/friday/brain/retrieval.ts`. Orchestration: `src/lib/friday/brain/orchestrator.ts`. Spec-only graphs under `core/brain/` are tests/contracts, not a second runtime brain. `src/lib/friday/brain/lexicon.ts` is the one shared Hinglish, English and Devanagari table behind the intent engine and the routers ([docs/FRIDAY_MASTER_FLOW.md](docs/FRIDAY_MASTER_FLOW.md)).

### Local brain

FRIDAY Core is the local model FRIDAY runs on this PC, described by `config/friday-core.json` and read by `electron/friday-core.cjs`. FRIDAY Runtime LLM (`electron/llama-runtime.cjs`, started and stopped through `electron/models.cjs`, the one lifecycle owner) serves it on a free loopback port. `kernel/router.py` `escalate()` keeps a turn on Core or sends it to a heavier local model or the cloud after both firewalls; SENSITIVE and private-mode work never reaches the cloud and a model of unknown cost is never taken automatically. FRIDAY makes, hosts and releases no weights: Core, voice and recall models are downloaded on demand from their own upstream (Hugging Face, then ModelScope and hf-mirror; Ollama for pulled models) and checked against the pinned size and SHA-256. Detail: [docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md) section 6 and [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md). One locality rule decides what is local (a loopback endpoint or an engine host the owner set in the environment, never a model row or a renderer message); the rule, its four implementations and the guard that keeps the renderer from adding, syncing or removing the Core row are written once, in [docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md) section 6 (Escalation). The Brain panel in Settings reads Core's state through the read-only `brain:core-status` channel, which never carries the key, port or address. In the speech worker the own final-pass ears (Ear English, Ear Quick, Ear Swift) sit in front of faster-whisper when their pinned folders are installed (`kernel/stt.py`; routing in [docs/FRIDAY_VOICE_ENGINE.md](docs/FRIDAY_VOICE_ENGINE.md)). Linux tests only; Windows, GPU, a real model start and the on-demand download are unverified; Core default off until the A/B gate. The own ears were checked on Linux only; Windows and a real microphone are unverified.

### Turn contract

`chat.stream` carries `maxTokens`, `ownerText` and `routingSurface`; `chat.cancel` stops a stream in the kernel (`kernel/tests/test_chat_stream_cancel.py`). `task.run`, `task.resume` and `task.approve` return `{done, state, pendingApproval}`, so a task waiting for approval is not reported as done (`kernel/tests/test_task_run_state.py`). A spoken turn is lean: effort low, 180 reply tokens (`VOICE_MAX_TOKENS` in `src/lib/friday/brain/cognitive-route.ts`), kernel recall deadline 0.4 s (`RECALL_TIMEOUT_VOICE` in `kernel/memory.py`), the vector recall raced against 250 ms, the six capability routers and the live web search run together under one 1.5 s deadline (`src/lib/friday/brain/core-brain.ts`), and the kernel persona is not prepended on voice. The Ollama context window (`num_ctx`) comes from `config/chat-tiers.json`, clamped by this PC's RAM, with `FRIDAY_OLLAMA_NUM_CTX` as the override (`kernel/router.py`). A long tool is class `long-job` in the IPC budget table, and a wait that ends reads as "still running", not a failure. The tool gate (`electron/tool-gate.cjs`): the Full dial lets write and exec calls run without a prompt, except the app's own shutdown and restart, a tool the owner set to ask, and the kernel's own refusals; Stop everything (halted) refuses write and exec whatever the dial says, so an Allow that arrives after Stop is refused. A `terminal:exec` that FRIDAY itself chose (origin `agent`) goes through the same gate, and a halted FRIDAY denies it. Tests: `core/__tests__/chat-stream-owner-text.test.ts`, `core/__tests__/chat-stream-voice-deadline.test.ts`, `core/__tests__/tool-gate-autonomy-dial.test.ts`, `core/__tests__/ipc-budget-long-jobs.test.ts`. UNVERIFIED: the deadline values (voice first delta 15 s cloud, 20 s local warm, 60 s cold; watchdog 30 s and 75 s on voice), a stalled Ollama and Stop, and the tray ask notification, none run on Windows or against a live model.

### Self-change path

A change to FRIDAY's own files is one governance item (`buildFixAction`, `src/lib/friday/self/own-work.ts`): the writable set, the check on a copy through `dev.check`, apply through `self:apply` with a kept restore point, verify, rollback. `src/lib/friday/self/governance.ts` and the other protected policy files are never a writable target. At the owner's Full dial the run spends a bounded, expiring grant (`self/autonomy.ts`); Stop everything halts it at every step. No new IPC channel. In the kernel, `planner.py` rewrites the rest of a plan once after a step fails for good, read-only steps first.

### Capability manager and routing shapes

Everything FRIDAY can start (skills, tools, modules, plugins, workflows, agents, MCP servers, local models, voice engines) is one manifest row in `electron/capabilities.cjs` (cached index in `electron/capability-index.cjs`); `electron/capability-host.cjs` starts a row on its first use, keeps it while it is leased and stops it after its idle time from `config/capability-ttl.json` (by PC tier, battery and memory pressure), and Stop everything and the app quit end all of it (`electron/capability-wiring.cjs` joins it in `main.cjs`). Nothing starts at boot. A chat or spoken turn is run by `electron/route-executor.cjs` from the plan `executionPlan` builds in `electron/model-router.cjs` (single, fallback, cascade up or down, hedge, race, ensemble), after both firewalls and with the same lease and watchdog on every leg. Detail: [docs/FRIDAY_ARCHITECTURE_BASELINE.md](docs/FRIDAY_ARCHITECTURE_BASELINE.md) section 7.

### The six kinds: one table, one life cycle

Agents, skills, tools, plugins, modules and workflows differ only in what `electron/capability-kinds.cjs` says about each: the manifest file, where the code is, what a permission looks like, a working template. Everything else is shared. _Linux only, UNVERIFIED on Windows._

| Part | Owner |
| --- | --- |
| Life cycle: add, test, switch, update, roll back, export, remove, undo | `electron/capabilities.cjs`, `electron/tool-lifecycle.cjs`, `electron/capability-verify.cjs`, `electron/tool-desk.cjs` |
| Which added item may run | `electron/capability-trust.cjs`: the exact hash that passed its check, that the owner switched on, or that Update content placed. A manifest's own words count for nothing |
| One question per change, one run log | `gateToolCall` in `electron/main.cjs`; `electron/capability-runs.cjs` |
| Items of an older FRIDAY | `electron/legacy-items.cjs` with the fingerprints of 1.3.5.7; old ids are `aliases` in the manifests |
| Skills | `electron/skill-runtime.cjs`, `electron/skill-standard.cjs`: code, a SKILL.md method (its scripts run in the sandbox), or something native |
| Plugins | `electron/plugins.cjs` runs them, `plugin-harness.cjs` is the closed process, `plugin-broker.cjs` answers what they ask, `plugin-queue.cjs` holds the events, `plugin-events.cjs` and `plugin-permissions.cjs` are the two tables, `plugin-store.cjs` the records |
| Modules | `electron/module-manifest.cjs`, `module-runner.cjs`, `module-tools.cjs` (a module asks for tools through the gate), `module-data.cjs`, `module-views.cjs` |
| Workflows | `src/lib/friday/brain/workflow-engine.ts` is the one run engine (preview, read-only, real); `electron/workflow-plan.cjs` puts the exact list of changes to the owner; `electron/workflow-runs.cjs` keeps the runs |
| Agents | `src/lib/friday/self/agent-run.ts` (plan, act, check, report) on the task graph; `electron/agent-files.cjs` moves files with an undo |
| Chat and voice | `src/lib/friday/brain/tool-manager.ts` for the six kinds, `brain/section-managers.ts` for every other section (prompts, packs, collections, tasks and the rest: one row each) |
| Pages | `src/components/friday/capability/` is the page kit; the tabs of every page stand in `src/lib/friday/page-addresses.ts`, addresses are `?section=&item=&action=&status=` |

What starts by itself has no engine of its own: `src/lib/friday/automations.ts` only reads the owners (workflow triggers, agent times, plugin times and events, reminders, upkeep, Windows tasks, n8n) and `automations-host.ts` writes a switch back to them. The order of a start is in [docs/FRIDAY_MASTER_FLOW.md](docs/FRIDAY_MASTER_FLOW.md).

Sections with a main-process owner: prompts (`electron/prompt-library.cjs` on the store of the Snippets toolkit), packs (`electron/capability-packs.cjs`), collections (`electron/library-collections.cjs`), channels (`electron/channels.cjs` with `channel-transports.cjs`: outgoing connections only, no open port), imports (`electron/import-upgrade.cjs`, on the staged copy). What each keeps is in [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md).

### Tools: toolkits, one enable store, one gate

The `tools/` tree holds the toolkits (the counts are in [FRIDAY_STATE.md](FRIDAY_STATE.md)), each a `tool.json` (schema 2) with an `actions` map; the 178 old single-tool ids are aliases (`toolkit#action` with a preset). `electron/capabilities.cjs` keeps one enable store (`<workspace>/config/capabilities.json`, keys `T` and `T#action`) and reads each action's state and effective tier (max of its declared tier and the kernel's `RISK` tier, exec until the kernel reports). `electron/tools.cjs` `resolveAction` is the one resolver; `electron/main.cjs` `invokeCatalogTool` weighs the resolved action in `gateToolCall` (the overlay, the owner's rules across the action, its toolkit and its old ids, the autonomy dial, Stop everything, the ask with its timeout, a re-check after Allow) and runs exactly that action with those arguments. A kernel-backed action goes through `authorizeToolCall` and kernel `tool.exec` with a signed token; no other path reaches the kernel's tools. Main pushes the derived switches to the kernel with `tool.sync_state` (main-only, at kernel ready and 500 ms after a change), so `describe`, `shortlist`, `model_schemas`, `tool.exec`, the planner and model tool calls honour an off. Tool output is untrusted data in the brain (`untrustedKinds` has `tool`), and a sensitive action's output never reaches a model. Detail and tests: [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md) section 3.

A shipped toolkit runs in the main process (`electron/tools.cjs` `invokeShipped`) with `ctx.runtime` (`electron/toolkit-runtime.cjs`: programs, Python, folder rules, the URL guard that checks every redirect hop and drops credential headers when a redirect leaves the first origin, per-action health) and `ctx.services`, which `buildServices` narrows per action: six kernel methods up to the action's tier and never with `explicitPaid` or `privacyConfirmed`, so both firewalls decide a toolkit's model call; another action only through the gate, two deep; jobs in `electron/toolkit-jobs.cjs`, which Stop everything and quitting end; a declared secret injected by main over https only; notices (`toolpacks:notice`, a few a minute) and one spoken line (`toolpacks:speak`, which Auto mode says and Chat and Manual do not); install requests (`installer:enqueue-request`, queued without the owner's OK). A toolkit's `require` of a main-process module by its checkout-relative path resolves to the main-process folder inside app.asar in the installed app. The kernel model reaches toolkits only through the client-tool bridge (`electron/tool-model-bridge.cjs`): main pushes a safe-only catalogue with `tool.sync_catalog`, the kernel asks with `desktop.tool_call` on the token-checked `/bridge` socket, main re-resolves the action, runs it through `gateToolCall` and answers `desktop.tool_result`; the kernel fails closed. Push events for the Tools page: `toolpacks:runs-changed`, `toolpacks:health-changed`, `toolpacks:jobs-changed`.

The layers around that one path, from the words to the run:

- **Choosing.** `src/lib/friday/brain/tool-router.ts` reads the owner's request, `tool-turn.ts` lets a toolkit that does exactly what was ordered go before the desktop runner and the general confirmation, and says the result in plain lines when no model can be reached; `tool-manager.ts` reads the commands about tools, and `tool-forge-engine.ts` writes and repairs added tools. All are loaded on first use. `brain-engine.ts` asks the tool manager before the runtime, Doctor, install, desktop and long-task handlers. Each turn carries its origin; text FRIDAY composed herself starts no change.
- **Offering to a model.** The bridge pushes the catalogue again after a failed run, a change of the online state and a reliability reset, and `kernel/desktop_tools.py` picks at most 8 for a turn. A write action a model asks for comes back as `chat:tool-proposal` and runs only from the owner's press.
- **Added tools.** `electron/tool-desk.cjs` lets a source in, `capabilities.cjs` `installPack` is the one writer, `capability-verify.cjs` the judge, and `electron/tool-lifecycle.cjs` holds the shared sandbox layout, the pin, the versions and the key broker. An added tool never gets `ctx.services`.
- **Stopping.** `runAction` in `electron/toolkit-runtime.cjs` runs each shipped action so that Stop everything ends its programs; main also calls the kernel's `tool.stop_running`, which only the main process may use.
- **The owner's desk.** A shipped toolkit's `ctx.services.tasks` and `ctx.services.ledger` go through `electron/desk-bridge.cjs` to the page that owns those stores (`desk:request`, `desk:take`, `desk:answer`).
- **MCP.** `electron/mcp-toolkits.cjs` maps an outside client's call to the same resolver and the same gate; the panel for the servers FRIDAY uses talks over seven `connectors:mcp-*` channels ([docs/FRIDAY_MCP.md](docs/FRIDAY_MCP.md)).
- **Workflows.** A tool step carries its `action` and `args`; a Windows task starts one with `--run-workflow` (`electron/workflow-launch.cjs`).

### Memory

One Unicode term contract in `src/lib/friday/brain/retrieval.ts` serves the kernel and the renderer, so Hindi and Devanagari terms match on both sides (`kernel/tests/test_memory_devanagari.py`, `core/__tests__/memory-devanagari-recall.test.ts`). The vector index carries a version stamp and starts at boot, not only from a panel (`core/__tests__/vector-index-boot.test.ts`). Kernel recall has a deadline and a score floor (`RECALL_FLOOR_CHROMA`, `RECALL_FLOOR_NUMPY` in `kernel/memory.py`); the floors are starting values, not measured on real Hindi data. The folder index skips files by rule, and each chunk gets its own privacy screen over a 200-character window. Planner lessons are capped and treated as untrusted. The everyday intercepts do not claim an action they did not run (no fake "Opening" or "forget"), and forget removes the item from the backup and the vector index (`core/__tests__/everyday-intercepts.test.ts`, `core/__tests__/memory-forget-backup.test.ts`). Stored-file durability is in [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md).

**Write, recall and forget flows (2026-12-13, Linux tests only, unverified on Windows).** Write: a turn is kept as an episode, `brain/memory-capture.ts` reads candidate facts (`memory-extract.ts`, rules first, an optional local-only model second), `gateWrite` in `memory-policy.ts` decides store, ask or refuse by the autonomy dial, `admitMemory` dedupes and supersedes, and `memory.remember` is the one choke point (forgotten fingerprint, off the record, untrusted origin, private row to `electron/memory-vault.cjs`); `self/memory-store.ts` then copies the row to `kernel/memory_store.py` (SQLite, FTS5, behind `memory.store.mode`) and `kernel/memory_mirror.py` rebuilds the Markdown files; nothing here adds a timer (the nightly tidy-up and the mirror run on the shared background poller). Recall: `brain/memory-recall.ts` fuses the hot cache, the kernel FTS5 search and the vector index inside a time budget, the fabric governs the result (scope, tombstones, sensitive rows removed for a cloud turn) and the packet is cut at a row boundary. Forget: `purgeMemory` removes every copy and the `state:scrub` IPC cleans the state files and snapshots. Owners: `docs/FRIDAY_STORAGE_CONTRACT.md` (files), `docs/FRIDAY_FEATURES.md` (rows and research).

## 12. Navigation

Sidebar, companion, and landing path share `src/lib/friday/navigation.ts`. The Capabilities group holds Agents, Skills, Tools, Plugins, Modules, Workflows, Automations and Connectors & MCP. Settings is footer-only (`SETTINGS_NAV`). `/character` exists as `src/routes/character.tsx` and is not a sidebar row.

## 13. Program and data

The installed program lives in `<root>\App`; everything the owner or FRIDAY creates sits beside it in the same root. `OWNERSHIP` in `electron/friday-contract.cjs` names each folder as program, shared or data, and the importer, the update safety net and the storage janitor all read it, so an update can replace the program and nothing else. Where each download lands (models, speech weights, Python libraries, tools FRIDAY unpacks, system installs) and what `<root>\inventory.json` records is in [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md). Downloads made before a folder exists are staged in `.friday-dev` and moved in on first launch by `electron/staged-assets.cjs`.

## 14. Build output

`electron-builder.yml` packs `dist-desktop/**`, `electron/**`, `package.json`, `scripts/release-engine.cjs` into the asar, and copies kernel + capability trees + scripts as `extraResources`. Artifact names are overridden to the public four-part version by `scripts/electron-pack.cjs`.

### Both-ways imports

The renderer build (`vite.electron.config.ts`) used to print one long `INEFFECTIVE_DYNAMIC_IMPORT` block per module that some file loads with `import()` while the always-loaded shell also imports it statically (the dynamic edge cannot split a chunk). The count was 16 on the 2026-12-06 tree; the imports date from 2026-11-27, so it is the normal state of this tree, not a regression. A module became a plain static import when nothing it reaches imports the caller back (`src/lib/friday/self/governance.ts` in `browser-engine.ts`, `src/lib/friday/sandbox-awareness.ts` in `sandbox-agent.ts`). The rest stay lazy on purpose, and `scripts/build-lazy-edges.cjs` folds only their warning into one line, `N modules are imported both ways on purpose (cycle-safe lazy edges)`. Every other module with the same code, and every other warning or error, still prints in full.

- Import cycle if made static: `src/lib/friday/assistant-mode.ts`, `src/lib/friday/brain-engine.ts`, `src/lib/friday/brain/self-diagnosis.ts`, `src/lib/friday/doctor-engine.ts`, `src/lib/friday/flow-adapters.ts`, `src/lib/friday/models-engine.ts` (the voice repair in `assistant-mode.ts` loads the model store only when the voice weights step runs; `assistant-mode.ts` itself sits in an import cycle), `src/lib/friday/wiring.ts`, `src/renderer/App.tsx` (the Repair button of the kernel-recover toast in `src/lib/friday/desktop.ts` navigates through the router in memory, and the shell imports `desktop.ts`).
- Memory stores loaded when their task runs: `src/lib/friday/brain/vector-index.ts` (`brain/memory-recall.ts` queries it only when a recall runs, and the index imports the memory engine that imports recall) and `src/lib/friday/self/memory-controls.ts` (the Markdown mirror task in `self/background-tasks.ts` loads it when the task fires; the controls import the memory engine, which starts those tasks).
- The constructor registers `window` listeners, so it must not run at import: `src/lib/friday/installer-engine.ts`.
- Loaded by a chat or spoken turn on first use: `src/lib/friday/brain/tool-router.ts` (per-action scoring, argument reading and the live-fact lane); `core-brain.ts` reaches it through `import()`, while the Flow chart and the Brain internals panel import it statically.
- Loaded when the first Multi turn or Multi pick needs it, to keep the first screen small (the selection-mode role table is about 40 KB of source): `src/lib/friday/model-modes.ts`, imported statically by the Models page and loaded with `import()` by `brain-engine.ts` and `models-engine.ts`.
- Lazy by design: the Stop-everything path in `src/lib/friday/self/autonomy.ts` resolves `src/lib/friday/desktop.ts`, `src/lib/friday/kernel-api.ts` and `src/lib/friday/terminal.ts` only when it runs, and the Flow chart registry in `src/lib/friday/flow-chart.ts` resolves `src/lib/friday/brain/workflow-forge.ts`, `src/lib/friday/capabilities.ts`, `src/lib/friday/self/task-runners.ts` and `src/lib/friday/voice-stt.ts` only when a node is inspected. `src/lib/friday/self/workflow-launch.ts` resolves `src/lib/friday/notifications.ts`, `src/lib/friday/self/autonomy.ts` and `src/lib/friday/self/governance.ts` only when a Windows task asked for a workflow, and `brain-engine.ts` resolves `src/lib/friday/voice-engine/voice-tasks.ts` when a late tool result has to be spoken.
- Imported both ways with no build warning today (every static importer is in a lazy route chunk): `src/components/friday/PermissionsPanel.tsx` (the shell loads its first-run dialog after the boot screen; the Doctor page and the voice settings import it), `src/lib/friday/ask.ts` (the notification panel loads it on the first Explain), `src/lib/friday/self/bank-history.ts` (an Allow button reads the last Brain check only for a change to FRIDAY herself), `src/lib/friday/update-store.ts` (the offline answers read it only for a question about updates), `src/lib/friday/folder-health.ts` (the answers about her folder load it with the first such question; the Folders page imports it), `src/lib/friday/automations-host.ts` and `src/lib/friday/automations-awareness.ts` (the self-model reads the automations only when it is asked about them), `src/lib/friday/brain/agent-router.ts`, `src/lib/friday/brain/module-router.ts`, `src/lib/friday/brain/skill-router.ts` and `src/lib/friday/brain/workflow-router.ts` (`core-brain.ts` loads the router of a kind with the first turn that asks it; the Flow chart and the Brain internals panel import them), `src/lib/friday/brain/capability-results.ts` (`core-brain.ts` loads it when something ran; the manager imports it), `src/lib/friday/brain/rule-match.ts` (the identity store loads it when a rule has a place of its own; the Brain page and the rule manager import it), `src/lib/friday/brain/rule-book.ts` (the learning engine loads it when a correction is meant for good), `src/lib/friday/brain/tool-forge-engine.ts` (loaded when the first tool is written; the forge of the other kinds imports its parts), `src/lib/friday/brain/tool-proposals.ts` and `src/lib/friday/brain/tool-turn.ts` (`brain-engine.ts` and `core-brain.ts` load them when a tool is proposed or has run; the lazily loaded tool files import them), `src/lib/friday/brain/cognitive-baseline.ts`, `src/lib/friday/brain/collection-evidence.ts` (`core-brain.ts` loads it when a turn may read a collection, an agent and a workflow when one was given to them; the Library page and the collection manager import it), `src/lib/friday/brain/tool-manager.ts` (`brain-engine.ts` and `core-brain.ts` load it with the first line that manages something; the managers of the sections, loaded with it, import its parts), `src/lib/friday/brain/tool-forge.ts` (`core-brain.ts` loads it to name a tool that is late), `src/lib/friday/brain/workflow-tools.ts` (`workflow-forge.ts` loads it to check a tool step; the run engine, itself loaded on the first run, imports it) and `src/lib/friday/self/workflow-schedule.ts` (`tool-manager.ts` loads it when a workflow is scheduled; the trigger watch, loaded after the first paint, imports it), `src/lib/friday/flow-diagram.ts`, `src/lib/friday/flow-workflow.ts` (`flow-diagram.ts` loads it with the first drawing that becomes a workflow; the Workflows page and Flow Studio import it), `src/lib/friday/github-updates.ts`, `src/lib/friday/installer-awareness.ts` (it imports `installer-engine.ts` statically, so the engine loads it with `import()` to register the root index without a cycle, and the voice mode loads it to follow `installer:catalog-changed`; the build gives it its own chunk), `src/lib/friday/voice-library.ts` (the first spoken alert loads it), `src/lib/friday/voice-tone.ts`. Kept out of the first screen since 2026-12-26 (`core/__tests__/home-route-graph.test.ts` holds the byte ceiling): `src/lib/friday/page-addresses.ts` (the feature guide in `brain/app-guide.ts` loads the tabs of every page with the first question about a page; the palette imports it), `src/lib/friday/collections.ts`, `src/lib/friday/prompt-library.ts` and `src/lib/friday/capability-packs.ts` (the self-model reads them only when it is asked about its parts), `src/lib/friday/hub-engine.ts` (`runtime.ts` loads the Hub store after the first capability scan; the Hub page imports it), `src/lib/friday/learn-from-me.ts` (`use-finetune-due.ts` loads it when the night schedule opens; Settings imports it) and `src/lib/friday/brain/workflow-engine.ts` (everything outside the Workflows page loads the run engine with the first run; `waiting-sources.ts`, itself loaded with the Tasks page, imports it).

`core/__tests__/lazy-edges.test.ts` scans the sources and fails when a module becomes imported both ways without being listed here and in the script, so a new ineffective dynamic import is a decision, not noise.

## 15. Every folder and file

The longest path that fits a file decides about it, so `skills/custom/` is his inside `skills/`. A name that stands nowhere here is his. The same map goes to the owner as `FRIDAY-FOLDERS.txt` in the root folder and to the Folders page. What install, update and both uninstalls do with each place: [FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md).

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
| `resources/wake/` | place of a wake word model; none ships yet | Comes with FRIDAY |  |  |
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
| `models/ollama/` | models of Ollama that FRIDAY downloads | Downloaded |  | `electron/tool-places.cjs` |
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
