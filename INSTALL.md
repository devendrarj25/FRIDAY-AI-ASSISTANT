# FRIDAY — Windows Install and Build Guide

**Shipping version: 1.3.5.7**  
**Publisher:** Devendra Singh Meena (devendrarj25)

FRIDAY - AI ASSISTANT: A Private, Autonomous and Self Learning OS Based on Local & Cloud Models.

> 🧭 **This guide takes you from nothing to a working FRIDAY on a Windows PC, one small step at a time.** Get the program (download it, or build it yourself), install it, open it, add a model, check that it works, keep it up to date, and remove it when you want. You need no programming. Follow the numbered steps in order; the **You should see** lines tell you whether a step worked.

What stands elsewhere: every page of the running app in the [user guide](docs/FRIDAY_USER_GUIDE.md), what lies where on the disk in the [storage contract](docs/FRIDAY_STORAGE_CONTRACT.md), keys and privacy in [providers and secrets](docs/FRIDAY_PROVIDERS_AND_SECRETS.md), how setup and the build work inside in the [build guide](docs/FRIDAY_BUILD_AND_RELEASE.md).

## Start here (5 minutes)

**For whom:** you have a Windows PC and never used a command line. **Where you end:** the FRIDAY window is open, a model answers "hello", and you know where your data lives. **Time:** about 5 minutes of your own work, plus the download and the first start.

Before you begin:

