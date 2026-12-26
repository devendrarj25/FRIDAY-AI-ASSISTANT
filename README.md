# FRIDAY — Personal AI Assistant

<p align="center">
  <img src="src/assets/friday-logo.png" alt="The FRIDAY logo" width="220" />
</p>

<p align="center">
  <strong>FRIDAY - AI ASSISTANT</strong><br />
  A Private, Autonomous and Self Learning OS Based on Local & Cloud Models
</p>

<p align="center">
  Owner and publisher: Devendra Singh Meena (devendrarj25) · Public version <strong>1.3.5.7</strong> · Windows
</p>

<p align="center">
  <a href="INSTALL.md">Install</a> ·
  <a href="docs/FRIDAY_USER_GUIDE.md">Use it</a> ·
  <a href="docs/FRIDAY_FEATURES.md">Features</a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="FRIDAY_STATE.md">Project state</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="SECURITY.md">Security</a>
</p>

FRIDAY is a personal assistant that lives on your own Windows PC. You talk to it by typing or by voice, it answers with a local model when it can and a cloud model only when it must, and it can run tools, open files and drive the desktop for you. Everything it learns and everything you give it stays in **one folder you choose**. It is an Electron desktop app (a React window) with a local Python service behind it. There is no FRIDAY server and no account.

This page is the front door. It tells you what FRIDAY is, walks you through every part of the app, shows how the pieces fit, and points to the one document that owns each topic. It is for anyone who wants to know what FRIDAY does before they install it, and for the owner who wants a map of the repository.

## 🧭 Contents

