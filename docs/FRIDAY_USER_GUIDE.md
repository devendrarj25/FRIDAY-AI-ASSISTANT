# FRIDAY — User Guide

**Current shipping version: 1.3.5.7**

How to use FRIDAY once her window is open: where to press, and what happens. How the code works is not here. To install, update or remove her, see [INSTALL.md](../INSTALL.md); every feature with its file and test is in [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md); every shipped skill and agent, and how to add your own, in [FRIDAY_CAPABILITIES.md](FRIDAY_CAPABILITIES.md).

**What was tried.** The owner checked setup, build, install and uninstall on his Windows PC. A real microphone, a real speaker, different screens, live cloud accounts and the newest pages are **not yet checked** there. This holds for the whole guide.

| You want to… | Start here |
| --- | --- |
| Talk by typing | Friday (Main Window), Manual |
| Talk by voice | Auto mode, after the microphone is allowed |
| See how a task ran | **Flow** on that page |
| Choose a model | Models, or the picker in chat |
| Change a setting | The Settings button at the bottom, or Ctrl+K |
| Stop FRIDAY right now | **Stop everything** (Auto mode bar, Flow Studio) |
| Something does not work | [Troubleshooting](#11-troubleshooting), then Setup & Doctor |

**Contents:** [1. First minutes](#1-first-minutes) · [2. Chat, Auto mode, and Manual mode](#2-chat-auto-mode-and-manual-mode) · [3. Voice](#3-voice) · [4. Models](#4-models) · [5. Install Manager, updates, and removal](#5-install-manager-updates-and-removal) · [6. Settings](#6-settings) · [7. The autonomy dial and Stop everything](#7-the-autonomy-dial-and-stop-everything) · [8. How to watch, edit, and build flows](#8-how-to-watch-edit-and-build-flows) · [9. The sidebar pages in detail](#9-the-sidebar-pages-in-detail) · [10. Asking FRIDAY about this PC, about herself, and about what she may read](#10-asking-friday-about-this-pc-about-herself-and-about-what-she-may-read) · [11. Troubleshooting](#11-troubleshooting) · [12. Checking a Windows install](#12-checking-a-windows-install)

## 1. First minutes

### First launch

- **The boot window** lists each start-up step with its state and seconds. It closes when the main window is on screen. If that takes more than 20 seconds it stays, with "Still opening the FRIDAY window". Opening FRIDAY twice brings the running window forward.
- **The first minute.** Work such as reading her own source runs after the window is ready. The Auto screen loads when you open it first.
- **No forced questions.** She opens her normal workspace as soon as a folder is chosen. **Set FRIDAY up** (Models → Local → Installed) names the chat model, the voice model and her voice that fit this PC, with their sizes, before anything is fetched.
- **When the kernel is down** a banner appears above the page; **FRIDAY Status** says why. The page keeps what is stored on this PC and live data returns by itself.

### The window at a glance

- **Title strip:** the **Manual / Auto** switch, a frames-per-second chip, a **GPU** chip, the network state, time and date. Point at the FPS chip for the frames against your screen's own rate, and why the picture is lighter, when it is. Point at the GPU chip for the card's name, load, memory, temperature and whether FRIDAY computes on it.
- **Sidebar:** four groups. Below 1200 pixels wide it shows icons only.
- **Footer:** Settings.
- **Size:** at least 1080 by 680 pixels, or 960 by 600 on a small screen. A window saved on a monitor that is gone comes back onto your screen.
- **Every page with a title** has **Flow**, and measured pages a live badge.

### Sidebar tour

The labels come from `src/lib/friday/navigation.ts`. Section 9 describes each page.

| Group | Page | What it is for |
| --- | --- | --- |
| Core | Friday (Main Window) | Chat (Manual) and voice (Auto) in one conversation |
| Core | Brain | What she did in the last turn, your rules, her personality, how she improves |
| Core | Memory | What she remembers, and your controls over it |
| Core | Library | Your files, and collections she answers from |
| Core | Models | Providers, engines, downloads, routing, what is answering |
| Core | Self-Management | Her health, improvements that wait for you, tests |
| Core | FRIDAY Status | What runs and what does not |
| Core | Hardware | What this PC measured |
| Capabilities | Agents | Workers for a goal: they look, show what they would change, and report |
| Capabilities | Skills | What she knows how to do, and your prompts |
| Capabilities | Tools | Single actions on this PC and the web |
| Capabilities | Plugins | Helpers that react to events and times, and packs |
| Capabilities | Modules | Small apps with a form, a report and saved records |
| Capabilities | Workflows | Lists of steps you start, or that start at a time or an event |
| Capabilities | Automations | Everything that starts by itself, in one place |
| Capabilities | Connectors & MCP | Services, MCP servers, FRIDAY as an MCP server, chat from your phone |
| Connectivity | FRIDAY Browser | The browser inside the app, used by you and by her |
| Connectivity | Devices | Your phone by cable, Bluetooth and WiFi, and FRIDAY on your phone |
| Connectivity | n8n Automation | An n8n you already host |
| Operations | Friday Hub | Repository, releases, and imports that are tested first |
| Operations | Import & Build | Bring anything in: she recognises it, places it and tests it |
| Operations | Setup & Doctor | Diagnosis and guarded repairs |
| Operations | Install Manager | Runtimes, libraries and developer tools from official sources |
| Operations | Tasks | Your to-dos, what runs, what waits for your yes, everything she did |
| Operations | Projects & Workspaces | Instructions, knowledge and sources for one piece of work |
| Operations | Folders | Her folders, what each is for and whose it is |
| Operations | Sandbox | Trials apart from FRIDAY |
| Operations | Terminal | cmd, PowerShell, WSL, Git Bash, the FRIDAY environment |
| Operations | Logs | Live lines and the files on disk |

`/character`, the 2D companion, is a page without a sidebar row.

### Finding your way

- **Ctrl+K** searches pages, tabs, actions, single settings, your items, services and MCP servers, in English, Hinglish or Hindi.
- **Tabs:** a link or a notice opens the tab it is about. Lists show 20 rows; **Show more** brings the rest.
- **Back and forward:** Alt+Left and Alt+Right, or the mouse's side buttons.
- **By words:** "open settings", "tasks page kholo", "show me the packs tab".
- **Text boxes:** Enter sends, Shift+Enter starts a new line.

### Notices and live indicators

- She says nothing while she is starting; then she checks once more and shows only what is still true. The same problem is one notice. At most two popups at a time; more than five a minute become one line in the bell.
- A notice says what happened, what she already did and what you can do. "Restart needed" appears only when something really changed.
- A **live badge** (Live, Waiting, Offline) shows how old the data is. An empty list says what to do next; a failed load shows the real error with **Retry**. "Not measured" is never a guess.

## 2. Chat, Auto mode, and Manual mode

Manual and Auto live on **Friday (Main Window)** and share one conversation, also with the phone. Switching loses nothing.

| | Manual (chat) | Auto mode |
| --- | --- | --- |
| Screen | The live graphic, the conversation and the message box | The same graphic with voice status and captions; a box to type in from Expanded on, answered aloud |
| Microphone | Never opens. The Mic button says Auto mode listens | The one voice session: wake word, hands-free, or hold to talk |
| Speaks | Only when you press **Sunao** on an answer | While she still writes, each clause as it is ready |
| Best for | Typing, long answers, code, files | Talking, hands-free work, short answers |

- Stopping a reply keeps the words already on screen. The header names a look-up while it runs. After you stopped her voice, the chat shows what you heard, with **Show the rest**.
- **Sunao** under a finished answer reads it aloud; press it again to stop. It never opens the microphone, and a private answer is read only by a voice of this PC.
- The reply follows the language of your last message, unless Settings pins one. Hinglish is answered in Roman letters.
- While a long task runs you can go on talking: a remark or a short question is answered at once, a new request waits its turn, and "stop" or "ruko" ends the reply.
- **Enter while she is busy** keeps your line as **Next: ...**. It goes out after the turn; you can change or remove it. After Stop or a failure it comes back to the box. Your draft stays when you change the mode or restart, but never one that looks like a password.
- **The model button** in the header shows what answers. Voice has its own in the voice bar, with **Same as chat**.

- **The graphic** stays the same in both modes and keeps moving while she works. Its cards show live values; press one to see its facts.

### Talking so she understands

- English, Hinglish and Hindi, with the verb first or last and with typing slips.
- **"Usko band karo", "dusra wala", "turn it off"** mean what her last answer named, for two turns and ten minutes. With several she asks which one.
- **About herself:** "what can you do", "kitni capabilities hai", "what broke today", "what did you do today".
- **Reply language:** "hindi me baat karo", "english only"; it waits for your yes.
- **"undo"** takes the last change back. Turning a skill, tool, agent, plugin, module or workflow on or off works by its name.
- The microphone, notifications and the autonomy dial are not switched by a sentence; she tells you where the control is. "Approve all" decides nothing; it lists what waits.
- **"Stop everything"** typed or said is the same as the button. Only "resume friday" typed in this window, or the button, lifts it.

### Chat sizes (Manual mode)

Pick **1 | 2 | 3** in the header, or Alt+1, Alt+2, Alt+3. The choice is remembered.

1. **Compact:** the full graphic and a few lines of the conversation.
2. **Expanded:** more of the conversation, with a smaller graphic.
3. **Full chat:** no graphic; saved chats on the left. Every message has Copy, code has Copy code, the newest answer has Regenerate, your newest message has Edit and resend.

Your open chat is saved as it grows (200 chats; she asks before the oldest goes); saved chats have a search. Deleting asks first. Drop or paste files and pictures into the box; eight fit in one message, and one that is still being read holds Send for a moment. A long chat shows its newest 120 rows first, with **Earlier messages**. Scrolling up stops the following; **Jump to latest** brings it back.

## 3. Voice

Voice belongs to Auto mode. The technical side is in [FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md).

### Which voice speaks

- **FRIDAY's own voice** speaks by default, online, offline and in privacy mode: a sweet, playful young woman's voice made on this PC for Hinglish, Hindi and English. When it is not installed or cannot speak, her second own voice takes over.
- **Other voices** (Settings → Voice → Voices & words): six sisters (Voice A, C, D, E, F, G), plain voices, and your own. The last one you pick is the one you hear.
- **How she sounds:** mood (Auto, Playful, Cheerful, Gentle, Calm, Natural), speaking rate, pitch and volume. On Auto she is playful in small talk, natural at work, and gentle when something went wrong.
- **Upload a voice:** choose a sound file with at least four seconds of clear speech; about fifteen are best. She checks it, asks whose voice it is and for your word that you may use it, and speaks with it.
- **Make a voice:** describe a voice in words and choose one of three. It needs the optional FRIDAY Voice Designer (about 7 GB to download) and a PC with 16 GB of memory. She never copies a real person.
- **The online voices** (Swara for Hindi, Neerja for English) speak when you pick them, when Speaking is set to Cloud, or when her own voice cannot. They need the network, and never get private or sensitive text.
- **The Windows voice** is the last step.
- When another voice had to speak, a caption says which one and why. **Hear Hindi**, **Hear English** and **Hear Hinglish** play a sample of the voice in use. They work only while Auto is on; **Turn on Auto to hear her** is beside them. **Reset to the best voice** keeps your voices.
- **Spoken answers** are Short (one or two sentences), Normal or Long. "detail mein batao" gives one long answer. What she does not say, "The rest is on screen."
- **The words appear with her voice**, in Roman letters; Settings → Voice → Hearing, **Caption letters**, changes that to Devanagari.

### The Auto mode bar

1. **Listen:** the microphone chip; the speech-to-text line (which model, on the card or the processor, and what it is doing); **Retry on GPU** when the card was set aside for speech; hands-free; hold to talk; pause; reset microphone. While the model loads the strip stays calm. **Devices** holds the microphone and the speaker.
2. **Speak:** which voice speaks, speaking speed, Mute, and one stop button: Stop speaking, or Stop answer while she still thinks. **Mute turns the microphone off too.**
3. **Safety:** the autonomy dial and **Stop everything**.
4. **Tools:** the model of voice, the voice mode (Auto, Local, Cloud, Hybrid, Custom), Voice flow, Voice settings, Voice engine, Diagnostics and Pipeline.

What does not fit goes into **More**; on a narrow window names hide behind icons. The microphone chip and Stop everything never hide. A line under the bar says why something does not work (muted, paused, a call, no model, a missing key) with the button that repairs it.

### Voice window sizes

**Compact** (graphic and the last caption), **Expanded** (more captions) or **Transcript** (no graphic, the whole conversation), on the captions strip or with Alt+1 to Alt+3. For code, a longer list or a long answer she opens Expanded herself and closes it again; your own choice stays.

### Waking her and talking on

- **Her name** at the start of a line, alone or after hey, hi, hello, okay, suno, oye, arey, सुनो or ऐ. "Friday ko meeting hai" (the day) does not wake her.
- **Name only:** say "Hey Friday"; your next line is the command, unless it is plainly said to somebody else ("mummy khana de do").
- **After her answer** you can talk on for eight seconds without her name: a short line, a thank you, or a line said to "you".
- **Hands-free** (off at first): for 45 seconds after she last woke or answered, a follow-up needs no name. After that a clear request or question still needs none ("kal ka alarm laga do"); talk with somebody else and the TV get no answer. If she does not react, say her name. Turning it off is remembered.
- **You can pause inside a sentence:** she waits for the rest. "haan" while she speaks lets her go on; "ruko", "stop" or a new sentence takes the turn.
- **In a call** she does not listen. **Listen anyway**, or the talk key, lifts that for this call.
- **Push to talk:** hold Ctrl+Space in this window. Ctrl+Alt+Space from anywhere toggles.
- Waking her never approves anything. She listens for her name in the words she hears; there is no separate wake-word model yet. If you train one, it goes into `models\wake`.
- When she is unsure what she heard she asks one short question, and never repeats a number or a secret aloud.

### Saying yes

- Say a short yes after her question has ended: "yes", "haan kar do". A long sentence with a yes in it, or a late one, does nothing. A no always wins. She waits 30 seconds (you can set 10 to 60).
- Another person's voice cannot approve when your voice is saved. Some things are only approved on the screen, such as every tool that writes or runs something.

### Settings → Voice, tab by tab

| Tab | What is there |
| --- | --- |
| Overview | **Voice health** (ear, voice, microphone, wake word) with **Fix everything**; **Where speech runs**; FRIDAY's voice, mood, speed, pitch, volume and answer length; My voice; the switches used most; the **Test**; **Live conversation**; **Reset voice defaults** (asks first) |
| Hearing | Wake word, languages, Hinglish script, Caption letters, words while you speak, timing: follow-up, spoken yes, idle end, quiet hours, lowering other audio. The ears themselves are in Models → Voice |
| Speaking | Tone, your name, Hinglish, quiet voice, expressive speech |
| Voices & words | Every voice she has, Upload a voice, Make a voice, and how a word is said |
| Microphone | Microphone, speaker, noise suppression, the voice check |
| Clean-up | Rumble filter, level control, speech detector, noise clean-up, room and other voices |
| Turn taking | How long she waits after a pause, nods, instant acknowledgement, tasks while talking |
| Engines | One pick for each job. Leave them on **Auto**; an option says if it is ready, needs a download, is blocked by privacy or needs paid access |
| Cloud voice | Providers, keys, quotas, paid use |
| Privacy | My voice, consent, kept clips, **Keep speech on this PC**, delete my voice data |

- FRIDAY reads this PC once and chooses echo handling, noise cleaning and timing by herself. What you pick wins. Change one thing at a time.
- **Test** measures hearing, thinking and speaking without the microphone, says which part is slow, and offers one button for it. When a part would use a cloud model, it asks first and names it.
- **If she cuts you off,** set the wait after a pause to Patient. **If a TV wakes her,** keep Room score on. **If your microphone clips,** lower it in Windows.
- With a Bluetooth headset, use another microphone: its own drops the sound quality while it is open.

### Cloud ears and voices, and Live conversation

**Where speech runs** has five choices. **Auto:** this PC hears and speaks, and the brain follows your model choice. **Local:** everything stays here. **Cloud:** hearing, thinking and speaking in the cloud. **Hybrid:** this PC first. **Custom:** one row each for hearing, brain and speaking.

- **Cloud asks for your yes** the first time: your microphone's sound goes to Google, and with a free key Google may read it and use it to improve its products. A free Gemini key (Models → Cloud → Keys) is enough to hear, think and speak. Other providers mostly cost money.
- Only speech meant for her is sent, never in Privacy mode, never sensitive text. A part that has to stay here says why, with the button that repairs it.
- When a cloud part fails, this PC takes over and the page says why. Voice diagnostics shows which ear heard and which model answered.
- **Live conversation** (off; part of Cloud) talks speech to speech through Gemini Live, with a model Google lists as free or with paid access. When it cannot start or drops, this PC answers the same words, and the line says why. She can use only safe tools in it, and asks her own Brain for the rest; mute, pause, Stop everything, leaving Auto or privacy mode end it.

### Teach FRIDAY your voice

Settings → Voice → Privacy → My voice, **Set up my voice**. Agree once, then read 11 lines in a quiet room; each stops by itself and the next one follows. It takes about a minute, and then the profile is built. The result reads Strong, Good, Needs more recordings, or Basic check only (then **Download FRIDAY Speaker**).

- **Recognise my voice:** a clearly different voice cannot run a command that needs your yes. A match never approves anything.
- **Only answer my voice** (off): she ignores others, and a voice she is not sure of; then she asks you on the screen to say it again. You can let her say one polite line to somebody who calls her by name. "stop" is always heard, from anybody.
- **Speaker match bar:** Relaxed, Normal or Strict. **Learn my voice from our talks** (off) makes the profile surer; only numbers are kept.
- **Somebody else who talks to her** gets a friendly answer and nothing of yours: no memory, no files, no actions.
- **Wake on my own recordings:** used only when the profile says "personal wake word: ready".
- **Words and names FRIDAY should expect:** names and Hinglish words you use often.
- **Test** says whether a sentence is you. **Try with somebody else** too.

The recordings stay in your FRIDAY folder, the voiceprint is encrypted, nothing is uploaded. **Forget my voice** deletes both, **Delete voice data** also everything else she keeps of your voice; **Delete recordings, keep profile** keeps the profile. It is a convenience, not a lock. Build it again after changing the microphone.

### When voice does not work

- **Fix voice** appears only when a needed part is really broken. It repairs in order, shows progress, and says "fixed" only when she listens again. Starting, loading and resting are normal: nothing turns red.
- On a slow first start the speech model can need some minutes; Auto waits and says "still loading".
- "GPU speech: off for now" means a graphics fault moved speech to the processor. Fix voice or **Retry on GPU** brings it back.
- **Voice diagnostics** shows what listens, on which device, and why. A part that is not running says "absent".

## 4. Models

Open **Models** to connect a provider, install local models, and decide what answers. Voice uses the same choice as chat (**Same as Chat**) or one of its own. How it chooses is in [FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md).

### The Models page at a glance

**In use now** on top has seven tiles (Brain, Ear, Voice, Privacy, Paid, In memory, Activity); each jumps to its block. **Needs attention** below lists what to fix, each with one button.

| Tab | What you do there |
| --- | --- |
| **Chat** | Answering now, Models you can use, Jobs (a model for a kind of job), Several at once, Test & health |
| **Voice** | Pipeline (where voice runs, its brain, the Test), Ears, Voices, Language packs, Cloud & helpers. It never opens the microphone |
| **Local** | Installed, Get models, Engines, Add your own, Images, This PC & speed |
| **Cloud** | Keys, Free now, Allowed models, Catalogue |
| **Limits** | Privacy, Paid & cost (paid access, the kill switch, the **Spending cap**), Free proof, Usage |

**The six modes** (Chat, and Voice with its own choice): **Auto** chooses. **Local only** and **Cloud only** stay on one side. **Hybrid** tries this PC first. **Manual** uses the one you pick, with a fallback you choose. **Multi** uses two or more, with a way to combine them. The privacy and billing rules hold in every mode.

### Connect providers and choose what answers

- **Cloud → Keys:** pick a provider and paste its key (Cloudflare wants `account id:token`). The key goes into Windows-protected storage and is never shown again. "Connected" means a live check worked; otherwise you see the provider's reason.
- **Which models appear:** only what can answer now. Free models of a connected provider appear by themselves. Paid ones, and those of unknown price, stay off until paid access is on (Limits). A model that reached its limit stays in the list with the time it returns.
- **Spending cap** (Limits): dollars a day and a month, with what is spent so far. Empty is no cap, 0 stops every paid call. A paid call that would pass it is refused and she says so; while a cap is set, a model without a price she can read is refused too. Paid voice has its own limits in Settings → Voice.
- **Each row** reads `Provider · Model` with `FREE`, `PAID`, `LOCAL` or `cost unknown`. After an answer the conversation says which model gave it.
- **Test my free models** tries only those with official proof. **Treat key as free tier** is for a plan without a payment method (Groq).
- **A model by name:** "use qwen for this", "gemini se pucho", "ask claude to check this". Naming one in passing changes nothing.
- **For a kind of job:** "use qwen for coding", or Chat → Jobs. A paid model is never used because of it.
- **Pictures:** "draw a red car", "image banao: ek sher jungle me". Free image models first, or ComfyUI on this PC (Local → Images shows how to connect it); the picture is kept in `assets\images`.

### Local models and downloads

- **What fits:** the Support column says Optimal, Supported, Tight, CPU only or Unsupported from what this PC measured. Get models shows FRIDAY's plan for this PC: who chats, who speaks, who takes hard work. A better model is only offered, never fetched by itself.
- **Search** filters as you type; Enter also looks on Hugging Face. Pause keeps the partial file, Cancel removes it, and closing the app lets you go on later.
- **Add your own model:** choose or drop a file or a folder. She says what it is, whether it fits and which program runs it, keeps a copy under `models\imported`, and says **ready** only after it answered. Then use it in Chat, in Voice or for a job. A Whisper folder in faster-whisper form can become her ear with **Use as ear**; **Back to her own ears** undoes it. A PyTorch folder needs the Hugging Face runner, a large install. What nothing can run says "Not wired yet" with the reason.
- **Engines:** llama.cpp is the main program that runs models, and she starts and stops it herself. Then come Ollama, the ONNX runner and the Hugging Face runner, for what it cannot run. Each model's row says what runs it; its menu has **Run on Ollama**, **Run on llama.cpp** and **Try llama.cpp again**. The switch **Use llama.cpp first** is on the llama.cpp tile. LM Studio, vLLM, LocalAI, Jan, KoboldCpp and GPT4All are found when they answer. Start, Stop and Install ask twice. Models you already have stay where they are.
- **By words:** "which models are installed", "download qwen2.5 1.5b", "unload qwen", "GPU free karo", "load qwen3:8b", "llama.cpp band karo", "qwen ko ollama par chalao", "main runner kaunsa hai", "what fits my GPU", "why did you pick that model". Loading and stopping follow the autonomy dial, and a model a reply still uses is never pulled out.

## 5. Install Manager, updates, and removal

### Install Manager

Tabs: For this PC, Installed, Updates, Catalog, Queue & Activity, Services, Health & Maintenance.

- **For this PC** sorts everything into three groups: **Ready for this PC**, **Works with limits** (the reason is on the row) and **Not supported on this PC** (what it would need, and what to use instead). Hardware shows the same facts live.
- **Current numbers.** The page reads this PC again every five minutes and after every install. The newest version comes from the maker's own source; when none answers the row says so. **Refresh list** waits a minute between two presses.
- **Installing** uses winget, else the maker's installer checked against its SHA-256. A mismatch is thrown away. Tools she unpacks herself lie under `runtime` in your FRIDAY folder. **Cancel** stops a download or installer; one that says nothing for 45 minutes stops by itself (`FRIDAY_INSTALL_IDLE_MINUTES` changes that).
- **Services** (Ollama, LM Studio, Docker, databases): "start docker", "ollama band karo". What FRIDAY started stops when unused and when she closes; what already ran is left alone.
- **Your own tools** (Catalog): add anything that installs with winget, npm or pip. An update of FRIDAY never touches the list.
- **Local builds:** models from a build you made on this PC are copied instead of downloaded, when the checksum matches.
- **Needs finishing** shows what setup could not finish, each with Install or Repair. **Install agent toolkit** fetches the tools her agents use, for an app installed from a release.
- **Ask:** "what tools are missing", "what needs an update", "is git installed", "ffmpeg kahan install hai", "setup ne kya install kiya", "start docker".

### Updates

**Settings → Updates** has six tabs: Overview, Check, Download and install, Update the folder, Repository and token, History and safety. The steps, the CMD commands and every special case are in [INSTALL.md](../INSTALL.md).

- **An installed FRIDAY:** she looks a few seconds after start and every so often, downloads and checks the installer in the background (you can switch that off), and installs only when you press **Install new EXE**. Your data is saved first; she closes, updates without a wizard and opens again. If the new version does not start, the page offers the saved copy.
- **Never touched:** chats, memory, settings, models, voices, downloads, uploads and everything you added.
- **Update content** brings only new skills, tools, agents, plugins, modules, workflows and documents.
- **A source folder:** **Update the folder** follows the repository. Check shows what would change. Where you edited the same file you choose: merge, stop, or replace (your edits are saved first). **Take this update back** undoes it.
- **A private repository** needs a read-only token (Contents: Read-only). Test connection says whether it works. A public one needs none.
- "RATE LIMITED" means GitHub asks to wait; the time is shown.
- **From CMD:** `npm run update:app` for the installed app, `npm run update:root` for the folder.
- **History and safety** lists every update and every saved copy, each with Restore.

### Start at sign-in, closing, and uninstall

- **Start at sign-in** (Settings, General) starts her in the tray. The portable EXE never does, keeps its own data in `FRIDAY-Portable-Data` beside itself, and runs beside an installed FRIDAY.
- **The X button quits her completely** unless you turned on Minimize to system tray. After that nothing listens.
- **Uninstall** (Windows Settings, Apps) shows before you choose what goes and what stays. **Keep data** is the default: only the program, caches and start-up entries go, and a reinstall continues from your data. **Delete all FRIDAY data too** asks for YES and removes the whole FRIDAY folder; files she does not know need a yes of their own. Python, Ollama and other programs elsewhere stay.

## 6. Settings

The footer button opens sixteen sections in four groups. The search on top, or Ctrl+K, finds a single setting. Everything is stored on this PC.

| Section | What you find there |
| --- | --- |
| General | Start at sign-in, tray, background services, language, time and formats, the page she opens on |
| Appearance | Theme, look, motion, density, sidebar, button labels |
| Fonts & Text | Fonts, sizes, High contrast, chat bubbles, timestamps |
| Notifications | Alerts, toasts, sounds, spoken alerts, Do not disturb, quiet hours |
| AI Settings | You; Personality; Answers and custom instructions; Routing |
| Brain & learning | FRIDAY Core, the chat engine, what she may learn from |
| Voice | Ten tabs ([section 3](#3-voice)) |
| Companion | The 2D companion page |
| Memory | Remembering chats, snapshots, health and index |
| Autonomy | The Approval level, the background worker, research limits, how long memory stays fresh, the recall budget |
| Permissions | What runs by itself and what asks; every sense and listener with a stop, and **Panic**; Windows' own protections |
| Security | Encryption, session lock, masked keys, blocked hosts, the audit log, folder access |
| Performance | Graphics acceleration and Compute, battery and memory rules, idle times, storage |
| Updates | Section 5 |
| Backup & Restore | Snapshots, and **Export everything** |
| Advanced | Workspace root, window on top, kernel restart, diagnostics, Reset all settings |

- **Export everything** writes one file with your preferences, memory, rules, phones, collections, automations, to-dos, prompts and packs. Import adds what is missing. Not in the file: keys, the n8n address, favourite models and the autonomy dial. Phones come back paused.
- **Appearance:** Dark, Daylight or your system's mode, an accent or one of 8 combinations, **Futuristic Glass** or **Classic**, blur, glow, motion, density. **Reset appearance** goes back. If scrolling feels slow, turn off Blur effect or Ambient light.
- **A lighter look** comes by itself on a weak or battery-powered PC; a strong one keeps the full look. There is no switch for it.
- **Graphics:** Graphics acceleration (Auto, On, Off) applies after a restart. Compute (Auto, GPU, CPU) applies at once: CPU keeps speech and models off the card.
- **How she learns** (Brain & learning) is off or empty until you set it: a base model, a training backend, which providers may teach her, the tuned memory finder. Only your own searches and notes count, never a tool, a web page, the screen or sensitive text.

## 7. The autonomy dial and Stop everything

The dial sits on the Auto mode bar and on the Flow Studio toolbar. Settings, Autonomy, **Approval level** is the same value, with a fourth step, Trusted (reviewed actions run by themselves, risky ones ask).

| Level | What it means |
| --- | --- |
| Ask every time | She asks for everything, safe work too |
| Balanced | What is safe and can be undone runs; the rest asks. A fresh install starts here |
| Full autonomy | She runs, writes and executes without asking each time. Only you can choose it |

- A yes to a workflow's or an agent's list ends with that run. Work that starts while you are away only reads; its changes wait.
- **Stop everything** halts all work until **Resume**, closes the microphone and cuts the voice. An approval given after it does nothing. You can still free the PC: unload a model, stop an engine or a service.
- Work that can be undone: say "undo that", or use Take back after an update. The audit log is in Settings, Security.

## 8. How to watch, edit, and build flows

**Flow** on a page opens Flow Studio for it. **Full map** shows everything; **Page** goes back.

- **Views:** Graph, List (for keyboard and screen readers), Blocks, Code. The mode row switches between flowchart, dataflow, state, timeline and more.
- **Watch** a turn: Step and the scrubber move through the recording without running anything again. Cost says unknown when none was reported. **Local trace** saves a file only when you tick it.
- **Edit:** drag boxes and wires, double-click a wire to insert a step, Undo takes the last edit back. A locked box (permission, privacy, billing) has no switch. **Apply draft** keeps a change for this session, **Roll back** returns the first picture. A new wire that is code waits for **Code this step** and your enabling.
- **By words:** "show me the voice flow", "what's happening now", "make a flow that summarizes my downloads every night", "why did the last run fail". After a spoken answer, "dikhao kaise" shows how she did it.
- **From a picture or file:** attach Mermaid, DOT, D2, JSON Canvas, n8n, Node-RED, draw.io, SVG or a photo of a flowchart. It is read on this PC; confirm the doubtful boxes, then **Build this diagram**. An import stays off until you accept it.
- **Open in Builder** makes workflow steps of a drawing. **Run from here** goes on with a run that ended part way.
- **Export:** Mermaid, DOT, D2, JSON Canvas, SVG, PDF, PNG.

## 9. The sidebar pages in detail

### Core

**Brain** (Now, Rules, Personality, Knowledge, Roles & schedule, Improve, Log). **Rules** is your rule book: built-in rules you can switch, ready ones to add, and your own for all work, one kind of work, one app or one project. Say "add a rule: short answers in mails", "नियम 3 बंद करो", "which rules apply to coding", "undo". A rule never gives a permission, and a text that looks like a password is refused.

**Memory** (Memories, Teach, Index, Privacy, Backup & files)

- **Remember and forget:** "yaad rakhna ki mera bhai Rahul hai", "bhool jao ...", "mere baare me sab bhool jao". Forgetting removes it from every saved copy, and she does not write it back herself. One record can be brought back with Undo, a private one cannot.
- **What she keeps:** what you say plainly, on Balanced; for a guess or a private fact she asks. A later opposite statement replaces the older one. Nothing from a web page, the screen, a mail or a tool becomes a preference of yours.
- **Private facts** (health, religion, politics, money, identity) are sealed with Windows' keystore or not stored at all, and never go to a cloud model.
- **Fading:** only old, unused notes fade. Your own facts, pinned notes and verified ones stay.
- **At night** she folds duplicates and moves old notes to History, saved first, never more than a quarter; Balanced asks before that. "undo that" brings everything back.
- **People, goals, reminders:** "kal 5 baje Rahul ko call yaad dilana". A reminder survives a restart and closes when you say "ho gaya".
- **Your controls** (tabs Privacy and Backup & files): **Memory used in the last answer**; **Off the record**; **Pause remembering chats**; **Forget everywhere**, with a list of every store it checked; delete **by source**; mirror files you can read, where your edit is applied only after your yes; **Reset**, which takes a snapshot and asks twice.
- Files you drop into the memory folder `imports` are read only after your yes, one by one.
- The **recall check** of the Brain check scores how well she finds the right memory in Hinglish, Hindi and English, on this PC.

**Library** (Files, Collections, Ready-made). A **collection** is a set of files, folders or pages she answers from, naming the file: "make a collection House papers", "what does House papers say about the warranty". A private one never goes to a cloud model. 12 are ready-made.

**Self-Management** (Health, Improvements, Autonomy, Tests, Map & ledger): what she would improve in herself waits for your yes under Autonomy, Approvals. A protected safety file never approves itself.

**FRIDAY Status** (Overview, Subsystems, Runtimes, Wiring): "Not running" and "Not set up" are no faults.

**Hardware** (Now, This PC, Limits, Security): what was measured, every graphics card with its load and which FRIDAY process uses it. On a laptop with two chips Doctor offers **Use the fast graphics card**.

### Capabilities

The six pages work alike: tiles on top, **To settle** for what needs you, tabs, search and filters, the list. A click opens the details: what it is, a test, its runs, code, versions, settings and what it may do.

- **Add your own:** **Add & create** takes a zip, a folder, a file or a git address, or lets her write one ("create a skill that ..."). She checks it first. Only what just reads turns on by itself; everything else waits for you. The formats are in [FRIDAY_CAPABILITIES.md](FRIDAY_CAPABILITIES.md).
- **Untested, Changed on disk, Draft** are off until you press Test or finish it.
- What ships with FRIDAY can be turned off, not removed; **Duplicate** gives you a copy to change. Older names still work.
- **By words:** "what agents do you have", "turn off the focus guard plugin", "test the kitchen helper skill", "what can you do for my gst work".

**Agents.** Give one a goal: "clean up my Downloads folder", "make the study coach agent run every morning at 7". It looks first; what it would change waits under **Work** as a list you tick. A run shows plan, steps and report, with Pause, Stop, Resume and Undo.

**Skills.** Say the thing: "decode exit code 1603", "add 18% gst to 5000", "income tax on 15 lakh salary", "RTI likhna hai". She asks for what is missing. A **method** (a resume, a rent agreement, a trip) is a way of working a model follows. Tax answers name their year and are information, not advice. **Prompts:** 63 ready ones and your own; type `/` in chat. **Learning:** ways she found herself; **Keep** makes one yours.

**Plugins.** Eight are on at first: Backup Watcher, Battery and Heat Guard, Bill and Renewal Radar, Break and Eye Coach, Day Brief, Folder Watch, FRIDAY Insight, PC Health Guardian. Turning one on shows what it asks for; a sense such as the clipboard is switched on by you in Settings, Permissions. A few notices a day at most, none in quiet hours. **Packs** turn on a set for one kind of work (Business and GST, Developer, Study, Creator, PC care, Daily life, Site and tender, Travel) and put back what was there before.

**Modules.** 17 small apps, such as Hisab, Bills and Renewals, Document Desk, PC Health, Folder Studio and Study Room: a form, a report, and records as CSV or JSON. Turn one on under **Manage**.

**Workflows.** 56 ship, all off. **Preview** changes nothing; **Run** asks once with the exact list. "Morning briefing workflow roz subah 8 baje chalao" saves the time after your yes. After three failures in a row it stops by itself and tells you. The **Builder** has six templates.

**Automations.** Everything that starts by itself, with pause and time: "show my automations", "every day at 7 am tell me the weather", "jab Downloads me PDF aaye to mujhe batao". **Work setups** open programs, folders and pages together. **Upkeep** is her own background work.

**Connectors & MCP** (Services, MCP servers, FRIDAY as MCP server, Channels, Activity)

- "Connected" means a live check worked. A key is typed here, never in chat. **Without you** says what may read a service while you are away; writing always asks.
- **MCP servers:** each tool has a switch; one whose text changed waits for **Approve**.
- **Channels:** write to her from Telegram, Slack or Discord. Turn it on, make a pairing code, send it within ten minutes. **Orders** are off; when allowed, each waits for your yes. "stop" from your phone stops everything.

### Tools

The built-in toolkits cover files and documents, data and developer, knowledge and productivity, Windows and system, media and downloads. The full list is in [FRIDAY_CAPABILITIES.md](FRIDAY_CAPABILITIES.md) and on the page. When an action needs a program that is not here, she names it and offers **Install**.

- **What is on:** an action that reads is on; one that writes is on and asks; one that runs programs or controls the PC is off until you switch it on, and still asks. Sensitive ones stay off: browser cookies, stored secrets, port scan, raw shells, git push and merge, input on a phone, mouse and keyboard.
- **The page:** Tools (search by name, by what it does, or by an old name, in three languages), Add & create, Activity (the newest 50 runs), Runtimes. **Details** has a switch, a Test and a Try for each action, its runs and settings. **Turn on all safe** and **Restore defaults** work on many at once.
- **Your own tool:** describe it in chat, use **New custom tool**, or bring one in. A new version that fails its test changes nothing; **Versions** goes back. A tool whose files changed on disk is off until you press **Test again**.
- **In chat and voice** just say what you want; she reads the details from your words. You can join steps: "weather in Pune and then translate it to hindi". "How do I…" never changes anything. A question before a change waits two minutes.

| You want | English | Hinglish | हिन्दी |
| --- | --- | --- | --- |
| Music | "pause the music" | "gaana rok do" | "अभी कौन सा गाना चल रहा है" |
| Tasks | "plan my day" | "aaj ke kaam dikhao" | "मेरे टास्क दिखाओ" |
| A task or a note | "add buy milk to my tasks" | "buy milk task list me daalo" | |
| Sound and screen | "turn the volume up" | "brightness kam karo" | "आवाज़ कम करो" |
| Money | "my spending summary" | "kharcha likho 250 chai nashta" | "इस महीने कितना खर्चा हुआ" |
| Contacts | "upcoming birthdays" | "Rahul ka number batao" | "राहुल का नंबर बताओ" |
| Holidays | "when is the next public holiday" | "agli chhutti kab hai" | "अगली छुट्टी कब है" |
| Way and distance | "route from Jaipur to Ajmer" | "Jaipur se Delhi kitni door hai" | "जयपुर से दिल्ली कितनी दूर है" |
| Funds and coins | "bitcoin price" | "hdfc mid cap ka nav kya hai" | |
| Files | "find the file named budget on my pc" | "recycle bin me kya kya hai" | "रीसायकल बिन में क्या है" |
| PC trouble | "what is wrong with my pc" | "ye file safe hai kya setup.exe" | "मेरे पीसी में क्या खराबी है" |
| Presentations | "make a presentation about solar power" | "solar power par ppt banao" | |
| Manage tools | "which tools are broken", "why did the weather tool fail" | "weather tool band karo", "missing tools install karo" | "कौन से टूल बंद हैं" |
| Your own tools | "create a tool that …", "roll back the csv tool" | "naya tool banao jo …" | |

- **Only for you:** a password, your money or contacts show in the reply bubble only: not spoken, not seen by a model, not saved with the chat.
- **She never** sends a message, pays or trades: it opens ready, and you finish it.
- **Home city** and units are in the Weather toolkit's settings. **HTTP API Client** reaches only the internet unless you allow your own network. A lost password of a locked `.friday` file cannot be recovered. Local Share is not encrypted: use it at home.

### Connectivity

- **FRIDAY Browser:** a submit, login or purchase click still asks. Bookmarks, history, downloads and Ask FRIDAY are in the side panel; Ctrl+Shift+T reopens a closed tab.
- **Devices** (Phone by cable, Bluetooth, On this WiFi, FRIDAY on your phone) finds Android, Bluetooth and network devices and pairs your phone.
- **n8n Automation:** set its address and key in Connectors; each change asks.

### Operations

- **Friday Hub** (Capabilities, Changes, Releases, Revert, Repositories): a push needs a passing check of the files as they are.
- **Import & Build:** she works on a copy, looks for faults, repairs what needs no guess, tests it, and waits for your yes.
- **Setup & Doctor** (Needs you, All checks, Permissions, Repairs, Install guide).
- **Tasks** (Today, To-do, Queue, Waiting for your yes, All activity, Meetings & reports): type "call the bank tomorrow at 5pm !high" or "pay the rent every month on the 1st". By words: "add milk, eggs and bread to my shopping list", "push all my tasks to monday", "aaj kya bacha hai". **Waiting for your yes** collects the questions of every page.
- **Projects & Workspaces:** one is in use at a time. Deleting moves its folder to the Recycle Bin and leaves a folder you linked alone.
- **Folders:** what each folder of FRIDAY is for, and whose it is. **Repair** brings back what is missing, **Tidy** puts what is misplaced in order; both ask once, delete nothing, and tidying has Undo. Ask "meri chats kahan hai", "where do I put a skill", "apna folder saaf karo". `FRIDAY-FOLDERS.txt` in your folder says the same.
- **Sandbox:** an applied upgrade can be rolled back once. **Terminal:** 50 ready commands and your own; one that can change the PC asks. **Logs:** live lines, slow calls, files.

## 10. Asking FRIDAY about this PC, about herself, and about what she may read

- **This PC:** "what GPU do I have", "is Chrome installed", "what is using port 8765", "GPU kyu use nahi ho raha". She answers from a live read, without a model, and says "not measured" when she could not read it. Window titles, serial numbers and addresses are never shown, and only a local model may see these facts. "notepad chalao" starts a program.
- **Herself:** "what are your components", "what did you do last", "what is still unverified", "tum kaise kaam karti ho". She quotes the file and line of a document and says "not read" when she could not.
- **One more folder:** "add the folder D:\Notes to your read roots". It joins only after your yes, for reading only. A whole drive, your home folder and system folders are refused.
- **Fixing herself:** she tries a change on a copy, names the tests, asks you, and keeps the old files. She never edits her approval code, tests or locks.
- **What she offers by herself:** two short lines in twelve hours at most, about a missing graphics card, low disk space or a fault that comes back. Never in quiet hours or under Stop everything. Say no to one kind three times and she stops for two weeks. The morning and evening summary has its switch in Settings.

## 11. Troubleshooting

Open **Setup & Doctor** and scan, then **FRIDAY Status**, then **Logs**. Installing and updating has its own list in [INSTALL.md](../INSTALL.md).

| Symptom | What to do |
| --- | --- |
| The kernel is not ready | Doctor; it names the reason and the repair |
| "Not Responding", or "ipc budget expired" | Send `logs\main-stalls.jsonl` and the **Start-up** row of Setup & Doctor |
| No voice, or she does not hear | Settings → Voice → Overview, **Fix everything**; then Voice diagnostics |
| The microphone is silent | **Check microphone**: Windows privacy, no device, or another program holds it |
| The chat is empty, no models | Models → Local or Cloud; is an engine running, is a key saved? |
| An item says Untested or Changed on disk | Open its details and press Test |
| An old skill or plugin is gone after an update | Say its old name; untouched old copies are in `backup\capabilities` |
| No update is offered | Settings → Updates → Check: channel, connection, limit |
| Two FRIDAYs in the list of programs | A TEST build is a separate program; both can be installed |
| Blur or glow is lighter than before | A lighter look on a weak or battery-powered PC (section 6) |
| Doctor: Cloud AI red while chat works | A provider is asked once more; one that answered this session shows Warning |
| FRIDAY Core or the recall model is missing | Optional; Models page or the `friday-core` row of Install Manager |
| Too few lines in the kernel log | Routine ones are left out; `FRIDAY_KERNEL_VERBOSE_LOG=1` keeps all |

Doctor's rows Start-up, Watchdog and Recent errors are information. A missing optional program is one line, not a fault. If FRIDAY does something you do not want, press **Stop everything**.

## 12. Checking a Windows install

For the owner, after `npm run setup` and `npm run build:win`. When a step fails, send its number, the text on the screen and the newest file in `debug\reports`. The release steps are in [RELEASE.md](../RELEASE.md); the deeper voice checks in [FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md), section 18.

**Voice** (Auto on, not muted, not paused; Manual and chat stay silent all the time)

1. "FRIDAY, what time is it?" She speaks, and the same words are on the screen.
2. "open chrome and", then a pause. She waits; finish the sentence and she takes it.
3. While she speaks, say "stop": the voice stops and she listens.
4. "do it" without an object: she asks which one. "hey google, turn on the lights": she ignores it.
5. A short, prompt "yes" confirms. A long sentence with a yes in it, or a late one, does not.
6. Unplug the microphone, forbid it in Windows, sleep and wake: she says so, and comes back.
7. Five normal sentences, one short word, one long paragraph: none is lost. Speak to somebody else, or say Friday as a day: she stays quiet. Speak over her: her own words never appear as yours.
8. Wi-Fi off, then Privacy mode on: she still speaks, and no online voice is used.
9. Open Teams or Zoom: she pauses listening and does not talk over the call.
10. "stop everything": the work stops. Resume: she listens again.
11. Leave the voice screen open for ten minutes: no flicker or stutter.

**Models** (real keys)

1. Models shows each provider with a state; proven-free ones show Free, and nothing paid is chosen.
2. With free models only: a chat, some code, a long document and a picture each get an answer.
3. Remove a key, use a model your key cannot use, reach a limit: each gives its own message, and the others go on working.
4. Start LM Studio without a model, then load one; stop and start Ollama. The state follows within seconds.
5. Privacy mode on: no cloud call. Paid access off: nothing paid is ever used.
