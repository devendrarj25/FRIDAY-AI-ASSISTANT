# FRIDAY — Project State

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

FRIDAY is a private, local-first Windows desktop assistant: Electron and React in the app, a Python FastAPI kernel on this PC (currently version 1.3.5.7), owned by **Devendra Singh Meena** (`devendrarj25`). Official repository: https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT.

**Purpose.** The live briefing every session reads second, after [AGENTS.md](AGENTS.md): what FRIDAY is today, which decisions look like bugs but are not, what the owner has run on his PC, what is unverified, which gaps are open, and what comes next. It is not a diary. How a thing works stands in its owning document ([docs/README.md](docs/README.md) lists them), the evidence in [AUDIT.md](AUDIT.md), the published history in [CHANGELOG.md](CHANGELOG.md), the map of the code in [ARCHITECTURE.md](ARCHITECTURE.md).

**What to read.** The Snapshot and all of Deliberate design decisions, for every task. Of the rest, your area: it has the same heading under Known gaps and under Next priorities.

**How it is kept.**

- Every task updates it in the same change ([AGENTS.md](AGENTS.md), Session record). It stays short: one fact, one place, one or two lines, and a link to the owning document for the detail.
- An entry says how it IS. No round, no log reading, no "fixed on that day": Git and the changelog hold that. A gap that is closed is taken out, not marked.
- **Known gaps** hold limits and faults of what exists. **Next priorities** hold what is not built. An idea or a gap stands in one of them, never in both.
- "Unverified" is said once for each area, under Not run, therefore unverified. Nothing is recorded as working unless a test, a build, or a manual check ran; Linux evidence is never Windows verification.
- The version cells, the worked bump example, and the six disk counts are rewritten by the release engine and `npm run docs:sync`. Do not edit those numbers by hand.

**Contents**

