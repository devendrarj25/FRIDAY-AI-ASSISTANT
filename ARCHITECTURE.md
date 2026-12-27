# FRIDAY — Map and Architecture

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Current shipping version: 1.3.5.7**

🏗️ **What this document is.** The map of FRIDAY and how she is built, in one place. Sections 1 to 7 and the last one are the map: where everything is and whose it is. Whoever moves, adds or removes a folder, a file's place or an owner brings them up to date in the same change. Sections 8 to 20 tell how FRIDAY works now: who owns each part, which rule already stands there, and what is open. Each deeper subject has one owner document, named in section 2.

**The map:** [1. Find a thing fast](#1-find-a-thing-fast) · [2. Which document owns what](#2-which-document-owns-what) · [3. Which file owns what work](#3-which-file-owns-what-work) · [4. Repo map](#4-repo-map) · [5. Where a new thing goes](#5-where-a-new-thing-goes) · [6. Locked and verified](#6-locked-and-verified) · [7. The source folders](#7-the-source-folders) · [21. Every folder and file](#21-every-folder-and-file)

**How FRIDAY works:** [8. Layers and processes](#8-layers-and-processes) · [9. IPC](#9-ipc) · [10. Kernel surface](#10-kernel-surface) · [11. The operating loop](#11-the-operating-loop) · [12. Stop everything and chat Stop](#12-stop-everything-and-chat-stop) · [13. Starting FRIDAY](#13-starting-friday) · [14. Closing FRIDAY](#14-closing-friday) · [15. The window, the chat dock and notices](#15-the-window-the-chat-dock-and-notices) · [16. Models and this PC](#16-models-and-this-pc) · [17. Capabilities](#17-capabilities) · [18. Memory](#18-memory) · [19. Performance budget and animation rules](#19-performance-budget-and-animation-rules) · [20. Program, data and build output](#20-program-data-and-build-output)

## 1. Find a thing fast

1. `npm run where -- <words>`, one or two English words (`uninstall`, `wake`): the owner files, the owner document, the shipped items, the features with file and test, the headings with line numbers, and the files. Fewer words find more; `--all` shows a list that was cut whole.
2. `npm run where -- <path>` before a file is edited: whose it is, what an update does with it, which locked area it belongs to and which hash lock lists it, and the code, tests and documents that name it.
3. The exact text on the screen or in the error: `git grep -n "<text>"`.
4. Then open only the owner, its callers and its tests.

The command reads the live sources and keeps no list of its own.

## 2. Which document owns what

Read and edit the one that owns the subject. The complete list, generated: [README.md](docs/README.md).

| Question | Owner document |
| --- | --- |
| What FRIDAY is today, gaps, next work | [FRIDAY_STATE.md](FRIDAY_STATE.md) |
| What is verified, with the evidence | [AUDIT.md](AUDIT.md) |
| The map and tree of the repository and the root folder; layers, IPC, start and close, the operating loop, run-time contracts, performance | ARCHITECTURE.md, this file |
| Every feature, its file, its test | [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md) |
| How to use the app | [docs/FRIDAY_USER_GUIDE.md](docs/FRIDAY_USER_GUIDE.md) |
| Install, setup, first launch | [INSTALL.md](INSTALL.md) |
| Skills, tools, agents, plugins, workflows and modules: how each works, how one is added, the import format | [docs/FRIDAY_CAPABILITIES.md](docs/FRIDAY_CAPABILITIES.md) |
| Providers, keys, billing and privacy firewalls | [docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md) |
| Voice, ears, speaking, wake word, Auto mode | [docs/FRIDAY_VOICE_ENGINE.md](docs/FRIDAY_VOICE_ENGINE.md) |
| MCP server and client | [docs/FRIDAY_MCP.md](docs/FRIDAY_MCP.md) |
| The Brain: parts, abilities, gaps, how it is measured, its plan | [docs/FRIDAY_BRAIN.md](docs/FRIDAY_BRAIN.md) |
| Where FRIDAY is going: hardware ladder, model decisions, next steps | [docs/FRIDAY_MASTER_ROADMAP.md](docs/FRIDAY_MASTER_ROADMAP.md) |
| Where a thing lives, whose it is; data root, install, uninstall | [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md) |
| Build and packaging | [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md) |
| Version and What's New | [VERSIONING.md](VERSIONING.md) and `config/friday-version.json` |
| Release steps | [RELEASE.md](RELEASE.md) |
| Which workflow runs, and when | [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md) |
| How a pull request reaches `main` | [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md) |
| How a change is classified, bounded and proved; the contracts of the product | [docs/FRIDAY_CHANGE_CONTROL.md](docs/FRIDAY_CHANGE_CONTROL.md) |
| Branch prefixes a merge will trust | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Security and secrets | [SECURITY.md](SECURITY.md) |
| Published history | [CHANGELOG.md](CHANGELOG.md) |

## 3. Which file owns what work

| Signal | Owner area |
| --- | --- |
| model, routing, fallback, cost, latency | `electron/model-router.cjs` (chooses), `electron/model-access.cjs` (free or paid; reads the price pages through `electron/pricing-pages.cjs`), `kernel/router.py` (runs and checks again); shut-down cloud ids and the free order: `config/cloud-models.json`, `electron/cloud-models.cjs` |
| new cloud provider | `electron/models.cjs` `CLOUD`, `electron/handlers/`, `kernel/router.py`; all places in [FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md) section 2 |
| llama.cpp as the main runner, which program runs a model | `electron/llama-service.cjs` (server, loads, swaps), `electron/main-runner.cjs` (joins it to the app), `electron/chat-files.cjs` (which file a tag is), `kernel/local_runner.py` (the turn); `config/model-runners.json`; page `src/lib/friday/runners-view.ts` |
| own model: add, check, run | `electron/model-import.cjs`, `electron/onnx-runner.cjs`, `kernel/onnx_server.py`, `kernel/own_whisper.py` (own ear), `src/components/friday/models/ImportPanel.tsx` |
| spending cap | `electron/billing-firewall.cjs`, `electron/model-usage.cjs`, `kernel/billing.py`, `src/components/friday/models/limits/SpendingCap.tsx` |
| local engine, local model, download, Ollama | `kernel/local_engines.json`, `electron/models.cjs`, `electron/model-download.cjs`; where the models lie: `electron/tool-places.cjs` |
| GPU, CUDA, torch, graphics driver | `electron/cuda-tags.cjs`, `config/gpu-driver-floors.json`, `electron/gpu-driver.cjs`; callers `electron/toolchain.cjs`, `scripts/setup-training.cjs`, `electron/hf-runner.cjs` |
| which model stays loaded, runner, memory pressure | `electron/resource-governor.cjs`, `electron/model-residency.cjs`, `electron/runner-manager.cjs`, `config/capability-ttl.json` |
| memory, recall, personalization | `src/lib/friday/self/memory-engine.ts` |
| memory backup, database copy | snapshot: `src/lib/friday/self/memory-engine.ts`, made by `src/lib/friday/self/background-tasks.ts`; daily copy of the database: `kernel/db.py`; daily copy of the memory store (none in the default mode): `src/lib/friday/self/memory-store.ts`, `kernel/memory_store.py`; the checked copy itself: `kernel/failure_guard.py`; export: `src/lib/friday/owner-backup.ts` |
| agent, handoff, worker | `src/lib/friday/self/agent-scheduler.ts`, `electron/agents.cjs` |
| Tools, Skills, Plugins, Modules page or item: list, switch, custom item, an item that is missing or off | `electron/capabilities.cjs`, `electron/capability-trust.cjs`; `electron/toolkit-runtime.cjs`, `electron/skills.cjs`, `electron/plugins.cjs`, `electron/modules.cjs` |
| connector, service | `electron/connectors.cjs`, `src/lib/friday/connectors.ts` |
| channel: Telegram, Slack, Discord | `electron/channels.cjs` (rules), `electron/connectors.cjs` (sends), `electron/channel-transports.cjs` (receives), `src/lib/friday/channels-host.ts` (answers) |
| MCP server, MCP tool | `electron/mcp-catalog.cjs` (declares), `electron/mcp-server.cjs` (answers), `electron/mcp-protocol.cjs` (wire); servers she uses: `electron/mcp-servers.cjs` |
| screen, app action, desktop work | `src/lib/friday/self/computer-use.ts`, `kernel/desktop_tools.py`, `electron/screen-vision.cjs` |
| phone, Bluetooth, network device | `src/lib/friday/devices.ts`, `kernel/companion.py`, `electron/remote-access.cjs` |
| browser, web page | `electron/browser.cjs`, `electron/browser-live.cjs`, `src/lib/friday/browser-engine.ts` |
| permission, approval, autonomy | `src/lib/friday/self/autonomy.ts`, `src/lib/friday/self/governance.ts`, `electron/tool-gate.cjs`, `kernel/authority.py` |
| privacy, billing, secret, key | `electron/privacy-firewall.cjs`, `electron/billing-firewall.cjs`, `electron/credentials.cjs`, `electron/secret-box.cjs` |
| a folder, a path, a new file in `config/` | `PATHS` in `electron/friday-contract.cjs`, then the commands of section 5; map and rules in [FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md) 2 to 4 |
| Folders page | `src/components/friday/folders/folder-view.ts` (its words), `src/routes/workspace.tsx`, `electron/folder-report.cjs` (repair and tidy) |
| change or move the FRIDAY folder | `electron/root-move.cjs`, `electron/friday-paths.cjs` |
| upload, attachment, Library | `electron/library.cjs` (keeps the file), `src/lib/friday/attachments.ts`, `src/lib/friday/library-engine.ts` |
| project, workspace | `electron/project-workspaces.cjs`, `src/lib/friday/project-workspace-engine.ts` |
| import, Hub | `electron/importer.cjs`, `electron/import-classify.cjs`, `src/lib/friday/hub-engine.ts` |
| task, resume, retry, checkpoint | `src/lib/friday/self/task-graph.ts` |
| workflow of the owner, automation, reminder | `src/lib/friday/brain/workflow-engine.ts`, `electron/workflows.cjs`, `src/lib/friday/automations-host.ts`, `src/lib/friday/personal-desk.ts` |
| Flow Studio, diagram | `src/components/friday/FlowStudio.tsx`, `src/lib/friday/flow-graph.ts` |
| chat | `src/lib/friday/chat-turn.ts`, `src/components/friday/ChatDock.tsx`, `src/lib/friday/chat-history.ts` |
| voice, Auto mode, microphone, realtime | `src/lib/friday/assistant-mode.ts` (the one session), `src/lib/friday/voice-engine/`, `electron/stt.cjs`, `kernel/stt.py`; speaking: `electron/neural-voice.cjs`, `kernel/tts_chain.py`, `kernel/tts_pocket.py`; the prompt of a spoken turn: `kernel/spoken_turn.py`; own and new voices: `electron/own-voices.cjs`, `electron/voice-designer.cjs`; Sunao: `src/lib/friday/read-aloud.ts`; doc [FRIDAY_VOICE_ENGINE.md](docs/FRIDAY_VOICE_ENGINE.md) |
| wake word, hands-free | `src/lib/friday/wake-word.ts` (the name in the transcript), `src/lib/friday/wake-guard.ts`, `src/lib/friday/addressing.ts`; a trained model: `electron/wake-engine.cjs`, `kernel/wake_word.py` |
| a page, its layout, text, colour (locked look) | `src/routes/`, `src/components/friday/`, `src/components/friday/ui.tsx`, `src/styles.css` |
| search box, filter, list toolbar, card of a list page (locked look) | `src/components/friday/capability/`: `CapabilityPage.tsx` serves six pages at once, `CapabilityToolbar.tsx` with the search box many more (`git grep -l CapabilityToolbar`) |
| main window, HUD graphic, tiles (locked look) | `src/components/friday/MainWindow.tsx`, `src/components/friday/main-frame.tsx`, `src/components/friday/NeuralCircuit.tsx`, `src/lib/friday/chat-level.ts` (`mainLayout`), `src/lib/friday/hud-layout.ts`, `src/lib/friday/hud-motion.ts`; what a tile says: `src/lib/friday/use-friday-live.ts`, `src/lib/friday/hud-facts.ts` |
| smoothness, frames, animation | `src/lib/friday/perf-governor.ts`, `src/lib/friday/frame-budget.ts`, `electron/perf-profile.cjs`; test `animation-guardrails` |
| IPC channel | `electron/preload.cjs`, `electron/main.cjs`, `electron/ipc-budget-table.cjs` |
| navigation, menu, tray, notification | `src/lib/friday/navigation.ts`, `electron/tray.cjs`, `src/lib/friday/notifications.ts` |
| a setting | `src/lib/friday/preferences.ts`, `src/lib/friday/settings-index.ts`, `src/components/friday/settings/`, `electron/settings-store.cjs` |
| stop everything, chat Stop | `src/lib/friday/self/autonomy.ts`, `electron/chat-abort.cjs`, `electron/resource-governor.cjs` |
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
| GitHub workflow, PR Validation, pull request (PR), failed check, Actions, merge | what failed: `npm run pr:status -- --logs` (reads only); `.github/workflows/`, `.github/actions/`, `scripts/merge-engine.cjs`, `scripts/workflow-lock.cjs`; docs `FRIDAY_GITHUB_ACTIONS.md`, `FRIDAY_MERGE_FLOW.md`; tests `ci-workflows`, `merge-engine`, `workflow-lock` |
| version, release, What's New | `config/friday-version.json`, `scripts/release-engine.cjs`; docs `VERSIONING.md`, `RELEASE.md`; tests `version-sync`, `release-engine` |
| documents, registry, provenance | `scripts/docs-engine.cjs`, `scripts/check-provenance.cjs`; tests `docs-registry`, `documentation-contract`, `commit-provenance` |
| publisher identity (protected) | `scripts/identity.cjs`, `src/lib/friday/brain/identity.ts` (`lockedIdentityFields`) |
| protected policy files | `src/lib/friday/self/governance.ts` (`PROTECTED_POLICY_FILES`) |
| shared test helpers | `core/__tests__/helpers/`: `core/__tests__/helpers/knowledge-clock.ts` (pinned clock), `core/__tests__/helpers/environment.ts` (skip where the environment is missing) |

`core/__tests__/where.test.ts` fails when a path in this table is not there.

**A new item that ships.** First look whether an action does it already (`npm run where -- <words>` reads the manifests). An action belongs in the toolkit of its subject, `tools/<category>/<toolkit>/` (`tool.json` and `index.cjs`). A skill is `skills/core/<id>/skill.json` with its `skill.mjs` or `SKILL.md`; a skill that needs files, the web or the PC is a native one: its id in `NATIVE_IDS` (`electron/skill-runtime.cjs`), its row in `BUILTIN` and its case in `electron/skills.cjs`, and the pinned list in `core/__tests__/skills-catalog.test.ts`. The steps: [FRIDAY_CAPABILITIES.md](docs/FRIDAY_CAPABILITIES.md) section 3. The commands: section 5.

## 4. Repo map

```text
FRIDAY-AI-ASSISTANT/
├── AGENTS.md CLAUDE.md          the rulebook and its import
├── README.md INSTALL.md RELEASE.md VERSIONING.md CHANGELOG.md
├── ARCHITECTURE.md AUDIT.md SECURITY.md CONTRIBUTING.md FRIDAY_STATE.md
├── LICENSE package.json package-lock.json requirements.txt
├── electron-builder.yml vite.config.ts vite.electron.config.ts vitest.config.ts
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

Memory, database, chats, models, runtimes, downloads and settings are not in Git: setup and the first start make their folders in the FRIDAY folder, which may be this checkout. Whose every place is stands in one table, `PATHS` in `electron/friday-contract.cjs`; the generated maps are section 7 (the source folders) and section 21 (every folder and file). `npm run arrange:check` holds the repository to it.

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
| `AGENTS.md`, `AUDIT.md`, `FRIDAY_STATE.md` | Hers. The rulebook, the evidence tables, and the live briefing, at the repo root |

## 5. Where a new thing goes

Every path has exactly one class in `PATHS` (`electron/friday-contract.cjs`); setup, update, packing, uninstall, backup, Git, the service, Doctor and the Folders page all read it, and `config/project-structure.json` is generated from it.

| New | Do |
| --- | --- |
| A file in a folder that is hers | Nothing to enter. Name it like its neighbours |
| A setting or list FRIDAY brings (`config/`) | A row in `SHIPPED_CONFIG` in `electron/friday-contract.cjs`. It is packed by that row; `electron-builder.yml` is not edited by hand |
| A top folder, a place for downloads, a place for his data | A row in `PATHS`, a row in the Repo map above |
| A built-in skill, tool, agent, plugin, module or workflow | Its own folder in the shipped category, never in `custom`, `installed` or `saved` |
| A document | Its row in `scripts/docs-engine.cjs`; only when no existing document owns the subject |

**The commands, in this order:**

- **With a new row in the table** (`config/`, `resources/`, a new folder or place): the row, `npm run arrange`, `git add` of the new file, `npm run docs:sync`, then `npm run arrange:check` and `npm run docs:check`. Git ignores a new name in `config/` and `resources/` until `arrange` has written the row into `.gitignore`.
- **Without a row** (a built-in item, a file in a folder of hers, a document): `git add` of the new files, `npm run arrange`, `npm run docs:sync`, then the same two checks. `arrange` records the shipped items from Git's list (`electron/legacy-items.json`), so an item Git does not know yet is left out.

The checks fail on a file without a class, a file in a place of his, the same content twice, code that nothing calls, a stray or misspelled name, and a map that is not true any more.

## 6. Locked and verified

What [AGENTS.md](AGENTS.md) locks, file by file; `npm run where -- <path>` reads this table. The runs behind it, with their dates: [FRIDAY_STATE.md](FRIDAY_STATE.md), Verified on the owner's Windows PC.

| Area | Files | What pins it |
| --- | --- | --- |
| Install, uninstall, reinstall (Setup and portable EXE) | `installer/build/`, `electron/app-uninstall.cjs`, `electron-builder.yml` | `core/__tests__/clean-install-contract.test.ts`, `core/__tests__/uninstall-contract.test.ts`, `core/__tests__/github-release-installer.test.ts` |
| The EXE app: boot and working | `electron/bootstrap.cjs`, `electron/main.cjs` | `core/__tests__/bootstrap-entry.test.ts`, `core/__tests__/clean-install-contract.test.ts` |
| Setup, Doctor, build (the CMD chain) | the files of `config/cmd-chain-lock.json` and the helpers they load; output and rules in [FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md), The Windows CMD chain | `config/cmd-chain-lock.json`, `core/__tests__/cmd-chain-lock.test.ts` |
| Update and rollback | the files of `config/update-flow-lock.json`, `electron/update-safety.cjs`, `electron/updater.cjs` | `config/update-flow-lock.json`, `core/__tests__/safe-update.test.ts` |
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
| `docs/` | documents |  |
| `electron/` | the Windows program: windows, files, updates, keys | `character/`, `collections-guide/`, `handlers/`, `module-kit/` |
| `installer/` | sources of Setup | `build/` |
| `installer/build/` | Setup itself and its helpers |  |
| `kernel/` | the service in Python: tools, memory, database, voice | `tests/`, `voices/` |
| `public/` | static files of the window | `character/` |
| `releases/notes/` | published release notes |  |
| `scripts/` | setup, build, update, Doctor and documents | `git-hooks/` |
| `src/` | the window: pages, components and the part of the brain in it | `assets/`, `components/`, `components/friday/`, `components/friday/agents/`, `components/friday/automations/`, `components/friday/brain/`, `components/friday/browser/`, `components/friday/capability/`, `components/friday/character/`, `components/friday/connectors/`, `components/friday/devices/`, `components/friday/doctor/`, `components/friday/files/`, `components/friday/folders/`, `components/friday/hardware/`, `components/friday/hub/`, `components/friday/icons/`, `components/friday/imports/`, `components/friday/install/`, `components/friday/library/`, `components/friday/log-view/`, `components/friday/memory/`, `components/friday/models/`, `components/friday/modules/`, `components/friday/n8n/`, `components/friday/plugins/`, `components/friday/projects/`, `components/friday/sandbox/`, `components/friday/self/`, `components/friday/settings/`, `components/friday/skills/`, `components/friday/status/`, `components/friday/tasks/`, `components/friday/terminal/`, `components/friday/tools/`, `components/friday/workflows/`, `components/ui/`, `lib/`, `lib/friday/`, `lib/friday/__tests__/`, `lib/friday/brain/`, `lib/friday/character/`, `lib/friday/data/`, `lib/friday/fonts/`, `lib/friday/self/`, `lib/friday/voice-engine/`, `renderer/`, `routes/` |
| `testing/` | material the tests and measurements read | `evals/`, `memory-bench/`, `replay/`, `voice-hardware/`, `voice-loop/`, `wake-fixture/` |
| `updater/` | update commands |  |

<!-- docs-engine: end generated source map -->

## 8. Layers and processes

**What was proved.** Sections 8 to 19 are held by Linux unit tests, fakes, source contracts and, for paint, a virtual display. The owner opened the packed EXE on Windows and it boots and works; the timings, the GPU paths, the taskbar and tray details and the small-PC rules below are UNVERIFIED there unless a line says otherwise. Every number called a starting value is to be tuned on his PC. What is verified, with dates: [FRIDAY_STATE.md](FRIDAY_STATE.md).

| Layer | Path | Job |
| --- | --- | --- |
| Renderer | `src/` | React UI, TanStack Router, chat, voice, settings |
| Preload | `electron/preload.cjs` | Allowlisted `window.friday` through `contextBridge` |
| Main | `electron/` | Windows, IPC handlers, models, updater, toolchains |
| Kernel | `kernel/` | FastAPI on loopback (`kernel/main.py`), WebSocket `/bridge` |
| Contracts and tests | `core/` | Vitest suite and typed contracts, not inside the EXE |
| Scripts | `scripts/` | Setup, pack, documents engine, release engine |

The stack: Electron, React 19, TanStack Router, Vite, Tailwind 4, Vitest and Node.js; Python, FastAPI, uvicorn, httpx, pydantic 2 and PyYAML. The versions stand in `package.json`, `kernel/requirements.txt` and `config/toolchain-versions.json`; Python is chosen by `scripts/python-fit.cjs`; only `config/version-caps.json` holds anything back. The voice packages `faster-whisper`, `av` and `edge-tts` are in `kernel/requirements.txt`, the optional extras (numpy, chromadb, pywin32 and more) in `kernel/requirements-capabilities.txt`.

**`core/` is not the live runtime.** It holds Vitest and typed contracts; `core/capability-folders.ts` is the one list of the capability segments for them. Electron and the kernel do not import it, and the graphs under `core/brain/` are contracts, not a second brain. The one importer in the renderer is the drawing of the flow chart (`src/lib/friday/flow-chart.ts`). Test: `core/__tests__/project-independence.test.ts`.

### Owners that are never forked

Besides the table in [section 3](#3-which-file-owns-what-work), each of these is the one place for its job:

| Job | File |
| --- | --- |
| Whose a place is, the layout | `PATHS` in `electron/friday-contract.cjs` |
| Kinds of capability, trust of added items | `electron/capability-kinds.cjs`, `electron/capability-trust.cjs` |
| Tabs of the pages | `src/lib/friday/page-addresses.ts` |
| Child process without a console window | `electron/hidden-process.cjs` (desktop: a hidden console for a background service such as Ollama, `windowsHide` elsewhere), `kernel/win_console.py` (kernel) |
| PC inventory, awareness resources | `electron/pc-inventory.cjs`, `electron/mcp-awareness.cjs` with `config/mcp-surface.json` |
| Awareness of self, capabilities, apps, models | `src/lib/friday/brain/` `self-model.ts`, `capability-registry.ts`, `apps-observe.ts`, `fleet-snapshot.ts`; `config/app-profiles.json` through `src/lib/friday/self/app-profiles.ts` |
| Hinglish, English and Devanagari words | `src/lib/friday/brain/lexicon.ts` |
| Hardware profile, settings cache, slicing | `electron/perf-profile.cjs`, `electron/settings-cache.cjs`, `electron/slice.cjs` |
| Tiers, cost classes and holds of the start | `electron/startup-scheduler.cjs`; the tier before any probe: `tierFromFacts` in `electron/pre-ready.cjs` |
| The capability list the window holds | `electron/capability-feed.cjs`, `src/lib/friday/capability-feed.ts` |
| Disk work in a worker, one job at a time | `electron/disk-worker.cjs` with `electron/scan-worker.cjs` |
| Is a voice turn open now (work without hurry waits) | `electron/voice-turn.cjs` |
| Index of FRIDAY's own source | `electron/architecture-index.cjs`, `electron/scan-worker.cjs`, `requestIndex` in `electron/self-maintenance.cjs` |
| Boot window and its plan | `electron/early-splash.cjs`, `electron/splash-assets.cjs`, `electron/boot-plan.cjs`, `src/lib/friday/boot-progress.ts` |
| Window visibility, minimum size, zoom and key helpers | `electron/app-visibility.cjs` |
| Environment of child programs | `electron/windows-path.cjs` (desktop), `env_guard.which` and `env_guard.child_env()` (kernel) |

### Drift detectors

- `npm run arrange:check` judges the tracked files. It fails on a file without a class or in a place of the owner's, two files with the same content, code that nothing names, a left-over or a copy, a name that differs from another only by capitals, a folder name that is not lower case with hyphens, a row whose file is gone, a folder for the EXE without its block in `electron-builder.yml`, and a generated part that is not up to date.
- It also names a file in `config/` or `resources/` that FRIDAY's code uses and Git ignores because it has no row. Nothing else of the owner's is ever a fault, and neither is the record of an unexpected push (`recovery/*.md`).
- The exceptions stand with their reasons in `scripts/arrange-project.cjs` (`SAME_ON_PURPOSE`, `USED_BY_HAND`); the check fails when one is no longer true. The list of files that left the tree is judged only on a machine with the whole history, never on a hosted run.
- `scripts/audit-architecture.cjs` reports duplicate implementations, conflicting bodies under one file name, orphan modules, old paths that must not return (`LEGACY_PATHS` in it) and left-overs of the app builder the first version came from. `--strict` fails on byte-identical runtime files, on such a path and on such a left-over.

## 9. IPC

The renderer never runs a shell. Every call is `ipcRenderer.invoke` or `send` on a named channel (`app:version`, `chat:send`, `workspace:get` and so on) that `electron/preload.cjs` exposes as the allowlisted `window.friday`. The main process brokers the rest.

- **Budgets.** `electron/ipc-budget-table.cjs` gives every invoke channel a class (`quick`, `long-job`, `stream`), `electron/ipc-timeout.cjs` waits by it. A quick call waits 30 s. An expiry ends the wait, never the work: a long tool then reads as "still running", not as a failure.
- **The boot gate.** While FRIDAY is still starting, a quick call waits 90 s, and an expiry is logged by channel and method (never arguments) and waited on again instead of reaching the page (`setBootGate`). `stillStarting()` in `electron/main.cjs` is true only before "FRIDAY ready" and for at most `BOOT_GATE_MAX_MS` (180 s), so a start that never gets ready cannot hold the gate open; a failed start counts as ready here.
- **Chat stream.** Words of one reply that arrive within 16 ms are one `chat:delta` (`electron/chat-delta-merge.cjs`); any other chat event flushes them first, so the order holds.
- **Start-up.** `ui:first-frame` is a fire-and-forget `ipcMain.on` channel without a budget class: the page sends it once per document (`sendFirstFrame` in `src/lib/friday/desktop.ts`, called from `src/renderer/main.tsx`) and only the main window's own page counts. `boot:step`, `boot:progress` and `boot:snapshot` carry the start ([section 13](#13-starting-friday)).
- **Halt.** `autonomy:halt-sync` is an `ipcMain.on` channel too ([section 12](#12-stop-everything-and-chat-stop)).
- **Her own source.** `self:index` answers in milliseconds: the summary, or `building: true` with empty totals; the finished index arrives as the `self:index` event. `self:scan`, `self:apply` and `self:verify` are `long-job`. `self:read-source` and `self:search-source` are read-only; a search is a job of the scan worker and never walks files on the main thread.
- **This PC.** `system:software`, `system:apps` and `system:peripherals` (bridge `pcSoftware`, `pcApps`, `pcPeripherals`) are read-only and cached in `electron/pc-inventory.cjs`; `hardware:facts` owns CPU, GPU, RAM and Windows facts. `gpu:status` and the `system:pressure` push carry the hardware profile as `profile`, sent again only when it changed.
- **Resources.** `governor:evict` (`quick`) unloads one model and is refused for a model that a live or paused turn holds. `governor:relieve` (`long-job`) frees memory or only the graphics card and is refused while Stop everything is on. `models:set-idle-policy` forwards the owner's idle switches.
- **Root index.** `inventory:read` (bridge `inventoryRead`) returns `<root>/inventory.json` from `electron/install-inventory.cjs`: root-relative or scrubbed paths only, a 30 s memo, and a forced read rebuilds from the disk. `installer:catalog-changed` also carries the reason `environment` (a changed Windows environment); one app-wide listener in `src/lib/friday/installer-awareness.ts` forces one index read, and the Install Manager and Models stores hold one more each while their view is open.
- **Capability list.** `capabilities:list` takes `{ since }` and answers "same" or only the cards that changed; the full items come from `capabilities:detail` by id, in short answers. The 1.7 MB list never crosses in one piece on this road.
- **Runners.** `runners:state`, `runners:retry` and `runners:choose`, with the push `runners:changed`; never the key or the address of a server. The kernel's side (`runner.sync`, `runner.ask`, `runner.decide`, `billing.uses`) is the main process's own and is not on the list a page may call (`electron/kernel-methods.cjs`).
- **Speech.** `voice:neural-speak-stream` sends her voice while it is made, its frames on `voice:pcm-frame`. `voice:own-*` are the owner's own voices, `voice:own-ear` his own Whisper folder, `voice:designer-*` the voice designer, `voice:turn-test` the test of one whole turn.
- **Spend.** `models:budget-changed` carries the cap and what was spent.
- **MCP desk.** `mcp:desk` serves the desk of `electron/mcp-server.cjs` (`registry-search` among its actions); `enable` opens the loopback listener that `disable`, `panic` and quit close. Resources, scopes and pairing: [docs/FRIDAY_MCP.md](docs/FRIDAY_MCP.md).

## 10. Kernel surface

`kernel/main.py` mounts `GET /health`, `GET /version`, and `WebSocket /bridge`. Companion HTTP routes come from `kernel/companion.py`. `/health` and `/version` are the reads without a token, on loopback only. The bridge checks the token of this launch; companion routes that change state check the phone switch and the pair token. FastAPI's error envelope is `{ "detail": "..." }`.

`kernel/router.py` is the **model** router, not FastAPI routes: it executes the ids that `electron/model-router.cjs` already chose. Before a local generation for a typed turn or background work it takes a slot of the desktop's resource governor (`take_generation_lease`, hook `ask_desktop_lease` in `kernel/main.py`, answered by `electron/main.cjs`: lane `chat` for a typed turn, `background` for the rest). Only an explicit `halted` refuses a typed turn, and a spoken turn never asks ([docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md)).

Tools: `kernel/tools.py` (80 entries in the `RISK` table; exec-tier tools wait for desktop approval).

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

**The kernel listens first.** `_kernel_lifespan` returns after the cheap set-up. The vector store, the recovery of tasks and the first folder scan run behind it (`_warm_after_listen`), and `/health` carries `phase` (`indexing`, then `ready`). The chromadb import and its client run in a worker thread (`_import_chromadb`, `_open_collection` in `kernel/memory.py`), because on the kernel's own loop they would hold `/health`. Until Chroma answers, memory writes go to the local index and are folded in afterwards, so nothing is lost and recall never waits. The folder scan yields every 500 files, and a large folder is polled less often (20 s up to 300 s).

## 11. The operating loop

A request passes from the owner through entry, brain, permission and execution to memory and improvement. `src/lib/friday/flow-chart.ts` indexes the loop as 17 layers and owns no behaviour: every node `resolve()`s a live module. Test: `core/__tests__/owner-flow-chart.test.ts`.

| Order and id | Live owners (examples) |
| --- | --- |
| 1 `owner` | Settings, `assistantMode` |
| 2 `entry` | `voiceGate`, `matchWakeWord`, the chat dock |
| 3 `experience` | `stage`, `notifications` |
| 4 `supervisor` | `coreBrain`, `understand`, `resolveContext`, the cognitive control and mind inside `cognize` |
| 5 `voice-runtime` | `nextVoiceState`, `wakeEngineStatus` |
| 6 `thinking` | `planPipeline`, `classifyPriority` |
| 7 `task-runtime` | `taskGraph`, `backgroundTasks` |
| 8 `orchestrator` | `planPipeline`, `considerCollaboration` |
| 9 `model-router` | `modelRegistry`, `kernel/router.py`, `executionPlan` and `electron/route-executor.cjs` |
| 10 `agents` | `listAgentsFromRegistry` |
| 11 `capability-bus` | `capabilityRegistry`, the routers of the kinds, `brain/tool-manager.ts`, `electron/capability-host.cjs` |
| 12 `permission` | `actionNeedsApproval`, `governance`, `gateToolCall` in `electron/main.cjs` |
| 13 `execution` | `kernel/tools.py` and desktop IPC |
| 14 `verification` | `verifyResult` (spec), live Doctor and operations |
| 15 `memory` | the owners in [section 18](#18-memory), `library`, `experiences` |
| 16 `idle` | the idle pass of `autonomousCore` |
| 17 `improvement` | `learning`, `devPipeline` (it never merges into `main` by itself) |

**How the chart is used.** The wiring overlay (`src/lib/friday/wiring.ts`, `src/components/friday/WiringVisualizer.tsx`) and Flow Studio (`src/lib/friday/flow-graph.ts`, a version-1 graph) read the same `FLOW_CHART`.

- Permission, privacy, governance, billing and tool-authority nodes have no switch for the owner.
- The Flow button opens the slice of the page he is on. Boxes can be dragged and wires reconnected; a real wire can change a setting or the router strategy; a box whose file is missing is shown as unwired.
- The list, the blocks, the canvas and the code tab are views of one graph. A live watch paints only the stages the turn recorded, a replay runs nothing again, and a phone snapshot changes nothing.
- `scripts/flow-registry.cjs` writes `src/lib/friday/flow-registry.gen.ts` from the routes, preferences, capability packs, IPC channels, kernel routes and workflow files. `npm run docs:check` fails when it drifts.

### Conversation path

Chat, voice and Auto go through `src/lib/friday/brain-engine.ts` to `src/lib/friday/brain/core-brain.ts`; retrieval is `brain/retrieval.ts`, orchestration `brain/orchestrator.ts`. What FRIDAY can answer from her own state is answered before any model.

**Local brain.** The chat models of this PC run on llama.cpp first ([docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md), The main runner). FRIDAY Core is a model apart, described by `config/friday-core.json` and read by `electron/friday-core.cjs`. FRIDAY Runtime LLM (`electron/llama-runtime.cjs`) serves it on a free loopback port; `electron/models.cjs` is its one lifecycle owner. `escalate()` in `kernel/router.py` keeps a turn on Core or sends it to a heavier local model or the cloud after both firewalls. SENSITIVE and private-mode work never reaches the cloud, and a model of unknown cost is never taken by itself.

- FRIDAY makes, hosts and releases no weights. Core, voice and recall models are fetched on demand from their own upstream (Hugging Face, then ModelScope and hf-mirror; Ollama for pulled models) and checked against the recorded size and SHA-256.
- The one locality rule, its four implementations and the guard that keeps the page from changing the Core row are in [docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md) (Escalation).
- Settings, Brain reads Core's state through the read-only `brain:core-status`, which never carries the key, port or address.
- Core stays off by default until its A/B gate has passed. UNVERIFIED: Windows, a GPU, a real start of the model and its download.
- In the speech worker FRIDAY's own final-pass ears sit in front of faster-whisper when their folders are installed ([docs/FRIDAY_VOICE_ENGINE.md](docs/FRIDAY_VOICE_ENGINE.md)).

### Turn contract

- `chat.stream` carries `maxTokens`, `ownerText` and `routingSurface`; `chat.cancel` stops a stream in the kernel (`kernel/tests/test_chat_stream_cancel.py`). `task.run`, `task.resume` and `task.approve` return `{done, state, pendingApproval}`, so a task that waits for approval is not reported as done (`kernel/tests/test_task_run_state.py`).
- **A spoken turn is lean:** effort low, 180 reply tokens (`VOICE_MAX_TOKENS` in `brain/cognitive-route.ts`), kernel recall within 0.4 s (`RECALL_TIMEOUT_VOICE` in `kernel/memory.py`), vector recall raced against 250 ms, the six capability routers and the live web search together under one 1.5 s deadline (`core-brain.ts`), and no kernel persona in front. `kernel/spoken_turn.py` lays the prompt out so that a local engine reads little anew: a fixed head, the talk so far, then one last message with the notes of this answer and his words. The head is read ahead when Auto starts (`chat.prime`). Measured on 2026-12-27 with `qwen3.5:0.8b` on four processor cores: 57 to 160 of about 1,800 tokens per turn, also after a turn with tools or a typed chat; the first turn with tools reads everything once. Unmeasured on the owner's PC.
- The window of a local model (`num_ctx`) comes from `config/chat-tiers.json`, clamped by this PC's RAM; `FRIDAY_OLLAMA_NUM_CTX` overrides it.
- **The gate** (`electron/tool-gate.cjs`): the Full dial lets write and exec calls run without a prompt, except the app's own shutdown and restart, a tool the owner set to ask, and the kernel's own refusals. Stop everything refuses write and exec whatever the dial says, also when an Allow arrives after it. A `terminal:exec` FRIDAY chose herself (origin `agent`) goes through the same gate.
- Tests: `chat-stream-owner-text`, `chat-stream-voice-deadline`, `tool-gate-autonomy-dial`, `ipc-budget-long-jobs` in `core/__tests__/`. UNVERIFIED on a live model: the deadlines (first words on voice 15 s cloud, 20 s local warm, 60 s cold; watchdog 30 s and 75 s) and Stop on a stalled Ollama.

### The intent engine, in layers

`src/lib/friday/brain/intent-engine.ts` is the one intent engine for English, Hinglish and Devanagari. Each layer asks the one before it, and the rules work alone with no model installed. The layer that decided is recorded in `routing.tier` (rules, examples, recalled, none).

1. **Word rules** (`brain-catalog.ts`, `analyseIntent`): weighted words and phrases per intent, whole-word and stem matching that does not cut a Devanagari word; a refusal in front of a phrase cancels it. The shared words (verbs, question leads, pointers, corrections, connectors) are `brain/lexicon.ts`, compiled once and read by the intent engine, the slot reader, the cognitive route, the quick lane, the consequential check and the routers.
2. **Example look-alike** (`brain/intent-examples.ts`): only when the rules have no opinion or tie. A local comparison of character trigrams with example sentences, taken only when it is alike enough and clearly ahead.
3. **A wording used before** (`brain/intent-memory.ts`).
4. **Ask, or a model.** `clarify-policy.ts` weighs a wrong guess by what the request would do and whether it can be undone. A tie names the two readings in the owner's language. A cloud model comes only after the firewalls.

- **Steps.** `decompose` is the one decomposer: a numbered list, then the "then" connectors ("uske baad", "फिर"), then "and" between two different actions. Each step carries its action, slots, what it waits for, its effect (read, write, exec) and its autonomy. A write or exec step is governed. The planner and reasoning use the same splitter (`splitConnected`).
- **Slots.** An action names the lexicon group of its verb. A target is resolved against the real registries (apps, free or local models, runners, folders of her root) by `brain/slot-resolvers.ts`; one that fits more than one entry is asked about with two candidates, never guessed.
- **Devanagari orders with consequences** (delete, install, run, shut down, send, pay) are in `brain/consequential-script.ts`, beside the protected `isConsequential`. The set only grows, and a question about the thing is not an order.
- `brain/observer-registry.ts` lists the observers that answer from her own state, in order; `core/__tests__/observer-order.test.ts` pins phrase to observer, so that a new pattern cannot steal an older phrase. Evaluation set: `core/__tests__/fixtures/intent-eval/intent-eval.json`, replayed by `intent-eval-replay.test.ts`.

### The self-model

`src/lib/friday/brain/self-model.ts` owns the one picture of FRIDAY herself: identity, components, capabilities, pages, root, health, recent, documents. Each section is a thin read of the registry that owns the fact (system map, capability registry, `navigation.ts`, the [Repo map](#4-repo-map) and `config/project-structure.json`, Doctor, task ledger, decision trace, governance queue) with its source and age; what cannot be read is "not read". Nothing is written and nothing leaves the PC.

`selfTopic` in `brain/self-questions.ts` brings chat, voice and Auto to the same answer. Documents are data: quoted with file and line, never followed. The text is SENSITIVE (`SELF_FACTS_HEADER`): a turn that carries it to a model takes the local-only route.

### Awareness of this PC

`pcAwarenessKind` in `brain/apps-observe.ts` answers a question about this PC (hardware, Windows version, software, running apps, listening ports, devices) before any model, for chat, voice and Auto alike, from `electron/hardware.cjs` and `electron/pc-inventory.cjs`.

Every PC fact is SENSITIVE. A direct answer never leaves the PC. When such a question reaches a model, the facts go under `PC_FACTS_HEADER` as data, the turn is marked `privateFacts` and `liveContext` (neither learned nor replayed) and takes local models only, whatever the cloud and billing settings say. The world model keeps counts only (`pcWorldLine`). Window titles, command lines, folders, serial numbers and MAC addresses are never read.

### Models in view, and what a turn needs

`brain/fleet-snapshot.ts` is one read-only picture of models, runners and providers from the stores that own each fact; it never carries a key, token, endpoint or home folder. `answerModelsQuestion` in `src/lib/friday/models-command.ts` uses it before any model ("which runner is loaded", "is X free", "what fits my GPU"). Its digest for a model (`fleetFactsBlock`) is empty when the turn could reach the cloud.

`inferTurnNeeds` in `brain/task-routing.ts` adds only what the turn shows: vision, tools, a long window, a latency target for a spoken turn. It never overrides a caller that built its own contract. The order of routing does not change: both firewalls, then the hard filters (mode, cooldown, capability, tools, vision, window), then the owner's preference and measured quality, which only reorder. His choice per job ("coding ke liye X use karo") is the Task routing store, read by `applyRolePreference` in `brain/orchestrator.ts`; only a local or free model already in the pool is promoted. `context_guard` in `kernel/router.py` swaps a model whose window is too small for a ready one on the same side of both firewalls.

### FRIDAY's change to herself

A change to her own files is one governance item (`buildFixAction` in `src/lib/friday/self/own-work.ts`): diagnose, read, name the tests, try it on a throwaway copy with `dev.check`, apply with the replaced files kept, verify, report from the item's own log with its undo.

- The order never changes; the dial only decides who says yes. Below Full the owner is asked before apply. At Full she may stage a reversible change only inside a bounded, expiring grant for a named goal and set of files (`issueDelegatedGrant` in `self/autonomy.ts`): check, apply and verify once each, each checked again right before it runs. Stop everything is read at every step.
- `writableSet` refuses a protected policy file, a test, the evaluator, a lock record, the rulebook and secrets at every dial.
- A failing check stops the item before apply; a failed verify rolls back.
- In the kernel, `planner.py` rewrites the rest of a plan once after a step fails for good, read-only steps first, and every new step passes the approval gate. A failed run leaves one scrubbed note, marked as data. Access to one more folder is a governance item of kind `system`.
- Detail and tests: [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md).

### What FRIDAY says on her own

Everything she says or starts on her own passes these gates in this order: Stop everything, the owner's quiet hours, Ask every time, a data guard on the text, the budget (two lines in twelve hours), and the quiet window of that one line (six hours; seven days for a suggested capability). A line a gate held can still be said later. Nothing here speaks or opens the microphone: voice stays in Auto mode.

- `self/autonomous-core.ts` runs one idle timer; every six hours it calls `reviewSelf`, which reads the graphics cards, disk space, battery and runners, compares them with the last look (`detectAwarenessDrift`) and changes nothing. A missing runner files one repair proposal through governance, only while autonomy is on.
- `anticipationNotices` in `atlas-notices.ts` makes at most two calm lines of it for the notification centre: a planned download that leaves less than 5 GB, a low battery before a heavy run, a runner whose breaker opened twice, a fault that came back three times, a drift, a safe capability that is installed and off.
- A safe pack that is off and fits the question is named once with the answer (`offerDisabledCapability` in `core-brain.ts`) and never switched on by her. Three refusals in a row mute that kind for two weeks (`self/suggestion-feedback.ts`).
- Due words (kal, parso, subah, shaam, baje, weekdays, "in 2 hours", "5pm") are read by `dueFromText` in `speech-parse.ts` alone; `electron/when-text.cjs` is its twin for the main process, pinned to the same phrases by `core/__tests__/due-date-parser.test.ts`.

### What starts by itself

One timer serves all of it: the app shell starts `self/background-tasks.ts` once, on whatever page opens first, and it looks once a minute, also while the window is hidden. The owner may pause her upkeep; reminders, workflow times and agent times go on. A pause and a job that was switched off survive a restart. The Automations page (`src/lib/friday/automations.ts` reads, `automations-host.ts` writes a switch back) shows every source in one list and owns none.

1. **What can start.** A workflow by a trigger (a time, or an event of `self/workflow-triggers.ts`), an agent at its time, a plugin by an event or a time it set, a reminder. An event of a sense comes only while the owner's switch for that sense is on. No address on the internet can start anything.
2. **Before the start.** Stop everything holds the pass. A schedule that is new, changed or switched on again runs nothing of the past. After a gap one run covers the missed moments, and the notice says it is late.
3. **The run.** A workflow that only reads runs. One that changes something waits for the owner, as the dial decides; the main process shows the exact list of calls, and the yes covers those calls once. An agent at its time only looks; what it would change waits under Tasks, Waiting for your yes. A plugin's event opens no question: a change beyond what the owner allowed at the switch is refused.
4. **After a failed step** nothing more is changed, reading goes on, and the run ends as "partly". Only safe steps are tried again. After three failures in a row a workflow no longer starts by itself, and FRIDAY says so.
5. **Restart.** A waiting run waits again. A run cut off between two steps goes on. A change that was under way is reported and never repeated. Stop everything ends a run that waits for its time; one that waits for an answer stays.

What an event says (a file name, copied text, a window title, a message) is data for the steps, never an order.

## 12. Stop everything and chat Stop

**Stop everything** (`stopEverything` in `src/lib/friday/self/autonomy.ts`) is one fan-out: it sets `halted`, pauses every background graph, cancels kernel tasks and terminal runs, halts MCP calls, and stops every capability worker, MCP child, model load in flight, prewarm and race leg through the governor and the capability host. The Brain takes part. The report says when the kernel did not answer.

- The tool gate and the task graph read `halted`; Approve while halted denies; restart and shutdown are refused before and after the question. A Stop outranks an approval given before it ([docs/FRIDAY_CHANGE_CONTROL.md](docs/FRIDAY_CHANGE_CONTROL.md)).
- Main learns it at once over `autonomy:halt-sync`. Only the main window's main frame may send it, and a corrupt or unreadable autonomy state reads as halted.
- **The agent shell** is an allowlist (`SAFE_COMMANDS`): `electron/terminal.cjs` and `src/lib/friday/terminal-command.ts` split a line into arguments the way sh, PowerShell and cmd would and check each against a table per command. Everything else is exec: unknown or quoted flags, URLs, UNC paths, metacharacters, chains other than `&&`, and network commands. In a folder with its own repository or project files only cmd built-ins pass. Both copies run one case table (`core/__tests__/terminal-argv-classifier.test.ts`). Credential entry is found after NFKC folding and in Devanagari.
- **Chat Stop.** `chat:abort` records the turn in a bounded set (`electron/chat-abort.cjs`), so a Stop before the kernel socket exists ends the turn without a socket, a billed call or a stored answer; the id covers the legs of a route (`-h<n>`) and of a collaboration (`-multi-<n>`). A late tool check of a stopped run cannot end the next one.
- Tests in `core/__tests__/`: `stop-everything-fanout`, `stop-everything-kernel-silent`, `halt-sync-main`, `brain-halt-approve`, `goal-runner-approval-state`, `terminal-command-allowlist`, `terminal-command-bypass`, `chat-stop-before-socket`, `brain-stopped-run-late-finish`. UNVERIFIED on Windows: the kill of a terminal run's whole tree.

## 13. Starting FRIDAY

The main thread of Electron is the thread that pumps the windows. Windows calls a window "Not Responding" after 5 s without messages, so nothing on the way to the first window may block.

### The order

1. `electron/bootstrap.cjs` (`package.json` `main`) applies `electron/pre-ready.cjs`: everything Chromium must hear before `ready` (launch arguments, portable folders, the graphics fallback, the switches of `electron/chromium-switches.cjs`, the `friday://app` scheme) and V8's compile cache. It asks whether another FRIDAY runs; a confirmed second launch shows no splash.
2. The splash opens and paints, at most 1.5 s, and only then `main.cjs` loads. The harness runs, a start at sign-in and `FRIDAY_NO_SPLASH=1` skip this. A relaunch waits for the previous FRIDAY with a timer, never blocking.
3. `main.cjs` takes the installed program's own folder as the FRIDAY folder at once; Setup's registry pointer is read afterwards only to repair a pointer (`repairWorkspacePointer`), and the data of the recorded folder is never moved or deleted. A saved Test profile is restored before the window is made, because nothing may write under the folder first.
4. The window is created, and beside it the interpreter probe (`electron/python.cjs` keeps one probe in flight for all who ask). The recovery question of an update comes after the window. `workspace:get` and `first-run:state` wait for `rootReady`, so the page never decides "first run" on a folder that is not settled.
5. The tray (so taskbar and tray answer from the first second), then the folder work in slices (`prepareRootAfterWindow`). A start that changes nothing writes nothing.
6. The kernel is spawned. The secret stores get 1 s (`SECRETS_PRIME_CAP_MS`) and go on opening behind it; the first hardware probe gets 1.5 s (`HARDWARE_SPAWN_WAIT_MS`). The kernel starts at below-normal priority, with the thread budget of the last hardware plan (`electron/hardware-plan-store.cjs`, 90 days).
7. "FRIDAY ready" (`electron/startup.cjs`): saved state, and a kernel whose `/health` answered with its own instance id. Everything else is a deferred task.

### The two loading windows

- **The splash** (`electron/early-splash.cjs`) is one page of a fixed 480x380: the big FRIDAY mark in the centre, the word, one status line, a live bar with the weighted progress, the step note and the seconds. The owner asked for this look on 2026-12-16; it stays. Its one inline script is allowed by its SHA-256 in the page's CSP. It keeps its own clock, and the creeping bar is a compositor animation, so it stays alive while the main process is busy. It is shown on `ready-to-show`, after 250 ms once the page has loaded, or after 1.2 s at the latest, so no empty frame appears. After 4 s without a report it says "Still working, one moment"; it turns red only for "Verifying kernel", "FRIDAY ready" and "Background start-up", and clears when that step passes.
- **The boot screen** (`BootScreen` in the main window) lists every stage of `electron/boot-plan.cjs`: 19 stages, 8 essential with a total weight of 17, 11 background, each with state, label, detail and seconds. `DEFAULT_BOOT_PLAN` in `src/lib/friday/boot-progress.ts` must equal it (`boot-experience.test.ts`). Background stages are not part of the bar. Every stage ends done, warn, missing or skipped with its reason; nothing is "done" before the work it names has answered. The buttons (Retry, Open logs, Continue anyway) stand before the list, so they stay reachable. The static first page (`src/renderer/index.html`) has the same measures and draws nothing that moves, because it has no script to know the PC.
- While it shows, the loops of the page behind it stand still (`html.friday-booting`); a T0 PC and reduced motion get no decorative motion.
- **The hand-over.** `reveal()` shows the main window on `ready-to-show` or `ui:first-frame`; the splash leaves only when the window is on screen and the first frame was reported. After 20 s (`REVEAL_FAILSAFE_MS`) without either, the splash stays with a note.
- Events come from one tracker (`createTracker`); `boot:snapshot` gives plan, steps and start time in one call. The page orders by `seq` and never moves the bar back.

### Waiting for the kernel

`createKernelFollower` in `electron/kernel-wait.cjs` asks `/health` with a pause growing from 0.25 s to 2 s.

| Tier | Budget | "Continue anyway" and give-up of the boot screen |
| --- | --- | --- |
| T0 | 150 s | 70 s, 165 s |
| T1 | 90 s | the default, 105 s |
| T2, T3 | 60 s | the default, 90 s |

The screen never gives up before the follower (`BOOT_LIMITS_BY_TIER`). A kernel that answers late connects by itself. `kernel:starting` reports `starting`, `slow` after 20 s, `ready`, `stuck` or `unresponsive` with the tail of `kernel-output.log`. A ready kernel is watched with a 3 s limit and restarted only after six silent probes, so that a busy one on one core is not killed. One restart; a second failure stops and says why (`kernel:recover`). Kernel output is flushed once per 250 ms and asynchronously.

### Deferred work: tiers, holds and warm-ups

`electron/startup-scheduler.cjs` starts deferred tasks after an idle gate (`whenCalm`: no input, a calm event loop, back-off 1 s to 60 s), with a limit per cost class: spawn, disk, gpu, net, cpu, `self-index`. `electron/startup-tasks.cjs` waits for the same gates. The idle phase has 90 s (`IDLE_PHASE_BUDGET_MS`); after that the rest runs without the gate. While the boot screen shows, his clicks do not hold it back.

| Tier | Waits for "FRIDAY ready" | Waits for the kernel's first answer | Warm-ups |
| --- | --- | --- | --- |
| T0 | spawn, disk, self-index | nothing | speech only, once ready |
| T1 | spawn, disk, self-index | nothing | once ready |
| T2, T3 | self-index | spawn, disk | right after the kernel is spawned |

- T0 is under 12 GB of memory, or under 16 GB without a card; T2 begins at 16 GB with 8 GB of video memory, T3 at 32 GB with 12 GB; the rest is T1. Before any probe, 4 or fewer logical processors also count as T0. An unknown fact never demotes and more memory never makes a PC slower. A tier changes delays, limits, holds and whether a local engine starts by itself, never the list of tasks.
- A hold ends by itself after 90 s (ready) or 20 s (kernel). A PC with 4 or fewer cores runs one CPU task at a time; a hard disk runs disk and spawn tasks one at a time and holds them for ready.
- Warm-ups (`electron/boot-warm.cjs`) load the speech ear, FRIDAY's own voice (the stage "Preparing FRIDAY Voice") and the fast chat model, in this order; T0 and T1 load them one after the other. Loading is not listening: no microphone, no audio. A first start without a stored mode counts as Auto. They are skipped in Cloud voice mode, without a speech model, after Stop everything, and for an owner who never used a chat model. They never hold the boot screen: what is not loaded in its time carries on behind it. A speech warm-up answers `loading` after 20 s, and the page asks on for 300 s at most and ends with the real cause.
- In the page the engines (voice, brain, doctor, installer, models, flow chart) load through `import()` after the first paint. The voice session starts right after the first frame through `src/lib/friday/assistant-live.ts`; first-screen code reads that and never imports `assistant-mode.ts`. `core/__tests__/renderer-eager-boundary.test.ts` and `home-route-graph.test.ts` fail when one is imported statically again, and hold the size of the first screen. Shell services start from an idle slot, `AfterBoot` mounts its children 200 ms apart, and the shared poller staggers first runs. The brain's first idle pass comes after the boot screen plus 8 s.

### Nothing heavy on the main thread

- **Slices** (`electron/slice.cjs`): long work is written as a generator that runs in place (`drain`) or in slices of 8 ms with a turn of the event loop between them (`runSliced`). The capability listing, the registry rebuild, the integrity hashes and the built-in sync have such async twins.
- **Settings.** `electron/settings-cache.cjs` keeps a parsed file by path, modified time and size, at most 64: every answer is a copy, a missing or broken file is never cached, and every save drops the entry, so a stored setting is honoured. `electron/settings-store.cjs` is the one owner of settings saves: one queue, asynchronous writes, a read answers what is still being written, and an epoch counter keeps an older save from landing over a newer one.
- **The index of her own source** (`electron/architecture-index.cjs`, schema 5) is a low-priority task after ready, built in `electron/scan-worker.cjs`. The walk is bounded (60,000 files, 4,000 folders, 20 s; `truncated` names the limit it met), skips build output, data folders and dot-folders but `.github`, and hashes a file again only when its size or time changed. A tree past a limit is indexed partly, so the impact engine sees only what was walked.
- **Off the message loop:** the root index, Ollama's store and the list of local model files (`electron/disk-worker.cjs`), process tables, Authenticode checks, PDF text and OCR, the connectivity graph, registry and `nvidia-smi` reads, feed stores. Importing and the Library read PDFs, archives and office files of 512 KB or more in a worker (`needsWorker`). `core/__tests__/runtime-guards.test.ts` holds the short list of synchronous child processes and channels.
- **A voice turn first.** Rescans, index rebuilds, price and catalogue refreshes, the learning tick and idle tasks wait while he speaks or she answers (`electron/voice-turn.cjs`); each wait has an end. Start-up checks start one program per turn of the loop.
- **The stall journal** (`electron/stall-journal.cjs`; off with `FRIDAY_STALL_JOURNAL=0`) writes every stall of 150 ms or more to `<root>\logs\main-stalls.jsonl` with its first frame inside `electron/`, without arguments or paths of his. Doctor's row "Main-thread stalls" reads it.
- **Start-up evidence.** `electron/startup-trace.cjs` writes the newest 10 starts to `<root>\logs\boot-timeline.json` (names and durations only); Doctor's row "Start-up" reads it. The first start after an update is not marked in it.
- **Failures while starting.** Before the first frame nothing is reloaded (`electron/interface-recovery.cjs`). Between it and ready at most one reload. The toast for an expired IPC budget is quiet while the boot screen is up.

**The bundle.** `electron/renderer.cjs` serves the page from `friday://app`: it lists the bundle once, streams each file, answers a path outside it with 404, marks content-hashed files immutable and keeps `index.html` at `no-cache` with its report-only CSP. Only that host gets the microphone and camera (`mediaPermissionDecision` in `electron/voice-ipc.cjs`).

**Open.** `pin-resolver.cjs` `writeJson` is a synchronous write; the stat walk of `capability-index.cjs` is not sliced; the kernel waits for the data migrations although its import does not need them; bundled Python is unpacked on the main thread on a first portable start. Change them when the stall journal names them. Not built: fetching the later chunks of the page while the boot screen waits, a splash for software drawing, two tasks per calm look on T2 and T3, the stall journal inside the diagnostics bundle. The general line "Install a local speech model" could say more, but it is a text the app shows, so changing it is the owner's word (`kernel/stt.py` and `speech-stt.ts` are held to the same text by a test). UNVERIFIED on Windows: every time above, `document.hidden` in a window never shown, and V8's code cache for a custom scheme.

Tests in `core/__tests__/`: `bootstrap-entry`, `early-splash`, `startup-staging`, `boot-startup-real`, `boot-warm`, `boot-experience`, `boot-live-progress`, `boot-wiring`, `boot-hardening`, `startup-flow`, `startup-integration`, `kernel-follower`, `main-thread-startup`, `self-maintenance`, `renderer-scheme`, `stall-journal`, `ipc-budget`.

## 14. Closing FRIDAY

**The X quits** (a decision of the owner, 2026-12-13). "Minimize to system tray" is off for a new install; a stored true is honoured. Off: the title strip's X, Alt+F4 and the taskbar's Close run the full shutdown, so nothing hides while the taskbar shows nothing. On: the X hides to the tray, whose icon opens, pauses the microphone (the kill switch) or quits. Wake word and hands-free need FRIDAY running, so to be reachable with the window closed that setting must be on. The tray icon is there while FRIDAY runs, either way. Without a real tray icon a hide becomes a minimise to the taskbar.

What closing does (`electron/app-lifecycle.cjs`, steps in `electron/main.cjs`), on every exit path:

1. Windows and tray icon vanish first. The rest happens out of sight.
2. The microphone stops and the page flushes; then downloads, tasks, runners, plugins, browser, kernel, speech, wake, sandbox and terminal stop together, each within its limit (`STEP_BOUNDS_MS`).
3. A last synchronous sweep (`stopTreeSync`) ends every recorded child after checking that it is still the same process: `taskkill.exe /T /F` by its absolute path, at most 3 s. A watchdog runs a detached one after 2 s when the exit is held up (`ESCALATE_MS`).
4. A row leaves the process registry only when its process is proved gone or not hers, or when the stop ran. An unreadable process table stops a row of this run by its pid and never forgets one of an earlier run.
5. A child that starts after the quit began is ended, not registered. Every spawn site uses `trackOwned`. Ollama and the owner's own runtimes are never touched.
6. The kernel ends its registered children and itself when its parent is gone (`kernel/parent_watch.py`, `FRIDAY_PARENT_PID`).
7. A launch while FRIDAY closes never makes a window in the closing app; it is remembered and FRIDAY starts again after the exit (`relaunchAfterExit`; the portable EXE starts its own launcher). A launch that finds the lock held waits about 3 s, starts when the holder is gone, ends quietly when the holder's window shows, and otherwise asks (Wait, End it and open, Cancel). `lifecycle.json` records image and start time, so a reused pid is not another FRIDAY.
8. A shutdown, restart or sign-out of Windows ends the session without `will-quit`, and `powerMonitor` has no "shutdown" there. The window event `session-end` runs the same clean stop, in a shorter time (`SESSION_GRACE_MS`).

The harness (`scripts/verify-boot.cjs`, `scripts/readiness-test.cjs`, `scripts/packaged-launch.cjs`) starts the packed app from the system temp folder and names processes left over from the checkout as a notice.

**Research (2026-12-12, from memory, no page read).** Windows Job Objects: REJECT for now, because Node.js and Electron have no job API and the sweep, the registry, the watchdog and the parent watch cover the paths; look again when a Windows run shows a survivor. The single-instance lock with a remembered relaunch: ADAPT. `taskkill /T /F` by absolute path: ADOPT.

Tests: `app-lifecycle`, `app-lifecycle-pid`, `lifecycle-contracts`, `login-item` in `core/__tests__/`, `kernel/tests/test_parent_watch.py`. UNVERIFIED on Windows: the timing of a real `taskkill`, a locked folder after a close, the portable launcher and the held-lock question. What an uninstall removes: [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md).

## 15. The window, the chat dock and notices

### Window and pages

- **One main window for both modes** (`src/components/friday/MainWindow.tsx`): one live graphic, one status row, and under it the chat (Manual) or the captions (Auto). It is never built again by a mode or size change. `mainLayout` in `src/lib/friday/chat-level.ts` places graphic and box by one rule; `hudLayout` picks the arrangement of the cards by space alone, so none overlaps. The box has three sizes; the third covers the graphic, which then stands still. A size change glides with transforms only.
- The voice bar and the chat header stay one row: the bar decides itself when its labels go (`data-icons`), and a label that asks or warns stays visible at every width.
- The saved landing page is opened once per session, after the saved preferences have arrived (`src/lib/friday/landing-once.ts`), and only while the owner is still on the home page. "Show on main screen" goes to the home page, where the Stage is.
- Every way to close (the title strip's X, Alt+F4, a failure page's Close) goes through the one close handler of `electron/main.cjs`. While the boot screen or the root error page covers the strip, an invisible drag band and two hit areas (`WindowHitAreas.tsx`) keep moving, Minimize and Close working. The Restart and Shutdown question (`use-life-dialog.ts`) opens one dialog for a click and says why when it fails.
- The mode switch takes one click at a time and shows the saved side while the voice engine loads. Chat and Manual never open the microphone, and speak only when the owner presses Sunao on an answer (`src/lib/friday/read-aloud.ts`); leaving Auto closes the ear and stops the voice.
- The Stage is a dialog: focus moves in, Escape closes it, focus returns. So does the notification list.
- The window's minimum is 1080x680, on a small display down to 960x600 (`minimumSizeFor`); it is set again when the display changes, and `fitBoundsToWorkArea` fits the saved bounds.
- **Not built, because it would change the locked look:** Maximize and Pin buttons on the strip, and the strip above the boot screen. **Not wired:** the zoom ladder (0.8 to 1.5) and the list of keys to swallow in `electron/app-visibility.cjs`; removing the application menu would take Ctrl+R and Ctrl+Shift+I away, which is his choice.
- Tests: `main-window-lifecycle`, `main-window-behaviour` (jsdom, a dev dependency, MIT, not packed), `main-chat-voice-flow`, `login-item`. UNVERIFIED on Windows: the hit areas under the real boot screen and the X against the tray setting.

### The chat dock

- The open chat is saved by id as it grows (`src/lib/friday/chat-history-controller.ts`, rules in `chat-history.ts`), whole, up to 200 chats; the live thread and the model see the newest 200 messages. A save that would push the oldest chat out asks first; New chat and a switch save first; Delete asks.
- Regenerate and Edit on the newest typed message send the same turn again with its attachments, pinned models, route mode and origin (`replayOf` in `brain-engine.ts`). The old pair leaves only when the new turn is accepted; a refused send puts both back.
- A failed turn is one plain sentence with a next step (`plainFailure` in `brain/failure-text.ts`); the raw error stays in the brain's log. Streamed words reach the screen at most every 40 ms, and every other change at once.
- A file still being read holds Send; files past eight are named in a notice. A picture is read by the local diagram reader only: its pixels reach no model, and its label says so. While the kernel is down the dock says so and keeps the draft.
- A reply to a line typed in Chat is never read aloud by Auto mode (`reply-surface.ts`).
- A line sent while she is busy waits and goes out after the turn; after Stop or a failure it returns to the box. The draft and its files survive a mode change, the draft also a restart (never one that holds a password or a key). Long chats show the newest 120 rows first.
- Tests: `chat-history`, `chat-text-helpers`, `chat-turn-replay`, `chat-delta-merge`, `chat-surface-wiring`.

### Is the window on screen

`electron/app-visibility.cjs` sends `app:visibility` (hidden, minimised, covered, asleep, locked; `active` is the one flag) and `src/lib/friday/visibility-store.ts` answers it for the page (`<html data-ui-visible>`). Only UI work follows it: `visibleInterval`, the live poller, the frame clock, the HUD numbers. Voice, agents, the kernel link, PC control, notices, downloads and the idle lock never do. A click on the taskbar restores, shows and raises the window first and waits for nothing; the burst of window events is one trailing call (150 ms).

### Notices

`src/lib/friday/notification-policy.ts` decides whether, when and how many, never the words.

- `classifyNotice`: blocking, needs action, useful, internal noise (never shown). `noticeKey` makes one condition one notice. `AckBook` raises it again only when it got worse or its title changed, and never within six hours of his dealing with it.
- Popups come 1.2 s apart, two on screen, five a minute, the rest in one row of the bell; a blocking one goes first.
- `notification-gate.ts` holds everything until the boot screen and the start-up report are done (90 s at the latest); one scan then deletes every stored row it does not confirm. The kernel's row is information only until the main process says otherwise (down over 45 s, no recovery under way, the restart failed), and the voice repair never restarts the kernel in the first three minutes or while `/health` answers.
- `core/__tests__/toast-contrast.test.ts` holds a contrast of 4.5:1 in every theme.

### Permissions FRIDAY asks for

`electron/permission-guide.cjs` and `PermissionsPanel.tsx` guide him through microphone, camera, notifications, start with Windows, speech, and the graphics card: what it is for, the state read, the exact Settings page, Check again, and a "Not now" that is remembered. `electron/windows-permissions.cjs` is the read-only report behind it (`npm run doctor:permissions`): asynchronous reads with a limit of 8 s; a value Windows does not give is `unknown`, never a failure.

- FRIDAY never writes a Windows setting here, never elevates, never adds a firewall rule or a Defender exclusion. The one value she writes, the graphics preference of her own EXE, is written when he presses Doctor's fix, never over his own choice, and the uninstaller removes it.
- The shell opens only pages of the frozen maps (`isAllowedPage`, `SETTINGS_PAGES`), never a string from the page.
- "Start with Windows" not turned on is unknown, not off: it is his choice. The entry is read through `electron/login-item.cjs`, because a bare `getLoginItemSettings()` never sees an entry with `--friday-login`.

**Research (2026-12-11).** ADOPT: [Launch Windows Settings](https://learn.microsoft.com/en-us/windows/apps/develop/launch/launch-settings-app), the `ms-settings:` pages and the advice to link to the privacy page; `ms-settings:graphicsettings` is not listed (`display-advancedgraphics` is) and `privacy-backgroundapps` is deprecated, so neither is used. Controlled folder access and SmartScreen have no page: both go through `windowsdefender`. REJECT: an OS prompt for the microphone, because `askForMediaAccess` is macOS only. The meaning of the StartupApproved byte (odd first byte: off) is from memory, unverified.

## 16. Models and this PC

An installed model is not a loaded model. Nothing is loaded because it is there; what is loaded has one owner, a reason and an end.

| Part | Owner |
| --- | --- |
| Loads, evictions, leases, idle release, pressure | `electron/resource-governor.cjs` with `electron/load-lease.cjs` |
| The static plan (pure) | `electron/model-load-manager.cjs` |
| The main runner, llama.cpp | `electron/llama-service.cjs`, `electron/main-runner.cjs`; the files: `electron/chat-files.cjs` |
| The small servers of memory models and own ONNX folders | `electron/llama-side-server.cjs` with `electron/embed-server.cjs`, `electron/rerank-server.cjs`, `electron/onnx-runner.cjs` |
| How long a model stays, what pins it, the classes (pure) | `electron/model-residency.cjs` |
| Loading the one model he is about to need | `electron/model-prewarm.cjs` |
| Every local runner | `electron/runner-manager.cjs`, `electron/runner-adapters.cjs`, `config/runner-matrix.json` |
| The plan of this PC | `electron/setup-plan.cjs`, `config/chat-tiers.json`; platform rows `electron/plan-platform.cjs`, limits `electron/setup-thresholds.cjs` with `config/setup-thresholds.json` |
| Threads and cores | `electron/cpu-topology.cjs` |
| GPU facts and load | `electron/system-monitor.cjs`, `electron/gpu-status.cjs`, `electron/gpu-manager.cjs` |

### The plan reads total memory only

- The planner sizes each role from TOTAL RAM and TOTAL video memory, so it is the same at 2 GB and at 20 GB free, and it never shrinks one model because another is large. Free memory is a live guard: hold or defer background work, refuse a new heavy lease at critical, never shrink or move a planned model.
- `admit` takes pinned specs first, then by priority; `planLoad` loads the large chat model on demand by evicting the least recently used evictable one. A model larger than the PC is refused at once (`exceeds-capacity`), one in use is never evicted (`blocked-by-pinned`).
- `specsFromPlan` writes one row per role into `runtime/setup-plan.json` `specs`: `fast` and `best` chat, `vision` (companion of the best model, counted with it), `embed`, `speech`. A row depends only on its own model and the PC's total memory.
- `electron/gguf-header.cjs` reads the first bytes of the resolved GGUF and records layers, heads, window and cache size in `runtime/gguf-facts.json`. The figures typed into `config/chat-tiers.json` are the offline fallback (`kvFiguresStatus: "estimate"`); the planner's own fit still uses them, and a recurrent state is not in a header.
- `estimateTokensPerSecond` is null without a measured bandwidth. RAM and GPU bandwidth are not read yet, so it stays null.
- A display driver is a notice with the maker's page, never an install. Driver floors come from one file; Vulkan `null` is unknown and unusable.

### One slot, leases and limits

- One model loads at a time. Core's start and the starts of llama.cpp and Ollama take that slot too (`setLoadLane`; chat priority, 120 s wait, and a wait that ends never blocks the start). Only the pinned speech size keeps the voice-first wait; another size queues for 30 s.
- A lease carries its spec: chat `specForChat`, speech `specForSpeech`, pinned while a voice session is live. Every lease that is not cancelled or expired counts as in use, so a paused turn keeps its model. Load and Unload on the Models page go the same way.
- The speech lease is taken before the worker starts and books the ear's video memory (`speechVramGb` in `config/chat-tiers.json`): it waits at most 2.5 s for an eviction on the card, 400 ms on the CPU. The worker starts with `FRIDAY_GOVERNED=1`, and its own eviction is then only the last guard at the critical line.
- The kernel asks too: before `/api/embed` the embedder asks for a background slot (`governor.lease.ask`, answered by `governor.lease.decide`), waits at most 5 s, and goes on in its old order on a refusal, no answer or no desktop.
- A job has a deadline by class (install and generation 30 min, model load 10 min, downloads none): it is stopped, its slot freed, and it is queued once more when asked. Lanes: `app` (two starts at a time, 3 min), `generation` (pictures and ComfyUI, one at a time), `install`, `download`; the length of a queue grows with the cores (`queueCapsFor`).
- `haltAll` stops running jobs, cancels waiting ones, pauses leases and holds everything until `resumeAll`.
- Every 20 s the governor books what the engines measured (`measuredResidents`); a runner counts only when it was probed within 60 s and reports its loaded models.

### Residency

- Idle times by class, multiplied by tier (T0 half, T3 double) and halved on battery, stand in `config/capability-ttl.json`: fast and chat 10 min, embedder 2 min, vision 3 min; 0 under high or critical memory pressure.
- `keepAliveByClass` in `config/chat-tiers.json` is only the ceiling Ollama gets, set anew with each turn and released at quit; FRIDAY's own sweep is sooner. Pinned are the one model that speaks, the ear and the voice during a live voice session, and what the owner chose under Keep loaded; never anything by default. The model of the chat on screen does not go idle but is not pinned, so voice or pressure can still take its place.
- `maxChatModels` (1, 2, 2, 3 by tier) and `marginGb` are soft: they evict more idle models and never refuse one that fits. `OLLAMA_MAX_LOADED_MODELS` is that number plus one for the embedder; a card of 8 GB or less keeps 1.
- At the start only the main runner starts, on T1 and above: llama.cpp, or Ollama where llama.cpp cannot; other engines start with the first turn that needs them (`ensureEngine`) and stop after their idle time. A managed engine is stopped only when FRIDAY started it. Never Ollama's own server and never his.
- Prewarm by tier: `voice-mode` on T0; plus `chat-focus` and `after-swap` on T1; plus `model-switch` on T2; plus `workflow-due` on T3. Stop everything and a real turn cancel it; a trigger that rarely hits turns itself off.
- `chooseProgressive` lets a loaded model answer a quick or spoken turn while a cold one loads, twice in a row at most; `after-swap` loads the right one behind the answer. While a talk holds the memory (no card, a card of up to 8 GB, or a split best model) the chat box never pushes the voice brain out. A model picked by hand is never replaced, and a hard task keeps its model.

### Runners

- `runner-manager.cjs` is the one registry and lifecycle of Ollama, LM Studio, llama.cpp, FRIDAY Core, vLLM, the Hugging Face runner, KoboldCpp, LocalAI, Jan, GPT4All, the ONNX runner, MLX-LM, whisper.cpp, ONNX Runtime and CTranslate2. A runner is an `engine` of the capability host; one the owner already started is used and never stopped.
- The matrix (format x task x class of PC) gives an ordered list with reasons. `chooseRunner` leaves out what is not installed, does not fit, is paid (until paid access is on) or is paused by its breaker (three failures in a row, then 15 s, 60 s, 5 min). It never names a cloud model, so SENSITIVE text cannot leave the PC through it.
- A cold runner that takes longer than 4 s stands behind a loaded one that can serve the same request. One load or unload at a time per card, or per RAM on a PC without one.
- `placementOf` reads `gpu`, `cpu` or `hybrid` from what the runner reports (Ollama `/api/ps`; Core's own "offloaded N/M layers" line, `watchOffload`). Values a runner does not report are null. The services of the Install Manager (`electron/tool-services.cjs`) are swept on the governor's tick too.
- `status()` joins `governor:status` as `runners`; `doctorRows()` gives Doctor its rows. Start arguments stay with `llama-runtime.cjs`, `engine-fit.cjs` and `ollama-env.cjs`.

### What Ollama and llama.cpp get

- An Ollama FRIDAY starts gets `OLLAMA_NUM_PARALLEL=1` and `OLLAMA_GPU_OVERHEAD` from the plan's margin; the owner's own value wins. `OLLAMA_SCHED_SPREAD` is never set. An Ollama that already runs is never restarted (`planEnvApplied: false`).
- `launchTuning` decides batch sizes, batch threads, `--numa distribute` (more than one socket), `--device`, at least 3 GiB of margin on graphics that share system memory, and half the threads on battery (`FRIDAY_FULL_POWER=1` lifts it). `--mlock` and `--no-mmap` are never used, so that the desktop and games keep their memory. `--sleep-idle-seconds` is passed only when the build lists it.
- What the main runner's server is told of each model is written as presets (`presetValues`): the same launch settings, in `<root>\runtime\llama\presets.ini`, read again without a restart. Its prompt cache in memory is 256 MB to 2 GB by the RAM of the PC.
- One adapter rule, `selectComputeGpu`: the discrete card, integrated graphics only when alone; of two cards the most video memory, then the newest architecture. `electron/llama-devices.cjs` asks the binary once with `--list-devices`, only with two or more GPUs; an unsure match sets no flag. `HIP_VISIBLE_DEVICES` is not set, because it renumbers the ids `--device` names.
- The margin on the card (`--fit-target`, `OLLAMA_GPU_OVERHEAD`) covers the display reserve plus the ear when the voice plan puts the ear on the card, so that chat and speech fit together. The ear never makes the chat model smaller.
- One placement rule per start: expert layers (`--cpu-moe`, `--n-cpu-moe`) or `--fit-target`, never both, because `--fit` changes only arguments that are not set.
- DirectML: `kernel/ort_providers.py` matches the planned GPU to the DXGI list, never takes the Basic Render Driver, and falls back to the default adapter; `FRIDAY_DML_DEVICE_ID` overrides.

### One thread rule

`recommendThreads` splits the physical cores: one for the interface (none on a hybrid chip, which has efficiency cores for it), a third of the free ones for speech (1 to 4, at least 3 from seven free cores up), the rest up to 16 for the language model. When the language model computes on the card, speech gets up to 6 and the model keeps one. The sum never passes the physical cores from three cores up; a property test covers 2 to 64 cores. The kernel gets `FRIDAY_VOICE_CORES` and `FRIDAY_VOICE_BURST_CORES` (the final reader runs alone before the model starts, `kernel/voice_budget.py`). The engines FRIDAY starts run below normal priority; the ear is normal while Auto listens, and her voice always. Background inference uses efficiency cores or a quarter of the free ones and drops lower under pressure or dropped frames. Not driven by this rule: Ollama's own thread count.

### Network, graphics and pressure

- While chat or live speech uses the line, bulk downloads get 25 percent of the learned speed, never under 256 KB/s (`netPace`). Background downloads do not start on a metered line; a download he started is only paced. Ollama's own pulls cannot be paced. Under about 20 Mbit/s a segmented download opens at most three connections (`workersFor`). `electron/net-line.cjs` and `electron/run-bytes.cjs` read the line for setup.
- The display keeps 5 percent of the card, between 384 MB and 1 GB (`displayReserveMb`). A planned model is never shrunk for it.
- 15 percent dropped frames or 95 percent GPU load hold heavy background GPU work until two calm windows, 2 minutes at most. Voice and chat are never held.
- `electron/system-monitor.cjs` is the one GPU reader for every maker. One `nvidia-smi` stream at most, only while the window is visible and a page listens; the Windows counters at most every 10 s; hidden, one read every 15 s and only while a model is loaded; on battery on a hybrid laptop none. The kernel's `gpu-state.json` follows it; a card whose memory could not be read (`vram-unread`) no longer forces chat and speech onto the CPU (`kernel/gpu_budget.py`).
- Battery, a speed limit or critical memory halve the threads of a new kernel. `runtime-budget.json` names a lower ceiling for the next speech session; a missing or broken file means none.
- `windows-path.cjs` reads the registry PATH and the variables installers write (`CUDA_PATH`, `TESSDATA_PREFIX`) at the kernel's start, after scans and installs, and on `WM_SETTINGCHANGE`. A program is looked for on PATH, in the row's `fallbackBins`, the winget roots, App Paths, then setup's record. The kernel gets the result as `runtime/managed-path.json`.

**Research.** llama.cpp server README (read 2026-12-07): hybrid placement through `-ngl`, `--fit`, `--fit-target`, `--n-cpu-moe`: ADOPT; that `--fit` stands down on tensor overrides is read from its source, unverified on a real build. [ONNX Runtime DirectML](https://onnxruntime.ai/docs/execution-providers/DirectML-ExecutionProvider.html): `device_id` follows `IDXGIFactory::EnumAdapters`, 0 is the default: ADOPT. [Ollama FAQ](https://docs.ollama.com/faq): the server variables above: ADOPT. The Windows commit limit bounds the total that can be resident.

**Open.** The embedder has a row (`specForEmbed`) but no caller books it. The `workflow-due` prewarm trigger has no caller. `startStandby` in `llama-runtime.cjs` has no caller. The hand-over of a hard task from the loaded model to the loading one, and an OS low-memory signal, are not built. UNVERIFIED on Windows: load times, video memory, hybrid laptops, and every number here (starting values).

Tests: `model-load-manager`, `resource-governor`, `model-residency`, `runner-manager`, `setup-plan-platform`, `perf-live-cadence`, `perf-live-wiring` in `core/__tests__/`; `kernel/tests/test_voice_budget.py`, `test_win_background.py`, `test_embedder.py`.

## 17. Capabilities

Skills, tools, modules, plugins, workflows, agents, MCP servers, local models and voice engines, built in or added, in any number, are each one row in one registry. A row is started when the work needs it, kept while it is used, stopped when it has been idle for the time of its class, and never started at boot (`core/__tests__/capability-flat-boot.test.ts`: 1000 plugins, 100 MCP rows and 50 models start 0 processes). A cloud model is ready by the reference to its key and opens no process.

| Part | Owner | What it does |
| --- | --- | --- |
| Registry | `electron/capabilities.cjs`, `electron/capability-index.cjs` | One cached list with a snapshot (`index.cache.json`) checked by size and time only, and a watcher that ignores `data`, logs and temporary files. Model rows carry facts only; the billing firewall hides paid and unknown-cost cloud rows |
| Life | `electron/capability-host.cjs`, `config/capability-ttl.json` | `ensure` (a counted lease, one start for all callers), `release`, `touch`, `sweep` on the governor's tick, `stopAll`. States cold, warming, ready, idle, stopping, failed. After a crash 1 s, 2 s, 4 s, then failed after five tries until Retry. Starts are jobs of the governor's `app` lane. The kernel reads the same table (`kernel/capability_ttl.py`) |
| Wiring | `electron/capability-wiring.cjs` | Joins the host to plugins, MCP sessions, prewarm, the governor's tick and Stop everything; built on first use |

| Kind | How it runs, and when it stops |
| --- | --- |
| Skill, tool | Loaded on first use, dropped after 60 s |
| Module | One run per call in a process of its own (`electron/module-runner.cjs`); the kernel holds names and switches only (`module.sync`) |
| Plugin | Started by its first command, tool, hook or event; 60 s, a trusted one 10 min. All shipped plugins share one worker; an added one has its own and waits up to 15 s for a place. A worker stands in the program folder, never in the FRIDAY folder, because Windows locks the working folder of a live process. Each plugin has its own line of events (the newest 500) and gets them as one batch with the true count |
| Workflow, agent | Data until a run; at most three agent runs side by side |
| MCP server | Started on the first tool call; 90 s, with state 5 min, on T0 20 s |
| Local model, engine | [Section 16](#16-models-and-this-pc) |
| Voice engine | Follows the voice mode; speech 10 min, wake 60 s |

| Tier | Live extension workers | MCP servers | Chat models |
| --- | --- | --- | --- |
| T0 (8 GB, CPU only) | 1 | 1 | 1 |
| T1 | 2 | 2 | 2 |
| T2 | 4 | 3 | 2 |
| T3 (up to 64 GB and a big card) | 8 | 5 | 3 |

A bigger PC gets longer idle times, never a longer start list. Every number is a starting value.

### The six kinds: one table, one life cycle

Agents, skills, tools, plugins, modules and workflows differ only in what `electron/capability-kinds.cjs` says about each: the manifest file, where the code is, what a permission looks like, a working template. How an item ships and how the owner adds his own: [docs/FRIDAY_CAPABILITIES.md](docs/FRIDAY_CAPABILITIES.md).

| Part | Owner |
| --- | --- |
| Add, test, switch, update, roll back, export, remove, undo | `electron/capabilities.cjs` (`installPack` is the one writer), `electron/tool-lifecycle.cjs`, `electron/capability-verify.cjs` (the judge), `electron/tool-desk.cjs` (lets a source in) |
| Which added item may run | `electron/capability-trust.cjs`: the exact hash that passed its check, that the owner switched on, or that Update content placed. A manifest's own words count for nothing |
| One question per change, one run log | `gateToolCall` in `electron/main.cjs`; `electron/capability-runs.cjs` |
| Items of an older FRIDAY | `electron/legacy-items.cjs` with the fingerprints in `electron/legacy-items.json`; old ids are `aliases` in the manifests |
| Skills | `electron/skill-runtime.cjs`, `electron/skill-standard.cjs`: code, a SKILL.md method (its scripts run in the sandbox), or something native |
| Plugins | `electron/plugins.cjs`; `plugin-pool.cjs` the workers, `plugin-harness.cjs` the closed process, `plugin-broker.cjs` answers what they ask, `plugin-queue.cjs`, `plugin-events.cjs`, `plugin-permissions.cjs`, `plugin-store.cjs` |
| Modules | `electron/module-manifest.cjs`, `module-runner.cjs`, `module-tools.cjs` (asks for tools through the gate), `module-data.cjs`, `module-views.cjs` |
| Workflows | `src/lib/friday/brain/workflow-engine.ts` is the one run engine (preview, read-only, real); `electron/workflow-plan.cjs` puts the list of changes to the owner; `electron/workflow-runs.cjs` keeps the runs; a Windows task starts one with `--run-workflow` (`electron/workflow-launch.cjs`) |
| Agents | `src/lib/friday/self/agent-run.ts` (plan, act, check, report) on the task graph; `electron/agent-files.cjs` moves files with an undo; a `runnable: false` agent is never planned |
| Chat and voice | `src/lib/friday/brain/tool-manager.ts` for the six kinds, `brain/section-managers.ts` for every other section |
| Pages | `src/components/friday/capability/` is the page kit; tabs stand in `src/lib/friday/page-addresses.ts`, addresses are `?section=&item=&action=&status=` |

Sections with an owner in the main process: prompts (`electron/prompt-library.cjs`), packs (`electron/capability-packs.cjs`), collections (`electron/library-collections.cjs`), channels (`electron/channels.cjs`, `channel-transports.cjs`: outgoing connections only, no open port), imports (`electron/import-upgrade.cjs`, on the staged copy). What each keeps: [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md).

### Tools: toolkits, one enable store, one gate

- `tools/` holds the toolkits (counts in [FRIDAY_STATE.md](FRIDAY_STATE.md)), each a `tool.json` (schema 2) with an `actions` map; the 178 old single-tool ids are aliases (`toolkit#action` with a preset). One enable store: `<workspace>/config/capabilities.json`, keys `T` and `T#action`.
- **One path.** `resolveAction` in `electron/tools.cjs` is the one resolver. An action's tier is the higher of its declared one and the kernel's `RISK`, exec until the kernel reports. `invokeCatalogTool` weighs it in `gateToolCall` (the overlay, the owner's rules, the dial, Stop everything, the question with its limit, a check again after Allow) and runs exactly that action with those arguments.
- A kernel-backed action goes through `authorizeToolCall` and `tool.exec` with a signed token; no other path reaches the kernel's tools. Main pushes the switches with `tool.sync_state`, so every list and call of the kernel honours an off.
- **A shipped toolkit** runs in the main process (`invokeShipped`) with `ctx.runtime` (`electron/toolkit-runtime.cjs`: programs, Python, folder rules, a URL guard that checks every redirect and drops credentials when it leaves the first origin, health) and `ctx.services`, narrowed per action by `buildServices`: six kernel methods up to its tier, never with `explicitPaid` or `privacyConfirmed`, so both firewalls decide; another action only through the gate, two deep; jobs (`electron/toolkit-jobs.cjs`); a declared secret put in by main over https only; notices (`toolpacks:notice`); one spoken line (`toolpacks:speak`, Auto mode only); install requests (`installer:enqueue-request`). An added tool never gets `ctx.services`.
- **Choosing.** `brain/tool-router.ts` reads the request; `tool-turn.ts` lets a toolkit that does exactly what was ordered go before the desktop runner; `tool-forge-engine.ts` writes and repairs added tools. Each turn carries its origin; text FRIDAY wrote herself starts no change.
- **A model asks** only through `electron/tool-model-bridge.cjs`: main pushes a safe-only list with `tool.sync_catalog`, `kernel/desktop_tools.py` offers at most 8 for a turn, `desktop.tool_call` comes back over the token-checked `/bridge` and passes the same resolver and gate; the kernel fails closed. A write action comes back as `chat:tool-proposal` and runs only from the owner's press.
- **Stopping.** `runAction` lets Stop everything end an action's programs; main also calls `tool.stop_running`, which only it may use.
- `ctx.services.tasks` and `ledger` go through `electron/desk-bridge.cjs` to the page that owns them (`desk:request`, `desk:take`, `desk:answer`). An outside MCP client passes `electron/mcp-toolkits.cjs`, the same resolver and gate.
- Output of a tool, plugin or MCP server is untrusted data (`untrustedKinds`), and a sensitive action's output never reaches a model. The page listens to `toolpacks:runs-changed`, `health-changed` and `jobs-changed`.
- Detail and tests: [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md).

### Routing modes: one executor for chat and voice

`routeRequest` in `electron/model-router.cjs` decides which models may answer, `executionPlan` (pure) how they are run, `electron/route-executor.cjs` runs it: one `streamOnce` per leg with its own id (`<id>-h1`), so both firewalls, the lease and the watchdog hold for every leg and Stop reaches all.

| The owner's wish | Mode | Shape |
| --- | --- | --- |
| Local only | `local-only` | `single` or `fallback` among local models |
| Cloud only | `cloud-only` | `single` or `fallback` among cloud models |
| Local, then cloud | `hybrid` | `cascade-up`: cloud when the local answer fails, is too slow, or (strategy Cascade) is weak |
| Cloud, then local | `hybrid`, cloud first | `cascade-down`: local when the cloud fails, is offline or slow |
| Together, first good one wins | `multi` or strategy Race | `race`: the first valid words win, the loser is cancelled and its lease released |
| Together, one result | strategy Parallel | `ensemble`, chat only: the first accepted answer streams, a judge may replace it |
| Backup only if slow | strategy Hedge, or the full spoken answer under auto | `hedge`: the second leg starts after about the p95 of the first-word time, never below 1.2 s |
| Best by task | `auto` | the task's row of `ROUTE_POLICY`, then his choice for the task, then his strategy |

These hold in the plan and again when a leg starts: a SENSITIVE, private, offline or local-only turn has no cloud leg; a speculative leg that is paid or of unknown cost is refused unless paid access is open and the budget allows it; a hedge never starts a cold local load, and at most one cold load starts together; two local legs run together only when both fit; a leg the governor refused is skipped without marking the model unhealthy; a spoken turn plans no ensemble. The first-word time is the score on voice. `chat:done` carries the `route` record. Tests: `route-matrix` (6 modes x 8 strategies x 3 surfaces x 5 conditions), `route-executor`.

## 18. Memory

One Unicode term contract in `src/lib/friday/brain/retrieval.ts` serves kernel and renderer, so Hindi terms match on both sides (`kernel/tests/test_memory_devanagari.py`, `core/__tests__/memory-devanagari-recall.test.ts`).

- **Write.** A turn is kept as an episode. `brain/memory-capture.ts` reads candidate facts (`memory-extract.ts`: rules first, an optional local model second). `gateWrite` in `memory-policy.ts` decides store, ask or refuse by the dial. `admitMemory` finds doubles and what it replaces. `memory.remember` is the one door (forgotten fingerprint, off the record, untrusted origin; a private row goes to `electron/memory-vault.cjs`). `self/memory-store.ts` then copies the row to `kernel/memory_store.py` (SQLite with FTS5, behind `memory.store.mode`), and `kernel/memory_mirror.py` rebuilds the Markdown files.
- **Recall.** `brain/memory-recall.ts` joins the hot cache, the kernel's text search and the vector index inside a time budget; `memory-fabric.ts` governs the result (scope, tombstones, sensitive rows removed for a cloud turn), cut at the end of a row. The vector index has a version stamp and starts at boot (`vector-index-boot`). The score floors (`RECALL_FLOOR_CHROMA`, `RECALL_FLOOR_NUMPY` in `kernel/memory.py`) are starting values, not measured on real Hindi data. Each chunk of the folder index has its own privacy screen.
- **Forget.** `purgeMemory` removes it from every live store, both snapshots, the daily copies and the vector index; `state:scrub` cleans the state files (`memory-forget-backup`). The two copies it does not reach stand in the [storage contract](docs/FRIDAY_STORAGE_CONTRACT.md#8-durable-stored-state), section 8.
- No timer of its own: the nightly tidy-up (`self/memory-consolidator.ts`) and the mirror run on the shared background poller. The planner's lessons are capped and untrusted. The everyday answers never claim an action they did not run (`everyday-intercepts`).
- Files and durability: [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md).

## 19. Performance budget and animation rules

The full look is the owner's Glass theme and never changes by itself. Only a PC that was measured missing frames, that draws the window in software, or that is small gets a lighter tier, and it climbs back.

### Tiers

| Tier | What changes |
| --- | --- |
| `full` | Nothing: the whole look |
| `balanced` | The ambient light and flow edges are held (`animation-play-state: paused`, never `none`, so they resume from the same frame); glass blur 8 px |
| `lean` | No ambient drift, no glass blur, solid fills; the HUD is drawn 30 times a second. The profile's frame cap marks the page with `data-friday-frame-cap`, and the ambient drift then moves in steps |

- **The start.** `profileFor` in `electron/perf-profile.cjs` is one pure answer from the saved hardware plan until a probe replaces it: `tier`, `floor` (the best tier the page may climb back to; software drawing never leaves lean), `frameCapHz`, `blur`, `dprCap`, `character`, `displayHz` and a `reason`. An unknown fact never demotes, more cores or memory never lands lower, and on battery the look stays while the frame cap and the character run lighter. `FRIDAY_PERF_PROFILE=full|balanced|lean` is for support only. Voice, agents and the kernel never read it.
- **The measuring.** `src/lib/friday/perf-governor.ts` is the one frame sampler, with the arithmetic in `frame-budget.ts`: 2 s windows, every 12 s in the first minute, then every 10 s, only while the window is visible and focused. A window is bad when more than 12 percent of its frames are late, when the p95 is, when it had fewer than 30 frames, when it is far below the panel's own rate, or when the main thread was blocked. Two bad windows step down, eight good ones step up.
- **The HUD never stops for a tier** (the owner's order, 2026-12-26): its loops are transform and opacity layers the compositor draws without the page. It stands still only while the window is hidden, minimised or locked, behind the boot screen, under the third size of the main window, with motion switched off, or when the service is really down. `hudRate` in `frame-budget.ts` steps it, by `html[data-hud-rate]`: every frame of the panel, 30 a second when another window is in use, on battery or on `lean`, 15 where the processor draws the window.
- Slow frames that a long task of the page explains, and any window measured during a run, change no tier.
- **A freeze** (one task of 250 ms, a stall of 500 ms) steps down at once, at most every 5 s and never below lean, and returns after three good windows. Not during the start, a page change, a model load or a run.
- The panel's rate is read again when the window comes to rest on another panel (`createPanelWatch`). The FPS chip shows the reading and `Visual effects: tier (reason)`.
- The page sends its frames with the 5 s heartbeat (`droppedPct|tier|atMs`); the governor holds heavy GPU work by it ([section 16](#16-models-and-this-pc)). A report older than 30 s counts as no drops.

### What follows the PC and the window

| Input | What it changes |
| --- | --- |
| The page's tier | The pause after a shared poll (`POLL_SCALE`: 1, 1.5, 2; never the first run, a Refresh or `kernel.status`) and the network counter (4, 6, 10 s) |
| Window off screen | `system-monitor.cjs` stops sampling and takes one reading on return; frame clock and page animations stop; without an Auto session the page may be throttled (`electron/background-throttle.cjs`; it stays awake until the page reports its voice state) |
| Window visible, not focused | Decorative loops stop, the HUD is drawn 30 times a second, the character at most 20 |
| Priority | The kernel and engines below normal, the window above normal while in use (`electron/process-priority.cjs`). `electron/qos.cjs` takes the window, GPU, kernel, audio and foreground inference processes out of EcoQoS (Windows 11; `FRIDAY_QOS=0` off); wake, embedding and training keep the system's choice. The ear moves to normal while Auto listens |
| Kernel scans | The folder scan, re-index reads and the watch run in Windows background mode (`kernel/win_background.py`; `FRIDAY_BACKGROUND_IO=0` off), never the request path or voice |
| `app.getAppMetrics()` | One cache (`appMetricsCached`), because every call resets the average for all other readers |
| Microphone analyser | One reading at most every 12 ms, on the frame's own time |
| Network meter | 5 s up to 60 s while nothing changes, honours data saver; the 300 KB speed test once an hour |

**Graphics.** The switches stand in `electron/chromium-switches.cjs`. Electron draws through ANGLE and Direct3D 11 without a blanket switch; `FRIDAY_GPU_IGNORE_BLOCKLIST=1` is an opt-in behind the crash guard. After two driver faults within ten minutes FRIDAY restarts and draws in software once; the next start tries the card again, a clean session clears the strike, and a third strike within a day holds software drawing for that day. Doctor's "Try the graphics card again" clears it at once (`electron/system-health.cjs`, `gpu:retry`). On a hybrid laptop `force_high_performance_gpu` is set only when the last start was measured on the integrated chip beside a discrete card (`FRIDAY_GPU_PREFERENCE=default` leaves it out); the lasting Windows preference is written only by his press on "Use the fast graphics card for FRIDAY" (`electron/gpu-preference.cjs`). `gpu:status` reports adapter, backend and what is drawn in software.

### Rules for every new animation or effect

`core/__tests__/animation-guardrails.test.ts` scans `src/**/*.css`, `*.ts` and `*.tsx` against a list of today's use.

1. Animate `transform` and `opacity` only (scale, translate, rotate). Never animate width, height, top, left, right, bottom, margin, padding, `box-shadow`, `filter` or the radius of `backdrop-filter`: they cost layout or paint every frame. A progress bar is a full-width element scaled with `scaleX` from `origin-left`.
2. `will-change` only on an element that is animating right now, never on a static one, at most 12 rules in the stylesheet, and `will-change: auto` in the tiers that stop the animation. Each one holds a layer in graphics memory.
3. `backdrop-filter` only on a few large, static surfaces (sidebar, title strip, menus, dialogs, the chat panel), never on many small or scrolling items; the lean tier and the `no-gpu` class remove it (`frame-budget.test.ts` checks that every blur surface has a lean rule).
4. Every endless (`infinite`) animation must be paused when the window is not in use: add its class to the `html.friday-unfocused` block in `src/styles.css`. A loop of the HUD is stepped instead: add it to the `html[data-hud-rate]` blocks.
5. Prefer a CSS animation over a JavaScript loop. A JavaScript loop uses the shared frame clock (`onVisibleFrame`; `decorative` or `maxHz` for a ceiling), never its own `requestAnimationFrame`; one-shot focus or measure calls are fine and are in the list.
6. A canvas draws at device-appropriate resolution (the CSS size times a capped device pixel ratio, at most 2) and stops when hidden.
7. Add `contain: layout style` to an animated widget so its animation cannot invalidate the rest of the page.

**An exception** is recorded by adding the key the failing test prints to `ALLOW` (CSS) or `ALLOW_TSX` (components) in that test, with a one-line reason, in the same change as the effect. A stale entry fails too, so the list only shrinks.

- The circuit current is HTML pieces moved with `transform` (keyframe `friday-current`), never `stroke-dashoffset`. The active card's glow breathes on `.node-glow::after`. The bubble's hover halo is a `::after` that only fades.
- Only his wheel, touch and scroll keys hold the ambient light (`src/lib/friday/interaction-pause.ts`); a scroll made by code does not.
- Rows above the newest twelve of a long chat use `content-visibility: auto` with an overflow margin, so that the halo stays whole. A typed filter uses `useDeferredValue`.
- The colour and shadow transitions of buttons, links and fields stay as they are: an input cannot carry a pseudo-element.

### Research

- [Electron performance](https://www.electronjs.org/docs/latest/tutorial/performance) (2026-12-11, 2026-12-16): no synchronous files, child processes or IPC on the main process, CPU work elsewhere. ADOPT.
- [Preventing hangs](https://learn.microsoft.com/en-us/windows/win32/win7appqual/preventing-hangs-in-windows-applications) and [IsHungAppWindow](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-ishungappwindow) (2026-12-11): 5 s without messages is hung. ADOPT.
- [BrowserWindow](https://www.electronjs.org/docs/latest/api/browser-window): `show: false`, then `ready-to-show` with a background colour. ADOPT. [Compile cache](https://nodejs.org/api/module.html), switched on in the bootstrap. ADAPT.
- [Quality of service](https://learn.microsoft.com/en-us/windows/win32/procthread/quality-of-service) and [SetPriorityClass](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-setpriorityclass) (2026-12-16): a visible window gets high QoS, background files need the background mode besides the class. ADOPT.
- [`backgroundThrottling`](https://www.electronjs.org/docs/latest/api/structures/web-preferences): lifted at run time only while hidden and Auto mode is not listening. ADAPT. [`powerMonitor`](https://www.electronjs.org/docs/latest/api/power-monitor) has no thermal signal on Windows: battery and speed limit are the data. [`getAppMetrics`](https://www.electronjs.org/docs/latest/api/app) averages since the last call of anybody: one cache. ADOPT.
- [Command-line switches](https://www.electronjs.org/docs/latest/api/command-line-switches) without a Windows measurement: REJECT (`--js-flags`, a blanket `--ignore-gpu-blocklist`, `--enable-gpu-rasterization`, vsync flags for a frame cap), because a blocklisted card can crash the window and no gain is shown.
- [Animations guide](https://web.dev/articles/animations-guide) and [CSS containment](https://developer.mozilla.org/en-US/docs/Web/CSS/contain) (2026-12-20): `transform` and `opacity` only, containment on stage and cards. ADOPT. [Long Animation Frames](https://developer.chrome.com/docs/web-platform/long-animation-frames): a recorder for development. ADOPT later. No official source was found on Electron at 240 Hz.
- [Do not block the event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop) (2026-12-20). ADOPT.
- From memory, no page read (2026-12-12, 2026-12-15): a CSP hash for the splash's one script, a percent-encoded data URL, a software-drawing check before the first frame, a bounded walk that says `truncated`: ADOPT. Size and time as the test for a change: ADAPT. A native splash or one in its own process: REJECT, the hash and the compositor do the same. V8 bytecode caching through the preload: REJECT, it needs `sandbox: false`. `isInputPending` in the main process: REJECT, no gain measured.
- One bundled file for the main process was measured (131 to 147 ms against 48 to 54 ms warm): REJECT.

### Open

- **For the owner:** whether the glass blur should stay on battery. `friday-lite` still drops it, while the profile says the look stays.
- After a Windows measurement only: one long-lived PowerShell for the counters; removing the static `disable-renderer-backgrounding` switches; a GPU-slow verdict from `getAppMetrics`.
- Not built: lists drawn only as far as they are seen (beyond `content-visibility`), the vector index and the speech glue in a web worker. The memory store's embedding shares its threads with requests, so it is not put into background mode.
- UNVERIFIED on Windows: every effect above on a real GPU, the 240 Hz panel, a hybrid laptop and a small PC.

Tests in `core/__tests__/`: `perf-profile`, `perf-governor`, `frame-budget`, `perf-live-cadence`, `perf-live-wiring`, `hud-live-current`, `hud-layout`, `hud-motion`, `interaction-pause`, `runtime-guards`, `animation-guardrails`.

## 20. Program, data and build output

**Navigation.** Sidebar, companion and landing page share `src/lib/friday/navigation.ts`. The Capabilities group holds Agents, Skills, Tools, Plugins, Modules, Workflows, Automations and Connectors & MCP. Settings is in the footer only (`SETTINGS_NAV`). `/character` is a route without a row.

**Program and data.** The installed program lives in `<root>\App`; what the owner or FRIDAY makes lies beside it in the same root. `PATHS` in `electron/friday-contract.cjs` gives each place its class, and the importer, the update and the storage janitor read it, so an update replaces the program and nothing else. Where each download lands and what `inventory.json` records: [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md). Downloads made before a folder exists wait in `.friday-dev` and are moved in at the first launch (`electron/staged-assets.cjs`).

**The build.** `electron-builder.yml` packs `dist-desktop/**`, `electron/**`, `package.json` and `scripts/release-engine.cjs` into the asar and copies kernel, capability trees and scripts as `extraResources`. `scripts/electron-pack.cjs` gives the artifacts the public four-part version. The rest: [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md).

### Both-ways imports

Some modules are loaded with `import()` by one file and statically by another, so the dynamic edge cannot split a chunk. When nothing the module reaches imports the caller back, make it a plain static import. The rest stay lazy on purpose: `scripts/build-lazy-edges.cjs` folds only their `INEFFECTIVE_DYNAMIC_IMPORT` warnings into one line, and every other warning still prints. `core/__tests__/lazy-edges.test.ts` fails when a module becomes imported both ways without standing here and in that script.

| Why it stays lazy | Modules |
| --- | --- |
| A static import would close a cycle | `src/lib/friday/assistant-mode.ts`, `src/lib/friday/brain-engine.ts`, `src/lib/friday/brain/self-diagnosis.ts`, `src/lib/friday/doctor-engine.ts`, `src/lib/friday/flow-adapters.ts`, `src/lib/friday/models-engine.ts`, `src/lib/friday/wiring.ts`, `src/renderer/App.tsx` (the kernel notice in `desktop.ts` navigates through the router) |
| Memory stores, loaded when their task runs | `src/lib/friday/brain/vector-index.ts`, `src/lib/friday/self/memory-controls.ts` |
| Its constructor registers window listeners | `src/lib/friday/installer-engine.ts` |
| First chat or spoken turn that needs it | `src/lib/friday/brain/tool-router.ts`, `src/lib/friday/voice-engine/voice-tasks.ts` (a late result to be spoken) |
| First Multi turn (a table of about 40 KB) | `src/lib/friday/model-modes.ts` |
| Stop everything resolves it only when it runs | `src/lib/friday/desktop.ts`, `src/lib/friday/kernel-api.ts`, `src/lib/friday/terminal.ts` |
| A node of the flow chart is inspected | `src/lib/friday/brain/workflow-forge.ts`, `src/lib/friday/capabilities.ts`, `src/lib/friday/self/task-runners.ts`, `src/lib/friday/voice-stt.ts` |
| A Windows task asks for a workflow | `src/lib/friday/notifications.ts`, `src/lib/friday/self/autonomy.ts`, `src/lib/friday/self/governance.ts` |

These are imported both ways without a warning, because every static importer lies in a lazy route chunk:

| Loaded with | Modules |
| --- | --- |
| The first question about it | `src/lib/friday/update-store.ts`, `src/lib/friday/folder-health.ts`, `src/lib/friday/automations-host.ts`, `src/lib/friday/automations-awareness.ts`, `src/lib/friday/page-addresses.ts`, `src/lib/friday/collections.ts`, `src/lib/friday/prompt-library.ts`, `src/lib/friday/capability-packs.ts` |
| The first turn of its kind | `src/lib/friday/brain/agent-router.ts`, `src/lib/friday/brain/module-router.ts`, `src/lib/friday/brain/skill-router.ts`, `src/lib/friday/brain/workflow-router.ts`, `src/lib/friday/brain/collection-evidence.ts`, `src/lib/friday/brain/cognitive-baseline.ts` |
| Something ran, was proposed or is late | `src/lib/friday/brain/capability-results.ts`, `src/lib/friday/brain/tool-turn.ts`, `src/lib/friday/brain/tool-proposals.ts`, `src/lib/friday/brain/tool-forge.ts` |
| Something is managed or written | `src/lib/friday/brain/tool-manager.ts`, `src/lib/friday/brain/tool-forge-engine.ts`, `src/lib/friday/brain/workflow-tools.ts` |
| The HUD's facts, once the start is over | `src/lib/friday/personal-desk.ts`, `src/lib/friday/self/agent-run-store.ts` |
| Auto warms the first spoken turn | `src/lib/friday/brain/core-brain.ts` |
| A rule is applied or learned for good | `src/lib/friday/brain/rule-match.ts`, `src/lib/friday/brain/rule-book.ts` |
| A workflow runs, is scheduled or is drawn | `src/lib/friday/brain/workflow-engine.ts`, `src/lib/friday/self/workflow-schedule.ts`, `src/lib/friday/flow-workflow.ts`, `src/lib/friday/flow-diagram.ts` |
| After the first paint, or a press | `src/components/friday/PermissionsPanel.tsx`, `src/components/friday/settings/VoiceAudioPickers.tsx`, `src/components/friday/settings/VoiceModePicker.tsx`, `src/components/friday/settings/voice/TurnTestCard.tsx`, `src/lib/friday/ask.ts`, `src/lib/friday/self/bank-history.ts`, `src/lib/friday/github-updates.ts`, `src/lib/friday/hub-engine.ts`, `src/lib/friday/learn-from-me.ts` |
| To keep the installer engine out of a cycle | `src/lib/friday/installer-awareness.ts` |
| The first spoken alert, the voice mode | `src/lib/friday/voice-library.ts`, `src/lib/friday/voice-tone.ts` |

## 21. Every folder and file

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
| `config/cloud-models.json` | what follows a cloud model a vendor shut down, and the order of the free cloud models | Comes with FRIDAY |  |  |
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
| `config/model-runners.json` | which program runs an added or downloaded model | Comes with FRIDAY |  |  |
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
| `models/chat/` | chat models for llama.cpp, the main runner | Downloaded |  | `electron/chat-files.cjs` |
| `models/friday-core/` | FRIDAY's own language model | Downloaded |  | `electron/friday-core.cjs` |
| `models/huggingface/` | models from Hugging Face | Downloaded |  | `electron/hf-runner.cjs` |
| `models/local/` | models you imported | Downloaded | made | `electron/import-classify.cjs` |
| `models/manifests/` | facts of the models you imported | Downloaded | made | `electron/import-classify.cjs` |
| `models/ollama/` | models of Ollama that FRIDAY downloads | Downloaded |  | `electron/tool-places.cjs` |
| `models/voice-designer/` | the model that makes new voices | Downloaded |  | `electron/voice-designer.cjs` |
| `runtime/` | Python, engines and tools of FRIDAY | Installed on this PC | made | `electron/friday-paths.cjs` |
| `runtime/.venv.*` | an environment while it is changed for a new one | Installed on this PC |  |  |
| `runtime/.venv/` | the Python environment of the service | Installed on this PC |  | `scripts/setup-python.cjs` |
| `runtime/browsers/` | the browser for web tasks | Installed on this PC |  |  |
| `runtime/engines/` | engines: llama.cpp, pictures, FFmpeg | Installed on this PC | made | `electron/engine-install.cjs` |
| `runtime/FRIDAY_Python/` | the Python all environments are built on | Installed on this PC |  | `electron/toolchain.cjs` |
| `runtime/FRIDAY_Voice_Designer/` | the kit that makes new voices | Installed on this PC |  | `electron/voice-designer.cjs` |
| `runtime/Hugging_Face_runner/` | runner for models of Hugging Face | Installed on this PC |  | `electron/hf-runner.cjs` |
| `runtime/installers/` | installers and packages that were fetched | Installed on this PC |  | `electron/engine-install.cjs` |
| `runtime/llama/` | what llama.cpp is told and what it could run | Installed on this PC |  | `electron/llama-service.cjs` |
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
