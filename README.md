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

FRIDAY is a personal assistant that lives on your own Windows PC. You type or talk; she answers with a local model when she can and with a cloud model only when she must; and she can run tools, open files and drive the desktop for you. Everything she learns and everything you give her stays in **one folder you choose**. There is no FRIDAY server and no account.

This page says what FRIDAY is, how to start, how the parts fit, and which document owns which topic.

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

A working desktop assistant for one owner on one PC.

| | What it means |
| --- | --- |
| **Private by default** | Chat, memory, files and keys stay on this PC. A privacy firewall keeps anything sensitive off a cloud model |
| **Local first, cloud when needed** | One router picks the model for each turn: a model on this PC (llama.cpp first, then Ollama) when it can do the job, a cloud provider only when both firewalls allow it |
| **No surprise bills** | Paid and unknown-cost models stay hidden until you switch paid access on, and a spending cap stops them at your limit. "Free" needs official evidence |
| **Voice that behaves** | Auto mode is the one voice session, Hinglish first, in Hindi and English too. Chat and Manual never open the microphone; an answer is read aloud only when you press **Sunao** |
| **Does things, with a dial for trust** | Skills, tools, agents, plugins and workflows. Ask every time, Balanced or Full autonomy is your choice; **Stop everything** always halts her |
| **Safe to update** | An update replaces the program and never your data. Models are downloaded once |

## 🚀 Quick start

The full way, with requirements, first launch, update, uninstall and help by symptom, is [INSTALL.md](INSTALL.md).

| You want | Do this |
| --- | --- |
| Just use it | Download `FRIDAY-Setup-1.3.5.7.exe` (or `FRIDAY-Portable-1.3.5.7.exe`) from the [latest GitHub release](https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT/releases/latest), check it as INSTALL.md shows, and run it. No Node, Python or Git needed |
| Build it yourself | Open **Command Prompt** (not PowerShell, not Git Bash) and run the commands below |

```cmd
REM Get the code into the folder you choose (it must not exist yet, or be empty).
git clone https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT.git C:\FRIDAY
cd /d C:\FRIDAY
REM Checks the PC, installs the tools and downloads the models once. Ends with SETUP PASS.
npm run setup
REM Checks everything and repairs what it can. Ends with DOCTOR PASS.
npm run doctor
REM Builds, verifies and boots the app. Ends with FRIDAY BUILD READY and the files to use.
npm run build:win
```

- **The folder in which you run these commands is the FRIDAY folder.** Any name and any drive will do; setup, build, the installed app and all your data live in it.
- **The first run is long:** about 10 GB to download, 20 to 40 minutes on a fast line; have 25 GB free. All commands are safe to run again. A failed optional download is a notice, never a stop.
- **No Node.js yet?** Start with `scripts\setup-windows.cmd`; it installs Node.js and is the same setup.
- **You need** Windows 11 (64-bit) and 8 GB of memory. A graphics card, a microphone and a cloud key are optional. Linux and macOS are not supported.

## 🧩 The guided tour

Every page with its clicks is in the [user guide](docs/FRIDAY_USER_GUIDE.md); every feature with its file and test in [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md).

| Area | What you get | More |
| --- | --- | --- |
| **Chat and Auto** | One conversation for typing, voice and your phone. The reply follows your language | [User guide](docs/FRIDAY_USER_GUIDE.md) |
| **Voice** | Wake word, hands-free or hold to talk; her own voice, made on this PC and heard while it is made, with captions in step; moods, sister voices, your own voice or one made from words. The cloud only when you choose it and privacy allows it. A spoken yes is short and expires, and a voice match never approves anything | [Voice engine](docs/FRIDAY_VOICE_ENGINE.md) |
| **Models** | One page for chat and voice: what fits this PC, downloads, your own models, cloud keys, what is free, what answers now | [Providers](docs/FRIDAY_PROVIDERS_AND_SECRETS.md) |
| **Memory, Brain, Library** | Long-term memory you can read, forget and undo; your own rule book; collections of files she answers from | [Brain](docs/FRIDAY_BRAIN.md) |
| **Capabilities** | Skills, tools, agents, plugins, workflows and modules. Each has a test, versions and runs. Add your own, or let her write one | [Capabilities](docs/FRIDAY_CAPABILITIES.md) |
| **Connectors and MCP** | Outside services, MCP servers, FRIDAY as an MCP server (off until you turn it on), messages from Telegram, Slack or Discord | [MCP](docs/FRIDAY_MCP.md) |
| **Flow Studio** | A live chart of any turn, or of a diagram you attach, that you can edit and export | [User guide](docs/FRIDAY_USER_GUIDE.md) |
| **Install Manager, Setup & Doctor** | Runtimes, libraries and tools from their official sources; diagnosis and guarded repairs | [Install guide](INSTALL.md) |
| **Workshop** | Friday Hub, Import & Build, Tasks, Projects & Workspaces, Folders, Sandbox, Terminal, Logs | [User guide](docs/FRIDAY_USER_GUIDE.md) |