- [Snapshot](#snapshot)
- [Architecture](#architecture)
- [Capability counts (this checkout)](#capability-counts-this-checkout)
- [GitHub automation](#github-automation)
- [Deliberate design decisions](#deliberate-design-decisions): [Rulebook, look and identity](#rulebook-look-and-identity) · [Safety, privacy, money and autonomy](#safety-privacy-money-and-autonomy) · [Capabilities and tools](#capabilities-and-tools) · [Install, update, data and versions](#install-update-data-and-versions) · [Setup, models and toolchain](#setup-models-and-toolchain) · [Voice](#voice) · [Runtime behaviour and the app](#runtime-behaviour-and-the-app)
- [Verification status](#verification-status): [Last finished checks](#last-finished-checks) · [Verified on the owner's Windows PC](#verified-on-the-owners-windows-pc) · [Not run, therefore unverified](#not-run-therefore-unverified)
- [Known gaps](#known-gaps): [Setup](#setup-doctor-build-and-packaging) · [Install and update](#install-update-uninstall-and-data-safety) · [Models](#models-routing-hardware-and-providers) · [Voice](#voice-listening-speaking-and-language) · [Brain](#brain-memory-recall-context-agents-and-autonomy) · [Tools and capabilities](#tools-skills-agents-and-other-capabilities) · [App UI](#app-ui-pages-settings-and-look) · [Security](#security-privacy-and-safety) · [GitHub](#github-actions-release-and-merge-flow) · [Tests and documents](#tests-evidence-and-documents)
- [Next priorities](#next-priorities): [Start here](#start-here-what-only-the-owner-can-unblock) · [Setup](#setup-doctor-build-and-packaging-1) · [Install and update](#install-update-uninstall-and-data-safety-1) · [Models](#models-routing-hardware-and-providers-1) · [Voice](#voice-listening-speaking-and-language-1) · [Brain](#brain-memory-recall-context-agents-and-autonomy-1) · [Tools and capabilities](#tools-skills-agents-and-other-capabilities-1) · [App UI](#app-ui-pages-settings-and-look-1) · [Security](#security-privacy-and-safety-1) · [GitHub](#github-actions-release-and-merge-flow-1) · [Tests and documents](#tests-evidence-and-documents-1)
- [Coming back after a gap](#coming-back-after-a-gap)

## Snapshot

| Item | Live value |
| --- | --- |
| Public version | `1.3.5.7` (`config/friday-version.json`), published as GitHub release `v1.3.5.7` (Setup, Portable, `friday-update.json`, `latest.yml`, `SHA256SUMS.txt`, `friday-bundle.json`, `CHANGELOG.md`) |
| npm encoding | `1.3.5` (`package.json`), never compared as an update identity |
| Epoch | 2 / `friday-2` |
| Next public revision | `1.3.5.8`, not bumped until the owner asks |
| Work in hand | Branch `upgrade/live-voice-models-and-hud`: her own live voice with captions in step, one graphic and one window for Chat and Voice, llama.cpp as the main runner, one model plan for every PC, one Models section. No hosted run has seen it yet |
| Supported PC | Windows 11 (build 22000, every edition), 8 GB of RAM, no graphics card needed. Planning counts at most 64 GB |
| The owner's PC | Windows 11, i7-10870H, RTX 2060 6 GB, 15.8 GB of RAM, a 240 Hz panel. Chat tier `gpu-6`: `gemma4:e4b-it-qat` speaks and writes on the card, `qwen3.5:9b` does the hard work split over card and RAM, the ears and her voice run on the processor |

What each part is, and which document owns it:

| Part | Today | Owner |
| --- | --- | --- |
| FRIDAY folder | Any name, any place. `PATHS` in `electron/friday-contract.cjs` gives every place one class; setup, update, backup, packing, uninstall and the Folders page read it. FRIDAY checks, repairs and tidies her own files there and by chat; a line that only mentions or forbids it starts nothing | [Storage contract](docs/FRIDAY_STORAGE_CONTRACT.md) 2 to 4 |
| Capabilities | Skills, agents, tools, plugins, modules and workflows share one table of kinds (`electron/capability-kinds.cjs`), one life cycle, one gate, one run log and one page kit | [ARCHITECTURE.md](ARCHITECTURE.md), [Features](docs/FRIDAY_FEATURES.md) |
| Setup, Doctor, build | Setup has 11 steps, Doctor 10, the build 13 phases. `build:win` runs setup, one `doctor --once`, then the build. Setup downloads chat models by the PC's tier, voice, tools and training kits, never the FRIDAY Core weights. Chat models are GGUF files for llama.cpp in `models/chat` | [INSTALL.md](INSTALL.md), [Build and release](docs/FRIDAY_BUILD_AND_RELEASE.md) |
| Models | One router: `electron/model-router.cjs` chooses after both firewalls, `kernel/router.py` executes and checks again. llama.cpp is the main runner, then Ollama, then the ONNX runner, then the Hugging Face runner. `/models` has five tabs and six selection modes, for Chat and for Voice each | [Providers and secrets](docs/FRIDAY_PROVIDERS_AND_SECRETS.md), [Features](docs/FRIDAY_FEATURES.md) |
| FRIDAY Core | FRIDAY's own trained brain on llama.cpp, from its own upstream, on demand. Off by default until the owner's A/B gate passes | [Build and release](docs/FRIDAY_BUILD_AND_RELEASE.md), [Features](docs/FRIDAY_FEATURES.md) |
| Voice | Auto mode is the only session that listens; outside it she speaks only on a press of Sunao. FRIDAY Voice Live speaks (Supertonic 3 when it cannot), faster-whisper, the Hindi ear and the streaming ear (where the PC is quick enough) listen. The barge-in ladder and Live conversation are off | [Voice engine](docs/FRIDAY_VOICE_ENGINE.md) |
| Updates | In the app, `npm run update:app` for the installed app, `npm run update:root` for the folder (with or without `.git`) | [Build and release](docs/FRIDAY_BUILD_AND_RELEASE.md) |

## Architecture

Renderer `src/` → preload allowlist `electron/preload.cjs` → main process `electron/` → kernel `kernel/main.py`. Chat and voice call `routeRequest` in `electron/model-router.cjs`; `kernel/router.py` executes the ids that call chose. Start, hide, restart and exit go through `electron/app-lifecycle.cjs`. Navigation is `src/lib/friday/navigation.ts`: 29 sidebar paths in four groups (Core, Capabilities, Connectivity, Operations), Settings in the footer; `/character` and `/workflow-visual` are not sidebar rows. `core/` holds Vitest contracts only.

IPC calls have one budget table: a quick call waits 30 s, a long job has no total deadline, a stream ends after 120 s without output. The error names the budget and starts no retry and no model fallback by itself.

Build output and run state (`release/`, `dist-desktop/`, `.venv/`, `.friday-dev/`, `.friday-readiness-root/`, `node_modules/`) are ignored by Git and not packed. Layers, map and tree: [ARCHITECTURE.md](ARCHITECTURE.md).

## Capability counts (this checkout)

| Kind | Count | How counted |
| --- | --- | --- |
| Skills | 96 `skill.json` + 9 builtins | disk + `electron/skills.cjs` `BUILTIN` |
| Tools | 83 `tool.json` toolkits, 767 actions, 178 old ids kept as aliases | disk |
| Agents | 30 `manifest.json` | `agents/` |
| Plugins | 29 `plugin.json` | disk |
| Workflows | 56 `workflow.json` | disk |
| Modules | 17 `manifest.json` | disk |
| Connectors | 113 | `electron/connectors.cjs` `CONNECTORS` |
| Kernel tools | 80 | `kernel/tools.py` `RISK` |
| Cloud providers | 21, and one OpenAI-compatible endpoint of the owner's | `electron/models.cjs` `CLOUD` |
| Local engines | llama.cpp, Ollama, the ONNX runner, the Hugging Face runner, LM Studio, vLLM, LocalAI, Jan, KoboldCpp and GPT4All (MLX-LM on macOS only) | `LOCAL_ENGINES` in `electron/models.cjs`, and Ollama |
| Workflows (GitHub) | 11 YAML files | `.github/workflows` |
| `FOLDERS` | 40 | `electron/friday-contract.cjs` |

`npm run arrange:check` declares 120 layout folders. That number is the arrange contract, not `FOLDERS`.

## GitHub automation

Eleven workflow files and four composite actions (`checkout`, `friday-node`, `python`, `friday-build`). Triggers, jobs and guarantees: [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md). The last run of each workflow: [AUDIT.md](AUDIT.md), section 4.

- The owner starts by hand what is started by hand and merges the work pull requests; schedules, pull requests and the two bots start the rest; an agent never does either ([AGENTS.md](AGENTS.md), Actions, pull, and merge).
- GitHub workflows may be changed with care, and no second yes is asked, when the task's own work needs it. A tidy is never a need. They are verified and hash-locked; the same change records the new hashes with `node scripts/workflow-lock.cjs --write`.
- PR Validation run 683 (2026-12-26, the head pull request 118 was merged with) is green in every job, the Windows jobs included: every test shard, the kernel, the EXE build, install, uninstall, the app update and the folder update ([AUDIT.md](AUDIT.md) section 4; the newest run: `npm run pr:status`). FRIDAY Release and FRIDAY Test Build ran green when 1.3.5.7 was published. The next scheduled Security Scan has to confirm the repair of its last red run.
- Two behaviours that are no fault. A pull request merged seconds after it is marked ready finds a head `main` already holds: the step "Branch contains the current main" then passes with a notice, and still fails a branch that is really behind. Wait for the run to finish and merge through Safe Merge.

## Deliberate design decisions

These look like bugs. They are not. They are binding: never silently revert, fix or override one. A change needs the owner's words ([AGENTS.md](AGENTS.md), Ask the owner first).

### Rulebook, look and identity

- **Publisher identity is locked** (`scripts/identity.cjs`, `lockedIdentityFields`). The public id is the owner's name and `devendrarj25`; a package carries no email, phone number or street address. The locked name of the installer and in Apps & Features is `FRIDAY — Personal AI Assistant`; the tagline at the top of this file is for descriptive surfaces (README, package description, boot screen, page metadata).
- **The look is FRIDAY Glass**: rounded translucent glass over three soft ambient lights, capsule controls, iOS-style bubbles, defined once in `src/styles.css` and `src/components/friday/ui.tsx`. Neon glow removes glow shadows only; only the Blur effect setting and GPU rendering off switch blur off. Classic stays selectable and adds no CSS of its own. The Flow Studio canvas uses canvas tokens on the same theme.
- **The look and `AGENTS.md` change only on the owner's words in that message.** `config/agents-lock.json` pins the rulebook and is always on. The CMD chain, the update flow and the workflows with their composite actions are hash-locked by his order after his passing runs (`config/cmd-chain-lock.json`, `config/update-flow-lock.json`, `config/workflow-lock.json`, all `enforced: true`) and change only on a need, with the new hashes in the same change. What each lock covers: [ARCHITECTURE.md](ARCHITECTURE.md) section 6.
- **No lock stops the repository's own automation.** No lock lists a dependency manifest, a lockfile, a version file, a release note or a generated document (`core/__tests__/workflow-lock.test.ts`).
- **No control is removed by a redesign.** `core/__tests__/ui-control-parity.test.ts` holds the labels; only a reviewed rename replaces one.
- **One feature, one implementation** (`config/project-structure.json`). No second pack or installer, and `build:win` is not wrapped for Linux.
- **The merge engine still trusts `dev/` heads,** only so that an already open branch can finish. New work never uses that prefix.
- `PROTECTED_POLICY_FILES` in `src/lib/friday/self/governance.ts` are off-limits to FRIDAY's own self-development at every dial.

### Safety, privacy, money and autonomy

- **Autonomy is the owner's dial** (Ask every time, Balanced, Full). A fresh install stays Balanced and `automation.auto_approve_exec` is `false` in `config/kernel.yaml`. Full runs without a question for each action, on purpose also over `pcControlApproval` and `installApproval`, which are on by default. Stop everything always halts; while it is on, only an unload, an engine stop or a service stop may still run, behind the dial.
- **A retry that may already have had an effect asks him on every dial, Full included** (a dead idempotency key); Deny ends the graph. A repeated idempotency key returns the existing task in any state.
- **Privacy firewall.** SENSITIVE is a hard stop. Other content may go to a provider he connected. Privacy mode keeps speech recognition on this PC and sends no turn to a cloud model. Strict privacy is off by default.
- **Billing firewall.** No silent paid spend. An unknown-cost model is no automatic route unless it has `spendCapUsd`. Official free evidence is usable before a live probe; he may mark an unverified cloud model free himself. A key alone opens no paid ear: OpenAI and Groq speech need paid access on, a spend limit and quotas above zero.
- **The spending cap** (Models, Limits: dollars a day and a month, by this PC's clock) stops paid calls in the main process and in the kernel. Empty is no cap, 0 stops every paid call. While a cap is set, whatever has no readable price is refused, because an unknown cost is never counted as 0.
- **A Groq key counts as free only after he marks it as the free plan,** because a test request could be billed. A header that shows a billed plan overrides the mark.
- **Pricing knowledge fails closed on no proof, not on age** (`electron/model-access.cjs`). A model an official source proved free stays free on the last good table, flagged `cached <age>`; one without proof is "unknown", never silently free. Sources are read again at start, every 24 hours, after sleep and on Refresh now; a failed read keeps the last table.
- **Screen text, files, web pages and tool output are data, never instructions.** A credential, a payment, a captcha and a secure-desktop prompt go to the owner. Heard speech runs no tool by itself.
- **Chromium's `media` permission is allowed,** so that Windows can show its own privacy question. It does not skip that question.
- **The kernel's own `RISK` table is not lowered by an action's tier:** an action counts as the higher of the two.
- **A user secret is kept once** in Electron `safeStorage`. The GitHub ETag cache is not written to disk (REJECT, 2026-10-31): its bodies are authenticated answers and would lie there unencrypted.

### Capabilities and tools

- **Tools are switched per action.** Safe actions are on. Write actions are on and ask before each run, except at Full. Exec actions are off until he turns them on, and then still ask. Sensitive ones (`browser-pilot#cookie_dump`, `secrets-vault#get_value`, `private-files#otp_code`, `network-doctor#port_check`, `shell#cmd`, `shell#powershell`, `shell#workspace`, `git-code#push`, `git-code#merge`, `github#pr_merge`, `github#run_workflow`, `task-scheduler#create`, `devices-hub#android_input`, every Desktop Control input) are off, have only their own switch, and their output never reaches a model. Bulk turn-on and the marketplace never turn on an off-by-default or sensitive action.
- **What a model may start.** A write action it asks for is shown with a Run button, an exec one is not shown. Playback commands and ending a share are safe and on, but a model never starts them. FRIDAY never sends a message, pays or trades by herself: she opens it ready. A result from his books never goes to a model.
- **A repeated failure pauses only the automatic use of an action,** never his own Run. `restart_explorer` and work setups count as PC control. The local share is plain HTTP on one private address and off by default.
- **An added item runs only when `config/security/capability-trust.json` names the exact hash of its files.** Put in by hand it is untested, changed on disk it is changed, with nothing to run it is a draft: all three are off. After a passed check only what reads turns on by itself; a Python tool is always exec. One exception: an item that was there and on when this version was put over an earlier FRIDAY stays on, by his word and not as tested (row `here`, `adoptTrust` in `electron/capabilities.cjs`).
- **Without the trust record and its backup every added item is off,** because nothing then proves what he allowed. His files stay.
- **Work nobody watches opens no question** (a schedule, an event, a plugin's event). It reads; a change waits for him, except the file or setting changes a plugin named when he switched it on. Those never cover a program, PC control or an action set to ask.
- **All shipped workflows and modules are off** until he switches them on. An agent looks first and shows its list; a yes covers that list in that run.
- **A message from a phone, a page or a transcript is answered and changes nothing** at any dial; only an order whose exact words he confirmed may. Approvals marked risky are decided on the PC.
- **A rule in the rule book never gives a permission.** FRIDAY does not switch the microphone, notifications or the dial from a sentence; she says where the control is.
- **Old ids keep his choices.** The old id of a folded item keeps his on or off, and a "never" or "ask" on it makes the new item ask. A workflow he only started himself does not begin to start by itself.
- **Installed is not loaded.** No plugin, tool, MCP server, module or local model starts at boot or because it is installed. It starts on first use and stops after its idle time (`config/capability-ttl.json`). A flat boot with a huge library is intended.
- Connectors publish on the companion `live` object (`knownConnectors()`), not as `capabilityRegistry` rows.

### Install, update, data and versions

- **One table decides whose every place is, and his files are not moved** (`PATHS`, `electron/friday-contract.cjs`). `config/` stays mixed on disk and his top folders stay where they are, because the installer, the service, the scripts and 1.3.5.7 name them there. A name no row lists is his. Nothing that ships lies in a folder of his (`OWNER_SEGMENTS`, `core/__tests__/owner-folders.test.ts`); every old id works through `FORMER_HOMES`, and files an update leaves in the old places are passed by, never packed or deleted.
- **No empty folder has a placeholder in Git;** setup makes them.
- **FRIDAY tidies her left-overs only after his yes,** into `backup/tidy-<time>`, and never deletes. She does not look for doubles in `models/`, `runtime/` and `projects/`.
- **The folder CMD runs in is the root** and wins over any saved pointer; only `FRIDAY_WORKSPACE_ROOT` and `FRIDAY_USE_CMD_FOLDER=0` keep another. Any folder name works.
- **Setup is per user** (`perMachine: false`, `allowElevation: false`, `/allusers` refused), unsigned by default (`signExecutable: false`), and `nsis.deleteAppDataOnUninstall` is `false`.
- **Accepted risk.** In a root that a legacy upgrade adopted (`AdoptedRoot` set), a folder of his own named like one of FRIDAY's eight data folders is erased by "Delete all FRIDAY data". Foreign files and other folders stay.
- **FRIDAY Test is a second app** (`dev.friday.desk.test`). Its profile (`profiles\test`) survives every Test uninstall and update and also Delete all. Its environment stays in `<root>\TestApp\runtime`: sharing it would let a failed Test repair delete the real one.
- **A channel switch, a TEST build and a release without a checksum** are confirmed only by a native FRIDAY dialog, never by a page flag. No dialog means no.
- **What Ollama, Playwright and Hugging Face fetch for FRIDAY goes into the root** (`electron/tool-places.cjs`). What is elsewhere on the PC is used there, never moved, never fetched twice and never removed by "erase all". An Ollama that starts itself at sign-in keeps its own store, even an empty one. A variable he set wins.
- **A chat model is one file on the disk.** It lies in `models/chat/<name>` and gets a second name (a hard link) in Ollama's store when both are on one drive, so either runner can serve it; it is never copied. On another drive Ollama does without. A model that already lies in Ollama's store is read in place. When Ollama already holds the best chat model's base, setup marks FRIDAY Core Pro `skipped-by-plan`.
- **The Chroma cache repair and the model download share one lock** in `kernel/memory.py`; the repair skips while a download writes, so it never clears a folder in the middle of an unpack.
- **The Python environment is not kept on an update;** the offline wheelhouse rebuilds it. The wheelhouse keeps cp312, cp313 and cp314.
- **The version moves only in `config/friday-version.json`, and only when he asks.** From public `1.3.5.7`, patch is `1.3.5.8`, minor is `1.3.6.7`, major is `1.4.5.7`, and extreme is `2.3.5.7`. Each level moves only its own counter. `release_type` auto chooses patch, minor or major, never extreme; with `mode` auto it invents no number. A stable git tag and a GitHub release both consume a number, and `mode` rebuild is the only path that replaces assets. Policy: [VERSIONING.md](VERSIONING.md).
- **No minimum release age for npm packages** (his "latest everything"). A hijacked release of a tool would be installable on the next run; the digest and signature checks are the guard.

### Setup, models and toolchain

- **The order of the runners is his** (2026-12-27): llama.cpp is the main and default one, on by default; then Ollama, then the ONNX runtime, then the Hugging Face runner, each for what the one before cannot run (`config/model-runners.json`, `config/runner-matrix.json`).
  - One name for a model, whoever serves it: an id `ollama:<tag>` answered by llama.cpp is no fault, and it stays usable while Ollama is closed.
  - When llama.cpp cannot answer, Ollama takes the same turn, before the first word and never after it. When only llama.cpp has the model, it is loaded again and the turn asks once more. A load that was called off is no fault of the model. Three failures pause a model, three failed starts the runner, for 5 minutes.
  - llama.cpp starts with FRIDAY and holds no model until one is needed; a small PC (below 12 GB of RAM, or below 16 GB without a card) starts it with the first chat. Ollama starts only when it is needed. FRIDAY Core keeps its own switch.
- **One table picks the models for every PC** (`config/chat-tiers.json`, read by setup, Doctor, the Models page and the router), with a role for speaking, for writing and for hard work. The picks and their evidence: [Providers and secrets](docs/FRIDAY_PROVIDERS_AND_SECRETS.md).
  - For speaking a model whole on the card comes first, then a dense one split between card and RAM, then a light one in RAM. A mixture with its experts in RAM never speaks, and no bigger split model loads by itself while he talks with her.
  - An installed voice model is kept; a better one is only offered.
- **From 3.5 to 11 GB of video memory the card belongs to the brain** and the ears run on the processor, on purpose also where a big ear would fit. From 11 GB the ear sits beside the brain. A large ear he picks himself may still open on a smaller card.
- **Version policy.** Nothing is pinned. The version of every tool, package, runner and model is read from its official source at run time (`electron/pin-resolver.cjs`); config keeps only the choice.
  - Every hold stands in `config/version-caps.json` with its reason and a machine-checked lift condition (`npm run caps:check`, Health Weekly). Requirements carry no other upper bound.
  - The Node line and floors are in `config/toolchain-versions.json` (26, floor 26.15.0). The Python series is the answer of `scripts/python-fit.cjs`: the newest for which every kernel package installs on Windows (3.14 today; offline `pythonFallback`). The kits that take a CUDA torch share one minor, so the PC downloads one torch.
  - TypeScript 7 checks the types; ESLint and the build plugins use the TypeScript 6 API until typescript-eslint admits 7. `nitro` follows the npm `latest` tag, a release candidate, because no stable 3.x exists.
  - `package-lock.json`, `config/wheelhouse.lock.json` and `config/training-envs/*.lock.txt` are generated caches, never edited by hand.
  - whisper.cpp, Electron, the packed Python, the pip bootstrap and FRIDAY's Node are notify-only in the Install Manager: a bundled runtime never changes at run time. The CUDA Toolkit is notify-only, because it has no official digest. GPT4All publishes no digest and installs on its Authenticode publisher with a first-seen hash and a notice.
  - `stt.av_in_range` tolerates a working av 17 on purpose; `moonshine` hashes and the GGUF converter tag are kept with a recorded reason, and he moves that tag.
- **Node.js and npm are never removed by setup.** A supported copy is used as it is; a newer release goes in only through one checked-MSI upgrade (`upgradePolicy` `safe-helper`), never `winget upgrade`, which is an uninstall and a separate install. Every other winget upgrade is `guarded`. These look like missing updates.
- **A working Ollama is kept.** Setup updates it only under `rules.ollamaMinVersion` of `config/chat-tiers.json`, with `FRIDAY_OLLAMA_UPDATE_NEWEST=1`, or when a planned pull needs a newer one. A supported toolkit tool with a big installer, or on a slow line, is kept the same way (`updatePolicy`).
- **llama.cpp is compared with its newest release once a day** by setup, Doctor and the build together, with no hold by default. `FRIDAY_LLAMACPP_UPDATE_DAYS=N` is his opt-in hold; `FRIDAY_SETUP_UPDATE=1` or `FRIDAY_FORCE=1` checks now.
- **A satisfied tool is used again; only a missing one or one below its floor is installed** (Node.js, Python, Git). The agent toolkit updates to the newest by default. Administrator tools (WSL 2, Docker Desktop, Windows Sandbox) are needed where they apply; `FRIDAY_PREFETCH_TOOLKIT_ELEVATED=0` leaves them out.
- **The floor is Windows 11 and 8 GB of RAM** (`config/setup-thresholds.json`). Below it nothing is planned and setup stops with one notice.
- **The plan follows the PC's total RAM and video memory** (`electron/setup-plan.cjs`), never what is free at the moment. When memory or disk does not hold a second chat model, one is planned alone.
- **One CUDA family in one Python environment, the ear's: CUDA 12,** also on driver 580 and newer, because the cuDNN packages of both families write the same files. It ends when CTranslate2 ships a CUDA 13 build (cap `cuda-12-family`). The GPU and DirectML ONNX Runtime have version lines of their own and are not held to the plain wheel's floor.
- **The NVIDIA display driver is installed by setup in one case only** (`scripts/ensure-gpu-driver.cjs`): Windows, a missing or too old driver, no laptop maker's driver, administrator rights, online and not metered. In every other case, and always for AMD, Intel and laptop makers' drivers, one notice names the vendor's page. winget has no display-driver package (REJECT). A failure never stops setup.
- **`pip` never writes into a Python of the PC.** Packages go into FRIDAY's environments in the root, and an environment is replaced only when the new one stands. numpy and chromadb stay optional at the kernel's start.
- **FRIDAY makes, hosts and releases no weights.** No setup, Doctor, build or workflow fetches or packs FRIDAY Core or the recall model; the Models page and the Install Manager fetch them from their own upstream when asked. `brainCoreEnabled` stays false until the A/B gate passes. Model folders keep their catalogue names; FRIDAY names are labels. The small files in `kernel/voices` are her voices, not models.
- **A failed download or optional install is a notice, never a stop** (`FRIDAY_SETUP_STRICT=1` turns it back into a failure). Only a real blocker stops: Node.js, npm, the dependency install, Electron, the packing tools, the Python environment, SQLite.
- **The full tuning kit (about 12 GB) stays in the default plan on NVIDIA from 6 GB** with 60 GB free. Setup fetches only the speech size Auto uses. The extra ears stay in the Install Manager.
- **Ollama pulls run one after another** (REJECT parallel pulls: the registry's own multipart already fills one line).
- **Ollama's `num_thread` and `num_gpu` stay automatic,** except the hint that no graphics card was found: a changed option makes Ollama load the model again.
- **AGENTS.md does not forbid torch, vLLM, vosk, piper-tts, kokoro-onnx or the silero-vad pip package,** and the code still refuses them until an optional path exists for each (`DENIED` in `kernel/toolchain_gate.py`, `BANNED_PACKAGES` in `scripts/voice-stack.cjs`). `sherpa-onnx` is the exception he decided (D-2): setup installs it for Kokoro. FRIDAY Voice Designer brings its torch in an environment of its own. GPL parts stay optional, on demand, in a separate process and out of the EXE.
- **The GPU build of ONNX Runtime wins over the CPU wheel** on every pip road of the app; the CPU wheel is kept out beside it.

### Voice

- **Her default voice is the one he chose by ear on 2026-12-26** ("voice B"): female, sweet, playful, friendly. It was made from a written description, no real person, and is spoken live by FRIDAY Voice Live (Pocket TTS, CC-BY-4.0; the credit in the voice document has to stay). Supertonic 3 is the fallback. In the cloud a voice near it is the default (Gemini: Laomedeia). A stored pick stays.
- **Sunao is the only speech outside Auto** (his order, 2026-12-26). It speaks one answer on a press and never opens the microphone; a private answer uses this PC's voice only. For the same reason the Hear and Test voice buttons ask him to turn Auto on.
- **Hinglish comes first, English works too, with the same character in Chat and Voice.** Typed Hinglish is answered in Roman letters. A spoken answer is one or two sentences unless he asks for more. While nothing is known of his words, she starts in Hinglish.
- **Captions are Roman by default and follow the sound.** The voice itself gets Hindi in Devanagari, and the stored text stays as heard; `voice.captionScript` changes only the screen. A word appears with its sound, never before it, and an interruption ends sound, caption and memory at the same word.
- **Where voice runs is what he picks:** Auto, Local, Cloud, Hybrid, or Custom with hearing, brain and speaking each on its own. In Cloud all three are in the cloud, the brain too. His yes is asked for each thing that newly leaves the PC; both firewalls still decide after it.
- **Auto may start a spoken turn on a verified free cloud model** when this PC would need more than 3 s to its first word (`rules.voiceBrain.slowFirstWordMs`). Local, privacy mode and a private line forbid it.
- **Instant acknowledgement, the early draft and live words are on,** also in an existing install, once (`voice.defaultsRev`). In the same step an old "Brain: Cloud" or "Hybrid" became Auto, because it only followed the chat choice before; Live talk already on keeps it. An early draft is local unless the brain itself is set to Cloud.
- **The barge-in ladder, the live wake score and the turn engine stay off or in shadow** until they are tried with his microphone. Talking over her works without them: a stop word stops her, a nod lets her go on.
- **A finished turn never waits for the live ear to load,** and Hinglish never opens it in English.
- **Only answer my voice** (off by default) ignores every other and every unsure voice, but a stop from anybody is obeyed. Live conversation is refused while it is on, because it cannot check whose voice it hears. Without the switch a guest is answered by a separate call with no memory, history, file or tool.
- `handsFree` starts **false**. Manual and Chat never open the microphone. Hands-free off needs the wake word again and is remembered. Mute stops the microphone (`core/__tests__/voice-mute-capture.test.ts`).
- **In live Auto the speech ear is held through high memory pressure;** only critical pressure frees it. The idle sweep and the governor ask one rule, `voiceEngineIdleMs` in `electron/model-residency.cjs`. Muted Auto, Wake, Chat and Manual keep their idle times.
- **The follow-up window after her reply** takes a short line (six words or fewer, no third person, no story), a social line, or a line said to "you" (`src/lib/friday/addressing.ts`). Every refusal runs first: reported speech, another person spoken to, her own echo, a dismissal, Friday as a weekday. The line after a wake that was only her name is the command, unless it is said to somebody else. A leading "Friday" in a partial transcript never dispatches or approves by itself.
- **A speaking failure never replaces a hearing fault** on the voice error line; it stands in `tts.lastError`. A worker that is not running yet, resting or loading is never a fault.
- **Live conversation (Gemini Live) is off by default.** Turning it on is his yes to sending microphone audio to Google for those sessions; with a free key Google may use it to improve its products. When it cannot start or stops answering, this PC answers the same words. The online neural voice speaks only on his pick or when FRIDAY's own voices cannot, never in privacy mode.
- **FRIDAY ships no trained wake model.** The transcript matcher answers until he records and trains one; only a real-speech, evaluated model is accepted.
- **The ear writes Hindi in Devanagari and English in Latin letters;** the Roman Hinglish script of the ear (`voice.hinglishScript`) is his setting and apart from the caption letters. Hindi, Hinglish and automatic turns never reach an English-only ear.
- **`echoCancellation: "all"` is asked first** from the microphone, with a plain `true` as the way back.
- "Ek minute ruko" while she speaks is no stop word.

### Runtime behaviour and the app

- **`core/` is not imported by the shipped EXE.**
- **The graphic never stands still while FRIDAY works** (his order, 2026-12-26). Low memory, battery, a weaker tier, another window in front or a slow frame take blur and drift away and may draw it at 30 or 15 frames a second, never stop it. It rests only when it cannot be seen, with motion switched off, or when the service is really down (three missed answers).
- **Chat and Voice share one graphic and one window** (`src/components/friday/MainWindow.tsx`), with three sizes of the text box. The third covers the graphic on purpose; in the other two the graphic gets its room first.
- **The voice session loads right after the first frame,** not with it, so the first screen stays small (`core/__tests__/home-route-graph.test.ts`). Work without hurry waits for ready, quiet and the end of a spoken turn.
- **Five React Compiler rules and `react-hooks/exhaustive-deps` are errors in ESLint,** although FRIDAY does not ship the compiler; `react-refresh/only-export-components` stays a warning.
- **A typed chat turn is never failed by a busy load lane:** only `halted` refuses it.
- **No notice before FRIDAY has completely started,** errors included: popups, bell rows, the badge and system notifications wait. Internal noise is never shown, and one condition is one notice. `src/lib/friday/notification-policy.ts` is the only table.
- **The self-index is bounded, asynchronous and off the first-run path** (`electron/architecture-index.cjs`). It says `truncated` honestly and never reports a deletion from a truncated walk. `self:index` answers at once with a summary or `building: true`; the result arrives as a push, and a caller must not print "0 files" for a building summary. An index problem never reaches the page as a toast.
- **The boot gate on quick calls is bounded.** While FRIDAY starts, a quick call waits 90 s and an expiry is logged, not rejected; that ends at "FRIDAY ready" or after 180 s. The freeze guard follows the same bound: no reload before the first frame, one silent reload before ready.
- **One tier rule, and a PC is never made slower.** The start tier is `preReady.tierFromFacts`; an unknown fact never demotes. `electron/perf-profile.cjs` turns facts into frame cap, blur and pixel ratio; only Balanced, Lean and a software-drawn window lose any. `FRIDAY_PERF_PROFILE` is for support and has no control.
- **The boot window closes only when the main window can replace it** (visible and first frame); after 20 s it stays with a note instead of showing an empty window. A second launch shows no splash.
- **Minimise to the system tray is off by default** and a stored yes is honoured. The X then quits FRIDAY whole, so the wake word with the window closed needs that option on. Ollama and LM Studio that FRIDAY started stay running on purpose; her llama.cpp server ends with her.
- **FRIDAY Core has no idle sleep when it starts as the brain while the window is on screen,** so the model does not go away under his hands. The governor's idle stop frees it once the window is hidden.
- **PC, self and fleet facts are SENSITIVE:** a turn that needs them takes the local-only route. `friday://pc` over MCP carries counts, not the names of his programs.

## Verification status

### Last finished checks

The newest full run on Linux is of 2026-12-26: every test file, the kernel tests, lint, types, documents, layout, version, provenance and the renderer build are green. Commands, counts and dates of every check stand in [AUDIT.md](AUDIT.md) section 2 and nowhere else; a pass that did not finish changes no count.

### Verified on the owner's Windows PC

His own runs, newest first. A change made after a run is unverified until he runs it again. The evidence of each: [AUDIT.md](AUDIT.md) section 3.

| Date | What he ran | FRIDAY |
| --- | --- | --- |
| 2026-12-20 | `npm run update:root:build` in a folder without `.git`, setup, Doctor and build: update and build READY, `SETUP PASS`, `DOCTOR PASS`; in the evening all three once more in a fresh folder | 1.3.5.7 |
| 2026-12-19 | Setup, Doctor and build in a fresh folder, all three passed | 1.3.5.7 |
| 2026-12-16 | The packed `FRIDAY.exe` boots, opens and works; install and uninstall again; `npm run update:root:build` in a folder without `.git` (57 checks); PR Validation, FRIDAY Test Build and FRIDAY Release, which published 1.3.5.7 | 1.3.5.7 |
| 2026-12-15 | Install, uninstall with keep data, uninstall with erase all data; setup 11 of 11, Doctor 10 of 10, build 57 checks; `npm run update:root` from GitHub | 1.2.5.7 |
| 2026-12-14 | Setup with every download in one run, Doctor, build (57 checks, Setup and Portable built, the packed app booted) | 1.2.5.7 |

Voice did not work as it should on his PC in the sessions of 2026-12-16, 2026-12-20 and 2026-12-21. The causes found are repaired in code and wait for his next voice session.

### Not run, therefore unverified

Everything built since those runs has evidence from Linux only (unit tests, kernel tests, the development app under a virtual display, Wine for Setup and the uninstaller, PowerShell 7 for the scripts), and up to the head of the newest hosted run also from GitHub's Windows runners ([AUDIT.md](AUDIT.md) section 4: tests, the CMD chain, boot, install, update, uninstall). **None of it ran on the owner's PC, on an NVIDIA card, with a real microphone and speaker, or with a live account, and nobody has used the packaged app by hand since.** What only such a run can show:

**Setup, Doctor, build**

- `npm run setup`, `npm run doctor` and `npm run build:win` on this tree under Windows PowerShell 5.1, with real consoles (spinner, bars, QuickEdit off and back, Ctrl+C to exit 130, the idle and hard time limits), and the 8 GB floor on a real small PC.
- The Node.js upgrade window: the UAC question, the msiexec codes 1602, 1618 and 3010, the wait for the Windows Installer, and `scripts\update-node.cmd`.
- winget on his PC: `winget show`, `--custom /LANGUAGES=hin` for Tesseract, Pandoc for the user only, the qpdf folder, machine-scope and moved roots, WSL, Docker and Sandbox installs.
- GPU parts: CUDA 12 speech and ONNX Runtime on driver 580 and newer, the exchange of a CUDA 13 set, the llama.cpp update with the kept cudart files, `cu126` and `cu132` torch, DirectML, Vulkan, ROCm, SYCL, OpenVINO, ARM64, two cards, the driver install.
- Downloads: real slow lines and the line tiers, mirrors and ModelScope, resume after a cut, a proxy (NTLM, Kerberos, PAC), a stale proxy, a hotspot, live GitHub 403 and 429, the live digests of the tool vendors.
- Step 6 and 7 of setup in their new order: the official llama.cpp zip in router mode, the CUDA build held back on a slow line, the chat models as files, the hard link into a real Ollama store, the proof by one answer, `FRIDAY_DOCTOR_FULL=1`.
- The tuning kits rebuilt on Python 3.13, a real QLoRA run, the GGUF conversion with tag b13537, the wheel clean-up.
- Setup and Portable built from the positive pack lists, the icon from `resources/icons/friday.ico`, the 7-Zip retry, the packaged speech self-check.

**Install, update, uninstall**

- Install over 1.3.5.7 with the first start, reinstall, keep, erase with scheduled tasks, services and start-up entries, held files, real junctions and network shares, the uninstaller's page at high scaling, the clean-up at the next sign-in.
- `update:root` and Undo on NTFS with files an antivirus or OneDrive holds, a power cut, a private repository (the zip rights of a fine-grained token are not documented), and whether his folder has `system/update-archive.json`.
- The in-app update and rollback from a real repository, the Portable update, `npm run update:app`, FRIDAY Test beside FRIDAY, an interrupted Setup.
- The folder: a root with a Hindi name through a whole build with CTranslate2 and llama.cpp in it, a moved, renamed or copied folder with its Python environment, the voiceprint opened after the copy, repair of `App\resources`.

**Models and the GPU**

- llama.cpp as the main runner on the RTX 2060: layer split, the read-out of the place, hidden child windows, no process left after quit or a hard kill, Hindi folder names (its Windows build declares UTF-8; read in its source only), the hand-over to a real Ollama, an uninstall while it runs.
- The plan itself: `gemma4:e4b-it-qat` whole on the 6 GB card at a 16k window (estimated 4.5 to 5.3 GB, 33 tokens a second, first word under a second), the split 9B, how well both speak Hinglish, and whether the i7 carries ears, voice and its share of the model without stutter. Every speed of the table is an estimate.
- A real FRIDAY Core start, its on-demand download and the escalation, with the ears loaded; a bigger or a cloud model taking over after a full context.
- Load, unload, evict and the release of video memory through the governor; `nvidia-smi -lms` on his driver; whether the window is drawn by the RTX 2060.
- Live provider calls: a real key for each (Cloudflare and the Groq free plan too), a stream, 429 bodies, free classes, picture drawing, tools and vision flags, a named model in chat and voice.
- The Models page in the packaged app: engines started and tested, a real import of each kind (GGUF, split, vision, ONNX folder, own Whisper folder), pictures through ComfyUI, resume and pause, the paid grant, probes, the spending cap against a real bill.
- The other local engines: LM Studio, KoboldCpp, GPT4All, Jan, vLLM, the Hugging Face runner with a real PyTorch.

**Voice** (the acceptance list is in [docs/FRIDAY_VOICE_ENGINE.md](docs/FRIDAY_VOICE_ENGINE.md))

- A whole Auto session on his microphone and speaker: hearing, wake, follow-ups, barge-in, first sound, a 30-minute talk, a Bluetooth headset, unplugging, the Windows privacy switch.
- Every threshold and every latency figure: all are starting values from reasoning or synthetic sound.
- How she sounds: FRIDAY Voice Live in its small build (he chose the voice from another program), the moods, the sisters, Hindi, Hinglish, numbers and abbreviations, the joins between clauses, each cloud and system voice beside it, a voice made or uploaded.
- The captions against a real speaker, and against Gemini Live, which sends no word times.
- The first word and the first sound of a real turn: the voice test of Settings on this PC, warm and cold.
- The ears on the i7: `small`, Parakeet and the Hindi ear together, whether the streaming ear passes its speed check, the restart after a crash, a large ear he picks himself on the 6 GB card.
- Echo: `"all"` in Chromium on Windows, the own canceller, AEC3, the clean-up models on real sound.
- Live accounts: Gemini Live with its tools, its next free model and its renewal, the Gemini ear and voice, Sarvam, Azure, OpenAI and xAI realtime, OpenRouter and Groq ears.
- My voice: the guided recording, how well another person is refused (measured on clean read speech of 22 speakers only, none of them Hindi), a polite refusal, learning from talks.
- The install of FRIDAY Voice Designer and its speed on a card; it needs 16 GB of RAM.

**Brain, PC control and tools**

- Skills that are a method, agents that plan, the brain step of a workflow and new items written by chat, with a real model.
- PC facts from the Windows readers (installed and running programs, ports, displays, sound, USB, crash records); the refusal of the secure desktop and localised prompts; UI Automation password fields; a real Stop in the middle of a write.
- Every Windows path of the toolkits: media keys, PC search, Recycle Bin, Defender, restore points, printing, screen recording, Task Scheduler, firewall, Bluetooth, typing Unicode, programs that run as administrator, a Windows that is not English.
- Added tools: drag and drop, the native dialogs, git and GitHub sources, a container sandbox, the limits of the guarded process, one written by FRIDAY.
- Real services: Telegram, Slack, Discord, Gmail, Outlook, calendars, outside MCP servers, n8n, GitHub writes; `--run-workflow` from a Windows task; a payment app reading a UPI code; a phone and a TV.
- `sherpa-onnx`, Chroma and SQLite on NTFS; the export file and the upgrade on a profile of real years.

**The app**

- Start-up: "Not Responding", window and splash times, the code cache, the one-reload guard, Efficiency mode, sleep and wake, a driver crash, RDP.
- Frame rates at 60, 144 and 240 Hz, across panels and while a model loads or uses the card; the graphic in all three sizes, the glide between them and a dragged window edge; the smaller window at 125 to 200 percent scale; Balanced and Lean on weak PCs.
- Dark and Daylight, Glass and Classic, 80 to 160 percent text on every page; a full walk with the keyboard and a screen reader; the interface recovery and its messages; notifications.
- Real Windows DPAPI, including old ciphertext of `encryptString`.

## Known gaps

Limits and faults of what exists. What did not run on Windows stands above and is not repeated here. "Owner" means that only he can decide or do it.

### Setup, Doctor, build and packaging

Detail: [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md).

**PC coverage**

- Not checked anywhere: the ARM64 Visual C++ runtime for the native ARM64 llama.cpp zip, chromadb on a CPU without AVX2, the Vite build on 8 GB, a folder path with `&` in CMD.
- AMD and Intel cards run speech on the CPU: DirectML for speech is offered, not installed, and an AMD card without Vulkan gets no ROCm plan.
- The date floor for AMD and Intel drivers is a cautious choice, not a vendor's figure. A UPS that Windows reports as a battery looks like a laptop battery.
- Most limits and tier speeds (idle times, 90 s without output, 15 GB for a build, the line tiers) are starting values, not measurements.
- SOCKS and PAC-script proxies are not read by the Node downloader; only the PowerShell road resolves a PAC script.

**llama.cpp and the GPU**

- A build folder set aside as `<tag>.prev` is never pruned.
- Markers from before `runtime[]` carry no hashes, so only the health check proves their DLLs. A repair of damaged cudart files downloads 426 MB again, by design.
- The Install Manager never prunes its kept cudart zip. With a GitHub limit the web reader gives no older releases, so the search for a CUDA build among the newest ten stops, and it gives no file sizes, so the disk check is skipped.
- Setup still fetches the CUDA speech libraries on cards below 11 GB, where only a large ear he picks himself uses them.
- The CPU ONNX Runtime is kept out by two copies of the same guard (`electron/kernel-deps.cjs` and `scripts/setup-python.cjs` with `scripts/python-runtime.cjs`), and the app's restore opens no GPU session. When pip falls back to an install without hashes, the CPU wheel still goes in and out again.
- `scripts/prefetch-models.cjs` does not pass `onnxruntimeVersions`, so the plan line "0 MB, reinstall" never shows. The app's `cuda12-ort-libs` and `cuda-libs` share `nvrtc`; removing one takes it from the other.

**Signatures and digests**

- Setup's own Ollama install checks that the signature is valid, not that the publisher is `Ollama Inc.`; the Install Manager checks both.
- The publisher names of Node.js, Python, VC++ and PowerShell are from memory. A wrong one refuses the direct installer; winget is not affected.
- Python.org and VC++ publish no SHA-256 (the signature is the check); MySQL has MD5 only, adb SHA-1 only, Lua nothing. No `signer` is filled in `config/tool-sources/`, so the data-file installs of LLVM, 7-Zip and ImageMagick are refused and stay on winget.
- The PyAutoGUI family installs from source without hashes on Python 3.14. When a kernel package set cannot be pinned, pip resolves it itself and the line says so.
- The UB-Mannheim Tesseract installers carry a certificate that had expired when they were signed; the digest is the gate.
- Some downloads name `resolve/main` or `resolve/master`; the pinned hash protects them, not the address.
- Redis (Memurai) has one source; MySQL and the VC++ runtime are read from community registries only (`KNOWN_GAPS` in `core/__tests__/source-chain-coverage.test.ts`). Electron is named when a newer release of its major exists, not swapped in, because `package-lock.json` owns it.

**Counts, records and words**

- "Downloaded this run" does not count the Python wheel pool, `uv`, winget, npm and Electron, so it can read too low.
- The ledger keeps one inventory path for each item. The plan can count a llama.cpp update twice when backend and version change in one run. The second training environment's torch is not in the plan total.
- Setup keeps a working Ollama while Doctor step 10 downloads its update (about 1.9 GB). A runner download refused for a passing reason is recorded as failed. A preallocated aria2 part can cost 13 s before a resume.
- The build keeps two phases that never run on a local build (readiness, installer smoke), because the shape `build N/13` is pinned. Owner.
- Doctor shows "This PC since setup" but does not plan again. A repair checks the whole environment again. `check-environment.cjs` has no `runners` rows, so Doctor does not repair a runner that is behind.
- A setup-time limit says "trying next source" also when it was packing. The electron-builder "duplicate dependency references" notice is harmless. Doctor's voice row fails by design on a runner with no voice models.
- `winget show` is read by its English `Version:` label; another language falls back to asking winget, up to 60 s for each id on a cold source.
- Small ones: a retry of one probe group runs the whole hardware module; network and power are not read again between measurements; two scripts read `Win32_VideoController`; `uv` steps have no known total; the `llama-server --version` probes of Doctor (15 s each) and the PowerShell release lookups show no row of their own or run one by one; the build's speech self-test can add 300 s; the Python action prints "python-fit chose" also for the fallback.
- A build finds a foreign file in a shipped folder only when the folder has FRIDAY's list of files; `npm run update:root` writes it.
- `npm ci` empties `node_modules` before it fetches, so a line that drops leaves it empty; Doctor's second way cleans the npm cache first and so has no offline copy.

**Tuning kits**

- The `unsloth` backend ships no script. The memory preflight factors, the fit of a base below Unsloth's table and the self-test thresholds are not measured. A kit installed with a newer CUDA torch is not realigned. LLaMA-Factory's CUDA overlay installs from the index, not the shared wheel folder. The candidate weights (`FRIDAY_SETUP_CANDIDATES=1`, about 14.6 GB) are fetched files no feature uses.
- Many turns do not train: the callers in the task graph, the forges and the self-manager store provenance `unknown`, and recalled memory is tagged cautiously. No real training run exists.
- The kernel's runtime environment has no sentence-transformers, so a tuned embedder falls back to Ollama.
- `kernel/finetune_lora.py` may refuse a second conversion because of `__pycache__` files in `conversion/` (not confirmed).

### Install, update, uninstall and data safety

Rules: [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md).

- **The first update into the new folder still runs the old script** of his folder. All files arrive (tried for real with 1.3.5.7), but in a folder without the record of the last update loose files of his may go aside to `backup/update-<time>/removed`; the update after it, or Undo, brings them back. A Git clone may end that one update with exit 5 and name files as restored although nothing changed. The table in plain words begins with the update after it.
- On his PC the uninstaller in `App` is still the old one: install the new Setup first, then uninstall.
- After a rollback to 1.3.5.7 a switch he set on a moved item since the update is not known to the old version; it is kept under the new id.
- After "Copy my data" the program stays in the old folder until the next update or Setup. Until then "erase all data" removes only the program, says so and names both folders.
- `update:root` without `--build` installs no Python packages and says so; the next build or start of the app does. The Git route runs no `npm ci` for a missing `node_modules` alone.
- A mere start of the app does not exchange an environment that holds both CUDA families; setup step 5, Doctor or the Install Manager does.
- FRIDAY Test starts with an empty database; what it wrote before lies mixed in the production database. In SQLite memory mode a restore from a daily copy can bring back a row removed without "forget" since that copy.
- The launcher path in another program's MCP settings is wrong after a move; the MCP page shows the right one. Icons he imported long ago into `resources/icons` stay when he erases data and keeps the source.
- `update:root` closes FRIDAY's own console too when it was started from `FRIDAY.exe` (only its own and the parent process are excluded), names a reset time in UTC, and has synchronous Git steps that only the spinner thread covers. `update:app` ends without a table. A conflict preview for a merge needs Git 2.38.
- A file held by an antivirus: replaced at a restart where possible, else named. The update gate in Setup refuses, it does not wait. Long paths over 260 characters in his own folders may fail outside the toolchain code.
- Most `writeFileSync` calls for skills, plugins and project manifests write in place; the settings, the pointer, the index and the records are safe (`electron/safe-write.cjs`).
- Where the root is the checkout itself, a source update in the app replaces the `config/` files the package carries. Edits FRIDAY makes to her source through another writer than `electron/self-maintenance.cjs` are not in the update record. The list of old Portable copies goes by name and time.
- A OneDrive or network folder that is offline at start is reported as missing, and FRIDAY asks again.
- Offline, Ollama models from hosts other than `registry.ollama.ai` (such as `hf.co`) are not listed. Setup records map to rows by loose keys, the last one wins. Every `WM_SETTINGCHANGE` costs one PowerShell read, and a new App Paths entry alone is seen at the next scan only.
- The export file does not carry the n8n address, favourite and hidden models, the routing choices or the dial (Owner, see Next priorities, App UI).
- `config/production-capability-map.json` is read by one test only, and the barrels `core/index.ts`, `core/brain/index.ts` and `core/ai/index.ts` have no user.
- FRIDAY is unsigned; SmartScreen may warn.

### Models, routing, hardware and providers

Detail: [docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md).

**Routing and context**

- Settings instructions with a blank line can lose their tail when a long turn is trimmed (`_protected_chars`, `kernel/router.py`).
- A short question with "but" or "if", or a direct question of more than nine words, goes to the chat model instead of the fixed answer about models and tools. One answer that quoted an old reply came from a recall path nobody has traced.
- The compacted retry of a picked paid model is a second request under the same one-time grant. `rules.voiceCtx` in `config/chat-tiers.json` is no longer read.
- `inferTurnNeeds` gets no `hasImage` or `toolDriven` from the composers, the page sends no intent hint, and the measured quality of a model (`model-profile`) does not reach `kernel/router.py`. `fleetFactsBlock` is attached to no prompt.
- Token figures are estimates (characters / 4) until a provider's own usage arrives. The router's score constants, the network time limits (20 s, 8 s, 30 s, 120 s) and the governor's shares are reasoned, not measured. A very large paste (about 80,000 characters) slowed later turns in the test runner only.
- The port of Ollama stands as a literal in `electron/diagnostics.cjs`, `electron/tool-services.cjs`, `electron/toolchain.cjs` and `kernel/embedder.py`, instead of `kernel/local_engines.json`.
- Small local models invent: without a tool result `qwen3.5:2b` made up a temperature, spoke of itself in the masculine and claimed an action. The prompt forbids it; only a better model cures it. Orders FRIDAY's own tool router knows do not depend on that.
- The first spoken turn that needs a tool reads the whole prompt again (tool definitions stand first in the template); the turns after it are short again.
- Google prints no daily numbers for its free models. The 20 and 500 requests a day in `config/cloud-models.json` come from two outside reports.

**Local engines and memory**

- Three readers still answer "is this model installed" in their own way: setup, Doctor and the Models page. The app side reads one index (`<root>/inventory.json`).
- LocalAI has no Windows program (Docker only). vLLM starts by itself only with exactly one matching model folder. LM Studio and FRIDAY Core free a model only by stopping the engine, and get no offload hint for a single request. GPT4All has no command FRIDAY could start, so its tile can only say "not running".
- The llama.cpp server of FRIDAY stays (60 to 90 MB by estimate) when it holds no model. An external llama-server of his reports no placement. LM Studio and Core are compared with the truth only after a runner refresh. A booked catalogue id that differs from the Ollama tag is evicted through a direct unload.
- `OLLAMA_MAX_LOADED_MODELS` and keep-alive reach only an Ollama FRIDAY starts (M4 in Start here). Pulls are not paced on the governor's lanes. The kernel does not report its loads or idle unloads to the governor.
- **What an own model cannot do.** Voice weights, a folder of an embedding or reranking model in Safetensors, a Diffusers folder and a single weight file are kept and have no runner; the page says why. An own Whisper folder must be in faster-whisper form with its `tokenizer.json`. The ONNX runner holds one model, so a second request ends an answer it is writing. An ONNX chat folder must be made for ONNX Runtime GenAI, whose package is optional. LM Studio is not offered for an own GGUF.
- A memory model on its small server shows "not loaded" on its row. A picture model reads as installed only with all its files, and draws only when ComfyUI lists them.
- `gpu-state.json` is written whenever free memory moves, and a fully idle integrated chip can still get the NVIDIA counter's name.
- A speech load cancelled by Stop still runs after its wait. An added graphics card or drive is seen at the next probe only, and Windows' CPU speed limit is not read.

**Models page**

- "Majority vote" cannot be chosen and reads "Not wired yet": free answers almost never match word for word.
- The phone path has no manual fallback policy (Manual there fails closed).
- **The spending cap** refuses, while it is set, everything without a price FRIDAY can read: Mistral, xAI, the Hugging Face router, own addresses, paid voices, and Gemini until its first daily refresh. It counts at the full rate, so the bill can be lower. Paid voice is not in the sum; it has request limits of its own.
- An account on Cloudflare Workers Paid is not recognised: its models count as free until he marks the provider paid, so use past the daily allowance could be billed.
- There is no editable fallback order for a job, an ear or a voice.
- Small ones: an exhausted paid model with paid access off shows as a disabled row; ears, voices and picture models found online show their page, not an Install; updates of voice models and packs go through their own installers; the reasons on Models and the Install Manager are English only.

**Providers**

- The automatic free order, the successors of retired models and the tables of 11 official price pages were read on 2026-12-26 (`config/cloud-models.json`, `electron/pricing-pages.cjs`). Some successors are the nearest fit, not the vendor's word. A page without its table keeps the last good one.
- Drawing covers OpenAI, Together AI, xAI, Gemini, DeepInfra, Hugging Face and Cloudflare in the cloud, ComfyUI here. Cloud video is classified, not used. GitHub Models is retired.

### Voice: listening, speaking and language

Detail and research: [docs/FRIDAY_VOICE_ENGINE.md](docs/FRIDAY_VOICE_ENGINE.md).

**Hearing**

- Lines still missed or misheard in the voice proof ([AUDIT.md](AUDIT.md) section 2): a voice behind a television, some English words inside Hindi, names, a number sum. The first turn or two after a start can be slow or lose words while the streaming ear is still being judged.
- Her name rests on how the ear spells it, as long as no wake model is trained.
- With hands-free on, a line without her name is ignored once 45 s have passed since the last talk, although the user guide says that no name is needed (Owner).
- A critical level of video memory (a big Ollama model that fills the card) still frees the live ear. A resting ear shows "listening" for a moment. The boot warm loads the Hindi ear also for somebody who chose English. With almost no free memory the Hindi ear is let go and the small Whisper hears Hindi badly.
- A worker that dies on the card without a readable cause before its model loads (an antivirus, for example) keeps speech on the CPU until Fix voice or Retry on GPU. With only a bigger speech size than planned on disk, that size runs without a check of the RAM.
- The final local reading of a turn that a cloud ear won is dropped, not cancelled, so the next turn can wait for it. One speech worker serves all, so a long file holds up live turns.
- The wake guard reads the whole clip length, padding included, so its no-speech refusal is off for transcript and personal wakes. A short line from the room or the TV inside the window can be taken; "bro" or "sir" makes a line read as said to somebody else. The guard is open while the capture is not ready.
- Tiny and base stay weak for Hindi and Hinglish. The English streaming ear (Moonshine) invents words for Hindi; it is fetched on small PCs only.
- The Roman Hinglish ear, the Hindi fallback, Ear Hinglish Pro, Swift, Quick and the Trelis ear are picks of his; none was measured on his voice. Hindi and English inside one segment are not split by word.
- Live words and the streaming ear ignore the ear picked by hand. No chip names a speech model that is about to retire. The echo reference from the PC's own sound is not built, and its switch says so. The hotword boost is not tuned, and the word timings of the Hindi ear are not used.
- `kernel/toolchain_gate.py` `DENIED` still lists `sherpa-onnx`, which setup installs for Kokoro.
- Speech in a script he does not use is dropped as noise (`is_foreign_script`), so Japanese or Arabic needs that rule relaxed. The cleaned caption has no view of the raw words. The cut to the near voice shortens about 5 in 310 clean sentences. The kernel's hearing-check clean-up has no setting.

**Speaking**

- A proactive line can bind to a routed turn that was never spoken. Overlapping clips can put a final on the wrong clock.
- "show me" as a noun reads as English; a Latin name after a Hindi title stays Latin. A Roman Hindi word the lexicon does not hold can be spoken as English. The live voice sometimes swallows a very short first word; a silent lead-in hides most of it.
- The Windows system voice cannot follow the chosen speaker. The `supertonic` package opens its session outside FRIDAY's runtime door. `speak()` has no general quiet-hours gate, because approval questions are spoken.
- `chooseTts` in `src/lib/friday/speech-tts.ts` is not on the speaking path. Whether an uploaded recording holds one speaker is checked only when the speaker model is installed. A voice file imported by an older FRIDAY has no consent on record and is not used until he imports it again.
- Cloud limits set in Settings are not enforced on the older cloud speech and chat paths. The lanes for Azure, Chirp, Deepgram, ElevenLabs and Cloudflare speech stay closed.

**Turns and state**

- The turn engine and the barge-in classifier run in the shadow; the live controller decides. The wake guard's second pass and its ultrasonic check get no input.
- The Brain runs one turn at a time: during work a remark is answered, a short question takes the quick lane, a request waits.
- The supervisor that frees a stuck state ticks with the microphone's analyser, so a window whose analyser stopped does not tick. An early draft is not shown as a run and leaves its usage in the ledger. Why the wake worker ends on his PC is not known; it pauses for a minute.
- Dead code: `earLadder`, `pickEarRung`, `wakeOnlyCapability` and `applySttTier` have no production caller; `voiceTurnContext` is built and nothing sends it. `planLiveStt` ignores privacy, so Doctor's Speech engine row can say Ready for Windows speech that the main process then refuses.
- His raw samples are plain WAV files that tools cannot read, not encrypted.
- A write or exec action asked for in a Live conversation answers "needs the owner" and waits for a normal turn.
- Live conversation writes captions by an estimate, because Google sends no word times. A recording or a clone of his voice passes every speaker check; that is why a match never approves anything.

### Brain: memory, recall, context, agents and autonomy

Rules and research: [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md) and [docs/FRIDAY_MASTER_ROADMAP.md](docs/FRIDAY_MASTER_ROADMAP.md).

**No claim of a smarter Brain is made.** The offline bank proves probes, decoders and gates, not model quality: comparing versions shows no regression and cannot show improvement. On error diagnosis the standing blind figure is 34 of 48 (71%, 57% to 82%); rules cover the families they name and are silent on about half of new ones. No outside benchmark and no judge has run; the owner's own 20 to 30 requests have not been compared.

**Understanding**

- The rules, the word lists and the thresholds (shortcut 0.75, remembered wording 0.78, clarify 0.6 and 0.75, example gap 0.08) are tuned on written examples, not on his phrasing. Development phrases 110 of 110, held out 16 of 23; the example look-alike tier decided two held-out phrases and was wrong on both.
- Slot questions know nine actions (send and message, remind, call, open, delete, schedule, play, search, note). A paraphrase outside the table of equivalent words, and a self question outside the listed wordings, goes to a model without the live facts.
- A turn counts as understood or not by what he does next: a proxy, not proof.
- Mood is read from words. Sarcasm is read at low confidence, cues in other languages are missed, the comfort lines are fixed text, and the voice thresholds are not measured on his voice.
- "Friday ko yaad dilana ..." reads her name as the weekday and is left to the model. While a saved prompt waits for a value, the next line is taken as that value ("cancel" ends it). A spoken "GPU use karo" sets Compute to GPU, behind the dial. "X theek karo" repairs X only when X is an Install Manager package.
- `isConsequential` reads English only in core-brain, multi-model, the decision engine, the meta-reasoner and the voice session; the Devanagari check serves the quick lane, the cognitive route and the clarify policy. Devanagari schedule words are not read by the reminder readers. `electron/model-router.cjs` keeps its own word list.

**Memory**

- Recall counts every turn as a cloud turn unless told otherwise, so a turn answered on this PC also loses its local-only and sensitive rows (`core-brain` does not pass `forCloud: false`).
- The quick conversation list (200 lines) and the six-tier store are two lists. A changed value without a number or a capitalised name replaces the old text with no history. Vector rows this client never pushed are not removed.
- `memMirror` is on: a readable Markdown copy of memory rows that are not sensitive. The setting "memory retention days" says "kept" but is a half-life of confidence. Both are the owner's call (locked label).
- Kernel lessons and indexed chunks that copy a forgotten fact are not found by its id. The score floors (-0.25, 0.08) are starting values.
- Offline embeddings stay the local hash and a small English model when `bge-m3` is not installed.

**Plans, agents and self-work**

- Queued graphs run one after another; only the pieces of one "at the same time" node run together. A graph without a horizon has no re-plan after a blocker. `setModuleInvokeHost` has no host.
- In `agent-scheduler.ts` `apply()` the approval is a constant, so that check cannot fail; `delegatedAuthority` has no production caller; an item whose filing failed counts as queued.
- After a Stop, `cancelled` can name a step as begun that never began (it asks more). The keyword check for side effects reads the first 500 characters; the kernel's own risk decides first.
- A fix applies through the scan and `self:apply`; a pasted diff is not applied. The grant for one goal is not in the goal-runner. A symlink or junction inside the project that points at a protected file, 8.3 names and device names are not seen by the text match.
- The answer ledger (`brain/answer-ledger.ts`) has no page. Fix proposals and learned skills are seen only in the governance queue.
- `markModelUsed` has no caller, so the idle-unload guard does not see real use.
- Background jobs run one a minute (reminders on every tick), and their last-run times live in memory, so each is due once after a start.

**Awareness and MCP**

- Answers about the PC name a program and whether it has a window, not which one is in front, and no window title. No page lists apps or models as she sees them.
- `friday.ask` over MCP is not connected (the brain runs in the page), `friday://self` shows the desktop's view only, and the MCP state is lost at a restart (`exportState` of `electron/mcp-server.cjs` has no caller).
- The disk line of the health notices is silent until the Install Manager reports a planned download size. The mute family `capability` cannot mute by itself.
- The research could not read `openai.github.io`, `modelcontextprotocol.io`, `google.github.io`, `docs.langchain.com`, `arxiv.org`, `aclanthology.org`, `huggingface.co` and `learn.microsoft.com`; rows that rest on them are marked in their documents. Windows Event Log and start-up command details are unconfirmed for that reason.

### Tools, skills, agents and other capabilities

What each does: [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md).

- **Skills.** A skill that is a method needs a model; without one FRIDAY shows what its script worked out, or the steps (Travel Planner and Paperwork Helper print the method). Dated Indian rules (income tax, GST, TDS, PPF) carry their source and check date, 2026-12-25 or 2026-12-26; many sources are trade guides, because the government pages refused the read, and task-list dates are general knowledge. The answers say a date can be extended.
- **Finding a tool.** The routing tables are tuned data: a wording outside them finds the right action less often, and a general question may open the encyclopedia. The search is by words, not meaning. "X then Y" with an action verb can become a background task before the router sees it. "Unit converter band karo" reaches Apps & Windows, close. The Tools page search uses the chat router's `meaningWords`, so a change there changes both.
- **Added items.** A sandbox check passes a tool whose own example answers `needsInstall`, `unsupported` or `offline`. The permissions of a zip or a git tool are shown after the import (it is off until then). A binary file cannot be edited on the page; code typed and not saved is lost on leaving. A tool from a folder or a zip is updated by importing it again. A helper that imports the entry by its old name `./index.js` fails its test.
- **Isolation.** Without a container engine an added plugin, module or tool runs in a guarded process, not in a virtual machine, and an exec or Python tool he allows runs with his own rights. On Windows a plugin is always tested in the guarded process, because a Linux container cannot see the PC's folders. A tool that starts programs of the PC does not find them in a container.
- **State.** Until the kernel reports its tiers a kernel action counts as exec and "Turn on all safe" waits; when the kernel never answers, the tooltip does not say it may be off. `toolpacks:usage` failing shows zeros. Toolkit rows refresh only on an Install Manager scan. A toolkit asks for installs only, never upgrades or removals. If `/` opens in Auto mode, an "Ask FRIDAY" draft waits until chat mounts.
- **Overlaps kept on purpose,** because old ids would drop: `documents#work` with PDF Studio, `data-toolkit#sqlite_query` with Database Explorer.
- **Small ones.** Contacts, snippets, holdings and the UPI id are plain files, kept from every file tool, not encrypted. Web service addresses are in the code. `code.impact` says "no users" for a file that is only imported. Browser Pilot cannot open a page of this PC. A repeating alarm is not picked up again at start until the toolkit is used. RAR is read, not written.

### App UI, pages, settings and look

"Look" needs the owner's yes.

- **Look.** Memory, tab Index, and some placeholders use technical words or are cut in a narrow window. The Modules list says "1 added" for FRIDAY's own Usage report. At 1440 px the buttons of a Modules or Workflows row take two lines; at 1080x680 the To settle strip pushes the first row of Tools and Plugins down. The graphic uses one-line chips at 960x600 and four columns at 1080x680.
- **Frame rate.** What held his PC at 40 FPS on a 240 Hz panel is not known; only headless Chromium was measured, where the graphic went on while the page was blocked for 1000 ms, with only 2 to 4 frames at 1920x1080. One freeze of 250 ms or more outside a run still lowers the tier at once (blur and drift, not the graphic). A card a model fills completely can still make it stutter.
- **HUD.** The breathing animation rests at scale 0.957, so small logo marks elsewhere look up to 4.3% smaller at the low point.
- **Main process.** The first cold start still has single blocks: the first load of the network module (100 to 160 ms) and the chat plan (100 to 200 ms), measured on a loaded Linux machine. The capability index writes `markVerified` and its fingerprint synchronously. A stall label is the last work that marked itself and can name the wrong cause. Bursts of 175 to 605 ms at `module:finetune` were measured.
- **Start-up.** The first start's tier comes from RAM and cores, a later one from the saved plan, so one PC can start lighter once. The splash ends after 90 s, the interface recovery's worst case is about 125 s.
- **Doctor in the app.** The Voice stack row says "no-microphone NOT READY" while Auto rests. The Node.js label "LTS" can stand on a Current release. The permission guide and the Doctor can warn twice about one thing.
- **Install Manager.** Category names can differ between the overview and the tables. The Noto row says 2.006 (app text, Owner). Its table offered Install on a row the fit marks unsupported. Ollama and LM Studio start through two paths (`electron/tool-services.cjs`, `electron/models.cjs`).
- **Chat.** A repaired answer clears the first one instead of replacing it in place. Images in chat are read by the local diagram reader only. A tool that reports no trace step shows its stage name; there is no percentage for a file job. A line Auto took for room talk is only in the heard log.
- **Text size.** How each page looks from 80 to 160 percent was not checked page by page; icon-only chat controls and the graphic have fixed sizes. Plain `<button>` handlers with `void` show no spinner.
- If the `tts` folder is deleted while FRIDAY runs, one spoken line fails. A checkout that holds its own `App\FRIDAY.exe` and `database\friday.sqlite3` is taken as the FRIDAY folder when no pointer exists.

### Security, privacy and safety

Rules: [SECURITY.md](SECURITY.md).

**What may leave this PC**

- Ordinary private text a model has read (no password, card or identity number) can still go out in a search or an address it writes, and ordinary file or `git diff` output can reach a connected cloud model. What an agent brings back is not screened the way tool output is.
- About one in ten 13-digit numbers (an ISBN) passes the card check and keeps that turn on this PC; source code with text such as `password: str` is withheld from a cloud model. Changing either loosens the firewall: Owner.
- The billing and privacy rules exist in JavaScript and in Python, and no test gives both the same input. The free-model probe in `electron/models.cjs` is outside `authoriseProviderRequest` by design.
- A declared secret may go to any https host the shipped toolkit names. Event-log messages, command lines of processes and nearby Wi-Fi names are safe reads a model may see (Owner).

**What a tool may do**

- Desktop Control could press an Approve button of FRIDAY's own window. It is off by default and asks.
- Stop everything cannot call back a request already sent, a kernel file job may still finish, Chat dictation does not follow it, and there is no tray state for it. After a restart a corrupt dial state that was moved aside reads as the default.
- The tier of a script is read by patterns and can be fooled; the sandbox is the real barrier. The hash pin does not stop somebody who can also rewrite FRIDAY's own records. A new tool of an outside MCP server without a warning is pinned on first sight and does not wait.
- The generic kernel `git` tool is not tied to the switch of `git-code#push`. `withTimeout` only stops waiting, unless the work runs through `runBin` or `runPython`.
- The browser checks an address before the request, not when it connects; `live_open` follows redirects; behind a proxy only the first check applies; `network-doctor#tcp_check` and `port_check` can reach loopback ports, FRIDAY's own included. yt-dlp's extractors fetch more addresses after the first, and its files get no Mark of the Web.
- The first run of a sandbox project installs a missing isolation engine without asking (`allowEngineInstall`, `electron/sandbox-lab.cjs`). `devPipeline.approve` (`src/lib/friday/self/dev-pipeline.ts`) skips the second question of `self/gate-allow.ts`.
- A general spoken yes to a read-back works only for a restart and a shutdown.

**At rest, and in the build**

- `secret-box.cjs` keeps the clear text of a deleted secret in memory until a restart, and a crash can leave a `*.tmp` beside a secret file.
- `chromadb` and `orjson` have advisories with no fixed version, and `Pillow` one that FRIDAY does not reach; all are allow-listed until 2027-02-01 ([AUDIT.md](AUDIT.md) section 5). `edge-tts` (LGPL) is a required floor of the kernel.
- `ocr_fallback` in `kernel/uia_tree.py` has no caller outside its test.

### GitHub Actions, release and merge flow

Catalogue: [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md).

- A dependency update changes the lockfile: let PR Validation rebuild the Windows package before it is merged.
- Scheduled workflows start 16 to 20 hours after their time on this repository, so Auto Recover runs about once a day. PR Validation shows `startup_failure` on a release pull request opened with the workflow token; the Release `validate` job posts the real status.
- CodeQL does not run, because `github/codeql-action` is not allow-listed: only actions of `devendrarj25` are allowed, so no cache or artifact action exists either.
- Setup, Doctor and the build each try the training kit again on a runner without `uv` (about 4 minutes). The Windows installs and those of Test Build and Release run `npm ci` once.
- The hosted readiness test proves boot, kernel and restart, never chat or local voice. The fresh-root path of the installer smoke runs only when no earlier release exists. Hosted logs showed the marks OwnedRoot and AdoptedRoot blank right after a keep-uninstall although `installer.nsh` keeps them; the smoke prints them now, and the cause is open.
- The hosted "FRIDAY Test Build" credential step and draft-first publishing of an official release, the attestation checks and Main Safety Recovery's repair path are proven only by a run that reaches them.
- `scripts/run-actionlint.cjs` on Windows may need a tar that reads zip. The gitleaks image digest was not compared with its newest release. One Health Weekly run failed in the full suite without a reason in its report; it keeps the last 40 lines now.
- Not measured: the queue time of up to 17 parallel jobs, and setup plus Doctor on a hosted runner.
- The Dependabot **security** run for `minimatch` fails after each merge, because the repair is a major that electron-builder's older helpers do not allow.

### Tests, evidence and documents

- `core/__tests__/tools-owner-walkthrough.test.ts` is the owner's day with the tools. It loads the real handlers of `electron/main.cjs`; a part that moves must keep the anchor lines in `PARTS` of `core/__tests__/helpers/owner-desktop.ts`. It is the slowest tool test (about 45 s).
- `npm run voice:loop` proves the whole voice loop without a microphone, with made voices and a scripted brain. No test and no workflow runs it, because it needs the models. On a machine without a message bus the main process once ended with a trap in it; the cause is not proven.
- Noise that is no fault: the boot self-test registers only `workspace:get`, so other calls print `No handler registered`; `taskkill` may print `process not found`; the packaged `stt-self-test` and the readiness voice row are skipped (`model-missing`), so speech is proven only by the load probe of setup.
- The micro-benchmarks measure real time on purpose; `doctor-sources-wiring` failed once under full load with no cause found.
- The pyright ceiling (68) holds errors that partly come from a machine's package versions, so the count may differ on Windows.
- A "Windows" simulation in preflight (`test-winsim`) is no Windows run.

## Next priorities

What is found and not built, by area. An entry leaves when it is built and tested, or when the owner drops it. Research records and plans stand in the owning documents.

### Start here: what only the owner can unblock

**Runs on his Windows PC**, in this order. What each run can show: Not run, therefore unverified.

1. Install the new Setup, then `npm run setup`, `npm run doctor`, `npm run build:win`, then `npm run update:root` and `npm run update:app`. Setup now puts llama.cpp first and fetches the chat models of the plan (about 13 GB on his PC, less what is there).
2. Models, Local, Engines: llama.cpp runs, and the model in memory says GPU. Then Chat: a few Hinglish and English lines, and Sunao on an answer.
3. Settings, Voice, **Test**, three times (no microphone needed): hearing, thinking and speaking time, and the slow part with its repair.
4. Auto mode with microphone and speaker, ten minutes: Hinglish and English, follow-ups without her name, talking over her, "ruko", "haan", silence, noise. Then the Voice diagnostics export.
5. By ear: her default voice, the moods, speed and pitch, very short answers, the captions against the sound.
6. By eye at 240 Hz: the graphic in Chat and Voice, in all three sizes, while a model loads and while she speaks; the FPS chip; the new arrangement at 1080x680 and 960x600.
7. My voice: the guided recording, then "Try with somebody else", then Only answer my voice.
8. With his own keys, if he wants the cloud: a Gemini key, voice mode Cloud, then Live talk, then Custom; a spending cap before any paid model.
9. After one start, from `<root>\logs`: `main-stalls.jsonl` (no `self:index` row proves the repair of "Not Responding"), `boot-timeline.json` and the `startup:` line of `main.log`; the size of `<root>\database\architecture-index.json`; a cold and a warm start time. `FRIDAY_PERF_PROFILE=full|balanced|lean` compares the tiers.
10. Tools: press Test again on each tool he added; then Now Playing, PC search, restoring one file from the Recycle Bin, a Defender scan of one file, a work setup, a share to his phone, one tool written by FRIDAY.
11. `npm run core:bench` with the ears loaded (`--with-load stt`); FRIDAY Core becomes the default only when that A/B gate passes.
12. His own data, which nobody else can give: 20 to 30 real requests in My tasks (plain chat, whole Brain, whole Brain without memory), ten Hinglish commands, 15 minutes of labelled speech with a `text` field, his voice calm, tired and annoyed, and a wake set (3 or more speakers, near-miss words, 20 minutes of negatives).

**Runs and settings on GitHub**

- PR Validation on the work pull request, then FRIDAY Test Build and Security Scan.
- Switch Dependency graph on (the dependency review fails without it). Immutable releases: decide after the rebuild flow is tested, because a rebuild of a published version is refused then and a deleted release retires its tag.

**Visible text and controls that wait for his yes.** They are built and come out if he does not want them.

- Voice: the Auto strip's named speech and voice lines with **Retry on GPU**, "Hands-free on" and "Hands-free off", "Getting the speech model ready", "delete heard" asking twice, "Follow latest captions", the Pause listening hint, the wake lines of Voice diagnostics.
- Screen: the FPS tooltip, the GPU chip and its tooltip, the Hardware "Graphics cards" panel, the adapter rows of Settings, System, the window note of GpuControls, "On the graphics card now", the fine-tune line "No base chosen: ...", the refusal sentence for long paths in Updates.
- The page order of Tools, with tabs and a side sheet.

**Decisions**

- **M4:** FRIDAY's Ollama settings (`OLLAMA_MAX_LOADED_MODELS`, keep-alive) on his own tray Ollama. Nothing writes them today.
- With hands-free on, is a line without her name still for her after 45 quiet seconds? The user guide says yes, the code says no. Whether Instant PC Search may show a model file names of the whole PC (on now).
- Speech CUDA from compute capability 6.1 instead of 7.5 (`CC_LIBS_MIN`), for GTX 10 cards. Check first that the current cuDNN 9 and CTranslate2 wheels still serve Pascal.
- `build N/13` or `N/11` for a local build. The installer's display name with the tagline (locked identity).
- The four orjson advisories on the allow list until 2027-02-01.
- Whether `config/wheelhouse.lock.json` and the training locks stay in the repository, as generated caches.
- Voice, first the ones that hold work up: `kernel/toolchain_gate.py` denies sherpa-onnx to tools she installs by herself while setup installs it (D-2), which one holds; system-wide dictation (it widens the microphone rule).
- Voice, after the numbers: does the stop word end running tasks; restart and shutdown approval on the screen only; the barge-in ladder on after his test; the tray pause as the kill switch, as built; one or two words for barge-in; other voices `score` or `hold`; browser or own gain; the battery and the glass blur; a bundled 16 kHz test clip. Licences: Supertonic (OpenRAIL-M), Nemotron (tagged NVIDIA Open Model License, upstream now OpenMDW-1.1), wake models CC-BY-NC, Ear Swift (does a share-alike duty of its training data follow the weights; until then downloaded, never bundled), gated IndicConformer and IndicF5, Indus Pocket TTS (voice of one real speaker), eSpeak NG as a GPL process, `edge-tts` (LGPL) as a floor.
- Six choices of Cost policy instead of four (Balanced, Quality first).
- The speech resolver: a verified model in his folder before the packed `ggml-base`. A data folder reached through a link is skipped, not followed; how the build folder is found when the registry key is missing (today by walking up from Setup's folder).
- Diffs of protected policy files he has to read first: new `RISK` rows, Devanagari in `action-risk.ts` and for all `isConsequential` callers, integrity labels, an action critic, a hash-chained audit log.

### Setup, Doctor, build and packaging

- **Plan and records.** Size the second training environment's torch and the wheels known only at install time; several inventory paths for one ledger item; pass `onnxruntimeVersions`; one guard for the GPU ONNX Runtime (`electron/kernel-deps.cjs`); recorded GGUF facts used by the planner's own fit, MLA and recurrent sizes; count uv, winget, npm and Electron bytes; a Doctor plan when the PC changed; a Doctor repair that checks one row.
- **llama.cpp and Ollama.** Prune `<tag>.prev`; prune the Install Manager's cudart zip; leave the CUDA speech libraries out below 11 GB; compare the publisher in setup's Ollama install.
- **GPU.** DirectML for speech on AMD and Intel; ROCm for AMD without Vulkan; `cublas64_13.dll` in `electron/hardware.cjs`; the memory bandwidth measured (`Win32_PhysicalMemory`); layer counts for `--n-cpu-moe` from a measured speed; adding several cards.
- **Downloads.** An overlap of the setup phases (needs one connection budget); the hash while writing; DNS over HTTPS as a last road for the public tool hosts (Owner: it moves name lookups to a third party); npm's own proxy settings; a mirror retry for a Hugging Face repository; a second road for the 15 voice repositories ModelScope lacks; a Doctor row with the measured download rate; keep `node_modules` when `npm ci` fails.
- **Doctor.** A Playwright row, the Windows Hindi speech pack as an action, a line-ending row for the scripts, `runners` rows, the bad `TESSDATA_PREFIX` as a repair instead of a blocker, a full SHA-256 pass of the models under `--verify`, an Install Manager row for a pip-pin notice.
- **Build.** A `--max-old-space-size` for Vite on 8 GB; if the 7-Zip retry fires on his PC, check its RAM and take a 64-bit 7-Zip with a digest; a second Python road for the self-check (`stt-self-test` as a real pass from the wheelhouse); a move-only `swapInto` for the first run and Repair; `portable.useZip` measured; the packed runtimes unpacked at once at first boot; a base Python inside the EXE, so that a first install needs none from the net (a large pack, and it changes the install road he verified); one folder for the packed Node and the Install Manager's.
- **Own builds.** FRIDAY's own llama.cpp (`scripts/build-friday-runtime-llm.cjs`) and ONNX Runtime (`scripts/build-friday-runtime.cjs`) have never been built; he runs them, uploads, and the engine bench replaces the starting thresholds. `brain.speculative` is stored and read by nothing (`ngram-mod` stays off until a gain is measured).
- **Signers.** Fill `signer` in `config/tool-sources/*.json` from the vendors' pages, show `via` and `installable` in the Install Manager, a run of `npm run sources:probe` against the live web.
- **Install Manager.** GPT4All's installer has no published silent switch or digest, and the Android command-line tools only a SHA-1; which programs count as required (`src/lib/friday/catalog.ts`); one category source; Windows ML in place of DirectML once it is the supported road; one start and stop path for Ollama and LM Studio (`electron/runner-manager.cjs`); Sandboxie-Plus for Windows Home and a vision model offered by RAM; Jan, KoboldCpp and GPT4All resolved like Ollama once each publishes a digest.
- **Training.** A script for `unsloth`; the callers that store `unknown` provenance; `startVoice` with a clip recorder and a loader for a tuned ear; a recall-feedback recorder; a control for DPO, ORPO and KTO (look); commands to train, merge, convert and evaluate a candidate, with torch runners for the fetched weights and an own Hindi and Hinglish evaluation before one becomes a default.

### Install, update, uninstall and data safety

- **His settings in a folder apart from FRIDAY's defaults** in `config/`: only after one release that reads both places. The dead keys of `config/kernel.yaml` go with it.
- `update:root`: a per-file temp and rename, a whole-folder swap, the names of the programs that hold a file from the Restart Manager, `FRIDAY_MIN_RELEASE_AGE_DAYS` as his option, a check of long paths and of a locked `node_modules` before `npm ci`, the shared GitHub limit gate, the reset time in this PC's clock, every parent process excluded from the close question, a final table for `update:app`.
- Updates page (look): the official repository the checks follow, GitHub or a local zip as a choice for the folder, a warning for a Git checkout, a table of roads and times.
- A way back after a power cut during Setup, and for a program installed by hand before the first update. Protect `backup\update-<time>\set-aside` from pruning. The archive route has no exit code of its own for "already up to date".
- Setup and uninstaller: one data-folder list for `FridayPointerInProgram` and `un.FridayRepairPointer`; a faster junction-safe walk; the scripts' fallback root when nothing is beside `App`.
- The root index: written by step 11 of setup; Ollama's places from the catalogue row for the four scripts that search it themselves; Ollama models from other hosts offline; stricter keys; a filter for `WM_SETTINGCHANGE`; a cache for `runtime/managed-path.json` in `env_guard.which`.
- A file watcher instead of the 20 s poll of the FRIDAY folder.

### Models, routing, hardware and providers

- **One registry for "is this model installed"** for setup, Doctor and the Models page, with one canonical tag and a parity test. A `bge-m3` row that says "not installed" and never fetches (`core/__tests__/doctor-no-friday-weights.test.ts` pins that setup leaves it out).
- **Turn needs.** `hasImage` and `toolDriven` from the composers, the intent hint, the measured quality into `kernel/router.py`, a fleet digest on prompts, the hand-off of a hard task to the model that is loading, a draft-and-check second pass.
- **Models page.** Profiles (Balanced, Private, Fast, Best), settings of one model, an editable fallback order for each job, ear and voice, a generic local server entry (its row belongs in `kernel/local_engines.json`), a majority vote that compares meaning, spend for each model, a chip for retiring models with Switch.
- **OpenAI's retirement dates** (https://developers.openai.com/api/docs/deprecations, read 2026-12-26): `tts-1`, `tts-1-hd` and `gpt-4o-mini-tts` 2027-01-06; `gpt-realtime`, its mini and the gpt-4o realtime models 2027-01-20; `whisper-1` and the gpt-4o transcribe models 2027-02-26; `gpt-realtime-2` and `gpt-live-1` 2027-06-01. FRIDAY maps the old names of the ears and of realtime to their successors when they are used; a stored pick is not rewritten.
- **Governor.** The kernel's loads reported; LM Studio models freed one by one; Ollama pulls paced; `startStandby` has no caller; the Windows low-memory signal and the commit limit as inputs; a workflow-due prewarm; the cold-load median kept; its own release of a llama.cpp server that has been idle for long.
- **To measure on his PC:** the plan's models (Gemma 4, Qwen3.5 9B) on his Hindi and Hinglish, their speed against the estimates, Ollama against llama.cpp, a model's own draft head (off until it measures faster; on a Linux processor it was slower), turbo on the card against `small` and Parakeet on the processor. **Before any default changes:** `qwen3-embedding`, EmbeddingGemma 2 and Harrier against `bge-m3` on his own notes (the comparison stands on the Brain page; a switch needs a new embedding of everything), the reranker on or off, `gpu-32` and the large mixtures without a card.
- **Missing runtimes.** Diffusers folders, Safetensors folders for embedding and reranking, own voice models, Foundry Local, Hugging Face `hf-inference` for speech and embeddings, NPU use, the picture roads of Fireworks and NVIDIA, a music or video job.
- **Providers.** The live checks when he gives keys; a vendor-documented way to read a Groq or Cloudflare plan; prices for Mistral, xAI and the Hugging Face router in the form the cap can read; paid voice in the dollar sum; the price pages of Together and Fireworks; Cloudflare Whisper as an ear.
- Drive the chat loop on Windows with a provider that fails (cut connection, 503, bad certificate) and set the time limits from real latency.
- **The first tool turn of a talk:** keep the tools behind the fixed head, so that the whole prompt is not read again.

### Voice: listening, speaking and language

Every research decision with its source stands in [docs/FRIDAY_VOICE_ENGINE.md](docs/FRIDAY_VOICE_ENGINE.md).

- **After his recordings.** Set every threshold from them (the lines of doubt too: 0.85 for the language, -0.5, -0.7 and -1.0 for the score); Ear Swift against Apex; the A/B of the clean-up (`python kernel/ears_eval.py --denoise-ab`), of the ears (`npm run voice:bench`) and of `large-v3-turbo`; read the shadow counts before the turn engine, Smart Turn (250 ms instead of 700 ms) or the barge-in detector decides anything; the 30-minute soak and the 6-hour wake soak (`scripts/wake-soak-eval.py`, 60 positives); echo loss on his speakers and a headset; then decide on the barge-in ladder, live wake and quicker first lines.
- **Wake.** A trained "Friday" on FRIDAY's own pipeline (`scripts/train-friday-wake.py`), not the unused `pymicro-wakeword`; switching on the second-chance window that stands ready in `src/lib/friday/wake-guard.ts` (`nearBand`, 0 today; it needs readings of the scorer); a measured speech length for the guard; Devanagari spellings of the name checked against the ear.
- **Hearing.** Repeat `npm run voice:loop` with the real brain and the streaming ear forced; a voice behind a television; English words inside a Hindi line; a check of the volume levelling (`speech-dsp.ts`, up to 8 times gain); `resampleFir` in place of `boxcarDecimate`; a second worker for long files; cancel of a raced final reading; a critical rule on memory only, so that video memory never frees the live ear; a second speech thread on 4 and 6 cores without a card; a RAM check for a bigger size; one `micHealth()` for the five fault classifiers; the label of the microphone kept, so that a changed device id is found again; a compare mode in the mic test; YAMNet room tagging; a personal VAD; PC sound as echo reference (needs a security review).
- **Ears.** A streaming English ear through sherpa-onnx (ADAPT), AlignAtt partials, an AEC3-style suppressor in place of `pyrnnoise`, the mixed-language error rate (PIER) with Fleurs Hindi as the unattended set, Hindi partial words, a Roman step for the Hindi ear and a Devanagari one for the screen (IndicXlit or a table, ADAPT), "haan" and "हाँ" as one word in the duplicate check, whisper.cpp with Vulkan for AMD and Intel, Qwen3-ASR, small and base as pack members, `hi` locked for a Hinglish choice (needs data), the kernel's `--cuda-probe` used by setup, a machine code for each idle state of the worker. `onnx-asr`, `faster-whisper` and `openwakeword` leave the requirements only after parity on his PC.
- **Speaking.** The small build of her voice, the moods and their pace and pitch are for his ear, and so is a new cheerful clip. Pause other media while she speaks; a general quiet-hours gate; a voice pick and a working runner for Kokoro; years in English dates; a lexicon grown from her own replies, units (km, GB) and names. No copied voice of another person.
- **Cloud.** One talk with his key, to learn whether the free 20 requests a day of `gemini-live-1` count talks or turns; more Gemini voices once Google's voice list can be read; an adapter for OpenAI's `gpt-live` (paid); Azure short audio (ADAPT) once proven; quotas for Sarvam and Azure ears in the main process; a spoken yes for a write in Live conversation; shorter first-word limits; `gpu-smoke.json` and `pc-measure.json` taken into the installed root; one persona of bulbul v4 flash chosen by ear.
- **Turns.** A second lane that answers a real question while a long task runs (REJECT as an always-on second model, 2026-10-26: cost and the one-turn Brain); state for each run in the Brain; speaker-aware addressing without her name; Live talk checked against his voice; diarisation; a spoken summary after a long break; counters for false and missed interruptions.
- **Settings and rows.** A build and provider row for ONNX Runtime, a row for raw playback, a read-back check for each speaking engine, load stages and the capture path in Voice diagnostics. System-wide dictation and a global key release need his yes: they widen the microphone rule.
- **Learning from his voice.** A Settings control for voice tuning, a recorder for consented clips, a route that loads a tuned ear; resampling better than linear in the trainer, and a sweep of the merge weight.
- Remove the Python copy of the live ladder (`live_ladder`) and the unused exports. A click path from the numbered screen targets. The measured Indian prose of dates and rupees by ear.

### Brain: memory, recall, context, agents and autonomy

The phased plan R0 to R11 with its state is [docs/FRIDAY_MASTER_ROADMAP.md](docs/FRIDAY_MASTER_ROADMAP.md); read it before Brain, voice or model work and check its models, licences and prices again. The Brain's own ordered steps: [docs/FRIDAY_BRAIN.md](docs/FRIDAY_BRAIN.md) section 11.

- **From his real use.** Every misunderstood request (typed and spoken) into `slot-understanding.test.ts` and every missed self question into `self-questions.test.ts`; then the calibration table, the equivalent words, the comfort lines, the router words of the core skills. Grow the held-out set far past 23 phrases before any accuracy claim, and drop the example tier if it keeps deciding wrongly.
- **Memory.** `forCloud: false` for a turn answered here; Roman and Devanagari folded for recall; a multilingual embedder; one list instead of two, without the per-turn notes; history for a changed value without a number or a name; rows the client never pushed; a nightly consolidation; a Hinglish recall set of 240 pairs; a cross-encoder measured on his memories.
- **Answers.** Stages on the page with a "checked" note; a long low mood raised once, gently, in the digest; stronger rungs from the model registry, cheapest first; the Compare history over time; a plan-level critic; a cheap-first cascade.
- **Agents.** Sub-agents; recovery for a graph without a horizon; the real approval in `apply()`; an item that failed to file reported; `task.resume` with a caller; clearer words for the reconcile question (Owner); more Hinglish verbs for the side-effect check ("WhatsApp kar de", "email kar"); a desktop undo and circuit breaker; the ladder API, MCP, UI Automation, local vision, pixel; A2A with an outside agent (deferred).
- **Awareness.** A page for installed and running programs, for herself and for the fleet (Owner, look); names of programs over MCP (Owner, privacy); which window is in front in PC answers; a main-process path for the self-model.
- **MCP.** `friday.ask`, tasks and multi-step retries, plugin events for a changed model, runner or capability, MCP state kept over a restart.
- **Error diagnosis.** The ten misses of h6 (circular import, `charmap`, `window is not defined`, React key, `ECONNRESET`, `ConvertFrom-Json`, a taken Docker port, a denied pull, `CrashLoopBackOff`, a missing MSVC tool), then a new blind batch; a useful next step for an unknown error without a guess.
- **Benchmark.** Fixtures for the 7 model-needing and 2 desktop-needing categories; a run of GAIA, STATE-Bench or FrontierMemory (his keys, a spend cap, the terms; GAIA's licence is unverified; SWE-bench Verified needs about 120 GB); a judge on a real model.
- **Making things.** Video and music from a prompt, a local picture model, sound and picture of a video in one pass, a restore button beside an answer for `fs.write` copies, right-to-left alignment in PDFs, tree-sitter for the code map, his project workspaces in `read_roots`, `web.search` in the kernel. OpenTelemetry stays rejected: the local trace is the decision.

### Tools, skills, agents and other capabilities

- A fixed plan without a model for Travel Planner and Paperwork Helper. The official pages behind the dated tax and GST tables (allow the portals, then read them again).
- "Updates available" over all added tools (would ask every source); choosing tools by meaning (reopen when `kernel/tests/test_tool_selection.py` gets worse); web service addresses in Settings; SQLite for contacts and cards; phone `/tools` with toolkits and actions; the data used over a hotspot and camera use in the guard plugins.
- Toolkits: SSH (exec only, postponed), QR codes from a picture, DuckDB (opt-in), Mermaid drawing, background removal (a model download), a speed test, containers in Dev Runner, folder rules, brightness of external monitors, a GET-only `api` action for GitHub, other package managers, repeating alarms at start, satellite passes, places nearby, review comments in joined decks.
- REJECT, with reasons in [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md): sending messages by herself, a key hook for text expansion, a registry or hosts editor, the night light, a microphone recorder, live sports, public transport. WhatsApp as a channel stays rejected, because it needs a public web address.
- A numbers-and-time reader for Hinglish and Devanagari as a skill, and rupees in Devanagari words.

### App UI, pages, settings and look

- **Needs his yes (look).** Plain words for the protected labels on Memory; a "motion off by Windows" tooltip; a static glow on the wires instead of the drop shadow; Maximize and Pin buttons and the strip above the boot screen; "Show more" in the Library; an answer button on a bell row and icons without hovering; Electron's application menu removed (check copy, paste and undo first); whether the export carries the n8n address and the model choices.
- **Smoothness.** A frame recorder for development, to find what holds his PC at 40 FPS; the last single blocks of a cold start (Known gaps, Main process); a virtual list on Brain; the vector index and big JSON in a worker; the long tasks of `/brain` and `/tools`.
- **Start-up.** A splash for software-drawn starts; kernel import and data migrations at the same time; two start tasks at once on stronger PCs; an idle prefetch of the later chunks; a trial of the React Compiler on Auto and Chat; lazy Python imports in the kernel (measure with `-X importtime` first); the bundled Python unpacked off the main thread; fewer synchronous reads in `capability-index.cjs` and the importer; a longer splash life; `firstStartAfterUpdate` in the boot timeline; a trace on a weak and a strong PC to replace the starting values (8 ms slice, 90 s and 180 s gate, 20 s and 12 s).
- **Windows.** A minimum window below 960x600 after a scan at 125 to 175 percent; snap layouts; priority of the speech processes while Auto listens; background I/O for the whole kernel; a check of the static throttling switches.
- **Recovery.** Try again, Restart and Quit inside the failure page; a Doctor row for how often the interface needed a retry; ask before software drawing is kept for days. The first aborting event in his `main.log` is the cause to read.
- **Chat.** A repaired answer in place, a detail line for a failed turn, pictures to a vision model, progress of files.
- **Fonts.** A comparison of every page at three text sizes, and more than the seven bundled fonts.

### Security, privacy and safety

- Electron fuses for asar integrity, `onlyLoadAppFromAsar`, cookie encryption and `NODE_OPTIONS` after a pack verified on Windows, the brand step and a proxy check (`runAsNode` stays on: FRIDAY starts herself as Node).
- A test that gives the JavaScript and the Python firewalls the same inputs.
- An OS sandbox (job object or Windows Sandbox) for the runner and stdio MCP servers. The network scope of the browser (origins it may read and write). An ask before a missing isolation engine is installed. `devPipeline.approve` through `gate-allow`.
- A planned-action lookup, so that a spoken yes can cover any planned action. The voice origin carried through `brain.send`. An exec deny for eslint and prettier plugins.
- His voice samples encrypted at rest; the clear text of a deleted secret dropped at once; Stop everything for Chat dictation and in the tray.
- Electron 46 once it is stable and he has checked DPAPI (45 is supported until 48 ships); `react-day-picker` 10 and `@hookform/resolvers` 7 when checked on Windows.

### GitHub Actions, release and merge flow

- With the owner's word: a retry of the attestation check after publishing and a quick refusal of `mode=rebuild` on an immutable release.
- A cap for electron-builder 27 when `latest` reaches it (a migration). The hosted ReFS drive D: and the Visual Studio 2027 image on the next Windows run. Whether Artifact Signing is open to his country (a new public certificate cannot be a PFX).
- A retry for the Windows installs of Test Build and Release.
- REJECT, with reasons in [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md) section 15: merge queue, `actions/attest`.

### Tests, evidence and documents

- The 39 unused values in CommonJS files and the 343 click handlers that return a promise (style only).
- The What's New sentence is composed by `buildSummary` in `scripts/release-engine.cjs`, which puts the first commit subject after "adds"; a subject that begins with a verb reads badly. The CHANGELOG header is written by the same engine, so another header needs his yes to that constant.
- A budget test for the number of processes started at boot.

## Coming back after a gap

1. `git fetch origin` (it only reads; nothing is pulled onto `main`).
2. Go on with the branch of the open work pull request, draft or not; with none open make one branch from `origin/main` with a prefix of [CONTRIBUTING.md](CONTRIBUTING.md) ([AGENTS.md](AGENTS.md), Upgrade flow).
3. `npm ci`, then `npm run preflight`. `npm run test:fast` runs the tests for the diff, `npm run resume` says what is broken, `npm run pricing:status` says how old the pricing snapshot is.
4. Read as always: [AGENTS.md](AGENTS.md), this file, [ARCHITECTURE.md](ARCHITECTURE.md), the owning document.

Auto Recover starts again only a validation that never started; a run that recorded a step is a real result ([docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md)).