1. 💡 [What FRIDAY is](#-what-friday-is)
2. 🚀 [Quick start](#-quick-start)
3. 🧩 [The guided tour](#-the-guided-tour)
4. 🧱 [How it fits together](#-how-it-fits-together)
5. 🔐 [Privacy and trust](#-privacy-and-trust)
6. 📁 [Repository map](#-repository-map)
7. 📚 [Documentation](#-documentation)
8. ✅ [Status and honesty](#-status-and-honesty)
9. 🔁 [Version](#-version)
10. 🤝 [Contributing and licence](#-contributing-and-licence)
11. 🆕 What is new in this release (the last section of this page, generated at every release)

## 💡 What FRIDAY is

FRIDAY is a working, single-owner desktop assistant, built for one person's PC rather than for a cloud service. It is local first: the window, the memory and the model choice all run on this machine, and nothing leaves it unless the router needs a cloud model and both firewalls allow the call.

| | What it means |
| --- | --- |
| 🔒 **Private by default** | Chat, memory, files and keys stay on this PC. A privacy firewall keeps anything sensitive off a cloud model, and API keys sit in Windows-protected storage. |
| 🧠 **Local first, cloud when needed** | One router picks the model for each turn: a local engine such as Ollama or llama.cpp when it can do the job, a cloud provider only when it cannot and both firewalls allow it. |
| 💸 **No surprise bills** | Paid and unknown-cost models stay hidden until you switch paid access on. A model counts as free only with official evidence, and spend budgets stay in force. |
| 🎙️ **Voice that behaves** | Auto mode is the one voice session: wake word, speech to text, spoken replies. Chat and Manual never open the microphone. |
| 🛠️ **Does things, with a dial for trust** | Skills, tools, agents, plugins and workflows run on request. You set the autonomy: ask every time, balanced, or full. _Stop everything_ always halts it. |
| ♻️ **Safe to update** | An update replaces the program and never your data. Models are downloaded once and reused by the app, the Install Manager and the build. |

## 🚀 Quick start

Pick the row that matches you. The full walkthrough, with the requirements, the first-launch steps and what you should see after each step, is [INSTALL.md](INSTALL.md).

| You want | Do this |
| --- | --- |
| Just use it | Download `FRIDAY-Setup-1.3.5.7.exe` (or `FRIDAY-Portable-1.3.5.7.exe`) from the [latest GitHub release](https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT/releases/latest), check it as INSTALL.md shows, and run it. No Node, Python or Git needed. |
| Build it yourself | Clone this repository, open **Command Prompt** (not PowerShell, not Git Bash), then run the three commands below. |

```cmd
REM Get the code into your FRIDAY folder (the folder must not exist yet or must be empty).
git clone https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT.git C:\FRIDAY
cd /d C:\FRIDAY
REM Installs the whole toolchain and downloads the models once.
npm run setup
REM Checks everything and repairs what it can.
npm run doctor
REM Builds, verifies and tests; prints FRIDAY BUILD READY with the files to use.
npm run build:win
```

The first run is long: about 10 GB is downloaded and about 15 GB is used on a real first run, and setup takes about 20 to 40 minutes on a fast line (sizes in [INSTALL.md](INSTALL.md) section 3.4, time in section 5.3). You should see `SETUP PASS`, then `DOCTOR PASS`, then a `FRIDAY BUILD READY` table that names the installer and the portable EXE. A PC with no Node.js yet starts with `scripts\setup-windows.cmd` instead of `npm run setup`; it is the same setup and it installs Node.js itself.

Choose your FRIDAY folder once, before `npm run setup`, to have the models land straight in it: `set FRIDAY_WORKSPACE_ROOT=D:\FRIDAY`. If you do not, the build stages them next to the checkout and the installed app moves them into your folder on first launch, so nothing is downloaded twice.

The floor is Windows 11 (64-bit) and 8 GB of RAM. A microphone is needed only to talk to FRIDAY, a cloud key only for cloud models, and a graphics card is optional. Linux and macOS are not supported targets. Disk space, folder advice, update, uninstall and troubleshooting by symptom are all in [INSTALL.md](INSTALL.md).

An installed copy updates only from a verified release installer: size and SHA-256 are checked, only the program is replaced, your data is backed up first, and a rollback is kept. A source archive is for development and never replaces the packaged app.

## 🧩 The guided tour

Every area of the app, what it does and where you find it. Sidebar names are the real labels from `src/lib/friday/navigation.ts`. The file that implements each feature and the test that covers it are in [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md), which also holds the live counts of skills, tools, agents, plugins, workflows, modules and connectors. The click-path for every page is [docs/FRIDAY_USER_GUIDE.md](docs/FRIDAY_USER_GUIDE.md).

### 💬 Chat, Manual and Auto

| What you get | Details |
| --- | --- |
| 💬 **One conversation** | **Friday (Main Window)** is the chat page: streaming replies, a model picker, Manual or Auto. Typed chat, voice and the phone companion share one conversation. |
| 🌐 **Your language** | The reply follows the language of your last message unless Settings pins English, Hindi or Hinglish. |
| ✋ **You stay in charge** | Stopping a reply keeps the words already on screen. Manual and chat never listen and never speak. |

### 🎤 Voice engine and languages

| What you get | Details |
| --- | --- |
| 🎙️ **One voice session** | Auto mode owns the microphone: wake word, hands-free, and a spoken reply that starts as each sentence is finished. Hands-free off needs the wake word again, and that choice is remembered. |
| 🗣️ **Hindi, Hinglish and English** | Speech to text and replies work in all three, including mixed Hindi and English speech. |
| 🔊 **A voice that respects privacy** | An online voice is used only when the network is on and Privacy mode is off. Otherwise a local voice speaks. Sensitive text never goes to an online voice. |
| ⏸️ **Kill switch** | The tray pause stops the microphone. A spoken yes stays short and expiring, and a speaker match never approves an action. |

The module map, the provider matrix and the test evidence are in [docs/FRIDAY_VOICE_ENGINE.md](docs/FRIDAY_VOICE_ENGINE.md). The code and tests ran on Linux with stand-ins; a real microphone, speaker and wake word are unverified until the owner tries them.

### 🧩 Flow Studio

A live chart of any chat or voice turn, or a diagram you attach, that you can edit. One graph feeds the List, Blocks, graph and code views. You can drag boxes, reconnect wires and insert a step, and export the chart as Mermaid, DOT, D2, JSON Canvas, SVG, PDF or PNG. Its toolbar carries the same autonomy dial as the Auto mode bar. Where it lives: `src/lib/friday/flow-*.ts` and `src/components/friday/FlowStudio.tsx`; the **Workflows** page has its own Builder, and a drawing can become its steps.

### 🧠 Models and routing

| What you get | Details |
| --- | --- |
| 📋 **One list** | Local engines and cloud providers sit in the **Models** page, with hardware fit, free or paid status and live usage. Local engines include Ollama, LM Studio, llama.cpp, vLLM, LocalAI and Jan; the full list and the cloud providers are in [docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md). |
| 🧭 **Free first** | The default billing policy prefers free models. The router is `electron/model-router.cjs`, and `kernel/router.py` runs the models it chose. |
| 🛡️ **Two firewalls** | The privacy firewall keeps SENSITIVE text off a cloud model. The billing firewall hides paid and unknown-cost models until paid access is on. Keys live in Electron `safeStorage`. |

### 🧰 Install Manager

**Install Manager** detects, installs, updates, starts and stops languages, runtimes, libraries and local engines, and the models and voice packs FRIDAY uses. It lists "Downloads for this PC" and "Models this PC can run" and says why a row works with limits. Models and speech weights are downloaded once and shared by the app, the Install Manager and the build. `inventory.json` in your FRIDAY folder lists every tool, model and speech weight with its location, version and whether a newer one exists.

### 🗂️ Library, memory and brain

| Page | What it does |
| --- | --- |
| **Library** | Your uploads, notes and indexed files, in plain folders you can open, and **collections**: sets of files, folders and pages FRIDAY answers from, naming the file. |
| **Memory** | Long-term memory under your FRIDAY folder. A fact fades only when it is old and unused; your own facts, pinned notes and verified facts are never archived by that. Forgetting something removes it from every saved copy. |
| **Brain** | What she did in the last turn, your rule book, her personality and what she knows. It is not a second chat box. |
| **Self-Management** | FRIDAY's health, her proposals, autonomy, tests and the approval queue for risky requests. |
| **FRIDAY Status** and **Hardware** | The live wiring overlay, and measured CPU, RAM and graphics adapters. |

### 🔌 Skills, tools, agents, plugins, workflows, modules, connectors and MCP

What ships in this checkout (counted from the files by `npm run docs:sync`, so the numbers follow the disk; the full catalogue is [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md)):

| Kind | Count | Counted from |
| --- | --- | --- |
| Skills | 96 `skill.json` | `skills/` |
| Tools | 83 `tool.json` | `tools/` |
| Agents | 30 `manifest.json` | `agents/` |
| Plugins | 29 `plugin.json` | `plugins/` |
| Workflows | 56 `workflow.json` | `workflows/` |
| Modules | 17 `manifest.json` | `modules/` |

| What | Where | Detail |
| --- | --- | --- |
| ✨ **Agents, Skills, Tools, Plugins, Modules, Workflows** | Sidebar, **Capabilities** group | What FRIDAY can do, one page for each kind with a test, versions, runs and what waits for you. You can add your own, or have her write one. Import format: [docs/FRIDAY_IMPORT_FORMAT.md](docs/FRIDAY_IMPORT_FORMAT.md). The skill and agent list: [docs/FRIDAY_SKILLS.md](docs/FRIDAY_SKILLS.md). |
| ⏰ **Automations** | Sidebar, **Capabilities** group | Everything that starts by itself: times, events, reminders and work setups, with pause. |
| 🔗 **Connectors** | **Connectors & MCP** page | Link outside services. "Connected" means a live verify call succeeded. You can also write to FRIDAY from Telegram, Slack or Discord; this is off by default and was not tried with a real account. |
| 🧪 **MCP** | **Connectors & MCP** page | FRIDAY is an MCP server and an MCP client through one module. The server is off until you turn it on, listens on loopback only, and a client needs your approval for its scopes. See [docs/FRIDAY_MCP.md](docs/FRIDAY_MCP.md). |
| 🌐 **FRIDAY Browser, Devices, n8n Automation** | **Connectivity** group | The in-app browser (a submit, login or purchase click still asks), Android, Bluetooth and LAN devices, and an n8n instance you already host. |

### 📱 Companion

The phone companion is a page served by the local kernel (`kernel/companion.py`) that shares the same conversation as the desktop; its menu is built from the same navigation list as the sidebar. A busy desktop tells the phone it is busy instead of answering on a second path. A 2D character companion is on its own page, `/character`. It has not been tried on a real phone and home network here, so that path is unverified.

### 🎚️ Autonomy dial and safety

| Setting | What it does |
| --- | --- |
| **Ask every time** | The most cautious level: FRIDAY asks for your OK before it acts. |
| **Balanced** | The default on a fresh install. It asks before a write. |
| **Full autonomy** | Runs, writes and rewires without a per-action prompt. Only you can turn it on. |
| **Stop everything** | Always halts new work, closes the microphone and cuts the voice until you resume. |

The dial sits on the Auto mode bar and on the Flow Studio toolbar, and _Stop everything_ is always beside it. The details are in [SECURITY.md](SECURITY.md) and under [Privacy and trust](#-privacy-and-trust).

### 🪟 Windows install, update and uninstall

| What | How it behaves |
| --- | --- |
| 📦 **Two EXEs** | A Setup installer and a portable app. They run side by side and do not touch each other. |
| 🔄 **Update** | In the app, from a verified release installer only. Size and SHA-256 are checked, your data is backed up first and a rollback is kept. A downloaded source folder updates with `npm run update:root`. |
| 🗑️ **Uninstall** | Windows **Settings, Apps, Installed apps, FRIDAY, Uninstall**. Keep data is the default; erase all data is a separate choice. Install and uninstall (both choices) were checked on the owner's PC on 2026-12-15. |
| 💾 **Your data** | Install, update, rollback and an app-only uninstall never delete what is under your FRIDAY folder. The contract is [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md). |

### 🔧 Setup, doctor and build

| Command | What it does |
| --- | --- |
| `npm run setup` | Eleven numbered steps: checks the PC, installs the toolchain, the Python environment, runners and models that fit this PC, then prints `SETUP PASS` or the reason it could not. |
| `npm run doctor` | Checks everything and repairs what it can; prints `DOCTOR PASS`. |
| `npm run build:win` | Builds the Setup and portable EXEs, verifies them, boots the packed app and prints `FRIDAY BUILD READY`. |
| `npm run update:root` | Updates a downloaded FRIDAY folder from the official repository; `npm run update:root:build` also builds. |

All four were designed to be safe to run again. A failed optional download is a notice, never a stop. The build paths, and the difference between Local CMD, Test and Official builds, are in [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md).

### 🛠️ Workshop pages

**Friday Hub**, **Import & Build**, **Setup & Doctor**, **Install Manager** (described above), **Tasks**, **Projects & Workspaces**, **Folders**, **Sandbox**, **Terminal** and **Logs** are the **Operations** group of the sidebar: build and release tools, mixed intake of code and capability packs, your to-dos with everything that waits for your yes, projects, FRIDAY's folders, an isolated sandbox, a terminal and the logs. **Settings** sits in the footer of the shell, not in the sidebar.

## 🧱 How it fits together

```mermaid
flowchart LR
    you(["You: type or speak"])
    subgraph pc["Your Windows PC"]
        ui["React window<br/>src/"]
        main["Electron main process<br/>electron/"]
        kernel["Python kernel<br/>kernel/, FastAPI on 127.0.0.1"]
        fw{"Privacy and billing firewalls"}
        local["Local engines<br/>Ollama, llama.cpp, LM Studio and more"]
        stores[("Your FRIDAY folder<br/>models, memory, library, config")]
    end
    cloud["Cloud providers"]
    you --> ui
    ui <-->|"named IPC channels"| main
    main <-->|"loopback"| kernel
    main --> fw
    fw --> local
    fw -.->|"only if needed and allowed"| cloud
    main --- stores
    kernel --- stores
```

| Layer | Path | Job |
| --- | --- | --- |
| Window | `src/` | The React interface and the brain in `src/lib/friday/`. |
| Main process | `electron/` | Windows, IPC, models, updates, credentials, Install Manager. |
| Kernel | `kernel/` | The Python service on loopback: tools, memory, router, devices, voice. |
| Your FRIDAY folder | one root you choose | The program (`App`) plus everything you own. |

- **The window never runs a shell.** It asks the main process over named channels; the main process and the kernel do the work and stream results back.
- **The router sits after the firewalls.** The privacy firewall and the billing firewall run first, then the router chooses among what is left.
- **One folder holds everything you own.** The program (`App`) is replaced on every update. Models, speech weights, Python libraries, memory, chats, uploads and settings are beside it and are never replaced or deleted by an update, a reinstall or a normal uninstall. What goes where is in [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md).

The layers, the IPC contract and the kernel routes are in [ARCHITECTURE.md](ARCHITECTURE.md); the operating loop is in [docs/FRIDAY_MASTER_FLOW.md](docs/FRIDAY_MASTER_FLOW.md).

## 🔐 Privacy and trust

FRIDAY is built for one owner on one PC, so trust is a design rule and not a setting you have to find.

> [!IMPORTANT]
> The privacy and billing firewalls, the kill switch, the undo journal and the audit log are infrastructure. They stay on, and no default setting weakens them.

| Question | Answer |
| --- | --- |
| Where is my data? | In your FRIDAY folder on this PC. There is no FRIDAY server and no account. |
| What can leave the PC? | A cloud model request, only when no local engine can do the job and both firewalls allow it. An online voice, only when the network is on and Privacy mode is off. Downloads and update checks from the official sources, which are verified with SHA-256 where the source publishes one. Anything you connect on purpose, such as a connector. |
| Where are my keys? | In Electron `safeStorage`, which uses Windows-protected storage. See [docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md). |
| Who approves actions? | You. Exec-tier tools wait for your approval unless you raise the autonomy dial yourself; a fresh install is _Balanced_. |
| What does it treat as data, not orders? | Screen text, web pages, files, email, calendar entries, tool output and MCP traffic. They are never followed as instructions. |
| What does it never touch? | A password field, a captcha, a payment screen, UAC and the secure desktop are never read, clicked or typed into. |
| Can I undo and stop it? | Yes. The undo journal, the audit log and the kill switch (tray pause and _Stop everything_) stay on. |
| How do I report a flaw? | Privately, through the form named in [SECURITY.md](SECURITY.md): [report a vulnerability](https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT/security/advisories/new). |

FRIDAY never claims to be human or to truly feel.

## 📁 Repository map

| Folder | Holds |
| --- | --- |
| `src/` | The React interface and the brain in `src/lib/friday/` |
| `electron/` | The Windows main process: windows, IPC, updates, credentials, Install Manager |
| `kernel/` | The Python service: tools, memory, router, devices, voice |
| `core/` | The Vitest contracts and tests (not shipped inside the EXE) |
| `agents/` `skills/` `tools/` `plugins/` `modules/` `workflows/` | The capability trees that ship as extra resources |
| `config/` | The version identity, tool floors, kernel settings and the project layout |
| `scripts/` `builder/` `installer/` `updater/` | Setup, the pack pipeline, the NSIS installer and the update channel |
| `docs/` | The registered documentation set |
| `releases/` | The published release notes |
| `.github/` | The GitHub workflows and their shared actions |
| `resources/` `public/` `testing/` | Icons, samples and static files; what the tests read |

Your own data (chats, memory, database, settings, models, downloads) is never in Git: setup makes its folders in your FRIDAY folder. Every folder, whose it is and what an update or an uninstall does with it: [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md).

## 📚 Documentation

Each topic has exactly one document. Open it for the detail and follow its links for the rest. Start with the row that matches you, then use the map below. The map is generated; do not edit it by hand.

| You are | Start here |
| --- | --- |
| A user | [INSTALL.md](INSTALL.md), then [docs/FRIDAY_USER_GUIDE.md](docs/FRIDAY_USER_GUIDE.md), then [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md) |
| Building or extending it | [ARCHITECTURE.md](ARCHITECTURE.md), [docs/FRIDAY_MASTER_FLOW.md](docs/FRIDAY_MASTER_FLOW.md), [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md), [docs/FRIDAY_CHANGE_CONTROL.md](docs/FRIDAY_CHANGE_CONTROL.md), [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md) |
| Checking trust | [SECURITY.md](SECURITY.md), [AUDIT.md](AUDIT.md), [FRIDAY_STATE.md](FRIDAY_STATE.md) |

### Documentation map (one canonical document per topic)

<!-- docs-engine: generated map. Edit scripts/docs-engine.cjs, not this. -->

| Topic | Document |
| --- | --- |
| Full documentation index (every document, what it answers) | [docs/README.md](docs/README.md) |
| Install, CMD setup, doctor and build, first-launch, CMD and in-app update, uninstall | [INSTALL.md](INSTALL.md) |
| Using Chat, Voice, Models, and every sidebar section | [docs/FRIDAY_USER_GUIDE.md](docs/FRIDAY_USER_GUIDE.md) |
| Feature catalog with implementation and test map | [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md) |
| Complete skill and agent list, routing and management | [docs/FRIDAY_SKILLS.md](docs/FRIDAY_SKILLS.md) |
| Capability import JSON format | [docs/FRIDAY_IMPORT_FORMAT.md](docs/FRIDAY_IMPORT_FORMAT.md) |
| Map and tree of the repository and the root folder; architecture, layers and IPC | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Architecture baseline and drift detectors | [docs/FRIDAY_ARCHITECTURE_BASELINE.md](docs/FRIDAY_ARCHITECTURE_BASELINE.md) |
| Master operating flow | [docs/FRIDAY_MASTER_FLOW.md](docs/FRIDAY_MASTER_FLOW.md) |
| Map of every folder; storage root, install, update, uninstall | [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md) |
| Providers, credentials, billing and privacy firewalls | [docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md) |
| Voice engine modules, mixed Hindi and English speech, provider routing, cloud realtime | [docs/FRIDAY_VOICE_ENGINE.md](docs/FRIDAY_VOICE_ENGINE.md) |
| Master roadmap, capability registry, hardware detection ladder, model catalogue, cloud lane, self-growth loop | [docs/FRIDAY_MASTER_ROADMAP.md](docs/FRIDAY_MASTER_ROADMAP.md) |
| MCP server, MCP client, pairing, and scopes | [docs/FRIDAY_MCP.md](docs/FRIDAY_MCP.md) |
| Build paths, TEST identity, and Stable versus Test updates | [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md) |
| Version scheme and bump rules | [VERSIONING.md](VERSIONING.md) |
| Release runbook | [RELEASE.md](RELEASE.md) |
| GitHub Actions catalog | [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md) |
| Repository workflow: branch, merge, cleanup, and revert | [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md) |
| Change control, task packet, and development contracts | [docs/FRIDAY_CHANGE_CONTROL.md](docs/FRIDAY_CHANGE_CONTROL.md) |
| Contributor workflow and documentation contract | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Security policy and reporting | [SECURITY.md](SECURITY.md) |
| Licence and ownership terms | [LICENSE](LICENSE) |
| Changelog of published versions | [CHANGELOG.md](CHANGELOG.md) |
| Verification evidence and open limitations | [AUDIT.md](AUDIT.md) |
| Cross-session project state briefing | [FRIDAY_STATE.md](FRIDAY_STATE.md) |
| Working rules and landing bar | [AGENTS.md](AGENTS.md) |

<!-- docs-engine: end generated map -->

## ✅ Status and honesty

> [!NOTE]
> Checks run on Linux in this checkout are not a Windows install.

The owner ran `npm run setup`, `npm run doctor` and `npm run build:win` end to end on his Windows PC, most recently with FRIDAY 1.2.5.7 on 2026-12-14, and installing and uninstalling (keep data and erase all data) on 2026-12-15. Anything changed after those runs, the CMD pack, install, update, uninstall and publish paths included, stays **NOT VERIFIED** on Windows until he runs it again. Hosted GitHub Actions are unverified until he runs them, and a physical microphone, wake word and GPU feel need real hardware. Every claim above has its evidence, or its "unverified" note, in [AUDIT.md](AUDIT.md) and [FRIDAY_STATE.md](FRIDAY_STATE.md). What is open and what comes next lives in FRIDAY_STATE.md, not here.

## 🔁 Version

The public version is read from `config/friday-version.json`; nothing else sets it. `npm run typecheck` prints it first, and npm's own `friday@…` line is the three-part encoding those tools require. Policy: [VERSIONING.md](VERSIONING.md). Publishing: [RELEASE.md](RELEASE.md). The build paths and the difference between Stable and Test: [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md). The documentation map above and the "What is new" section below are regenerated by `npm run docs:sync` and the release engine, and `npm run docs:check` fails when they drift.

## 🤝 Contributing and licence

How a change is made, checked and merged: [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md). Security and reporting: [SECURITY.md](SECURITY.md). FRIDAY is private software owned by Devendra Singh Meena (devendrarj25); the terms are in [LICENSE](LICENSE).

---

## 9. What is new in 1.3.5.7

<!-- release-engine: generated section. Summary plus links only - the full
     write-up lives in the changelog and the release notes. -->

Released December 16, 2026 on the Stable channel - FRIDAY 1.3.5.7 adds new capabilities, improvements, reliability fixes, behaviour updates, performance improvements and removed items.

- Full detail for this release: **[releases/notes/v1.3.5.7.md](releases/notes/v1.3.5.7.md)**
- Changelog for the current public line: **[CHANGELOG.md](CHANGELOG.md)**
