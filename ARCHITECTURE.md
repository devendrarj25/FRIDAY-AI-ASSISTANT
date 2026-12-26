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

**Contents:** [1. Layers](#1-layers) · [2. IPC](#2-ipc) · [3. Kernel surface](#3-kernel-surface) · [4. Intelligence](#4-intelligence) · [5. Navigation](#5-navigation) · [5a. Program and data](#5a-program-and-data) · [6. Build output](#6-build-output) · [7. Repository tree](#7-repository-tree)

## 1. Layers

| Layer | Path | Job |
| --- | --- | --- |
| Renderer | `src/` | React 19 UI, TanStack Router, chat/voice/settings |
| Preload | `electron/preload.cjs` | Allowlisted `window.friday` via `contextBridge` |
| Main | `electron/` | Windows, IPC handlers, models, updater, toolchains |
| Kernel | `kernel/` | FastAPI on loopback (`kernel/main.py`), WebSocket `/bridge` |
| Contracts / tests | `core/` | Vitest suite and typed contracts — not inside the EXE |
| Scripts | `scripts/` | Setup, pack, docs engine, release engine |

Stack as of 2026-12-15, from `package.json`, `kernel/requirements.txt` and `config/toolchain-versions.json`. Those files are the authority and this sentence is a snapshot: the newest stable is read from the official source at run time, and only `config/version-caps.json` holds anything back. Electron 45, React 19, TanStack Router 1.171, Vite 8, Tailwind 4, TypeScript 7 as the type checker (ESLint uses the TypeScript 6 API), Vitest 5, Node 26, Python chosen by `scripts/python-fit.cjs` (3.14 today), FastAPI, uvicorn, httpx, pydantic 2, PyYAML. Voice packages `faster-whisper`, `av` and `edge-tts` are in `kernel/requirements.txt`. Optional extras (numpy, chromadb, pywin32, …) are in `kernel/requirements-capabilities.txt`.

## 2. IPC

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

## 3. Kernel surface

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

## 4. Intelligence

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

### Tools: toolkits, one enable store, one gate

The `tools/` tree holds 81 toolkits (757 actions), each a `tool.json` (schema 2) with an `actions` map; the 178 old single-tool ids are aliases (`toolkit#action` with a preset). `electron/capabilities.cjs` keeps one enable store (`<workspace>/config/capabilities.json`, keys `T` and `T#action`) and reads each action's state and effective tier (max of its declared tier and the kernel's `RISK` tier, exec until the kernel reports). `electron/tools.cjs` `resolveAction` is the one resolver; `electron/main.cjs` `invokeCatalogTool` weighs the resolved action in `gateToolCall` (the overlay, the owner's rules across the action, its toolkit and its old ids, the autonomy dial, Stop everything, the ask with its timeout, a re-check after Allow) and runs exactly that action with those arguments. A kernel-backed action goes through `authorizeToolCall` and kernel `tool.exec` with a signed token; no other path reaches the kernel's tools. Main pushes the derived switches to the kernel with `tool.sync_state` (main-only, at kernel ready and 500 ms after a change), so `describe`, `shortlist`, `model_schemas`, `tool.exec`, the planner and model tool calls honour an off. Tool output is untrusted data in the brain (`untrustedKinds` has `tool`), and a sensitive action's output never reaches a model. Detail and tests: [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md) section 3.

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

## 5. Navigation

Sidebar, companion, and landing path share `src/lib/friday/navigation.ts`. Settings is footer-only (`SETTINGS_NAV`). `/character` exists as `src/routes/character.tsx` and is not a sidebar row.

## 5a. Program and data

The installed program lives in `<root>\App`; everything the owner or FRIDAY creates sits beside it in the same root. `OWNERSHIP` in `electron/friday-contract.cjs` names each folder as program, shared or data, and the importer, the update safety net and the storage janitor all read it, so an update can replace the program and nothing else. Where each download lands (models, speech weights, Python libraries, tools FRIDAY unpacks, system installs) and what `<root>\inventory.json` records is in [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md). Downloads made before a folder exists are staged in `.friday-dev` and moved in on first launch by `electron/staged-assets.cjs`.

## 6. Build output

`electron-builder.yml` packs `dist-desktop/**`, `electron/**`, `package.json`, `scripts/release-engine.cjs` into the asar, and copies kernel + capability trees + scripts as `extraResources`. Artifact names are overridden to the public four-part version by `scripts/electron-pack.cjs`.

### Both-ways imports

The renderer build (`vite.electron.config.ts`) used to print one long `INEFFECTIVE_DYNAMIC_IMPORT` block per module that some file loads with `import()` while the always-loaded shell also imports it statically (the dynamic edge cannot split a chunk). The count was 16 on the 2026-12-06 tree; the imports date from 2026-11-27, so it is the normal state of this tree, not a regression. A module became a plain static import when nothing it reaches imports the caller back (`src/lib/friday/self/governance.ts` in `browser-engine.ts`, `src/lib/friday/sandbox-awareness.ts` in `sandbox-agent.ts`). The rest stay lazy on purpose, and `scripts/build-lazy-edges.cjs` folds only their warning into one line, `N modules are imported both ways on purpose (cycle-safe lazy edges)`. Every other module with the same code, and every other warning or error, still prints in full.

- Import cycle if made static: `src/lib/friday/assistant-mode.ts`, `src/lib/friday/brain-engine.ts`, `src/lib/friday/brain/self-diagnosis.ts`, `src/lib/friday/doctor-engine.ts`, `src/lib/friday/flow-adapters.ts`, `src/lib/friday/models-engine.ts` (the voice repair in `assistant-mode.ts` loads the model store only when the voice weights step runs; `assistant-mode.ts` itself sits in an import cycle), `src/lib/friday/wiring.ts`, `src/renderer/App.tsx` (the Repair button of the kernel-recover toast in `src/lib/friday/desktop.ts` navigates through the router in memory, and the shell imports `desktop.ts`).
- Memory stores loaded when their task runs: `src/lib/friday/brain/vector-index.ts` (`brain/memory-recall.ts` queries it only when a recall runs, and the index imports the memory engine that imports recall) and `src/lib/friday/self/memory-controls.ts` (the Markdown mirror task in `self/background-tasks.ts` loads it when the task fires; the controls import the memory engine, which starts those tasks).
- The constructor registers `window` listeners, so it must not run at import: `src/lib/friday/installer-engine.ts`.
- Loaded by a chat or spoken turn on first use: `src/lib/friday/brain/tool-router.ts` (per-action scoring, argument reading and the live-fact lane); `core-brain.ts` reaches it through `import()`, while the Flow chart and the Brain internals panel import it statically.
- Loaded when the first Multi turn or Multi pick needs it, to keep the first screen small (the selection-mode role table is about 40 KB of source): `src/lib/friday/model-modes.ts`, imported statically by the Models page and loaded with `import()` by `brain-engine.ts` and `models-engine.ts`.
- Lazy by design: the Stop-everything path in `src/lib/friday/self/autonomy.ts` resolves `src/lib/friday/desktop.ts`, `src/lib/friday/kernel-api.ts` and `src/lib/friday/terminal.ts` only when it runs, and the Flow chart registry in `src/lib/friday/flow-chart.ts` resolves `src/lib/friday/brain/workflow-forge.ts`, `src/lib/friday/capabilities.ts`, `src/lib/friday/self/task-runners.ts` and `src/lib/friday/voice-stt.ts` only when a node is inspected. `src/lib/friday/self/workflow-launch.ts` resolves `src/lib/friday/notifications.ts`, `src/lib/friday/self/autonomy.ts` and `src/lib/friday/self/governance.ts` only when a Windows task asked for a workflow, and `brain-engine.ts` resolves `src/lib/friday/voice-engine/voice-tasks.ts` when a late tool result has to be spoken.
- Imported both ways with no build warning today (every static importer is in a lazy route chunk): `src/lib/friday/ask.ts` (the notification panel loads it on the first Explain), `src/lib/friday/brain/agent-router.ts`, `src/lib/friday/brain/module-router.ts`, `src/lib/friday/brain/skill-router.ts` and `src/lib/friday/brain/workflow-router.ts` (`core-brain.ts` loads the router of a kind with the first turn that asks it; the Flow chart and the Brain internals panel import them), `src/lib/friday/brain/capability-results.ts` (`core-brain.ts` loads it when something ran; the manager imports it), `src/lib/friday/brain/tool-forge-engine.ts` (loaded when the first tool is written; the forge of the other kinds imports its parts), `src/lib/friday/brain/tool-proposals.ts` and `src/lib/friday/brain/tool-turn.ts` (`brain-engine.ts` and `core-brain.ts` load them when a tool is proposed or has run; the lazily loaded tool files import them), `src/lib/friday/brain/cognitive-baseline.ts`, `src/lib/friday/brain/tool-forge.ts` (`core-brain.ts` loads it to name a tool that is late), `src/lib/friday/brain/workflow-tools.ts` (`workflow-forge.ts` loads it to check a tool step; the run engine, itself loaded on the first run, imports it) and `src/lib/friday/self/workflow-schedule.ts` (`tool-manager.ts` loads it when a workflow is scheduled; the trigger watch, loaded after the first paint, imports it), `src/lib/friday/flow-diagram.ts`, `src/lib/friday/flow-workflow.ts` (`flow-diagram.ts` loads it with the first drawing that becomes a workflow; the Workflows page and Flow Studio import it), `src/lib/friday/github-updates.ts`, `src/lib/friday/installer-awareness.ts` (it imports `installer-engine.ts` statically, so the engine loads it with `import()` to register the root index without a cycle, and the voice mode loads it to follow `installer:catalog-changed`; the build gives it its own chunk), `src/lib/friday/voice-library.ts` (the first spoken alert loads it), `src/lib/friday/voice-tone.ts`.

`core/__tests__/lazy-edges.test.ts` scans the sources and fails when a module becomes imported both ways without being listed here and in the script, so a new ineffective dynamic import is a decision, not noise.

## 7. Repository tree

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
├── core/                        Vitest contracts (__tests__/) — not shipped in the EXE
├── agents/ skills/ tools/ plugins/ modules/ workflows/   capability trees (extra resources)
├── config/                      version identity, toolchain choices, version-caps.json, kernel.yaml, project-structure.json
├── scripts/                     setup, pack pipeline, docs engine, release engine, git-hooks/
├── builder/ installer/ updater/ build manager, NSIS installer and uninstall plan, update channel
├── docs/                        registered documentation set (index: docs/README.md)
├── memory/ database/ brain-data/ conversations/ backup/     local store layout (.gitkeep only)
├── models/ system/ resources/ public/                        model assets, system files, icons, wake word
├── testing/ debug/ temporary/ releases/                      fixtures, scratch layout, published notes
└── .github/                     eleven workflows, four composite actions, CODEOWNERS, templates
```

The same folders are declared in `config/project-structure.json` (generated from `electron/friday-contract.cjs` `SOURCE_LAYOUT`) and checked by `npm run arrange:check`. Build output (`dist-desktop/`, `release/`, `.cache/`) and the local environments (`node_modules/`, `.venv/`) are ignored by Git.