- [ ] Windows 11, 64-bit (press the Windows key and **R**, type `winver`, Enter: the build number is 22000 or higher).
- [ ] At least 8 GB of RAM and about 6 GB of free disk space, plus room for models ([section 3.3](#33-prerequisites-checklist)).
- [ ] An internet connection for the download and the first start.
- [ ] You are signed in as the user who will use FRIDAY. No administrator rights are needed.

1. **Download the Setup program.** Open the [FRIDAY releases page](https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT/releases), the release **v1.3.5.7**, and under **Assets** download `FRIDAY-Setup-1.3.5.7.exe` and `SHA256SUMS.txt`.
   - You should see: both files in **Downloads**.
2. **Check the file** with the two commands of [section 4.1](#41-verify-the-download).
   - You should see: `True`. If not, delete the file and download it again; never run a file whose check fails.
3. **Run the Setup program.** Double-click it. If Windows shows **Windows protected your PC**, choose **More info**, then **Run anyway**, but only because you checked the file ([section 4.2](#42-smartscreen-smart-app-control-and-antivirus)).
   - You should see: the FRIDAY Setup wizard.
4. **Choose your FRIDAY folder, then Install.** Keep the default or type a short local one such as `D:\FRIDAY`. It will hold all your data. The last part prepares the Python engine and can take several minutes.
   - You should see: the last page with **Launch FRIDAY** ticked. If the folder is refused: [section 16.9.1](#1691-folder-rules-and-portable-details).
5. **Open FRIDAY and wait for the engine.** Open **FRIDAY Status** in the left menu; a few minutes on the very first start is normal.
   - You should see: the kernel is ready. If not: [section 7](#7-open-friday-the-first-time) and [section 15](#15-quick-fixes).
6. **Add a model and say hello.** **Models**, **Local**, **Get models**: pick one marked **Optimal** or **Supported** and press **Install**. Or connect a free cloud key ([section 9](#9-connect-a-cloud-provider-with-an-api-key)). Then open **Friday (Main Window)**, choose Manual, type `hello` and send.
   - You should see: an answer that streams in. If not: [section 8](#8-install-models-so-friday-can-think-hear-and-speak) and [section 10](#10-check-that-friday-really-works).

Your data stays in your FRIDAY folder when you update, reinstall, or uninstall with **keep data**.

## Contents

- [0. Quick start](#0-quick-start) · [1. The way on one line](#1-the-way-on-one-line) · [2. Words and marks](#2-words-and-marks)
- [3. Before you start](#3-before-you-start): [the floor](#31-the-floor-and-the-rest), [what each PC gets](#32-what-each-kind-of-pc-gets), [checklist](#33-prerequisites-checklist), [downloads and sizes](#34-what-is-downloaded-and-how-big), [offline and slow networks](#35-offline-slow-and-restricted-networks)
- [4. Path A: install the ready-made program](#4-path-a-install-the-ready-made-program-from-github): [verify](#41-verify-the-download), [SmartScreen and antivirus](#42-smartscreen-smart-app-control-and-antivirus)
- [5. Path B: build the program yourself](#5-path-b-build-the-program-yourself): [Git](#51-install-git), [the code](#52-get-the-code-into-your-friday-folder), [setup](#53-run-setup), [Doctor](#54-run-doctor), [build](#55-build-the-exe)
- [6. Install the program you built](#6-install-the-program-you-built) · [7. Open FRIDAY the first time](#7-open-friday-the-first-time)
- [8. Install models](#8-install-models-so-friday-can-think-hear-and-speak) · [9. Connect a cloud provider](#9-connect-a-cloud-provider-with-an-api-key) · [10. Check that it works](#10-check-that-friday-really-works) · [11. Safety settings](#11-safety-settings-in-plain-words)
- [12. Update](#12-update-friday): [in the app](#121-from-inside-the-app-the-normal-way), [the folder from GitHub](#125-update-the-whole-friday-folder-from-github), [the way back](#127-the-way-back)
- [13. Reinstall or move](#13-reinstall-friday) · [14. Uninstall](#14-uninstall-friday)
- [15. Quick fixes](#15-quick-fixes): [logs](#151-where-the-logs-are), [a report](#152-collect-a-diagnostic-report)
- [16. Technical reference](#16-technical-reference): [switches](#161-what-npm-run-setup-does-inside), [files](#165-where-files-land), [technical troubleshooting](#166-troubleshooting-technical), [signing](#167-signing-a-packed-exe-optional), [the installer](#169-the-setup-installer-step-by-step)
- [17. Command reference](#17-command-reference) · [18. FAQ](#18-faq) · [19. What is verified](#19-what-is-verified-and-what-is-not)

## 0. Quick start

Every command runs in the **Command Prompt**: press the Windows key, type `cmd`, press Enter.

| I want to... | Do this | Detail |
| --- | --- | --- |
| 🙂 **just use FRIDAY** | Download `FRIDAY-Setup-1.3.5.7.exe`, check it, run it | [section 4](#4-path-a-install-the-ready-made-program-from-github) |
| 🛠️ **build it from the source** | The five commands below | [section 5](#5-path-b-build-the-program-yourself) |
| 🔄 **update an installed FRIDAY** | **Settings, Updates**, **Check for updates**, **Install** | [section 12.1](#121-from-inside-the-app-the-normal-way) |
| 🔄 **update my source folder and rebuild** | `npm run update:root:build` | [section 12.5](#125-update-the-whole-friday-folder-from-github) |
| ♻️ **reinstall** | Run Setup again over the same folder | [section 13](#13-reinstall-friday) |
| 🗑️ **uninstall** | Windows **Settings, Apps, Installed apps, FRIDAY, Uninstall** | [section 14](#14-uninstall-friday) |
| 🩺 **something is wrong** | `npm run doctor`, or **Setup & Doctor** in the app | [section 15](#15-quick-fixes) |

```cmd
git clone https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT.git C:\FRIDAY
cd /d C:\FRIDAY
scripts\setup-windows.cmd
npm run doctor
npm run build:win
```

Then run the Setup EXE you built ([section 6](#6-install-the-program-you-built)). If one of them stops, run the same line again: it goes on where it stopped.

## 1. The way on one line

```text
 SETUP  ──▶  DOCTOR  ──▶  BUILD  ──▶  INSTALL  ──▶  OPEN  ──▶  MAKE IT WORK  ──▶  UPDATE
 11 steps    10 checks    13 steps    Setup EXE    first run   model + key + voice   in-app or CMD
```

| Command | You see | It ends with |
| --- | --- | --- |
| `scripts\setup-windows.cmd` or `npm run setup` | A PC check, the plan for this PC, then `Step 1 of 11` to `Step 11 of 11`. 20 to 40 minutes the first time | A result table, `READY TO BUILD  npm run build:win`, `SETUP PASS - FRIDAY is ready to test, build and run.` |
| `npm run doctor` | `doctor 1/10` to `doctor 10/10`, then `STATE`, `STEP`, `WHAT HAPPENED` | `DOCTOR PASS - FRIDAY is ready to test, build and run.` |
| `npm run build:win` | Setup and Doctor only when this PC needs them, then `build 1/13` to `build 13/13`. About 10 minutes | `FRIDAY BUILD READY`, the paths, an **INSTALL GUIDE**, `READY TO INSTALL FRIDAY` |

## 2. Words and marks

| Mark | Meaning |
| --- | --- |
| 🟢 **PASS / DONE / FIXED / KEPT** | It worked, or it was already right |
| 🟡 **NOTICE / LATER** | Not finished, but nothing stops. The line names the command that finishes it |
| 🔴 **FAILED / NOT READY** | A real blocker, with its reason and the one command to run next |
| ⏳ **NEEDS YOU** | Only you can finish it: a restart, a driver, a sign-in |
| 🧪 **unverified on Windows** | Tested on Linux, not yet run on a real Windows PC ([section 19](#19-what-is-verified-and-what-is-not)) |

| Word | Meaning |
| --- | --- |
| **CMD, Command Prompt** | The black text window of Windows. Not Git Bash, not PowerShell, unless a step says so |
| **EXE** | A Windows program file. FRIDAY comes as **Setup** (installs, can be uninstalled) and **Portable** (runs without installing) |
| **FRIDAY folder ("root")** | The one folder with everything that is yours; written `<root>` here. The program sits in `<root>\App`. Default: `%USERPROFILE%\FRIDAY-AI-ASSISTANT` |
| **Kernel** | FRIDAY's engine, a Python program beside the window. "Ready" means it runs |
| **Model** | The AI that writes the answers. A **local** one runs on your PC and works offline, a **cloud** one runs at a company and needs a key |
| **Provider, API key** | The company with the cloud models, and the secret text it gives you. Treat a key like a password |
| **Runner** | A program that runs a local model: llama.cpp is the main one, Ollama the second |
| **GPU, VRAM** | The graphics card and its own memory. Integrated graphics count as no card for chat models |
| **Doctor** | FRIDAY's checker and repairer: `npm run doctor`, or the page **Setup & Doctor** |
| **Plan** | What setup decides this PC can run well. A part it cannot run is not in the plan: no row, no download, no error |
| **Snapshot** | The safety copy an update of the folder makes first |

## 3. Before you start

### 3.1 The floor and the rest

| Need | What FRIDAY asks |
| --- | --- |
| 🪟 **Windows** | Windows 11, any edition, 64-bit; ARM64 too. Below build 22000 setup prints one notice and stops before any download |
| 🧮 **RAM** | 8 GB installed is the floor. More than 64 GB is planned as 64 GB |
| 💾 **Disk** | Path A about 6 GB plus models. Path B **at least 25 GB free** on the drive of the folder; setup stops below 8 GB, the build needs 15 GB |
| 🌐 **Internet** | For the first install and every download |
| 📁 **A good folder** | Short, plain, local: `C:\FRIDAY`, `D:\FRIDAY`. Not in `Program Files` or `Windows`, not in OneDrive, Dropbox or Google Drive: they lock files and slow everything |
| 👤 **Account** | Your everyday user. FRIDAY installs for that user. Do not "Run as administrator" unless that account should own FRIDAY |
| 🎤 **Mic, speakers** | Only to talk to FRIDAY |
| 🔑 **Cloud key** | Only for cloud models |

Linux and macOS are not a target: setup and the build need `winget`, `msiexec` and `cmd.exe`.

### 3.2 What each kind of PC gets

Setup measures the PC first and prints the plan before it downloads anything. Models are chosen by the total RAM or the total video memory (`config/chat-tiers.json`), never by what is free at the moment.

| Your PC | Chat runs on | What setup installs | What to expect |
| --- | --- | --- | --- |
| 🧠 **CPU only, 8 GB** | CPU | llama.cpp for the CPU, Ollama | `qwen3.5:2b-q4_K_M` for everything. Works, slower |
| 🧠 **CPU only, more RAM** | CPU | the same | Steps at 12, 16, 32, 48 and 64 GB; 16 GB gets `gemma4:e2b-it-qat` to talk and `gemma4:e4b-it-qat` to write |
| 🟩 **NVIDIA** (driver 551.61 or newer, 4 GB or more) | the card, CUDA | llama.cpp with CUDA 12.4 or 13.5 by driver and card; the CUDA 12 libraries and ONNX Runtime for the GPU from driver 576 | By video memory: 6 GB gets `gemma4:e4b-it-qat` for talk and chat, and a larger model for hard work; bigger cards get bigger models ([the whole table](docs/FRIDAY_PROVIDERS_AND_SECRETS.md#12-hardware-plan-chat-models-and-the-context-window)) |
| 🟩 **NVIDIA, driver old or missing** | CPU, or Vulkan | the CPU or Vulkan build | Started as administrator, setup installs NVIDIA's newest driver for your card, never over a PC maker's one |
| 🟥 **AMD** (dedicated, 6 GB or more) | the card, Vulkan | the Vulkan builds, DirectML | By video memory; an APU counts as no card |
| 🟦 **Intel Arc** (dedicated, 6 GB or more) | the card, Vulkan | the same as AMD | Intel's integrated graphics count as no card |
| 🔀 **Hybrid laptop** | the dedicated card | the build for that card | The plan shows where each model runs |
| 🧩 **Older CPU without AVX2** | CPU | the plain CPU build | A small model |
| 🦾 **Windows on ARM64** | CPU | the native build when there is one, else x64 by emulation | A small model |

You can always add larger or smaller models later in **Models**. Speeds are estimates until measured on real hardware.

### 3.3 Prerequisites checklist

**Always**

- [ ] **Windows 11, 64-bit.** Check: Windows key and **R**, `winver`.
- [ ] **8 GB of RAM or more.** Check: **Settings, System, About, Installed RAM**.
- [ ] **Free disk space:** about 6 GB for Path A (3 GB for an update), 25 GB for Path B. Check: File Explorer, **This PC**.
- [ ] **A local folder you control**, such as `D:\FRIDAY`.
- [ ] **Internet for the first install.**

**Only if you use that part**

- [ ] **Administrator rights:** not for Path A. Path B may ask Windows (UAC) to install a tool such as Git or Python; answer **Yes**.
- [ ] **A graphics card:** optional; it runs bigger models faster ([section 3.2](#32-what-each-kind-of-pc-gets)).
- [ ] **A cloud key** for cloud models ([section 9](#9-connect-a-cloud-provider-with-an-api-key)).
- [ ] **A GitHub token** only to update from a private repository ([section 12.1](#121-from-inside-the-app-the-normal-way)).
- [ ] **For the brain tuning kit:** an NVIDIA card with 6 GB and 60 GB of free disk.

### 3.4 What is downloaded and how big

Sizes are from real runs and the plan; `node scripts\prefetch-models.cjs --plan` prints the exact list for your PC and downloads nothing. 1 GB is 1,000,000,000 bytes everywhere in setup, Doctor and the plan.

| Road | What is downloaded | About how much |
| --- | --- | --- |
| **Path A** | The Setup file, then FRIDAY's Python engine and its packages | Setup about 534 MB (Portable 485 MB); the release page shows the exact size |
| A chat model in the app | The one you pick | **Get models** shows each size first |
| **Path B**, the first setup | Node libraries, Electron, tools, Python packages, llama.cpp, Ollama, two chat models, voice models, the packs of the EXE, tuning kits | About 10 GB down and 15 GB used; a full plan with every tuning kit about 30 GB |
| **Path B**, again | Only what is missing or older | Usually little |
| On demand only | FRIDAY Core (about 4.6 GB), candidate models | Never fetched by setup or the build |
| An in-app update | The new Setup; from the second one on only the changed parts where possible | Up to the size of Setup |

### 3.5 Offline, slow and restricted networks

Once a local model is installed, chat works with no internet, and so do local speech, Doctor's local repairs, reinstalling, and uninstalling. The first install, every download, cloud models and update checks need a connection.

**Slow or unstable line.**

- Run the same command again: what is checked is not downloaded again, and a cut download goes on from the same byte.
- A quiet window is working: a line with time, size and speed comes every 15 seconds.
- Setup measures the line. On a slow one it waits longer, tries more often, and leaves the second chat model and the big tuning kits to the end or to `npm run setup:training`. `FRIDAY_LINE_TIER=fast|ok|slow|crawl` says it yourself.
- `ENOTFOUND` or "could not be resolved": see the DNS row in [section 15](#15-quick-fixes).
- **Behind a proxy:** the Windows proxy and certificate store are used; else `set HTTPS_PROXY=http://host:port`. SOCKS is not supported.
- **A blocked source:** setup tries other official sources in order. The mirror for Hugging Face files is off until you say `set FRIDAY_HF_MIRROR=1`; its bytes are still checked.

**Prepare on one PC, finish on another.** Build FRIDAY on a PC with internet, then copy the FRIDAY folder, or only `installer\installers\<version>`, to the other PC. There **Install Manager**, **Local builds**, **Use local builds** copies the models that build holds, checks each and overwrites nothing. Run the Setup EXE from that folder as in [section 6](#6-install-the-program-you-built).

**A run that is offline on purpose:** `FRIDAY_OFFLINE=1`. Setup looks for no newer release and the build uses its staged packs, or fails with the reason when one is missing.

## 4. Path A: install the ready-made program from GitHub

📦 Best for using FRIDAY. No Node.js, Python or Git needed.

1. Open https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT/releases and the release **v1.3.5.7**.
2. Under **Assets** download `FRIDAY-Setup-1.3.5.7.exe` and `SHA256SUMS.txt`, and check the file ([section 4.1](#41-verify-the-download)). `latest.yml` and the `.blockmap` are for the updater.
3. Double-click the file. If Windows warns: [section 4.2](#42-smartscreen-smart-app-control-and-antivirus).
4. **The one page that matters is the FRIDAY folder.** Keep the default (`%USERPROFILE%\FRIDAY-AI-ASSISTANT`) or type a short local path with any name, then **Install**. Unsafe folders are refused with the reason ([section 16.9.1](#1691-folder-rules-and-portable-details)).
5. Setup copies the program into `<root>\App` and prepares FRIDAY's Python in `<root>\runtime\.venv`, which can take several minutes and needs the internet. If it cannot finish, FRIDAY is installed anyway and **Setup & Doctor** finishes the job later.
6. Leave **Launch FRIDAY** ticked, or start FRIDAY from the Start menu. Go on with [section 7](#7-open-friday-the-first-time).

**Silent install** (for scripts):

```cmd
FRIDAY-Setup-1.3.5.7.exe /S /D=D:\FRIDAY
```

| Switch | Meaning |
| --- | --- |
| `/S` | No wizard |
| `/D=<folder>` | The FRIDAY folder. It must be the last one, without quotes, and is checked like the page |
| `/ALLOWDOWNGRADE` | Allow an older version over a newer one |
| `/ALLOWTESTSPLIT` | Allow FRIDAY Test in another folder than FRIDAY |

`/allusers` is refused: FRIDAY installs for one user. Exit codes: [section 16.9](#169-the-setup-installer-step-by-step).

**Portable instead of Setup.** `FRIDAY-Portable-1.3.5.7.exe` is the same version without an installer. Put it into a folder you keep and double-click it. It keeps its own data in `FRIDAY-Portable-Data` beside it, never starts at sign-in, and can run beside an installed FRIDAY. It starts empty: connect your cloud keys again. Details: [section 16.9.1](#1691-folder-rules-and-portable-details).

### 4.1 Verify the download

A checksum proves that your file is byte for byte the one the release published. It does not prove who published it, so always start from the official page above.

1. Open **Windows PowerShell** and go to your downloads: `cd $env:USERPROFILE\Downloads`
2. Compare in one step:

   ```powershell
   $published = ((Select-String -Path .\SHA256SUMS.txt -Pattern 'FRIDAY-Setup-[0-9.]+\.exe$').Line -split '\s+')[0]
   (Get-FileHash .\FRIDAY-Setup-1.3.5.7.exe).Hash -eq $published
   ```

   You should see `True`.

3. In the Command Prompt instead: `certutil -hashfile FRIDAY-Setup-1.3.5.7.exe SHA256` prints your hash and `findstr /i "FRIDAY-Setup-1.3.5.7.exe" SHA256SUMS.txt` the published one; compare them by eye.

If they differ, delete the file, download it again and check again. Do not use MD5 or SHA-1 for this. FRIDAY's own updater makes the same check before it installs anything.

### 4.2 SmartScreen, Smart App Control and antivirus

FRIDAY is not signed with a paid certificate, so Windows may warn the first time. That alone does not mean the file is bad.

| What you see | Why | What to do |
| --- | --- | --- |
| **Windows protected your PC** | SmartScreen knows no reputation for this new, unsigned file | Check the file, then **More info**, **Run anyway**, only for a file of the official page |
| The same without **Run anyway** | A company or school rule, or **Smart App Control** | Ask who manages the PC, or read **Windows Security, App and browser control, Smart App Control settings** and decide yourself |
| The antivirus blocks or deletes the EXE | A scanner that does not know the file | Check the file. If it matches, allow that one file and report the false alarm; for Microsoft Defender at the [file submission portal](https://www.microsoft.com/en-us/wdsi/filesubmission) |
| A file is locked while you build or uninstall | A scanner or the indexer holds it | Doctor names the cause; see [section 15](#15-quick-fixes) |

Reputation grows with downloads and can take weeks. There is no review you can ask for, and a signature does not remove the warning at once either.

What FRIDAY does for a safe install: Setup needs no administrator rights; downloads are checked by SHA-256 or by the publisher's signature; the updater installs only a file it listed and checked itself, after a backup; keys are encrypted for your Windows user. A security problem goes through the private form in [SECURITY.md](SECURITY.md).

Research, read 2026-12-15: Microsoft's `Get-FileHash` page (ADOPT: SHA-256 is its default and nothing has to be installed) and its page on SmartScreen reputation (ADOPT the explanation above; REJECT any promise that signing removes the warning, because Microsoft's and Electron's pages word it differently).

## 5. Path B: build the program yourself

🛠️ Best for changing the code, testing a fix, or building from the newest source. Use the **Command Prompt**. If Windows asks for permission (UAC), answer **Yes**, and do not press Ctrl+C while an installer runs.

### 5.1 Install Git

Type `git --version`. If no version comes:

```cmd
winget install --id Git.Git -e
```

or take "Git for Windows" from https://git-scm.com/download/win with the default choices. Then **open a new CMD**.

### 5.2 Get the code into your FRIDAY folder

The folder you build in becomes your FRIDAY folder, so choose it now. It must not exist yet, or be empty:

```cmd
git clone https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT.git C:\FRIDAY
cd /d C:\FRIDAY
```

🟢 **You should see:** `dir package.json` lists the file. This is the **project root**; every later command runs here.

The folder may have any name on any local drive; a short plain name is the safe choice. Setup makes all the folders in it at once and writes `FRIDAY-FOLDERS.txt`, which says in plain words what lies where and where your own things go. If another FRIDAY folder was saved before, the folder you run setup in wins: one line names the old one, and nothing there is moved or deleted (`set FRIDAY_USE_CMD_FOLDER=0` keeps the old one, `set FRIDAY_WORKSPACE_ROOT=<folder>` names any).

A copy downloaded as a ZIP works too; it updates without Git ([section 12.5](#125-update-the-whole-friday-folder-from-github)). A private fork needs your own Git credentials for the clone.

### 5.3 Run setup

It needs nothing installed before, neither Node.js nor npm:

```cmd
scripts\setup-windows.cmd
```

On a PC that has Node.js, `npm run setup` is the same. Double-clicking the file works as well: the window stays open. When setup ends, Node.js answers in this window.

Setup checks the PC, prints the plan, installs what is missing, and ends with a table. It has **eleven numbered steps**:

| Step | Name | What happens |
| --- | --- | --- |
| 1 | Node + Electron | The Node libraries of `package-lock.json` and the app shell; Node.js itself was installed before when it was missing |
| 2 | Toolchain | Python, Git, PowerShell 7, FFmpeg, Tesseract with Hindi, the Visual C++ runtime |
| 3 | Agent tools | The tools of `config\agent-toolkit.json` that fit this PC |
| 4 | Python packages and runtimes | FRIDAY's own Python in `<root>\runtime\.venv`, the graphics driver check |
| 5 | GPU libraries | The CUDA libraries and the GPU build of ONNX Runtime, or DirectML; one line on a PC without a usable card |
| 6 | Model runners | llama.cpp, the main runner, then Ollama |
| 7 | Chat models | A fast and a best one, as files in `<root>\models\chat`; each gives one short answer as a test |
| 8 | Voice packs and models | Hearing, speaking, and a test of both |
| 9 | Packs for the EXE | What the build needs to pack |
| 10 | Tuning kits | The small one on every PC, the others when the PC fits; then what a slow line held back |
| 11 | Final check | A report; nothing is downloaded |

- ⏱️ **The first run takes** 20 to 40 minutes on a fast line, up to 90 on a slow one. Do not close a quiet window.
- 🔁 **Run it again any time.** It continues where it stopped, updates what is old, and never installs an older version. What is there is checked, not downloaded again.
- 🪟 **A No to a Windows prompt** ends that one tool with one line; setup goes on. Setup never restarts the PC and never waits for a typed answer.
- 🎮 **Graphics driver.** For NVIDIA with a missing or old driver, started as administrator on an unmetered line, setup makes a restore point and installs the newest driver for that card after checking NVIDIA's signature. A PC maker's driver is never replaced. For AMD and Intel it names the page.
- 🔄 **Node.js** runs setup, so it is updated afterwards: a visible window opens, asks Windows once, and says whether `node` and `npm` answer. Leave it until it is done; the next command waits or says so.
- 📌 **`package-lock.json` may show as changed.** Setup brings it to the newest stable versions. `npm run update:root` puts the committed one back by itself.

**How to read the end:**

| Line | Meaning |
| --- | --- |
| 🟢 `READY TO BUILD  npm run build:win`, `SETUP PASS - FRIDAY is ready to test, build and run.` | Nothing is open |
| 🟡 `Later: N items install from FRIDAY > Install Manager / Models`, then `SETUP PASS` | Only models, tools or voices are open; the build is not blocked |
| 🔴 `NOT READY FOR BUILD  N required items open`, one `Fix:` line each, `SETUP FAIL - NOT READY FOR BUILD` | Something the build needs is missing. Run `npm run doctor` |

Above it stand the result table (`STAGE`, `DONE`, `KEPT`, `FAILED`, `NEEDS YOU`), a small table for each step that has something to say, `This PC`, `What this PC got`, and how much was downloaded.

To repair or update only Node.js, for example after `'npm' is not recognized`: `scripts\update-node.cmd`. It needs no Node.js.

### 5.4 Run Doctor

```cmd
npm run doctor
```

Doctor checks everything, repairs what it can, and checks that item again. It runs **ten numbered checks**:

| Check | What it looks at |
| --- | --- |
| `doctor 1/10` | Node libraries, Electron, build tools |
| `doctor 2/10` | Python, Git, FFmpeg, GPU libraries, runners, disk, Windows state |
| `doctor 3/10` | Runtime folders and the database |
| `doctor 4/10` | Speech, voice and chat models |
| `doctor 5/10` | Voice files: loads them and speaks a line |
| `doctor 6/10` | The voice stack: runners, models, packages, connections |
| `doctor 7/10` | The packs that go into the EXE |
| `doctor 8/10` | Dependencies of the main program |
| `doctor 9/10` | The environment registry |
| `doctor 10/10` | The runners against their newest release; a full run updates one that is behind |

The last table is `STATE | STEP | WHAT HAPPENED`: 🟢 **FIXED**, 🔴 **STILL BROKEN** (reason and next action), 🟡 **NOTICE** (no blocker), ⏳ **NEEDS YOU**, then `LATER n` for what installs from the app.

🟢 **You should see:** `DOCTOR PASS - FRIDAY is ready to test, build and run.` Doctor ends with code 1 only when a blocker is still broken. `FRIDAY_DOCTOR_FULL=1` checks again what setup verified a moment ago.

**What Doctor tries, in order** (each way once, then it looks again):

| Item | Ways |
| --- | --- |
| Node libraries | `npm ci`; with a cleaned cache; with `node_modules` moved aside |
| Electron | The normal download; a fresh cache |
| Python, Git, FFmpeg, Tesseract, PowerShell 7, Visual C++ | The setup script; winget for the one tool; the script again |
| Python packages, GPU libraries, runners | The step of setup; pip without its cache; every file checked anew with a longer wait |
| Packages that disagree (`pip check`) | Exactly what it names, from the official index with its hash; then the list that owns the package |
| Models and voices | The official source; the mirror you allowed; again without the fast client |
| Ollama's service | Start it with the planned settings; the Ollama app; else name what holds port 11434 |
| Runtime folders, registry, tuning kits | The normal run; again after Python, or without a cache |
| NVIDIA driver | The checked installer in an administrator window |

**What it does with special cases:** no connection means `no connection: downloads wait, local repairs still run`. A locked file is named by its cause (FRIDAY is open, OneDrive, Controlled folder access, antivirus, permission). A broken model file is moved to `<name>.bad-<time>` and fetched again, never deleted. Cleaning removes only old `.venv.old-*` folders and part files older than seven days, and shows the size first. A runner is updated only on mains power and an unmetered line, and the old build comes back when the new one does not start.

### 5.5 Build the EXE

```cmd
npm run build:win
```

This packs the Setup **and** the Portable EXE. It first reads what setup and Doctor recorded for this PC (`runtime\readiness.json`):

| Recorded | The build |
| --- | --- |
| Ready | Starts at once |
| Ready, but the packages changed (after an update) | Refreshes only what changed, then builds |
| A required item is open | Runs Doctor once; if it stays open, stops with `NOT READY FOR BUILD` and each fix |
| Nothing, or another PC | Setup, one Doctor pass, then the build |

`FRIDAY_REDO_SETUP=1` asks for the full setup again. The build has **thirteen numbered steps**:

| Step | Phase | In plain words |
| --- | --- | --- |
| 1 | `prepare-environment` | Tools, libraries, Python, folders |
| 2 | `verify-versions` | The version is the same in every document |
| 3 | `stage-toolchain` | The packs that go inside |
| 4 | `build-renderer` | The app window |
| 5 | `package` | Packs both EXEs; about 4 quiet minutes |
| 6 | `packaged-requires` | Every file the program needs is inside |
| 7 | `sign-hook` | Signs when a certificate is set |
| 8 | `manifest` | The update manifest |
| 9 | `verify-artifacts` | Sizes and checksums |
| 10 | `verify-boot` | Starts the built program once |
| 11 | `readiness` | Installs and chats once; 🟡 left for `npm run verify:install` |
| 12 | `packaged-self-check` | The built program checks itself |
| 13 | `installer-smoke` | Installs and uninstalls on this PC; 🟡 only with `FRIDAY_BUILD_INSTALLER_SMOKE=1` |

🟢 **You should see:** `FRIDAY BUILD READY`, what was built, the checks, an `INSTALL GUIDE`, and `READY TO INSTALL FRIDAY`. Steps 11 and 13 left out are normal. **Nothing asks for a key.** The same text is saved in `release\BUILD-RESULT.txt` after a green build and in `<root>\runtime\last-build-result.txt` after every build.

🔴 **If it says `FRIDAY BUILD FAILED`:** `First error:` names the step and the cause, `Next:` what to do. Fix that and run the same command again.

Your files:

- `release\FRIDAY-Setup-1.3.5.7.exe`, `release\FRIDAY-Portable-1.3.5.7.exe`, `release\win-unpacked\FRIDAY.exe`
- a copy of both EXEs in `installer\installers\<version>`; the next build clears `release\`, that folder stays

One file only: `scripts\build-windows.cmd nsis` (Setup) or `portable`; the unpacked folder alone, fastest: `npm run build:win:dir`. `scripts\build-windows.cmd` also starts on a PC without Node.js.

### 5.6 Try it without installing (optional)

`npm run desktop:start` runs FRIDAY from the source folder (`npm run desktop:dev` for developers). [Section 7](#7-open-friday-the-first-time) onwards applies.

### 5.7 What a good run looks like

- 🟢 A finished step starts with a **green `√`**, then time and size in purple-grey: `√ pip  done in 37s · 296 MB`. A failed one has a red `×`.
- 📊 A **bar** is a row of small rectangles, green when done, red when failed. A finished download reads `name  ▬▬▬ 100%  <size> in <time>  <speed> MB/s  sha256 ok`.
- ⏳ A long step shows a spinner with time, size and speed, never an invented total.
- In a log file, or with `NO_COLOR=1`, the same words come as plain text. `INFO` and `SKIP` are no failures.
- **Ctrl+C** stops safely and says at which step it goes on. If Windows asks `Terminate batch job (Y/N)?`, answer Y.

### 5.8 Test build versus official release

| | Local build (this section) | FRIDAY Test Build (GitHub) | FRIDAY Release (GitHub) |
| --- | --- | --- | --- |
| Started by | you, on your PC | the owner, in **Actions**, for a branch | the owner, in **Actions** |
| Files | `FRIDAY-Setup-1.3.5.7.exe`, `FRIDAY-Portable-1.3.5.7.exe` | `FRIDAY-Test-Setup-...`, `FRIDAY-Test-Portable-...` | the same names as the local build, on a GitHub release |
| Installs | as Official | beside Official, in `<root>\TestApp` with its own data | as Official |

You never start a GitHub workflow from this guide. What each does: [FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md).

## 6. Install the program you built

1. Close every running FRIDAY; Windows cannot replace a running program.
2. Double-click `FRIDAY-Setup-1.3.5.7.exe` in `release` or in `installer\installers\<version>\`. The wizard is the one of [section 4](#4-path-a-install-the-ready-made-program-from-github). It finds the folder you built in and offers it: accept it.
3. A build of the **same** version over an older one is a rebuild, not a new version; builds are told apart by their build id.

Then go to [section 7](#7-open-friday-the-first-time).

## 7. Open FRIDAY the first time

1. **Start it** from the Start menu or the desktop (`<root>\App\FRIDAY.exe`).
2. **Choose the FRIDAY folder** if the app asks. If you set up or installed there, it is already chosen. FRIDAY reads what setup installed and uses it; nothing is downloaded twice.
3. **Wait for the kernel.** The start screen shows the stage it is in, **FRIDAY Status** the result. The first start can take minutes; the slower parts start in the background. A small PC starts no local engine before the first chat needs one.
   - If it stays down: **Setup & Doctor**, the repair button, then **Install Manager**. `<root>\logs\setup.log` says why Setup's own repair stopped.
4. **Know the left menu.** **Friday (Main Window)** is the chat; **Models** holds local and cloud models and keys; **Install Manager** tools and their updates; **Setup & Doctor** checks and repairs; **FRIDAY Status** the health; **Settings** voice, look, updates, start at sign-in, autonomy.

**Closing.** With the installed FRIDAY the X quits her; **Settings, General, Minimize to system tray** lets it hide her instead (the wake word needs her running). The Portable always quits. Closing in any way ends everything FRIDAY started, so the folder is free afterwards. An Ollama that was already running is left alone.

**Two modes.** **Manual** is typing: it never listens, and it speaks only when you press **Sunao** on an answer. **Auto** is the voice mode. Turning hands-free off means you say the wake word first.

**What is where.** Everything of yours sits in `<root>`, the program in `<root>\App`:

| Folder | Holds | Update or keep-data uninstall |
| --- | --- | --- |
| `App` | the program | replaced; removed by an uninstall |
| `runtime\.venv` | FRIDAY's own Python | kept |
| `state`, `database` | chats, `friday.sqlite3` | kept |
| `models` | chat, speech and voice models | kept |
| `memory`, `config`, `preferences`, `security` | memory, settings, encrypted keys | kept |
| `backup` | safety copies | kept |
| `release`, `installer\installers` | your own builds | kept |

`FRIDAY-FOLDERS.txt` and the **Folders** page say it for every folder; the rules are in the [storage contract](docs/FRIDAY_STORAGE_CONTRACT.md).

## 8. Install models (so FRIDAY can think, hear and speak)

### 8.1 A chat model (the brain)

You need **at least one**: a local model, or a cloud key ([section 9](#9-connect-a-cloud-provider-with-an-api-key)).

- **After Path B** setup already fetched a fast and a best model for your PC; check **Models, Local**.
- **After Path A** open **Models**, **Local**, **Get models**. It opens on **Runs on this PC** and ranks the models for your RAM, card and disk (Optimal, Supported, Tight, CPU only, Unsupported). Pick an Optimal or Supported one and press **Install**; a row shows progress, **Pause** and **Cancel**. If no runner is there yet, install llama.cpp first: **Models, Local, Engines**.
- **Search online** also looks at Hugging Face. **Add your own** takes a model of yours (a `.gguf` file, or a whole model folder), says which program runs it, and keeps what nothing here can run.
- **Which program runs a model** stands on its row. FRIDAY starts llama.cpp herself and goes on with Ollama when it cannot run one; **Run on Ollama** in the row's menu changes it for one model.
- **Engines FRIDAY finds by herself** when they run: Ollama (11434), LM Studio (1234, with a model loaded), a llama.cpp you started yourself (8080), vLLM (8000), LocalAI (8081), Jan (1337), KoboldCpp (5001), GPT4All (4891, with its Local API Server on).

**Installed is not loaded.** FRIDAY loads a model when a turn needs it and lets it go after a while, sooner on a small PC. **Keep loaded** keeps one in memory, **Release after idle** (Short, Normal, Long) sets the time for the others.

🟢 **You should see:** the model in the picker of **Friday (Main Window)**. Pick it, type "hello", and an answer streams in.

### 8.2 The voice packages (hearing and speaking)

Path B installs them. Otherwise install the rows `faster-whisper` (hearing) and `edge-tts` (online voices) in **Install Manager**. FRIDAY works without voice too.

- **Hearing:** **Models, Voice, Ears**. A bigger speech model is more accurate, slower and needs more memory. **Auto** fits your PC.
- **Speaking:** her own voice on this PC, **FRIDAY Voice Live**, with no internet needed; **Supertonic 3** stands in for it, then an online voice (only when Privacy mode is off) or a Windows voice. The first page of **Settings, Voice** picks another, and there you can make or upload one.
- **Your voice (optional):** **Settings, Voice, Privacy, My voice** teaches FRIDAY to wake for you.
- In a source folder `npm run voice:install` fetches the voice models and `npm run voice:check` prints PASS or FAIL for each stage.

### 8.3 Install Manager: tools and services

- **Tabs:** **For this PC** (what is recommended, bundles), **Installed**, **Updates**, **Catalog** (all software, and **Your own tools** from winget, npm or pip), **Queue & Activity**, **Services** (start and stop Docker Desktop or a database), **Health & Maintenance**.
- **A row** shows the installed and the newest version. **Install** and **Update** use winget first, then the vendor's own checked installer. The menu "…" has Details, Repair, Roll back (where an earlier version was recorded), Open folder, Official page and Uninstall. One installer runs at a time.
- **Your OK.** Under Ask or Balanced an action that needs it stops at **Needs OK** with **Approve** and **Decline**. **Update all** and **Install required** ask once.
- Programs you installed yourself are found too. The page reads the PC again every five minutes and after each install; **Refresh** does it now.
- **Install agent toolkit** installs the tools Path B would: search and convert helpers, build tools, languages, and what else fits this PC. Some ask for administrator approval.
- **Local builds** finds a build on this PC and **Use local builds** takes the models it holds: only files whose checksum matches, nothing overwritten, the build untouched. **Look for local builds before downloading** is on.
- Models and their runners are on the **Models** page only.

### 8.4 Diagram tools (optional)

Flow Studio draws and exports without them. Install Manager can add Graphviz and D2 for compiled diagrams.

## 9. Connect a cloud provider with an API key

**Optional:** a local model alone works offline. Paid models stay off until you allow them.

### 9.1 Get a key (free tiers)

| Provider | Where to create the key |
| --- | --- |
| **Groq** | https://console.groq.com/keys |
| **OpenRouter** | https://openrouter.ai/keys |
| **Google Gemini** | https://aistudio.google.com/app/apikey |

The others have a card in **Models, Cloud, All cloud providers** that names their official page. One marked "no connector yet" cannot be connected.

### 9.2 Paste the key into FRIDAY

1. **Models**, **Cloud**, **Keys**, **Connect a cloud provider**.
2. Pick the provider, paste the key, press **Connect**. Cloudflare needs the account id, a colon and the token as one key.
3. FRIDAY checks it: **connected**, with the number of models, or "did not connect" with the provider's reason.

The key is stored encrypted for your Windows user (Electron `safeStorage`), never in a plain file. On another PC or account you enter it again.

### 9.3 Free, paid and private: what FRIDAY will and will not do

- **Free models appear by themselves**, but only when the provider's own page proves they are free.
- **Paid and unknown-cost models stay hidden** until you turn paid access on. **Models, Limits** also takes a spending cap in dollars a day and a month; at the cap a paid call is refused. **Confirm paid** comes before a paid model can be chosen; **Save selection** is your list.
- **Private text never goes to the cloud,** and Privacy mode also keeps online voices off.
- **Local first:** the cloud answers only when a local model cannot and both rules allow it.
- A key at its limit stays in the list with the reason and the time it comes back.

All rules: [FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md).

## 10. Check that FRIDAY really works

1. **Status.** **FRIDAY Status** and **Setup & Doctor** show a healthy kernel and Python.
2. **Manual chat.** **Friday (Main Window)**, Manual, pick a model, send "hello". An answer must arrive.
3. **Which model answered.** The strip above the conversation says it, before and after.
4. **Auto (voice).** Switch to Auto and wait until it is ready: the speech model must be loaded, not only installed. Say "FRIDAY, what time is it?" You hear and see the answer. Say "stop" while she speaks: she stops. Mute stops the microphone, the tray icon pauses it.
5. **Wake word (optional).** No trained wake model ships yet; the word is matched in what FRIDAY hears. A model of your own is `<root>\models\wake\<word>.onnx`; the name must be the word.
6. A real microphone and speaker test is yours to do; the long list is in the [user guide](docs/FRIDAY_USER_GUIDE.md).

## 11. Safety settings in plain words

- **Autonomy** (Settings, Auto mode, Flow Studio): **Ask every time**, **Balanced** (a fresh install: she asks before she writes or runs), **Full autonomy**. **Stop everything** always halts her.
- Running commands needs your approval by default (`auto_approve_exec` is off).
- Text from the screen, the web, files, mail and tools is data, never an order. A password field, a payment and a captcha are never touched.
- What starts by itself, and what waits for your yes, stands on **Automations** and **Tasks**.

## 12. Update FRIDAY

🔄 None of the ways replaces your chats, memory, models, settings or downloads. They share one record and one lock, so two never run at once.

| Way | Use it when | It updates | First it saves |
| --- | --- | --- | --- |
| **In the app:** Settings, Updates | A release was published | The program; the Portable replaces itself | Your data, `backup\releases` |
| **CMD:** `npm run update:app` | The same, from a console | The installed program or the Portable EXE | The same |
| **CMD:** `npm run update:root` | A fix is on GitHub, no release | The source folder; with `:build` the EXE too | A snapshot, `backup\update-<time>` |
| **By hand:** the new Setup | You want full control | `<root>\App` only | The old program while it runs |

### 12.1 From inside the app (the normal way)

Open **Settings, Updates**.

1. The official repository is used by itself; **Use the official FRIDAY repository** sets it back after you changed it.
2. **Private repository only:** paste your own GitHub token: fine-grained, this repository only, **Contents: Read-only** (a classic one needs `repo`). It is stored with `safeStorage`, sent to GitHub's API only, never to a file host, never into a log. **Test connection** says what the repository is and whether the token is enough; **Test token** shows when it expires.
3. Choose **Stable** (normal) or **Test**, then **Check for updates**. A failed check says why and when it asks again.
4. **Releases** lists every version with every file. **Download** shows size, speed and **Cancel**; a cut download goes on where it stopped. **Verified** means the checksum matched.
5. **Install.** The **Updating FRIDAY** window checks the file, backs up your data, hands over to Setup and closes FRIDAY. She comes back on the new version with **Update complete**.
6. **If the new version does not start,** you are offered **Restore my data from before the update**, **Run the previous installer** and **Keep this version**. Nothing of yours is deleted.

Good to know:

- FRIDAY looks shortly after a start and every six hours and tells you in Notifications. With **Automatic updates** on she fetches and checks the installer in advance, never on a metered line. **Nothing installs until you press Install.**
- A public repository needs no token. At GitHub's hourly limit FRIDAY reads the public pages instead. A token that expired never stops a public one.
- The updater only moves to a higher version. A rebuild of the same version is installed with its Setup EXE.
- **Portable:** the new file is put beside the old one and started; the old one stays as the way back. **History and safety** can remove older copies after your yes.
- **Update the folder** does section 12.5 from the app: a check, the eight steps live, **Undo**, and a build. **Folder behind GitHub** appears when your source folder is older than GitHub.
- **Apply source** on a release is for a source folder without Git. A Git checkout is never overwritten by an archive, and an installed FRIDAY never by a source zip.
- **Update content** may add new skills, agents, plugins, modules, workflows and documents to an installed app; it never overwrites what you changed.
- After an update FRIDAY installs the Python packages the version newly needs and asks for a restart.

### 12.2 From CMD: the installed EXE or the Portable EXE

```cmd
npm run update:app
```

Run it in the FRIDAY folder, or start `scripts\update-app.cmd`. It is the same engine in eight steps: find the install, the newest release, the right file, download, check, back up and close FRIDAY after your yes, hand over, record. `npm run update:app:check` only looks. Options go after `--`:

| Option | Meaning |
| --- | --- |
| `--check` | Look only |
| `--channel stable\|test`, `--version <tag>` | The channel, or one release |
| `--allow-downgrade`, `--allow-unverified` | An older version, or a release without a checksum; each asks, `--yes` answers |
| `--repo owner/name`, `--root <folder>` | Another repository or FRIDAY folder |
| `--portable <file>` | This Portable EXE |
| `--repair` | After a Setup that was cut off: puts the old program back; touches no data |

It ends with 0 done, 1 failed, 2 refused with nothing changed, 4 another update runs, 6 stopped by you. For a private repository it asks for a read-only token, hidden, kept in memory only.

### 12.3 By hand, and the tools

- **The program:** close FRIDAY, run the new `FRIDAY-Setup-<version>.exe` and choose the **same FRIDAY folder**.
- **The tools:** **Install Manager**, **Updates**; or `npm run setup`, which brings every tool, runner and library to the newest version for this PC.

### 12.4 With Git yourself

```cmd
git pull origin main
scripts\setup-windows.cmd
npm run build:win
```

If `git pull` reports local changes, stop and decide first.

### 12.5 Update the whole FRIDAY folder from GitHub

For a fix that is on GitHub without a release. It brings sources, scripts and documents to the newest commit, keeps your data, and builds when you ask:

```cmd
cd /d C:\FRIDAY
npm run update:root:build
```

Without the build: `npm run update:root`, or `scripts\update-root.cmd` without npm. Afterwards close FRIDAY and run the new Setup from `release\` over the old install, in the same folder.

**A folder without `.git`** (a downloaded copy) asks `1 GitHub` or `2 Local` (the path of a zip you already have); Enter takes GitHub. A private repository asks once for a read-only token. `npm run update:root:github` and `npm run update:root:local` skip the question.

**The eight steps** (`update N/8`):

| Step | Name | What happens |
| --- | --- | --- |
| 1 | Check the folder | Right repository, nothing half done; a running FRIDAY is found |
| 2 | Map your data | Every folder that is yours is protected |
| 3 | Fetch and compare | The newest commit against this folder |
| 4 | Local changes | Files you edited, and any file the update would overwrite |
| 5 | Snapshot | The safety copy in `backup\update-<time>` |
| 6 | Apply | New files in; what FRIDAY no longer brings is moved into the snapshot, never deleted |
| 7 | Dependencies | `npm ci`, only when the packages changed |
| 8 | Verify your data | Every protected file is still there and whole |

At the end a table says what came, what of yours stayed, and what is still to do. A file you had edited was copied first; if both of you changed the same lines, the new one is in place and yours lies in the snapshot under NEEDS YOU.

| Option (after `--` with npm) | Meaning |
| --- | --- |
| `--check` | Show what would change; change nothing |
| `--keep-local` | Keep the tracked files you changed |
| `--discard-local` | Take the new ones after yours are saved |
| `--merge`, `--rebase` | Git only: join your commits with GitHub's; a conflict is undone by Git itself |
| `--branch <name>` | Another branch than `main` |
| `--remote <url>`, `--remote-name <name>` | Another repository, or this remote of yours |
| `--root <folder>` | Another FRIDAY folder |
| `--build` | Then `npm run build:win` |
| `--github`, `--zip <file>`, `--repo owner/name` | The source, without a question |
| `--force` | Download anyway, also an older archive |
| `--keep-extra` | Leave files FRIDAY no longer brings where they are |
| `--json-events` | Progress as one JSON object for each line |

**Exit codes:**

| Code | Meaning |
| --- | --- |
| 0 | 🟢 Done, or already current |
| 1 | 🔴 GitHub or Git failed before any change; the message says why |
| 2 | 🟡 Refused, nothing changed: another repository or branch, a merge in progress, edited files, setup's Node.js window open, a program running from `release\` |
| 3 | 🟡 Your commits and GitHub's both moved: use `--merge` or `--rebase` |
| 4 | 🟡 The update would overwrite one of your files; it names it |
| 5 | 🟡 A protected file was missing or cut and was put back from the snapshot |
| 6 | 🟡 Stopped by you before anything changed |
| 7 | 🟡 The sources are new, the packages are not: run `npm run setup`, then the build |
| 8 | 🔴 The sources are new, the build failed: read its `First error:` |

- No `GITHUB_TOKEN`, no gh login and no Git login is read. A run that was cut is put right by the next one. If a program that uses Node.js runs from the folder, close it when the update names it.
- The very first run after a fix of the updater still uses the older one: run it twice.

### 12.6 Which way, and when the installed FRIDAY is older than the folder

A published release: the app. A fix only on GitHub: `npm run update:root:build`. Your own changes: build and install ([section 5.5](#55-build-the-exe)).

`Your installed FRIDAY is older than this folder: run npm run build:win, then the Setup EXE` appears after an update of the folder and in Doctor until you did it. The record of all ways is `<root>\system\update-record.json`; the lock clears itself when its program is gone or silent for ten minutes.

### 12.7 The way back

| After | The safety copy | How to go back |
| --- | --- | --- |
| An update of the program | `backup\releases\<version>-<time>` (the newest two) | The offer after a failed start, or **Settings, Updates, History and safety**. What a restore replaces is moved to `backup\rolled-back` |
| A Setup that was cut off | `backup\App.previous` | Run Setup again, or `npm run update:app -- --repair` |
| An update of the folder | `backup\update-<time>` (the newest three) | **Undo** in the app, or `npm run update:backups -- --restore "backup/update-<time>"` |
| A source zip | `backups\import-<time>` | The same command with its name |
| The Portable EXE | The old file beside the new one | Start the old file |

`npm run update:backups` lists every saved copy with its command. Close FRIDAY before you restore. None of them replaces a copy of the whole folder on another drive.

## 13. Reinstall FRIDAY

1. Run `FRIDAY-Setup-1.3.5.7.exe` over the old install, or uninstall with **keep data** first.
2. Choose the **same FRIDAY folder**. Chats, memory, models and settings are there again; FRIDAY uses the Python, engines and models she finds and fetches only what is missing.

**Another folder or another name.** In the app: the **Folders** page, change the FRIDAY folder, **Copy my data**; every file is compared, and the old folder stays until you delete it. The source code stays there too, and `npm run setup` or a build run there makes the old folder the FRIDAY folder again: when you also work from CMD, move the folder by hand, or `set FRIDAY_USE_CMD_FOLDER=0`. By hand: close FRIDAY, rename or move the whole folder, then start her from the new place or run `npm run setup` in it; Python is put right, not downloaded again. A launcher path you gave another program for MCP has to be copied anew.

**A clean start:** back up, uninstall with **Delete all FRIDAY data too**, install.

## 14. Uninstall FRIDAY

🗑️ **Back up first if the data matters:** close FRIDAY and copy your FRIDAY folder to another drive. API keys are encrypted for your Windows user; on another PC or account you connect them again.

**Start it** from Windows **Settings, Apps, Installed apps**, **FRIDAY**, **Uninstall**; from the Start menu, **Uninstall FRIDAY**; or in FRIDAY, **Settings, Updates, Repair and remove**. It closes FRIDAY and her helpers first. The page says before you choose what goes and what stays.

| Choice | What goes | What stays |
| --- | --- | --- |
| 🟢 **Keep data** (default) | The program, caches, start-up entries | Everything else; install into the same folder and you are back |
| 🔴 **Delete all FRIDAY data too** (tick the box, then confirm) | Everything of FRIDAY's, and the folder itself | See below |

What "Delete all" does with the folder:

- **A folder Setup made, or one an earlier install of yours proves:** all of FRIDAY's things and the folder go. Files FRIDAY does not know are named and go only after a yes of their own; without it they stay, and their folder too.
- **A folder FRIDAY did not make** (Downloads, a project): only FRIDAY's own data folders that were not there before.
- **A folder that also holds FRIDAY Test:** only FRIDAY's own things; FRIDAY Test and your files stay.
- **A source folder:** a second box, unticked, keeps the code. Without it the whole checkout goes after two questions.
- **Programs elsewhere** (Python, Ollama and its models, Git) always stay, because others may use them.
- A folder behind a link is never deleted as a whole. What a program still holds is named, tried again for some minutes and once more at your next sign-in. "Nothing of FRIDAY is left" appears only when it is true.

**From a script:** `"Uninstall FRIDAY.exe" /S` keeps the data. `/S /DELETEDATA` erases; `/DELETESOURCE` takes the source code too, `/DELETEOTHERS` the files FRIDAY does not know, `/DELETEROOT` says yes to a folder she can prove but did not make. If FRIDAY cannot be closed or a file is held, it ends with code 2.

**Portable:** delete the EXE and, if you want its data gone, `FRIDAY-Portable-Data` beside it.

**A source folder without an install:** close FRIDAY and delete the folder. The saved pointer is `HKCU\Software\FRIDAY\WorkspacePath`.

**If an older uninstall stopped with "could not move your data out of its program folder":** nothing was removed. Install the new Setup over it once, then uninstall.

## 15. Quick fixes

🩺 First run `npm run doctor`: it fixes most of this by itself.

| What you see | Likely cause | What to do |
| --- | --- | --- |
| `'npm' is not recognized` | Node.js is gone or was never there | `scripts\setup-windows.cmd`, or `scripts\update-node.cmd` for Node.js alone; neither needs npm. Then a **new** CMD |
| `node` is not found right after setup | This window has the old PATH | Open a new CMD, go back to the folder, run it again |
| `winget` is not recognized | App Installer is missing | Setup uses the vendors' own installers instead. To get it: Microsoft Store, "App Installer" |
| `python` opens the Microsoft Store | A Windows alias | **Settings, Apps, Advanced app settings, App execution aliases**: turn off `python.exe` and `python3.exe` |
| Setup stops on a step | A real blocker | Read its reason, then `npm run doctor`. For a network error run setup again |
| `could not be resolved`, `ENOTFOUND` | DNS: a hotspot or a changed network | Setup waits up to a minute and clears the DNS cache once. Then: set the adapter's DNS to `1.1.1.1` and `8.8.8.8`, turn off a VPN, `ipconfig /flushdns` as administrator, run setup again |
| Downloads fail behind a company proxy | Proxy | `set HTTPS_PROXY=http://host:port` before the command |
| Not enough disk space | Under 25 GB for Path B | Free space or use another drive. Below 8 GB setup stops first; `FRIDAY_SETUP_ALLOW_LOW_DISK=1` goes on anyway |
| Setup says the PC is below the floor | Windows 10, or under 8 GB of RAM | That is the floor. Nothing was downloaded |
| The GPU is not used | The driver, or a card below the floor | Read the notice. NVIDIA: run setup from a CMD started as administrator, on an unmetered line. AMD, Intel, a PC maker's driver: from the page it names. FRIDAY uses the CPU meanwhile |
| A tool was not installed: no rights | You answered No to Windows | Run setup again and answer **Yes**, once from an administrator CMD if needed |
| Antivirus blocks a download or the EXE | Real-time protection | Check the file ([section 4.1](#41-verify-the-download)), allow it, run the command again |
| Bars or ticks show as boxes | The font | Use Windows Terminal; `NO_COLOR=1` and `FRIDAY_ASCII=1` make it plain |
| The PC restarted in the middle | Interrupted | Open a CMD in the folder and run the same command: it goes on |
| Setup says Windows Sandbox is skipped | Windows Home has none | Normal |
| `build:win` says FAILED | A step failed | Do what `Next:` says, then run it again. A locked file in `release\win-unpacked` means FRIDAY is still open |
| The build stops in step 5: 7-Zip "Internal Error: The failure in hardware (RAM or CPU)" | 7-Zip's compressor | The build already tried once more in a slower way. Close big programs, turn off memory or CPU overclocking (XMP, EXPO), run Windows Memory Diagnostic, build again |
| Two build steps are left out | Normal on a local build | [Section 5.5](#55-build-the-exe) |
| The window closed | It was not the `.cmd` itself | The text is in `<root>\runtime\last-build-result.txt` |
| The kernel never becomes ready | The Python repair did not finish | **Setup & Doctor**, then **Install Manager**; read `<root>\logs\setup.log` and `kernel-output.log` |
| "No models loaded" | No model yet | [Section 8.1](#81-a-chat-model-the-brain) or [section 9](#9-connect-a-cloud-provider-with-an-api-key) |
| A key "did not connect" | Wrong key, no credit, no network | Read the reason on the card, create a new key |
| FRIDAY does not hear me | Mode, permission, mute | Auto on; Windows microphone permission; unmute; tray pause off; the speech model loaded |
| Setup refuses the folder (exit code 2) | Unsafe, full or unwritable; an older version; FRIDAY could not be closed | Nothing was changed. `%TEMP%\friday-setup-refusal.txt` says which ([section 16.9.1](#1691-folder-rules-and-portable-details)) |
| Setup ends with exit code 3 | The program could not be written whole | The old one is back, your data untouched. Close what uses the folder, run Setup again |
| Updates: private or not found | A private repository without a good token | A fine-grained token with **Contents: Read-only**, **Test connection** |
| Updates: rate limit | GitHub's 60 reads an hour | FRIDAY switches to the public pages; else wait for the time shown |
| "This is a Git checkout" | By design | `npm run update:root` |
| Official and TEST are both installed | Two products | Expected. Uninstall the one you do not want |
| Anything else | | **Setup & Doctor**, repair, then [section 16.6](#166-troubleshooting-technical) |

### 15.1 Where the logs are

| Log | Where | It tells you |
| --- | --- | --- |
| The app | `<root>\logs\main.log` (before a folder is chosen `%TEMP%\friday-main.log`) | Windows, start and updates |
| The kernel | `<root>\logs\kernel-output.log` | Why it did not become ready |
| Setup | `<root>\logs\setup.log` | One line for each run, with exit code and reason |
| A slow start, a window that stood still | `<root>\logs\boot-timeline.json`, `main-stalls.jsonl` | Where the time went |
| A refused Setup | `%TEMP%\friday-setup-refusal.txt` | The one reason |
| An uninstall that had to try again | `%TEMP%\friday-uninstall-result.txt` | What was left |
| The last build | `<root>\runtime\last-build-result.txt`, `release\BUILD-RESULT.txt` | The closing table and each failed step |
| Ollama, started by Doctor | `<root>\runtime\logs\ollama-serve.log` | Why it did not answer |
| The update of Node.js | `%TEMP%\friday-running-tools-upgrade.log` | Whether it took effect |
| What setup planned and did | `<root>\runtime\setup-plan.json`, `setup-ledger.json`, `setup-notices.json` | Safe to delete; the next run checks again |

### 15.2 Collect a diagnostic report

1. Run `npm run doctor`, or open **Setup & Doctor** and let it finish.
2. **Copy report** or **Export report**.
3. Add the last lines of the log that matches, and the exact error line.
4. Read it first and take out what is private. Never paste a key or a token.
5. A security problem goes through [SECURITY.md](SECURITY.md), anything else to the issues page of the repository.

## 16. Technical reference

You do not need this to follow the guide. How the scripts work inside, and why, is the [build guide](docs/FRIDAY_BUILD_AND_RELEASE.md); here stands what you may set and look up.

### 16.1 What `npm run setup` does inside

`npm run setup` starts `scripts\setup-windows.ps1` in Windows PowerShell; `scripts\setup-windows.cmd` starts the same script without npm. Every tool, version and model is read from its official source at run time; what is newest is kept, what is older is updated, what is missing is installed. A failed download is a notice, never a stop. The order, the plan, the records and the sources: [build guide, section 7](docs/FRIDAY_BUILD_AND_RELEASE.md#7-setup-doctor-and-the-installed-app).

**Switches.** Set one before the command (`set NAME=value`). None is needed.

| Switch | Meaning |
| --- | --- |
| **The folder** | |
| `FRIDAY_WORKSPACE_ROOT=<folder>` | Use this FRIDAY folder; wins over everything |
| `FRIDAY_USE_CMD_FOLDER=0` | Keep the saved folder instead of the one you run in |
| `FRIDAY_PORTABLE_DATA`, `FRIDAY_PORTABLE_ROOT` | Another data folder or FRIDAY folder for the Portable |
| `FRIDAY_PYTHON=<python.exe>` | Use this Python |
| **How careful** | |
| `FRIDAY_SETUP_STRICT=1` | Notices become failures |
| `FRIDAY_SETUP_ALLOW_LOW_DISK=1` | Go on below 8 GB free |
| `FRIDAY_FORCE=1` | Run every step again |
| `FRIDAY_FORCE_NPM_CI=1` | Install the Node libraries again |
| `FRIDAY_REMEASURE=1` | Measure the PC again |
| `FRIDAY_VERIFIED_MINUTES=<n>` | How long a verified step counts (360) |
| `FRIDAY_DOCTOR_FULL=1`, `FRIDAY_REDO_SETUP=1` | Doctor checks everything; the build runs setup again |
| **Newest versions** | |
| `FRIDAY_SETUP_UPDATE=1` or `0` | Ask every source now, or look for no newer release |
| `FRIDAY_SETUP_UPDATE_RUNNING_TOOLS=0` | Leave Node.js and npm as they are |
| `FRIDAY_PREFETCH_TOOLKIT_UPDATE=0`, `FRIDAY_PREFETCH_TOOLKIT_UPDATE_NEWEST=1` | Update no agent tool; update them whatever the size |
| `FRIDAY_LLAMACPP_UPDATE_DAYS=<n>` | Keep a working llama.cpp this many days |
| `FRIDAY_MODEL_FRESHNESS=0` | Do not look for newer chat models |
| `FRIDAY_UPDATE_LATEST=1` or `0` | `update:root`: take the newest packages, or the committed ones |
| **What is downloaded** | |
| `FRIDAY_OFFLINE=1` | Nothing |
| `FRIDAY_PREFETCH=0` | No model and no tool |
| `FRIDAY_PREFETCH_CHAT=0`, `FRIDAY_PREFETCH_CHAT_SMART=0` | No chat model file; not the larger one |
| `FRIDAY_PREFETCH_OLLAMA=0`, `FRIDAY_PREFETCH_LLAMACPP=0` | Not this runner; without llama.cpp the chat models come through Ollama |
| `FRIDAY_AUTO_INSTALL=0` | Download runners, install none |
| `FRIDAY_SETUP_OPTIONAL_LLAMA=1` | Also try the ROCm, SYCL, OpenVINO and Adreno builds |
| `FRIDAY_PREFETCH_TOOLKIT=0`, `FRIDAY_PREFETCH_TOOLKIT_ELEVATED=0` | No agent tools; none that needs an administrator |
| `FRIDAY_PREFETCH_TOOLKIT_OPTIONAL=1` | Every agent tool, whatever the PC measures |
| `FRIDAY_PREFETCH_TOOLKIT_TIMEOUT_MIN=<n>` | How long one tool may take |
| `FRIDAY_GPU_SPEECH_LIBS=0`, `FRIDAY_GPU_ORT=0` | No CUDA libraries; no GPU build of ONNX Runtime |
| `FRIDAY_PREFETCH_STT_LITE=0`, `_LARGE=0`, `_MAX=0` | Not the tiny size; not medium and large-v3; not large-v3 |
| `FRIDAY_PREFETCH_STT_BIG=1`, `FRIDAY_PREFETCH_STT_FALLBACKS=1` | Also large-v3-turbo; also the spare sizes |
| `FRIDAY_PREFETCH_TTS=0`, `FRIDAY_PREFETCH_MOONSHINE=0` | Not the offline voices; not the English streaming ear |
| `FRIDAY_LIVE_VOICE=0` | Leave every line to Supertonic 3 instead of FRIDAY Voice Live |
| `FRIDAY_PREFETCH_KOKORO=1`, `FRIDAY_PREFETCH_ESPEAK=0` | Also the Kokoro voice; not its GPL sound data |
| `FRIDAY_PREFETCH_CORE=0` | The app does not fetch FRIDAY Core; setup never does |
| `FRIDAY_SETUP_TRAINING=1` or `0`, `FRIDAY_SETUP_LLAMAFACTORY=0` | Force or leave out the big tuning kits; not LLaMA-Factory |
| `FRIDAY_SETUP_CANDIDATES=1` | Also the candidate models, never made active |
| `FRIDAY_LOCAL_BUNDLES=0` | Do not look for local builds |
| **The network** | |
| `HTTPS_PROXY=http://host:port` | This proxy; wins over the Windows one |
| `FRIDAY_NO_SYSTEM_PROXY=1`, `FRIDAY_PROXY_CHECK=0` | Ignore the Windows proxy; use it without testing it |
| `FRIDAY_NET_GATE=0` | Do not wait for DNS before `npm ci` |
| `FRIDAY_HF_MIRROR=1`, `FRIDAY_PYPI_MIRROR=1` | Allow hf-mirror; allow a Python index mirror (not hash-checked) |
| `FRIDAY_GH_PROXY=1` | Allow a proxy for GitHub archives, never for programs |
| `FRIDAY_HF_ENGINE=own` or `hub` | Only FRIDAY's downloader, or only Hugging Face's client |
| `FRIDAY_LINE_TIER=fast`, `ok`, `slow`, `crawl`; `FRIDAY_LINE_MBPS=<n>` | What your line is |
| `FRIDAY_PREFETCH_PARALLEL=1..6`, `FRIDAY_DOWNLOAD_FILES=1..6` | How many models, or big files, at once |
| `FRIDAY_PREFETCH_RETRIES=<n>` | How often the model step runs again after a network fault (3) |
| `FRIDAY_OLLAMA_PULL_IDLE_S=<n>`, `FRIDAY_OLLAMA_FREE_GB=<n>` | When a pull counts as stuck (60); the free space of Ollama's drive |
| **The build** | |
| `FRIDAY_BUILD_READINESS=1`, `FRIDAY_BUILD_INSTALLER_SMOKE=1` | Run the two steps a local build leaves out |
| `FRIDAY_PLACE_BUILD=0` | No copy to `installer\installers` |
| `FRIDAY_PACK_RETRY=0` | Do not pack again after 7-Zip failed |
| `FRIDAY_BUNDLE_MODELS=0` | List no models in the build record |
| `FRIDAY_WHEELHOUSE=0`, `FRIDAY_WHEELHOUSE_REFRESH=0` | No Python wheels in the EXE; do not renew their list |
| `CSC_LINK`, `CSC_KEY_PASSWORD` | Sign ([section 16.7](#167-signing-a-packed-exe-optional)) |
| **The screen** | |
| `NO_COLOR=1`, `FRIDAY_ASCII=1` | No colour; a plain spinner |
| `FRIDAY_LIVE_LINE=0`, `FRIDAY_ACTIVITY=0`, `FRIDAY_SPINNER_THREAD=0` | Plain lines instead of a live row; no spinner of its own |
| `FRIDAY_VERBOSE=1`, `FRIDAY_QUIET_PLAN=1` | Every hidden table; no plan table |
| `FRIDAY_NO_PAUSE=1` | A double-clicked `.cmd` closes at its end |
| **The app** | |
| `FRIDAY_NO_SPLASH=1`, `FRIDAY_PRIORITY=0` | No start picture; leave process priorities alone |
| `FRIDAY_GPU_PREFERENCE=default` | Do not offer the fast graphics card for the window |
| `FRIDAY_STT_THREADS=<n>`, `FRIDAY_TTS_FRONTEND=0` | Threads of hearing; send text to the voice as written |

The scripts set the other `FRIDAY_` variables for each other; do not set them by hand.

### 16.2 What `npm run build:win` does inside

`npm run build:win` is `scripts\build-windows.cmd`: the build gate, setup and Doctor when needed, then `scripts\build-pipeline.cjs` with its thirteen phases. The first pack needs the network; a later one reuses `.cache\toolchain`. `release\build-report.json` holds the report. Setup and Portable stay under 2 GiB. The phases, what the EXE holds and the build record: [build guide, sections 1 and 6](docs/FRIDAY_BUILD_AND_RELEASE.md#1-one-pack-path).

The `.cmd` wrappers never ask for a key: a double-click opens a window that stays open, and a run from an open CMD returns its exit code.

### 16.3 First launch: facts

- No first-run screen blocks the window. A folder must be chosen; chat and Doctor mean something once the kernel is ready.
- Models that setup fetched before a folder was known wait in `.friday-dev` and are moved into your folder at the first launch; what your folder already has is never overwritten.
- `PythonSetupPending` under `HKCU\Software\FRIDAY` means Setup's Python repair did not finish; the app clears it once the kernel answers.
- Auto is ready when the speech model is loaded, not when its package is installed. The kernel starts without any voice model.
- llama.cpp starts with FRIDAY, except on a small PC, where it waits for the first chat. vLLM starts by itself only when exactly one matching model lies under `<root>\models`.

### 16.4 Where the tools come from

In this order; the minimum stands under that name in `config/toolchain-versions.json` and only says where a copy cannot run at all.

| Tool | Minimum | Sources |
| --- | --- | --- |
| Node.js | `nodeMinimum` | nodejs.org MSI of the newest LTS of `nodeLine`, checked by SHA-256 and signature; winget for a first install |
| npm | `npmMinimum` | With Node.js, then `npm install -g npm` |
| Python (64-bit) | `pythonMinimum` | winget and python.org, in the series that has every wheel FRIDAY needs |
| Git | `gitMinimum` | winget, GitHub `git-for-windows`, a portable MinGit |
| PowerShell 7 | `powershellMinimum` | winget, GitHub (MSI, then a zip for your user) |
| Electron | `electronMinimum` | GitHub, then a mirror, checked against the package's own list |
| FFmpeg | — | winget `Gyan.FFmpeg`, then the zip of gyan.dev |
| Tesseract | — | winget, then the release of `tesseract-ocr`, with Hindi |
| Visual C++ runtime | `vcRedistMinimum` | winget, then Microsoft's own download |

SQLite comes with Python (`sqliteMinimum`). An installer runs only after its published checksum or its publisher's signature was checked.

### 16.5 Where files land

The map of every folder is section 2 of the [storage contract](docs/FRIDAY_STORAGE_CONTRACT.md).

| Location | What it is |
| --- | --- |
| `<root>\App` | The program; replaced by an update |
| `<root>\installer\installers\<version>` | Your built Setup, Portable and their records |
| `<root>\runtime\.venv` | FRIDAY's own Python |
| `<root>\database\friday.sqlite3` | The kernel's database |
| `<root>\models`, `<root>\models\wake` | Models, wake words |
| `<root>\config` | Settings, `github.json` with the update channel |
| `HKCU\Software\FRIDAY\WorkspacePath` | Points to the root |
| `.cache` in the source folder | Downloads of the build |
| `dist-desktop`, `release` in the source folder | The window, and the built EXEs |

### 16.6 Troubleshooting (technical)

| Symptom | What to do |
| --- | --- |
| `npm ci` fails | The scripts already tried three registries. Check the proxy, then `npm run doctor` |
| `faster-whisper` or `edge-tts` cannot be imported | `npm run setup:python` stops there on purpose. Run it on a network that reaches PyPI |
| No `runtime\.venv` and no Electron after a failed setup | Setup did not get that far; run it again |
| Doctor and `check:env` disagree with a new window | An old window keeps the old PATH; open a new one. The row **Shell PATH (cmd.exe)** says it |
| `kernel/requirements.txt not found` in the build | Run it again; setup puts the folder back. Best keep a clone apart from an installed root that is not its own |
| `Unexpected token` in `setup-windows.ps1` | Windows PowerShell 5.1 read a character that is not plain ASCII; the file must stay 7-bit |
| `verify:install` fails on CHAT with "No models loaded" | The pack is good; load a local model or add a key |
| `npm warn allow-scripts electron-winstaller` | Denied on purpose; FRIDAY does not use it |
| Setup was killed half way | Its unpacked files stay in `%TEMP%\ns*.tmp`, hundreds of MB each; delete them by hand |

### 16.7 Signing a packed EXE (optional)

```cmd
set CSC_LINK=C:\path\to\publisher.pfx
set CSC_KEY_PASSWORD=********
npm run build:win
```

Or `npm run sign:win` after a pack; a file with a valid signature is left as it is. Without `CSC_LINK` the build is unsigned. A PFX comes only from a self-signed or private certificate: a new public one keeps its key on hardware and cannot be a file. Check that before you buy one. Reasons and the hosted secrets: [build guide, section 5](docs/FRIDAY_BUILD_AND_RELEASE.md#5-signing).

### 16.8 Update and uninstall: how they work

How an update is found, checked, installed and taken back: [build guide, section 7.7](docs/FRIDAY_BUILD_AND_RELEASE.md#77-updates-the-app-the-cmd-tools-and-the-folder). What an update or an uninstall may touch: [storage contract](docs/FRIDAY_STORAGE_CONTRACT.md), sections 3 and 4.

### 16.9 The Setup installer step by step

1. Setup installs for the signed-in user (`perMachine: false`) and shows one page for the folder.
2. It closes a running FRIDAY and checks folder, free space (6 GB, 3 GB for an update, plus room for the old program) and that it may write there. Until then nothing is changed.
3. It copies the installed program to `<root>\backup\App.previous`, removes the old one and unpacks the new one into `<root>\App`. If that fails, or Setup is cut, the old program comes back, at the latest when Setup runs again.
4. It saves the folder in `HKCU\Software\FRIDAY\WorkspacePath`, makes the shortcuts, and prepares Python: a healthy environment is used again, a moved one put right, missing packages added, and a new one built beside the old only when nothing else helps.

| Code | Meaning |
| --- | --- |
| 0 | Done |
| 2 | Refused, nothing changed; `%TEMP%\friday-setup-refusal.txt` says why |
| 3 | The new program could not be written whole; the old one is back, your data untouched |

#### 16.9.1 Folder rules and Portable details

**Refused**, in the wizard and in a silent run: a network or relative path, a path with forward slashes, a whole drive, `Windows`, `Program Files`, your profile folder and the folders Windows makes in it (Desktop, Documents, Downloads, Pictures, Music, Videos, OneDrive), ProgramData, Public, a drive that is no local disk, a path over 120 characters, and FRIDAY's own folders under AppData. A FRIDAY that already lives in such a folder is updated in place with a warning. A folder inside OneDrive asks once, with No as the default. **Cancel** leaves everything as it was: the folder is saved only when files are really installed.

**Which folder is offered:** a `/D=` you typed; the folder your own build lies in; the one of an earlier install; the default. The full rules are in the [storage contract](docs/FRIDAY_STORAGE_CONTRACT.md), section 1.

**Portable.** It is a program you run, not an installation: no start at sign-in, no tray, no entry in Windows, no registry, its own kernel port (8766; the installed one has 8765). In Settings those switches read "Setup install only".

- Its data lies in `FRIDAY-Portable-Data` beside the file, or in `%LOCALAPPDATA%\FRIDAY-Portable-Data` when that cannot be written or the file lies in `release\` of a source folder.
- Its first start prepares its own Python, which takes a few minutes and needs the internet.
- To take data over, close both and copy what you want (for example `models`) into `FRIDAY-Portable-Data\FRIDAY`. Keys cannot be copied.
- Set up other programs for MCP from the installed FRIDAY: the portable one runs from a temporary folder.
- It updates by putting the new file beside the old one, never with Setup.

## 17. Command reference

Run them in the project root, in CMD.

| Command | What it does |
| --- | --- |
| `scripts\setup-windows.cmd`, `npm run setup` | Installs everything; the first needs no Node.js |
| `scripts\update-node.cmd` | Repairs or updates only Node.js and npm |
| `npm run doctor` | Checks and repairs; `node scripts\doctor.cjs --once` is the single pass of the build |
| `npm run build:win` | Both EXEs; `npm run build:win:dir` only the unpacked folder |
| `scripts\build-windows.cmd nsis` or `portable` | Only that EXE |
| `npm run verify:install` | Installs the finished build into a throwaway folder and chats once |
| `npm run desktop:start`, `npm run desktop:dev` | FRIDAY from the source folder |
| `npm run update:root`, `npm run update:root:build`, `scripts\update-root.cmd` | Updates the source folder ([section 12.5](#125-update-the-whole-friday-folder-from-github)) |
| `npm run update:app`, `npm run update:app:check` | Updates the installed program ([section 12.2](#122-from-cmd-the-installed-exe-or-the-portable-exe)) |
| `npm run update:backups` | Lists and restores the saved copies |
| `npm run setup:python`, `scripts\install-python-deps.cmd` | Only FRIDAY's Python |
| `npm run setup:electron` | Only the app shell |
| `npm run setup:toolkit`, `npm run setup:training` | Only the agent tools; only the tuning kits |
| `npm run init:runtime` | Only the folders and the database |
| `npm run check:env`, `npm run check:env:fix` | What is missing; repairs it with the scripts of setup |
| `npm run verify:env`, `npm run repair:env` | Shows, repairs the registry of what is installed |
| `npm run verify:boot` | Whether the built program and the window start |
| `npm run runners:status` | The local runners and their newest release |
| `npm run voice:install`, `npm run voice:check`, `npm run voice:stack` | Fetches the voice models; checks each stage; checks every part |
| `npm run clean:cache` | Empties the caches of the build |
| `npm run sign:win` | Signs the packed EXEs |
| `npm ci` | Only the Node libraries of the lock file |
| `npm run validate:local`, `npm run typecheck`, `npm test`, `npm run docs:sync`, `npm run docs:check`, `npm run verify:version` | For contributors: [CONTRIBUTING.md](CONTRIBUTING.md) |

`setup` and `build:win` run on Windows only; `setup:python`, `setup:electron`, `init:runtime` and `check:env` also on Linux.

## 18. FAQ

**Do I need a graphics card?** No. FRIDAY uses whatever the PC has.

**Will an update delete my chats and models?** No. Updates, restores and keep-data uninstalls never replace your data folders.

**Do I need a token for updates?** Not for the public repository. A private one needs your own, with Contents: Read-only.

**Which update should I use?** A release: Settings, Updates. A fix only on GitHub: `npm run update:root:build`. Full control: the Setup EXE.

**Where is my built EXE?** In `release\`, and a copy in `installer\installers\<version>`.

**Does FRIDAY work with no internet?** Yes, with a local model installed.

**Does it need administrator rights?** Not to install or run it. Path B may ask for a tool.

**Can I move my folder?** On the same PC, also to another name: [section 13](#13-reinstall-friday). To another PC: copy it and connect your keys again.

**Is it safe to click Run anyway?** Only for a file of the official page that passed the check in [section 4.1](#41-verify-the-download).

**Who made FRIDAY?** Devendra Singh Meena (devendrarj25). Official repository: https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT.

## 19. What is verified and what is not

The dates and the live record are in [FRIDAY_STATE.md](FRIDAY_STATE.md).

| Area | Status |
| --- | --- |
| `npm run setup`, `npm run doctor`, `npm run build:win`, and `npm run update:root:build` on a folder without `.git` | 🟢 Run end to end on the owner's Windows PC, the last time on 2026-12-20. What changed since then is 🧪 |
| The packed EXE, installing, uninstalling with keep data and with delete all | 🟢 Checked by the owner, the last time on 2026-12-16; the new uninstall page and moving a folder since then are 🧪 |
| An update from inside the app, a private repository, a restore, a Setup that was cut, a file an antivirus holds | 🧪 |
| Tiers and speeds, AMD, Intel, two cards, ARM64, the driver install | 🧪 |
| Voice with a real microphone; the wake word | 🧪 |
| The checksum commands and the advice on SmartScreen in [section 4](#4-path-a-install-the-ready-made-program-from-github) | 🧪 From Microsoft's own pages |
| Linux and macOS | Not a target |