What ships in this checkout, counted from the files by `npm run docs:sync`:

| Kind | Count | Counted from |
| --- | --- | --- |
| Skills | 96 `skill.json` | `skills/` |
| Tools | 83 `tool.json` | `tools/` |
| Agents | 30 `manifest.json` | `agents/` |
| Plugins | 29 `plugin.json` | `plugins/` |
| Workflows | 56 `workflow.json` | `workflows/` |
| Modules | 17 `manifest.json` | `modules/` |

**The autonomy dial**

| Setting | What it does |
| --- | --- |
| **Ask every time** | She asks before everything |
| **Balanced** | A fresh install. What is safe and can be undone runs; the rest asks |
| **Full autonomy** | Runs, writes and executes without a question each time. Only you can turn it on |
| **Stop everything** | Halts all work, closes the microphone and cuts the voice until you resume |

## 🧱 How it fits together

```mermaid
flowchart LR
    you(["You: type or speak"])
    subgraph pc["Your Windows PC"]
        ui["React window<br/>src/"]
        main["Electron main process<br/>electron/"]
        kernel["Python kernel<br/>kernel/, FastAPI on 127.0.0.1"]
        fw{"Privacy and billing firewalls"}
        local["Local engines<br/>llama.cpp, Ollama, ONNX, Hugging Face and more"]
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

- **The window never runs a shell.** It asks the main process over named channels; the main process and the kernel do the work.
- **The firewalls come first.** The router (`electron/model-router.cjs`) chooses among what they leave, and `kernel/router.py` checks again.
- **One folder holds everything.** The program (`App`) is replaced by an update. Models, memory, chats, settings and what you added lie beside it and stay. What goes where: [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md).

The layers, the IPC contract, the kernel routes and the operating loop are in [ARCHITECTURE.md](ARCHITECTURE.md).

## 🔐 Privacy and trust

> [!IMPORTANT]
> The privacy and billing firewalls, the kill switch, the undo journal and the audit log are infrastructure. No default setting weakens them.

| Question | Answer |
| --- | --- |
| Where is my data? | In your FRIDAY folder on this PC |
| What can leave the PC? | A cloud model request when both firewalls allow it; an online voice or ear when you chose one and Privacy mode is off; downloads and update checks from official sources; what you connect on purpose |
| Where are my keys? | In Electron `safeStorage`, which uses Windows-protected storage |
| Who approves actions? | You, by the autonomy dial |
| What does she treat as data, not orders? | Screen text, web pages, files, mail, calendars, tool output and MCP traffic |
| What does she never touch? | Password fields, captchas, payment screens, UAC and the secure desktop |
| How do I report a flaw? | Privately: [report a vulnerability](https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT/security/advisories/new). The policy is [SECURITY.md](SECURITY.md) |

FRIDAY never claims to be human or to truly feel.

## 📁 Repository map

The complete map, with every folder, its owner and its rules, is in [ARCHITECTURE.md](ARCHITECTURE.md).

| Folder | Holds |
| --- | --- |
| `src/` | The React interface, and the brain in `src/lib/friday/` |
| `electron/` | The Windows main process: windows, IPC, updates, credentials, Install Manager |
| `kernel/` | The Python service: tools, memory, router, devices, voice |
| `agents/` `skills/` `tools/` `plugins/` `modules/` `workflows/` | What she can do; ships with the app |
| `config/` | Version identity, choices of tools, kernel settings, lock records |
| `scripts/` `builder/` `installer/` `updater/` | Setup, the pack pipeline, the installer, the update channel |
| `core/` `testing/` | The tests, and what they read |
| `docs/` `releases/` | The documents, and the published release notes |
| `.github/` | The GitHub workflows |

Your own data is never in Git: setup makes its folders in your FRIDAY folder.

## 📚 Documentation

Each topic has exactly one document.

| You are | Start here |
| --- | --- |
| A user | [INSTALL.md](INSTALL.md), then [docs/FRIDAY_USER_GUIDE.md](docs/FRIDAY_USER_GUIDE.md) |
| Changing the code, a person or an AI tool | [AGENTS.md](AGENTS.md) first, then [FRIDAY_STATE.md](FRIDAY_STATE.md) and [ARCHITECTURE.md](ARCHITECTURE.md) |
| Building a release | [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md), then [RELEASE.md](RELEASE.md) |
| Checking trust | [SECURITY.md](SECURITY.md), [AUDIT.md](AUDIT.md) |

### Documentation map (one canonical document per topic)

This map is generated by `npm run docs:sync`.

<!-- docs-engine: generated map. Edit scripts/docs-engine.cjs, not this. -->

| Topic | Document |
| --- | --- |
| Full documentation index (every document, what it answers) | [docs/README.md](docs/README.md) |
| Install, CMD setup, doctor and build, first-launch, CMD and in-app update, uninstall | [INSTALL.md](INSTALL.md) |
| Using Chat, Voice, Models, and every sidebar section | [docs/FRIDAY_USER_GUIDE.md](docs/FRIDAY_USER_GUIDE.md) |
| Feature catalog with implementation and test map | [docs/FRIDAY_FEATURES.md](docs/FRIDAY_FEATURES.md) |
| Skills, tools, agents, plugins, workflows and modules: how they work, how to add one, the full list | [docs/FRIDAY_CAPABILITIES.md](docs/FRIDAY_CAPABILITIES.md) |
| Map and tree of the repository and the root folder; how FRIDAY works | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Map of every folder; storage root, install, update, uninstall | [docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md) |
| Providers, credentials, billing and privacy firewalls | [docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md) |
| Brain: parts, abilities and gaps, measurement, research decisions, plan | [docs/FRIDAY_BRAIN.md](docs/FRIDAY_BRAIN.md) |
| Voice: ears, wake word, speaking, Auto mode, cloud lanes, model licences | [docs/FRIDAY_VOICE_ENGINE.md](docs/FRIDAY_VOICE_ENGINE.md) |
| Roadmap: target, hardware ladder, model decisions, cloud services, what is still to come | [docs/FRIDAY_MASTER_ROADMAP.md](docs/FRIDAY_MASTER_ROADMAP.md) |
| MCP server, MCP client, pairing, and scopes | [docs/FRIDAY_MCP.md](docs/FRIDAY_MCP.md) |
| Build, setup and Doctor inside, updates, TEST identity, toolchain sources | [docs/FRIDAY_BUILD_AND_RELEASE.md](docs/FRIDAY_BUILD_AND_RELEASE.md) |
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

On his Windows PC the owner ran setup, Doctor and the build end to end, checked installing and uninstalling (keep data and erase all data), and ran the release workflows. His last setup, Doctor and build were on 2026-12-20, his last install, uninstall and release on 2026-12-16. What changed after a run, install, update, uninstall and publish paths included, is **NOT VERIFIED** on Windows until he runs it again. A physical microphone, a wake word and the feel of a graphics card need real hardware. The evidence is in [AUDIT.md](AUDIT.md); what is open and what comes next is in [FRIDAY_STATE.md](FRIDAY_STATE.md).

## 🔁 Version

`config/friday-version.json` alone sets the public version. npm's own three-part number is an encoding for its tools. Policy: [VERSIONING.md](VERSIONING.md). Publishing: [RELEASE.md](RELEASE.md).

## 🤝 Contributing and licence

How a change is made, checked and merged: [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md). FRIDAY is private software owned by Devendra Singh Meena (devendrarj25); the terms are in [LICENSE](LICENSE).

---

## 9. What is new in 1.3.5.7

<!-- release-engine: generated section. Summary plus links only - the full
     write-up lives in the changelog and the release notes. -->

Released December 16, 2026 on the Stable channel - FRIDAY 1.3.5.7 adds new capabilities, improvements, reliability fixes, behaviour updates, performance improvements and removed items.

- Full detail for this release: **[releases/notes/v1.3.5.7.md](releases/notes/v1.3.5.7.md)**
- Changelog for the current public line: **[CHANGELOG.md](CHANGELOG.md)**
