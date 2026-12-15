# FRIDAY — User Guide

**Current shipping version: 1.2.5.7**

FRIDAY - AI ASSISTANT: A Private, Autonomous and Self Learning OS Based on Local & Cloud Models.

How to use FRIDAY after the window is open: the first launch, every sidebar page, chat versus Auto mode, voice, models, memory, Flow Studio, settings, the autonomy dial, Stop everything, and what to do when something is wrong. It is for the owner and for anyone using the app day to day, and it is the click-path only: it says where to press and what happens, not how the code works. Anything that touches Windows install, a real microphone, or the packaged app is marked **unverified** until the owner has run it on the Windows PC; a Linux run does not count.

Install and pack: [INSTALL.md](../INSTALL.md). The implementation map (every feature, its file and its test): [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md). Every shipped skill and agent: [FRIDAY_SKILLS.md](FRIDAY_SKILLS.md). The pack format for importing your own: [FRIDAY_IMPORT_FORMAT.md](FRIDAY_IMPORT_FORMAT.md). Release acceptance steps: [RELEASE.md](../RELEASE.md).

| You want to…             | Start here                                           |
| ------------------------ | ---------------------------------------------------- |
| Talk by typing           | Friday (Main Window), Manual                         |
| Talk by voice            | Auto mode, after the microphone is allowed           |
| See how a task ran       | Flow on that page                                    |
| Choose a model           | Models, then the picker in chat                      |
| Change a setting         | The footer Settings button                           |
| Stop FRIDAY right now    | Stop everything (Auto mode bar, Flow Studio toolbar) |
| Something is not working | Troubleshooting, then Setup & Doctor                 |

**Contents:** [1. First minutes](#1-first-minutes) · [2. Chat, Auto mode, and Manual mode](#2-chat-auto-mode-and-manual-mode) · [3. Voice](#3-voice) · [4. Models](#4-models) · [5. Install Manager, updates, and removal](#5-install-manager-updates-and-removal) · [6. Settings](#6-settings) · [7. The autonomy dial and Stop everything](#7-the-autonomy-dial-and-stop-everything) · [8. How to watch, edit, and build flows](#8-how-to-watch-edit-and-build-flows) · [9. The sidebar pages in detail](#9-the-sidebar-pages-in-detail) · [10. Asking FRIDAY about this PC, about herself, and about what she may read](#10-asking-friday-about-this-pc-about-herself-and-about-what-she-may-read) · [11. Troubleshooting](#11-troubleshooting) · [12. Checking a Windows install](#12-checking-a-windows-install)

Sidebar labels come from `src/lib/friday/navigation.ts`. Settings is the shell footer, not a sidebar row.

## 1. First minutes

### First launch

- Wait until the kernel status is ready (the chat shows whether the kernel is connected, and **FRIDAY Status** lists it; when it is down a banner appears above the page). FRIDAY opens the normal workspace as soon as a folder is chosen; it does not force a connect-a-model screen. Optional first-run bootstrap (`src/lib/friday/first-run.ts`) offers the one light local chat model (`BOOTSTRAP_MODEL_ID` in that file) and the voice packages `faster-whisper` and `edge-tts` through Install Manager and Models.
- **The boot window.** While FRIDAY starts, a small window lists every start-up step, grouped as essential and background. Each step shows whether it is waiting, working or done, a short live line, and its own seconds, and the seconds keep counting even while FRIDAY is busy. The window is sized from your screen (about 40 percent by 46 percent of the usable area, never above 960 by 640) and opens on the screen where FRIDAY was last open. On a PC with little memory or few processors it has no endless animation. It closes only when the main window is on screen. If the main window has not appeared after 20 seconds the boot window stays, with the note "Still opening the FRIDAY window", instead of showing an empty window. Opening FRIDAY a second time while it already runs shows no boot window; it brings the running window forward. Not yet seen on a Windows PC at different screen sizes and scales.
- **The first minute.** This upgrade is meant to open the window sooner and to stop "Not Responding" while FRIDAY reads its own source. That work now runs after FRIDAY is ready, in the background, and nothing is shown for it. The Auto screen and the import strip load the first time you open them, so the first open can show the usual waiting view for a moment. Not yet confirmed on a packaged Windows start.
- Setup and Doctor (`npm run setup`, `npm run doctor`) are explained in [INSTALL.md](../INSTALL.md); the Setup & Doctor page runs the diagnosis and guarded repairs inside the app.

### The window at a glance

- **Title strip:** the **Manual / Auto** switch, a live frames-per-second chip, the network state, the time and the date.
- **Sidebar:** four groups (Core, Capabilities, Connectivity, Operations). Below 1200 pixels wide it shows as icons; your saved choice returns on a wider window, and **Sidebar default** in Settings, Appearance sets it. The phone companion builds its menu from the same list, so a page added to the registry appears on the phone too.
- **Footer:** the Settings button.
- **Window size:** the window will not shrink below 1080 by 680 pixels where your screen has room, and below that only down to 960 by 600 on a small screen. A saved window that no longer fits your screen (a monitor taken away, a changed scale) is moved back onto it. Not yet checked at 125 to 175 percent scale on Windows.
- **Every page with a title:** a **Flow** button (see How to watch, edit, and build flows) and, on measured pages, a live badge (see Notices and live indicators).

### Sidebar tour

Every row below is a real sidebar entry from `src/lib/friday/navigation.ts`; the sections after this one describe each in detail.

| Group        | Page                  | What it is for                                                                                                     |
| ------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Core         | Friday (Main Window)  | Chat (Manual) and the voice session (Auto) in one conversation, with the model picker and the live FRIDAY graphic. |
| Core         | Brain                 | Retrieval and planner traces. It is not a second chat box.                                                         |
| Core         | Memory                | The long-term memory console: six tiers, recall, the vector index and the owner controls.                          |
| Core         | Library               | Owner files FRIDAY indexed: uploaded, generated and modified. Chat, Memory and Auto mode share this store.         |
| Core         | Self-Management       | The approval queue, diagnosis, repair and upgrades.                                                                |
| Core         | FRIDAY Status         | The live wiring board: every subsystem reporting in.                                                               |
| Core         | Hardware              | What this PC measured: CPU, RAM, graphics, disks, network, power.                                                  |
| Capabilities | Skills                | Small tools FRIDAY runs by name or by phrase, and how to add your own.                                             |
| Capabilities | Plugins               | Small helpers that react to what FRIDAY does.                                                                      |
| Capabilities | Modules               | Manifest-based modules loaded by the kernel.                                                                       |
| Capabilities | Agents                | Workers that use skills and tools, in teams.                                                                       |
| Capabilities | Workflows             | Repeatable local automations, with a Visual Builder tab.                                                           |
| Capabilities | Models                | Providers, local engines, downloads, routing and what is answering.                                                |
| Capabilities | Tools                 | What FRIDAY may do, and the runtimes she keeps installed.                                                          |
| Connectivity | FRIDAY Browser        | The in-app Chromium session, used by you and by FRIDAY.                                                            |
| Connectivity | Connectors            | Services FRIDAY connects to, and FRIDAY as an MCP server (off until you turn it on).                               |
| Connectivity | Devices               | Your phone by cable, Bluetooth and WiFi, and FRIDAY on your phone.                                                 |
| Connectivity | n8n Automation        | An n8n instance you already host, wired to FRIDAY.                                                                 |
| Operations   | Friday Hub            | Repository and build control, and capability imports that are tested before they are used.                         |
| Operations   | Import & Build        | Bring anything in locally: FRIDAY recognises it, places it and tests it.                                           |
| Operations   | Setup & Doctor        | The installation guide, real diagnosis and guarded repairs.                                                        |
| Operations   | Install Manager       | Runtimes, AI engines, GPU stacks, libraries and dev tools from official sources.                                   |
| Operations   | Tasks                 | Goal, plan, tools, verification, and your to-do list.                                                              |
| Operations   | Projects & Workspaces | Scoped instructions, knowledge and sources for the work you do here.                                               |
| Operations   | Folders               | The selected FRIDAY folder (the page is titled Primary folder).                                                    |
| Operations   | Sandbox               | Isolated development and testing, with approval-gated upgrades.                                                    |
| Operations   | Terminal              | cmd, PowerShell, WSL, Git Bash and the FRIDAY virtual environment.                                                 |
| Operations   | Logs                  | Kernel, main-process, IPC and disk logs.                                                                           |
| Footer       | Settings              | Every setting, in fifteen sections (see Settings).                                                                 |

Two pages are not in the sidebar: `/workflow-visual` (the Visual Builder tab of Workflows, `src/routes/workflow-visual.tsx`) and `/character` (the 2D companion, `src/routes/character.tsx`).

## 2. Chat, Auto mode, and Manual mode

The title strip switches between **Manual** and **Auto**. Both live on **Friday (Main Window)** and share one conversation, so switching either way loses nothing.

|            | Manual (chat)                                                                       | Auto mode                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Screen     | The live graphic with the conversation and composer beneath it, at three chat sizes | The same graphic with live voice status and captions instead of the chat dock, at three voice-window sizes |
| Microphone | Never opens. The Mic button stays disabled and says Auto mode listens               | The one voice session: the microphone stays open (wake word, hands-free, or hold to talk)                  |
| Speaks     | Never                                                                               | Each finished sentence, while the rest of the reply is still arriving                                      |
| Best for   | Typing, long answers, code, files                                                   | Talking, hands-free work, short spoken answers                                                             |

- Chat lives on **Friday (Main Window)** (`src/routes/index.tsx`): Manual or Auto, model picker, streaming replies. Voice, chat, and the phone companion are one conversation. A busy desktop tells the phone it is busy instead of answering on a second path.
- **Manual and chat never listen and never speak.** Auto mode is the one voice session: the microphone stays open and FRIDAY speaks each finished sentence while the rest of the reply is still arriving. Hands-free is that Auto conversation; turning it off requires the wake word again, and that choice is remembered. Tray pause stops the microphone. Exec still waits for a yes, and a spoken yes has to be short and on time. While a longer task runs she keeps listening: a quick "are you still working?", "kya kar rahi ho" or "thanks" gets an instant spoken answer and the task goes on; a turn that takes more than a couple of seconds gets a short "One moment, I'm on it" ("Ek second, dekh rahi hu" in Hindi or Hinglish) instead of silence; a real new request still takes over, and "stop" or "ruko" still stops.
- Stopping a reply keeps the words already on screen. While a read-only lookup runs, the conversation header names it. The reply follows the language of your last message unless Settings pins English, Hindi, or Hinglish. A greeting or thanks gets one short line.

### Chat sizes (Manual mode)

The Manual chat has three sizes. Pick them with **1 | 2 | 3** in the conversation header, or Alt+1, Alt+2, or Alt+3 in the chat. The choice is remembered after a restart.

1. **Compact:** the full FRIDAY graphic and the last four messages.
2. **Expanded:** every message in a taller area, with the graphic shrunk so nothing overlaps.
3. **Full chat:** no graphic. Saved chats sit in a rail on the left (open or closed as you left it) and the conversation is centred. Each message has Copy, code has Copy code, the newest answer has Regenerate (it sends the same turn again, with its files and chosen models), and your newest typed message has Edit and resend. Your open chat is saved on its own as it grows (up to 200 chats; when the list is full FRIDAY asks before the oldest one goes), New chat saves it first, and Delete chat, and Delete on a saved chat, ask before they remove anything. Rename is a field in the chat itself: Enter saves, Escape cancels. A file that is still being read holds Send for a moment, and more than eight files in one message are named in a notice. While the local AI service restarts, the chat says so and keeps what you typed. Scroll up to read and following stops; **Jump to latest** brings it back. Selecting text while a reply streams holds the view still.

Enter sends, Shift+Enter starts a new line. Chat never opens the microphone; the Mic button stays disabled and says Auto mode listens.

## 3. Voice

Voice belongs to Auto mode only. This section covers the control bar, the voice you hear, teaching FRIDAY your voice, and the listening settings.

### Which voice speaks

The default spoken voice is hi-IN-SwaraNeural (a female Indian voice) when the network is on and Privacy mode is off. Roman Hinglish is spoken as Hindi while the screen keeps your words. With the network off, Supertonic 3 voice F2 speaks when installed; otherwise Windows speech speaks with a female Indian voice if one is installed, and the status says how to add Hindi (India) if not. Privacy mode and sensitive text never use an online voice. Wake scoring needs the matching model file (`friday.onnx` for "friday"; another word needs its own `.onnx`).

### The Auto mode bar

1. **Listen:** the microphone chip (listening, paused, off, or error), hands-free, hold to talk, pause or resume, reset microphone.
2. **Speak:** speaking while FRIDAY talks, and Mute voice in the Transcript size. Mute silences FRIDAY and turns the microphone off too; unmute turns it back on. Settings, Voice lets you pick the microphone, speaker, speech model size and voice engine, and switch noise suppression off.
3. **Safety:** Ask every time, Balanced, Full autonomy, and Stop everything.
4. **Tools:** Voice flow, Voice settings (opens Settings, Voice), and in the Transcript size Diagnostics and Pipeline.

An error shows Fix voice, followed by the running task and WORKING or IDLE. Every control has an icon and a name. On a narrow window the names hide behind the icons and slide out when you point at a button; tools that still do not fit go into **More**. The microphone chip and **Stop everything** never hide.

### Voice window sizes

Pick them on the captions strip (**Compact**, **Expanded**, **Transcript**), or press Alt+1, Alt+2, or Alt+3 in the voice window while not typing. The choice is remembered after a restart.

1. **Compact:** the full FRIDAY graphic and the last two caption lines.
2. **Expanded:** the whole caption history, with the graphic shrunk so nothing overlaps. FRIDAY opens this size herself for code, long text, or a long list; your saved choice stays.
3. **Transcript:** no graphic. The control bar sits on top, the conversation is centred with you on the right and FRIDAY on the left, and copy, clear, delete heard, follow, and the session numbers sit underneath. A confirmation card shows inside the conversation. Scroll up to read and following stops; **Jump to latest** brings it back.

Ctrl+Space (in this window) and Ctrl+Alt+Space (anywhere) hold to talk at every size. Voice settings, How Auto mode listens, chooses **Always listening** (wake word and follow-ups decide a turn) or **Push to talk** (only speech while the key or button is held).

The captions strip has **diagnostics** and **pipeline** buttons; each opens a pane beside the captions (below them on a narrow window), and the same button or Esc closes it.

### FRIDAY's voice (Settings → Voice → FRIDAY's voice)

The shipped voice is a female Indian voice for both languages: **Swara** for Hindi and **Neerja** for English, with the **Natural** delivery. She picks the voice sentence by sentence, so a Hinglish reply sounds right. Change the Hindi or English voice, pick a delivery (Natural, Warm and soft, Bright and quick, Calm and low), move Speaking rate, Pitch (shown with the Hz it sends) and Volume, and press **Hear Hindi**, **Hear English** or **Hear Hinglish** to listen (she speaks only in Auto mode). **Reset to the best voice** brings Swara, Neerja and Natural back and keeps your voice library. The online voices need the network and Privacy mode off; offline she uses the on-device voice.

### The FRIDAY voice (Settings → Voice)

When the local voice model is installed, FRIDAY speaks with her own voice: a synthetic, warm young woman's tone that reads Hindi, English and Hinglish and needs no setting. In Settings → Voice pick **FRIDAY** (the default), **FRIDAY Bright** or **FRIDAY Calm**, or one of the plain voices F1 to F5, M1 and M2; an unknown saved value falls back to FRIDAY. She may add small cues such as a pause or a soft tone while she speaks; these delivery tags are invisible, never shown on screen and never read aloud. This voice has not been listened to by the builders: tell her if the tone is off. She speaks only in Auto mode.

### Teach FRIDAY your voice (Settings → Voice → My voice)

Press **Record** next to each line, say it, then **Stop** (a recording also stops by itself after 12 seconds). Record the wake word eight times in different manners (normal, softer, louder, farther away, quick, slow, from across the room) and six or more sentences in English, Hindi and Hinglish, in a quiet room close to the microphone. Then **Build my voice profile**.

- **Recognise my voice:** a command that needs your confirmation is not run when the voice clearly is not yours. A voice match never approves anything.
- **Only answer my voice** (off by default): she ignores what clearly is not your voice; "stop" is always heard.
- **Wake on my own recordings:** your own takes can wake her when the transcript wrote the word differently. It is used only when the profile says "personal wake word: ready".
- **Words and names FRIDAY should expect:** names and Hinglish words you use often.
- After you build the profile, FRIDAY also knows how you usually sound, so her reading of your tone (calm, lively, tense) is right from your first sentence instead of after a few.
- **Test** listens for 4 seconds and shows how close the sentence is to you. Ask someone else to say a sentence too, to see how far off they score.

The recordings stay on this PC in your FRIDAY folder and the voiceprint is encrypted. Nothing is uploaded. **Forget my voice** deletes the recordings and the profile; **Delete recordings, keep profile** keeps only the profile. This is a convenience, not a lock, and it was only measured on your own recordings.

### How FRIDAY listens: the listening settings (Settings → Voice)

FRIDAY cleans the sound from your microphone, finds where you start and stop, and decides when your turn is over. The defaults are safe; none of this is tried on your microphone yet, so treat every number as a starting point and change one thing at a time.

- **Cut rumble and hum** (on): removes fan hum and desk thumps below about 85 Hz.
- **Warn when the microphone is clipping** (on): a meter in Voice diagnostics (`ears-clip`). If it warns, lower the microphone level in Windows. It changes no sound.
- **Volume levelling**: the browser (default), FRIDAY's own slow leveller (moves only while you speak and never boosts silence), or none. Picking FRIDAY's own turns the browser's off so they never fight.
- **Speech detector**: Automatic uses the small speech model when it is installed (Models page), else loudness only. Start, end, shortest sound and the sound kept from before you speak are under it; the defaults are 0.5, 0.35, 120 ms and 500 ms.
- **How long she waits after a pause**: Quick, Normal (default, the same pauses as before) or Patient (waits through long pauses; good if you think aloud). A turn that sounds unfinished ("matlab...", "umm...", a number half said) waits longer.
- **Start the answer at a likely end of turn** (off): she prepares a reply on this PC early and drops it if you keep talking. Streaming ear only.
- **Noise clean-up copy** (off): when on, the speech engine hears a cleaned copy; the speech detector and turn checks still use your untouched sound. If the cleaner is missing it falls back to the plain sound and says why. Not yet measured on your recordings.
- **Room and other voices**: she scores whether the room sounds like speech, music or a TV, and whether a voice is yours. With music or a TV playing she needs a clearer phrase of at least two words before she takes it as you. These are scores only: a voice match never approves anything.
- **Duck, then stop, when you talk over her** (off, experimental): she gets quieter after a moment of your voice, stops after half a second or one real word, and carries on if you said nothing. A nod such as "haan" or "hmm" does not stop her. It works only when her own voice can be cleaned out of the microphone (the streaming ear is on, or the echo reference is live); otherwise the normal interrupt rule decides, the setting shows a note, and Voice diagnostics says "on, but not active".
- **Use the PC's own playback as the echo reference** (off): reserved; it does nothing yet.
- **Noise clean-up** (off): two small optional cleaners are prepared; keep them off unless a test on your own recordings shows fewer wrong words.
- **Hinglish ear for a strong graphics card** (optional, off by default; the choice is in Settings > Voice, Hinglish ear): an on-demand model that writes Hindi in Devanagari and English in Latin letters. It is used only when asked for and only with a graphics card of at least 4 GB; otherwise the normal ear answers.
- **Your voice and the speaker tag**: the voice profile now also keeps a speaker fingerprint, stored encrypted and read only by the desktop's main process. If you made your profile earlier, press "build profile" again to get it. A voice match never approves anything.
- **FRIDAY's own streaming ear** (off): words appear while you speak, in Hindi, English and Hinglish, on this PC only. Setup downloads it (about 755 MB) only when this PC can carry it; otherwise install it from the Models page. If it is missing or fails, the normal listening path carries on and nothing is lost.
- **Write spoken numbers, times and money as digits** (on): "paanch sau rupaye" is shown as ₹500, only where the reading is sure.
- When she is not sure what she heard, she asks one short question instead of acting, and she does not repeat a number or a secret back to you.
- A long dictation (up to about five minutes) is read in pieces cut at your pauses.

### Voice engine panel, Fix voice, and diagnostics

**Voice engine panel.** In Auto mode, the "engine" button on the Live captions strip ("Voice engine" in the toolbar) opens the same mode toggle (Auto, Local, Cloud, Hybrid), ear and voice rows, microphone, speaker, speech model and voice picks as Settings > Voice, beside the captions; "Fine-tune in Settings" opens the page for speed, pitch, wake word, noise and sensitivity. "Fix voice" appears only when something really needs fixing. Not yet checked on the packaged app.

**Fix voice and graphics.** The Fix voice button appears only when a required voice part is really missing or failed; it downloads or repairs in order, shows progress and checks again. Optional parts (extra ears, language packs) never raise it. Settings, Performance (and Settings, Appearance) show Graphics acceleration (Auto, On, Off; applies after Restart now) and Compute (Auto, GPU, CPU), and the permission popup reports the same graphics state.

The button "Put every listening front end setting back" restores the defaults. Voice diagnostics shows seven rows (`ears-vad`, `ears-turn`, `ears-clip`, `ears-agc`, `ears-denoise`, `ears-scene`, `ears-bargein`); a row says "absent" when its part is not running, never a made-up number. Technical detail: [FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md).

## 4. Models

Open **Models** to connect a provider, install a local engine's models, and decide what answers. Chat and Voice use the same route. The router, the billing firewall and the privacy firewall are described in [FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md).

### Connect providers and choose what answers

- Open **Models**, then **Providers** to connect a provider. Each cloud card names the official page and how old that reading is. Paste a key in Connections; it stays in safeStorage. **Sync now** lists pricing sources close to expiry, **Heal** reports dead models, and **Routing, Dry run** asks the router for a plan without calling a model. A browser preview says the desktop step was not run.
- Models has three sections. **LOCAL AI** holds Catalog, Installed, Live Runtime, Benchmarks, Import & Connect, and Activity, plus a card for each local launcher (source URL, size, checksum status, pin age; Check for update reads the official release and never installs by itself; Install never starts the file). **CLOUD AI** holds Providers, Catalog, Import & Connect, and Activity, plus Select all free, Select all paid, and Select both. **ROUTING** holds Routing & Modes, the dry run, and the local answer choice. Confirm paid is required before a paid model can be selected, and **Save selection** is the allowlist.
- **Which models appear:** the chat list shows only what can answer right now. A provider with no key is absent. A connected provider's free models, read from its own pricing or free-plan page, appear for Auto and for a manual pick. Paid models, and models whose price is unknown, stay off until paid access is on; with paid access on, an unknown price is marked `cost unknown`. You can say a key is on the free tier, or mark one model free or paid; that is stored as `owner declared`. Local models appear when that engine is installed and answering (LM Studio only with a model loaded). A model that hit its limit stays listed, disabled, with the reason and when it returns.
- Every row is `Provider · Model` with `FREE`, `PAID`, `LOCAL`, or `cost unknown`. The conversation strip says what will answer before you send and what did answer after, with the step count and the chart button. Chat and Voice use the same route; the Doctor line names the lane (`local`, `cloud-free`, `cloud-paid`, `multi-local`, `hybrid`, or `manual`) and one reason. A saved cloud allowlist drops every cloud model that is not on it. Paid stays off unless paid access, the billing firewall, and a budget all allow it. A verified free model that fails falls back to the previous verified version of its family. `npm run models:check --live` prints the same picture for each key on this PC.
- **Cloud selection** loads what you saved. Saving with nothing selected removes the restriction (it does not block every cloud model); use Local-only to keep a turn off the cloud.
- **Connect** says what really happened: "connected — N models ready", or "did not connect" with the provider's reason. Azure OpenAI, Bedrock, Vertex, "OpenAI-compatible" and "Custom" are listed as "no connector yet" and cannot be connected.
- **Task routing is real.** Under ROUTING, the model you give Brain, Coding, Research, Reasoning, Vision or Fast is preferred for that kind of request in typed chat and in Auto mode (spoken turns lead with Fast). It is only a preference: the router still applies your route mode, cost policy and privacy rules, skips a model that is cooling down, and never uses a paid model this way. A model you pick in the chat picker or name in the sentence wins over it. Image generation, Embedding and Reranking are saved but marked "not used yet".
- **Speech to text** in Task routing and Settings → Voice → Speech model size are the same choice; "— Auto —" lets voice mode pick. Only the faster-whisper sizes are listed. **Text to speech** lists Supertonic 3, which speaks when installed (otherwise Edge or the system voice does).
- **Pick a model by name** in chat or voice: "use qwen2.5 1.5b for this", "gemini se pucho", or "ask claude to check this" sends that turn to that model, or to that provider's models. Just mentioning a name ("what is OpenAI?") does not. The paid and private rules still decide: a named model they block is not used.
- **Hugging Face**: with your Hugging Face key connected, gated and private repositories download with your account, Safetensors models run on the Hugging Face runner (offline, from your FRIDAY folder), and its cloud models show what they are. Every cloud model is labelled Chat, Vision, Coding, Reasoning, Research, Image, Video, Speech to Text, Text to Speech or Embedding, and **Show** in the Cloud models list filters by it.
- **Drawing**: say "draw a red car", "generate an image of a sunset over the sea" or "image banao: ek sher jungle me". FRIDAY asks a connected image model (OpenAI, Together AI, xAI, Gemini, DeepInfra or Hugging Face), free ones first, only where your privacy and cost settings allow, shows the picture in the chat and keeps it in `assets\images` in your FRIDAY folder.

### Local models and downloads

- Downloads: Pause keeps the partial file, Cancel removes it, and closing the app mid-download leaves it so the next open can continue.
- **What runs on this PC:** FRIDAY measures the PC when it starts (RAM, graphics card and memory, and free space on the drive the models are stored on) and tells you in the Support column what each local model will do: Optimal, Supported, Tight, CPU only, Unsupported, or Unknown while the PC has not been measured. The Catalog opens on **Runs on this PC**, best fit first with what you have installed on top, and says how many too-big models it left out; **Everything** shows them all. Check system measures again.
- **Search:** the box is always there. It filters the catalogue as you type; Enter, or **Search online**, also asks the Hugging Face index for GGUF models (and a search with no catalogue match goes online by itself). Each found model shows whether it fits this PC, from the size in its name, and **Install** gives it a transfer row with progress, Pause and Cancel like any other.
- **Add your own model** (Import & Connect): drop files on the box, **Choose model files** (a real file picker for .gguf, .safetensors, .onnx, .pt, .bin), **Choose a model folder**, or paste a path. FRIDAY checks the file (a GGUF must really be one), keeps it under your FRIDAY folder `models\imported` (a link when the drive allows, otherwise a copy with progress), registers a GGUF with the local engine (starting Ollama if it is not running) and sends one test prompt. It says **ready** only when the model answers, and then it is in the model list. A Safetensors or PyTorch folder is linked into the **Hugging Face runner** (FRIDAY queues its install in the Install Manager when it is missing; it is a large download, PyTorch included) and is ready only after it answers the same test prompt. ONNX and other formats are stored for the runtime that reads them. A failed import shows why, with a retry; importing the same file again keeps one row.
- **Local engines** FRIDAY finds by themselves: Ollama, LM Studio, llama.cpp, vLLM, LocalAI, Jan, KoboldCpp (port 5001) and GPT4All (turn on its Local API Server, port 4891). Their models appear as soon as the engine answers.
- **Installed means installed.** A local model reads Installed only when the engine really has that exact tag (one `qwen2.5:latest` no longer marks every size), a cloud model reads **Connected** when its provider's key works, and Delete keeps the row until the engine confirms the files are gone. While the page is open the list re-reads the engines every 20 seconds, and also at once after a download, an import or a key change.
- **After a download or a key:** a downloaded model is registered and test-prompted without another click, and a GGUF that finished while the engine was off starts the engine and registers itself. A provider key that is accepted makes that provider's models available at once.
- **Voice models** (faster-whisper sizes, Silero VAD, Smart Turn, Supertonic 3) show as installed when their files are on this PC. Downloading a speech size here puts it where voice mode loads it. Their files are managed in the Install Manager, so Remove here leaves them in place.

### What the router is doing, and asking FRIDAY about it

- **Live Status** tab: what the router is doing now. It shows the mode, cost policy and strategy, the last models it tried and why, and for every model it has used: Active, Ready, Cooling down, Rate limited, Quarantined, Recovering or Blocked, the retry countdown, requests answered and failed, and tokens in and out (counted from text length unless the provider reports its own number). The test button sends one real request.
- **Voice stack** (Live Status tab): whether Auto mode is listening, the microphone, the loaded speech model, what is speaking, and which voice files are on this PC.
- **Input → output** filter and line on every model (Text → Text, Image → Text, Audio → Text, Text → Audio, Text → Image, Text → Vector).
- **Ask FRIDAY** "which models are installed", "which providers are connected", "any model cooling down", "how many tokens have I used today", "router status", or "download qwen2.5 1.5b": she answers from the same data the page shows, without calling a model. She also answers "which runner is loaded", "why did you pick that model", "is this model free", "what fits my GPU" and "which model is fastest", and says "not measured" when she has not read that fact. Say "use qwen for coding" (or "coding ke liye qwen use karo") to set the model for a kind of job; she confirms in one line, and a paid or unknown-cost model is never used because of it. "clear the coding model" removes it.

## 5. Install Manager, updates, and removal

### Install Manager

- **Sections.** Software (the catalog, with a details panel when you click a package), Queue & Updates, Services, Health & Maintenance, Activity, and Ask FRIDAY. The counts stay above them. The tab shows how many jobs are running and how many services are on.
- **Always current.** While the page is open it re-reads this PC every five minutes (and when you come back to the window), the services every fifteen seconds, and straight after every install, update or key change. The newest version comes from the vendor (npm, PyPI, GitHub, nodejs.org, go.dev, Rust, VS Code, Temurin) or from winget's own upgrade list; if no source names one, the row says so instead of showing an old number.
- **Install, with a fallback.** winget first; if it is missing or refuses, the vendor's own installer from its official feed, checked against the vendor's SHA-256 (a file that does not match is thrown away). Tools FRIDAY unpacks for herself (Python, Node, Git, GitHub CLI, Java, KoboldCpp) go under your FRIDAY folder `runtime`, are found by the next scan so they are not downloaded again, and are put on PATH for FRIDAY's own terminal, agents and commands.
- **Services.** Ollama, LM Studio, Docker Desktop and the databases can be started, stopped and restarted from the Services section or by saying "start docker" / "ollama band karo". What FRIDAY starts stops when it sits unused (you choose how long) and when FRIDAY closes; one that was already running is left alone. Databases are Windows services and ask for administrator approval.
- **Local builds.** The **Local builds** panel lists models found on this PC in a build you made with `build:win` ("Found on this PC (from a local build)"). **Use local builds** copies the ones whose checksum matches into your FRIDAY folder instead of downloading them; nothing already there is replaced and the build folder stays as it is. The switch **Look for local builds before downloading** is on by default. The label shows in this panel only, not inside the catalog rows.
- **Ask FRIDAY** "what tools are missing", "what needs an update", "what is broken", "which services are running", "is git installed", "version of node": she answers from this page's data.
- **Needs finishing.** If setup could not finish something (a download that failed, an optional tool or model), Install Manager and Models show a **Needs finishing** section. Press **Install** or **Repair** on the row; a few items show a plain note with the repair command instead. Setup and the build are never stopped by these; only the blockers stop them.
- A few tools are still installed by their vendor's own wizard (NVIDIA driver, AMD ROCm, ONNX DirectML, LocalAI, Android command-line tools); their row says why and links to the vendor.
- **Agent tools before the build.** `npm run setup` and `build:win` install the tools FRIDAY needs into your PC before the EXE is made, whatever their size: search and convert helpers, Git and build tools, Go, Rust and Java, WSL 2, Docker Desktop, Windows Sandbox and, with an NVIDIA GPU, CUDA. Anything already installed is reused and an older one is updated. WSL 2, Docker, Sandbox and CUDA show a Windows administrator prompt, and Windows may ask for a restart afterwards. Big models (Models section) and runners only a model needs (Hugging Face runner, vLLM) are installed later, when you choose that model. `FRIDAY_PREFETCH_TOOLKIT=0` skips all of it, `FRIDAY_PREFETCH_TOOLKIT_ELEVATED=0` skips only the administrator ones.
- **Files, zip and Docker.** Ask FRIDAY to zip a folder, unpack an archive, tell what a file really is, read a Word, Excel, PowerPoint or PDF file, or run a command in a throwaway Docker container. Reading is automatic; creating, unpacking, moving, deleting (into a trash folder you can restore from) and running need your approval at Balanced.
- **Install agent toolkit.** The button on the Install Manager page queues the same tools the build installs (skipping what is already there), in order, with WSL 2 before Docker. Use it on an app installed from a release.
- **Fresh PC.** Run `scripts\build-windows.cmd`: if Node.js is missing it prepares the Windows toolchain first. An install that winget cannot do is tried from the vendor, then Chocolatey, then Scoop if you have them.
- **Sandbox runs.** FRIDAY can run a command in a throwaway Windows Sandbox (workspace read-only, no network) after you approve it.
- **Refresh, Update all and Cancel.** **Refresh** reads every version source again; if none answers, the page says so with a **Try now** button instead of calling everything current. **Update all** skips a package whose update already ran and still reads older (another copy earlier on PATH, or a vendor build behind its feed) until a version changes; its own row keeps the Update button. **Cancel** stops a download as well as an installer and frees the queue at once; an install that prints nothing for 45 minutes (90 when it asks for administrator rights) is stopped by itself (`FRIDAY_INSTALL_IDLE_MINUTES` changes it).
- **Your own tools.** In the Software section, **Your own tools** adds anything that installs with winget, npm or pip: a name, the command FRIDAY looks for, the package and the official page. It is saved in `<FRIDAY folder>\config\install-extensions.user.json`, which an update never touches, shows up as a row, is detected, and updates like the rest. **Remove** takes it off the list; the installed program stays.
- **Tools a FRIDAY feature runs.** The programs the project runner and the offline voice look for are rows too, and setup installs them: **GCC and G++ (WinLibs)** (`.c`, `.cpp`; the runner also finds `mingw32-make` when `make` is missing), **Maven** and **Gradle** (pinned official zips, checked against the vendor's SHA-256), **Ruby**, **PHP** with **Composer** (a pinned `composer.phar` kept beside a `composer.bat` that runs it), the **.NET SDK** with **dotnet-script** (`dotnet tool install --global`), and **eSpeak NG**. A job shows a "still working" line with the time and the size so far, and a real percent when winget reports one.

### Downloads that match this PC (2026-11-23)

Install Manager > Software and Models > Local open with "Downloads for this PC" and "Models this PC can run", in three groups: **Ready for this PC**, **Works with limits** (the reason is written on the row: low disk space, metered network, battery, busy graphics memory) and **Not supported on this PC** (folded, one click away, never cut; each row says what it would need, such as graphics memory, RAM, disk, a newer driver or the CUDA libraries, and names the supported alternative). Each row shows the installed and the latest version, which official source named it, when it was checked and an update badge (update available, up to date, unknown, check failed, stale). Install and Download appear only for rows this PC can run; a limited row asks you to confirm after showing its reasons. Update asks for your OK under "Ask every time" and "Balanced" and runs without a prompt only under "Full autonomy". "Refresh list" is disabled with a countdown while it is rate-limited; offline and privacy mode use the saved list and say so. The Hardware page shows live detection of this PC (system, processor, memory and pressure, graphics cards, CUDA, Vulkan, disks, network, power, health with reasons); a value FRIDAY could not measure reads "not measured". On a PC with an NVIDIA card but without the CUDA libraries the CUDA row says "GPU found; install the CUDA runtime libraries".

### Updates

- **Updates (Settings → Updates).** The page has six tabs.
  - **Overview** says what is installed, what is the newest, which way found it (the GitHub API, or the github.com pages when the API is limited), when it was checked and when the next automatic check is, with one button that does the next right thing, and shows the record of the last folder update.
  - **Check** has Test connection and Check for updates, the list of ways GitHub is read, the request-limit state, Stable or Test, the notes and files of what was found, and Automatic updates.
  - **Download and install** has Download only, Install new EXE (or Update the portable EXE), Download & apply on a source checkout, Update content, Restart now, Revert, Copy log, the installers of the channel and every release; the live progress with its stages, size, speed, time left and the source in use is shown above the tabs.
  - **Update the folder** brings the whole FRIDAY folder to the newest commit of the repository without waiting for a release (see below).
  - **Repository and token** holds the address, the branch, the read-only token and what the repository answered.
  - **History and safety** lists every update with Restore data from this backup, the folder snapshots with Take back, a Saved copies list of all three kinds of copy an update leaves (folder update, release update, source update) each with its restore command and a Restore data from this copy button, what is never touched, and Repair and remove. On the Portable EXE it also lists older Portable copies once the new file started well; Remove older copies asks first and keeps the running file and the one to go back to. From CMD, `npm run update:backups` prints the same list.
- If another update is running (the CMD update, an assistant or a second window) the page says who, and the buttons that change files stay off until it ends.
- Paste the repository address (or press "Use the official FRIDAY repository"). A public repository needs no token and FRIDAY never reads your gh login or a GITHUB_TOKEN from the environment. For a private one add a read-only token: GitHub, Settings, Developer settings, Fine-grained tokens, only this repository, permission Contents: Read-only. That token can read releases and files and cannot push, so updating can never change your repository; pushing and releasing use Friday Hub's own connection. Press Test connection to see public or private, whether the token is read-only, and the newest official and test builds.
- Pick Stable or Test, press Check for updates, read what each file is for, then install. The connection is remembered after you close and reopen FRIDAY; she checks a few seconds after she starts and tells you in Notifications when a new version is out. When a new version is out FRIDAY also downloads and checks the installer in the background (you can switch this off under Automatic updates), so Install starts at once; nothing is installed until you press it. From the second update on, only the parts that changed are downloaded when the earlier installer is still on the PC (the bar then says "Downloading changes"). After an update she installs any new Python packages the version needs and asks you to restart. The bar shows size, speed and time left. A download that drops continues from the same place (the panel says "retrying"); Cancel stops it and Retry resumes. The installer is checked, your data is backed up, FRIDAY closes, the new version installs without a wizard and she reopens. Your chats, memory, settings, models, voices, downloads and uploads are not touched; if the new version does not start, the panel offers to restore the backup.
- On a source checkout the source zip is merged file by file where each file lives in the repository; nothing is deleted, your data folders are never replaced, and if `package.json` or the Python requirements changed the panel tells you which command to run.
- An installed FRIDAY also has Update content, which merges only new skills, agents, plugins, modules, workflows, resources and docs from the release without touching the program.

- **Update the installed FRIDAY from CMD (`npm run update:app`).** Run it from the FRIDAY folder: it looks for the newest release (Stable, or Test with `--channel test`), downloads the Setup installer (the Portable file for a Portable EXE), checks its SHA-256, backs up your data, then hands over to Setup, which closes FRIDAY, installs in place and reopens it. `npm run update:app:check` only looks. An older version needs `--allow-downgrade` and asks; a release with no checksum needs `--allow-unverified` and asks. A private repository asks once for your own read-only token (hidden, in memory only, never saved). After a Setup cut off by a power loss, `npm run update:app -- --repair` puts the previous program back; your data is never touched. In Settings, Updates, the Install tab says the installer is checked by SHA-256 (it may not be code-signed, so Windows can show a SmartScreen note) and a release with no checksum has an Install anyway button that asks you once more. Windows is unverified.

- **Update the folder (Settings → Updates → Update the folder).** For a source checkout of FRIDAY (a folder with Git) this follows the repository directly: press Check the folder to see how many commits and files would change, then Update the folder (or Update the folder and build, which asks first).
  - If an update touches a file you edited you choose one of three outcomes, the same as the CLI: Merge my edits in (the default: where the same lines changed the new version is used and yours is saved), Stop if my edits clash (nothing changes), or Replace my edits with GitHub's (a patch is saved first).
  - A Check lists what will change, your edits that stay untouched and your edits that overlap; Update asks once more with the numbers of that check.
  - If your own commits and GitHub's both moved, a check or an update changes nothing and the Result shows how many commits each side holds with two buttons, Merge GitHub into this branch and Rebase my commits on GitHub; FRIDAY never picks for you, asks once more, keeps your commits under `refs/friday/`, and a conflict is aborted by Git and leaves the folder as it was.
  - Update the folder and build on a folder that is already current still builds, and a failed build says the folder was current.
  - A checkout on another branch has a Branch list (switching asks you first), and a different origin has Update from this repository (it asks natively).
  - A snapshot is saved first in `backup/update-<UTC>/`, only a fast-forward runs, a folder with commits GitHub does not have is refused, and afterwards your chats, memory, database, projects, settings, skills, agents, plugins, models, voices, installations and downloads are checked and must be byte-identical. The eight steps show as they run; Cancel is honoured until the last, atomic step. Take this update back returns the sources to where they were and keeps your own files.
  - An installed FRIDAY is a different thing: its data folder holds no sources, so the tab says so, writes nothing there and points to Install new EXE (the release installer is its update path).
  - A downloaded copy of the source with no `.git` is updated from the app too: pick GitHub (the newest commit of the connected branch) or A zip I downloaded (Choose a zip opens the file dialog; the page sees only the file name and size). A private repository uses the read-only token saved under Repository and token (the Access row shows whether one is saved, Test the token checks it, and a missing token has a Save a token button; the token is never shown). A Check on such a folder names the newest commit and says when a count is unknown instead of showing zeros.
  - Update the folder and build, or Build the EXE on its own, runs `npm run build:win` and keeps its output on the page (with Copy); a failed build says the sources are updated and your data is unchanged, Cancel stops the build, and a build is refused while FRIDAY runs from inside the folder (close it and use `scripts\build-windows.cmd`).
  - After an update that changed the program files the Next steps say to restart (Restart FRIDAY now asks first).
  - The same from CMD: `npm run update:root` asks GitHub or Local, `npm run update:root:build` also rebuilds the EXE, and a private repository asks once for a read-only token (hidden, never saved); the same snapshot and Take back apply. From CMD, a folder whose commits and GitHub's both moved is refused unless you pass `--merge` or `--rebase` (or answer the question in the console): your commits get a safety copy under `refs/friday/`, a conflict is aborted and nothing changes. A renamed remote is found by its address, an older archive is refused unless `--force`, and `npm run update:root -- --check` previews without refusing for your own edits. Windows is unverified.

### Start at sign-in, closing, and uninstall

- **Start at sign-in.** The switch in Settings makes FRIDAY start in the tray when you sign in to Windows (no window over your desktop); open it from the tray icon. The portable EXE is the exception: it runs only while its window is open. It never starts at sign-in, never stays in the tray or the background (the X button asks first when tasks run, then quits FRIDAY and the programs she started), and those three switches show off with "Setup install only". The portable EXE also keeps its own settings and data (`FRIDAY-Portable-Data` beside the file) and runs beside an installed FRIDAY without touching it. Install with Setup when you want FRIDAY at sign-in and in the tray. Uninstall removes the sign-in entry of an installed FRIDAY.
- **Closing FRIDAY.** The X button quits FRIDAY completely unless you turned on Minimize to system tray. After a full quit nothing listens: the wake word needs FRIDAY running, so keep Minimize to system tray on if you want it with the window closed.
- **Uninstall.** A normal uninstall keeps your data. Tick "Delete all FRIDAY data too" and answer YES once: if FRIDAY made the folder, the whole folder goes with everything in it (chats, memory, models, downloads, installations and any file of yours inside it). A folder FRIDAY did not make, or a source checkout, loses only FRIDAY's own data folders and keeps your files. `Uninstall FRIDAY.exe /S /DELETEDATA` is the same choice from a script (the switch is the confirmation). Keep data is the default: your data, installations and downloads stay, and a reinstall continues from them.
- **In short:** Keep data removes only the App folder; Erase all data removes the whole FRIDAY folder after you confirm, and only that folder. The owner checked install and uninstall (both choices) on the Windows PC on 2026-12-15 and they worked; any later change to them is unverified until he runs them again.

## 6. Settings

Press the footer Settings button. The left list has fifteen sections, and a link such as `/settings?section=voice` opens one directly. Settings are stored on this PC and every stored setting is honoured.

| Section          | What you find there                                                                                                                                                                                                                                                                                                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| General          | Start at sign-in, launch minimised to the tray, minimise to the tray, background services, auto-update, confirm before closing while tasks run, desktop notifications and sounds, language, time zone and formats, update channel and the default landing page; import, GitHub and build options; the Brain panel, which holds Learn from me. |
| Appearance       | Theme, look, motion, interface density, sidebar default and button labels, Graphics acceleration and Compute, and Reset appearance.                                                                                                                                                                                                           |
| Fonts & Text     | Fonts, text sizes, spacing and weights, High contrast text, chat bubble style and chat timestamps.                                                                                                                                                                                                                                            |
| AI Settings      | How FRIDAY addresses you, tone, humour, emoji, reply language, answer format, the role models she shows (Brain, Coder, Research, Embeddings), and switches such as multi-model answers and learning from finished tasks.                                                                                                                      |
| Autonomy         | The Approval level, the background self-improvement worker, concurrent tasks, the idle cycle, research limits, Memory retention and the Memory recall budget.                                                                                                                                                                                 |
| Voice            | Voice and wake word, FRIDAY's voice, My voice, the listening settings and the voice library.                                                                                                                                                                                                                                                  |
| Companion        | Settings for the 2D companion page.                                                                                                                                                                                                                                                                                                           |
| Memory           | Memory tiers and behaviour, snapshot and transfer, and the owner controls described under Memory.                                                                                                                                                                                                                                             |
| Permissions      | Approval behaviour: auto-approve safe read-only tools, file writes inside the workspace, and always asking before shell execution, network installs and downloads, and PC control.                                                                                                                                                            |
| Security         | Refuse new secrets when OS encryption is unavailable, Windows Hello unlock, session lock and timeout, masked keys, blocking unapproved hosts, the audit log, and folder access.                                                                                                                                                               |
| Performance      | Owner control (every sense, listener and recorder, each with a stop), performance and graphics, and storage volumes.                                                                                                                                                                                                                          |
| Notifications    | Recent alerts, toasts, sounds, spoken critical alerts, Do not disturb, quiet hours and which alerts to receive.                                                                                                                                                                                                                               |
| Updates          | The six-tab update page and Repair and remove (see Updates).                                                                                                                                                                                                                                                                                  |
| Backup & Restore | Local snapshots of FRIDAY state, including one before updates and risky changes.                                                                                                                                                                                                                                                              |
| Advanced         | Advanced options such as keeping the main window on top.                                                                                                                                                                                                                                                                                      |

### Appearance

Settings, Appearance changes the whole app at once and shows a live preview of your choices.

- **Theme:** Color mode (Dark, Daylight, or Match system), an accent (Cyan, Green, Orange, or Purple), or one of the 8 color combinations.
- **Look:** Interface style (**Futuristic Glass**, the default, or **Classic**, the earlier look), Glass depth (Subtle, Balanced, Rich), Corner style (Round, Medium, Sharp), Ambient light (Off, Soft, Vivid), Ambient motion (off by default), Blur effect, Neon glow, Scanlines, the live circuit graphic, GPU rendering, Graphic intensity, and Panel opacity.
- **Motion:** Animations and Reduce motion. Either makes every transition instant.
- **Layout:** Interface density, Sidebar default (Expanded or Collapsed) and Button labels (On hover, Always, Icons only).
- **Fonts & Text section:** heading, body and code fonts, Text size, High contrast, chat bubble style and timestamps.

**Lighter look on weaker PCs.** There is no setting for this and no page that shows it. FRIDAY looks at the PC (memory, processors, graphics card, screen size and refresh rate, battery) and, on a weak or battery-powered PC or when the window is drawn in software, draws less: the glass blur is smaller or off, menus, the sidebar and toasts use a solid fill, and the moving graphic runs at a lower frame rate. A strong PC keeps the full look, and a PC is never moved to a lighter look because it has more memory. While the window is not the one in use, the moving graphic slows down; voice is not slowed. The FPS chip tooltip says why when it applies. Not yet seen on a real graphics card, a software-drawn start, or a 144 or 240 Hz screen.

Neon glow only removes glow shadows; Blur effect is the switch that turns blur off. If scrolling or typing ever feels slow, turn Blur effect or Ambient light off. **Reset appearance** restores the shipped defaults. When Windows transparency effects are off, glass turns solid by itself. Below 1200 pixels wide the sidebar shows as icons; your saved choice returns on a wider window.

### Notices and live indicators

**Notices.** FRIDAY tells you nothing while she is still starting: popups and the bell stay quiet until the boot screen has gone and her start-up has finished, then she checks once more and shows only what is still true. A notice says what happened, what she already did and what you can do, and the same problem is one notice, not one per status. You see at most two popups at a time, a little apart; more than five a minute are folded into one line in the bell. Optional add-ons that are not installed, reloaded settings and similar chatter never pop up. "Local AI service is not running" appears only after FRIDAY tried to restart it and it did not come back; "Restart needed" appears only when something really changed (a startup file, or new Python packages) and not in the first minute and a half after a start; close it and it stays closed for the same reason. Popup text is readable in every theme, including High contrast.

**Live indicators.** Pages that show measured data (Status, Hardware, Logs, Models, Setup & Doctor) carry a badge next to their title: a coloured dot, **Live**, **Waiting**, or **Offline**, and how long ago the data arrived. It reads real timestamps; with no desktop app it says Waiting. When the FRIDAY kernel or the network is down, a banner appears above the page, the page keeps what is stored on this PC, and live data returns by itself when the kernel does. A loading page shows placeholder lines, an empty list says what to do next, and a failed load shows the real error with **Retry**. A button that starts longer work shows a spinner at once and stays off until it ends; if it fails you get a notification with the reason. Long tables show 80 rows with Show more and Show all. Cut-off text shows its full text when you point at it.

### Learn from me, How she learns (Settings → General → Brain)

Four optional controls, all off or empty until you set them. **Base model to learn on** (empty: the night schedule proposes nothing), **Training backend** (empty: FRIDAY's own; an id is used exactly), **Providers that may teach her** (comma separated; empty: no other model's answers are used) and **Use the tuned memory finder** (off: the plain memory search). Learning from memory searches is a data class you tick under "What she may learn from"; only your own search and your own note count, never anything from a tool, web page or screen, and never SENSITIVE text. Outside the desktop app the section says so; if the kernel is offline the choice is kept and applied when it is back (press Retry).

## 7. The autonomy dial and Stop everything

FRIDAY decides how much to ask before she acts. The dial sits on the Auto mode bar and on the Flow Studio toolbar.

| Level          | What it means                                                                                                   |
| -------------- | --------------------------------------------------------------------------------------------------------------- |
| Ask every time | She asks for everything, including safe work.                                                                   |
| Balanced       | Safe, reversible actions run by themselves; everything else asks. A fresh install stays Balanced.               |
| Full autonomy  | She runs, writes, executes and rewires without a per-action prompt. It is your choice, never a shipped default. |

- Settings, Autonomy, **Approval level** shows Strict, Balanced and Trusted (Trusted also runs reviewed actions on its own; risky actions always ask). Full autonomy is chosen with the dial.
- Settings, Permissions keeps the finer rules: what is auto-approved and what always asks (shell, network installs, PC control).
- **Stop everything** always halts new work until **Resume**. In Auto mode it closes the microphone and cuts the voice (Resume reopens them); an approval you give after pressing it is not applied; reminders and her own offers stay quiet while it is on. The tray pause also stops the microphone.
- Reversible work can be undone: say "undo that" after a memory tidy-up, or use Take back after an update. An audit log of tool calls is kept unless you turn it off (Settings, Security).

## 8. How to watch, edit, and build flows

On any page that has a title, **Flow** opens Flow Studio for that page. **Full map** shows every route, setting, pack, channel, kernel route, and GitHub workflow from the generated registry; **Page** returns to the slice for the screen you are on.

- **Graph** is the chart, **List** is the same boxes for a keyboard or screen reader, **Blocks** is the stage view, and **Code** is the JSON or YAML of the graph; invalid text leaves the picture as it was. The mode row switches between flowchart, dataflow, state, timeline, architecture, tree, network, sankey, and heatmap; Overview, Layer, Node, and Ports change how much of the graph you see. Search filters the list and the canvas together.
- **Watch** draws a turn only after the brain records a stage; until then the status stays unknown. **Cancel** stops the turn the same way Stop does. **Step** and the scrubber move through the recording without running a step again. **Keep** sets how many events stay, **Delete recording** clears them, and **Local trace** saves a file only after you tick it (a sensitive line is stored as SENSITIVE). Latency, cost, errors, privacy, risk, and usage are written as words, and cost stays unknown when a turn did not report one. A breakpoint holds the recording before that box.
- **Edit:** drag a box (it snaps to the grid), drag a wire from a port or an end to reconnect it, double-click a wire to insert a step, and press Delete to remove the selection. **Tidy** snaps positions, **Auto-layout** runs the layout engine and leaves a locked box where it is, and **Undo** puts the last canvas edit back. A locked box (permission, privacy, governance, billing, tool authority) has no switch. Changing label, detail, risk, or enabled stages a draft; a draft cannot lower a risk. **Apply draft** keeps the change for this session and **Roll back** returns the picture you opened. A wire that only describes code changes nothing until **Code this step** finishes and you enable it; a router-strategy or setting wire writes the existing stores; a wire that cannot act shows its reason on the selected box.
- **Autonomy** sits on this toolbar and on Auto mode: **Ask every time**, **Balanced**, **Full autonomy**. A fresh install stays Balanced; Balanced asks before a write and Full autonomy applies a real wire at once. **Stop everything** halts new work until **Resume**.
- **Ask in chat or Auto:** "show me the voice flow", "explain the memory flow", "what's happening now", "show work", "make a flow that summarizes my downloads every night", "why did the last run fail", "roll the flow back". A page, file, or clip cannot rewire anything. An import (Mermaid, DOT, n8n JSON, or a pack) stays off until you enable it or press **Accept import**.
- **Chat and voice as flows:** the conversation strip shows the model that will answer, then the one that did, the step count, and a chart button. The chart opens that turn: message in, classification, routing, model selection, tools, memory, and the reply; a stage that did not run says "not recorded". On Auto mode, **Voice flow** shows wake, listening, speech to text, intent, speaking, then trigger, plan, act, verify, and report. After a spoken answer FRIDAY asks "Do you want me to show you how?"; a yes, "show me how", "explain this", or "dikhao kaise" opens the last recorded chart.
- **Build from a picture or file:** attach Mermaid, DOT, D2, JSON Canvas, n8n, Node-RED, uncompressed draw.io, SVG, or a PNG or JPEG of a flowchart in the chat composer. It is read on this PC (words come from Tesseract when installed); uncertain boxes are marked, and you confirm them before **Build this diagram** uses the existing forge. A sensitive picture never leaves this PC.
- **Visual Builder** on Workflows saves through the same install path; a step may run only after the previous one failed, in parallel, or up to eight tries, and an exec step cannot approve itself.
- **Export:** Mermaid, DOT, D2 text, JSON Canvas, SVG, PDF (the same chart, Hindi included, as many pages as the boxes need), and PNG come from this panel. DOT can draw through the library bundled in the app; the Graphviz and D2 compilers are optional Install Manager rows. **Sketch** and **Contrast** change only this canvas. **How this works**, **Ask the chart**, **Speak**, and **Wiring check** use the boxes on screen and never apply a fix by themselves.

## 9. The sidebar pages in detail

### Core

- **Brain:** inspect retrieval and planner traces; it is not a second chat box.
- **Memory:** long-term notes under the FRIDAY root. A fact fades only when it is old and unused (half as sure every Memory retention period, 90 days by default; using it keeps it fresh), and your facts, pinned notes and anything verified are never archived by that. A big document import cannot push your own facts out.
  - When you forget something it is removed from every saved copy, and FRIDAY will not write the same sentence back on her own; saying "remember that ..." again does. "Forget everything about me" also removes the memory rows about you. If your standing notes pass their limit the oldest line goes, never the one you just said.
  - With learning off, or on "verified only", FRIDAY keeps an unverified guess as an episode and does not make it a standing fact.
  - A second, SQLite copy of memory (with full-text search in Hindi, English and Hinglish and a daily backup) can run beside the usual file; it is off by default and it has no switch on the Memory page yet. Forgetting removes the row from that copy and from its backups too.
  - What FRIDAY learns about you is written with care: she keeps the sentence you said, reads the fact in it (English, Hinglish or Devanagari, for example "mera bhai Rahul hai" or "mujhe chai pasand nahi"), and on Balanced stores what you said plainly but asks "main yeh yaad rakhun?" for a guess or a private fact; Ask every time asks for each, Full autonomy stores them. A later opposite statement replaces the older one and the old one stays for a question about the past.
  - Health, religion, politics, sexuality, money and identity facts are kept sealed with the Windows keystore (never as plain text), and if the keystore is not available they are not stored.
  - Words from a web page, the screen, a mail, a calendar or a tool never become a preference of yours.
  - Each turn FRIDAY reads back only what it needs from memory: the best matches, in Hindi, English or Hinglish spelling, up to the Memory recall budget in Settings, Autonomy (2048 tokens by default). A private row is never put in front of a cloud model.
  - Once a night, when nothing of yours is running, FRIDAY also tidies memory: she folds duplicates into one note, settles things you confirmed more than once as facts, moves old unused ones to History and says in one line what she did. She never touches pinned notes, your identity notes or anything you forgot, and she will not make a change larger than a quarter of what she remembers. On Balanced she asks before moving things to History; on Ask every time she asks for the whole tidy-up; on Full she just does it. Every tidy-up is saved first: say "undo that" and the notes come back exactly as they were.
  - The Memory page and Settings, Memory, end with owner controls:
    - **Memory used in the last answer** (the real ids; say "what did you use" or "kya tum yaad se bol rahe ho" and she answers from the same list)
    - **Off the record** (while on, nothing said is remembered anywhere)
    - **Pause remembering chats** (stops new chat memory and changes no stored row)
    - **Forget everywhere** (removes one item, with a table that reads every store back and shows the copies it still finds)
    - **By source** (count and delete everything from chat, voice, taught notes, one library document, tasks, dreaming or a connected app)
    - **Mirror files and imports** (OWNER.md, MEMORY.md and daily notes in the memory folder you can open and read; private rows are never written there; an edit you make by hand is shown as a proposed change and applied only if you approve; files you drop into the imports folder wait for your yes, one by one, and are treated as quoted text, never as instructions; Export Markdown)
    - **Reset** (a different verb from Pause: it takes a snapshot, asks a second time, and then removes all memory; "Restore last reset snapshot" brings the text back).
  - FRIDAY also keeps what you tell her about yourself and ask her to remember: goals, habits, the people in your life ("Rahul meri bhabhi hai") and what to call you, and reminders ("kal 5 baje Rahul ko call yaad dilana"). A reminder stays across a restart, shows up once when it is due (not while Stop everything is on or sounds are muted) and is closed when you say "ho gaya"; one nobody closes ends after 30 days.
  - When she has done the same job in an app twice and checked it both times, she keeps it as that app's runbook (a file in the memory folder, `runbooks`), reminds herself of it when the app opens, and drops it after two failures.
  - Settings, Memory, "Forget these notes" removes the goals, habits and people; "forget everything about me" removes them too.
  - Saying it your way: "yaad rakhna ki mera bhai Rahul hai" or "remember that ..." stores the sentence (Balanced stores it plainly and asks only for a guess or a private fact; Ask every time asks for each; Full stores all), "bhool jao ..." or "forget ..." removes it from every copy (the table on the Memory page lists each store it checked), and "mere baare me sab bhool jao" removes what she knows about you.
  - Files you drop into the memory folder named `imports` are only read after you approve them, one by one.
  - Nothing is sent anywhere to remember or to forget: the optional SQLite copy, the mirror files and the sealed private rows all stay in the FRIDAY folder, and an update or an app-only uninstall leaves them.
- **Recall check (Hinglish):** the Brain check can score how well FRIDAY finds the right memory in Roman Hinglish, Devanagari and English, including "pichhle mahine" questions, newer facts replacing older ones, and staying silent when nothing matches. It runs on a built-in synthetic set, offline. To use your own, write lines such as `memory: chai || mujhe masala chai pasand hai` and `mujhe kaunsi chai pasand hai || must: masala || not: green`; the file stays on this PC and is never sent anywhere. Sensitive memories never appear in what a cloud model is sent, and the check fails if one does.
- **Library:** owner files FRIDAY indexed (`library/items`).
- **Self-Management:** the approval queue (`governance`). Risky kinds ask unless Full autonomy is on; Stop everything halts the queue and Auto (it closes the microphone and cuts the voice; Resume reopens them), and a request you approve after pressing it is not applied (it shows as stopped; ask again once you resume); a protected policy file never auto-approves.
- **FRIDAY Status:** the live wiring overlay (read-only for permission, privacy, and billing).
- **Hardware:** measured CPU, RAM, and adapters.

### Capabilities

- **Capabilities.** Skills, Plugins, Modules, Agents, Workflows, Models, and Tools each list disk packs plus health. Workflows has a Visual Builder tab (`src/routes/workflow-visual.tsx`) that draws a pack's real steps and saves through the same install path. Add your own pack with the import strip on each page (format: [FRIDAY_IMPORT_FORMAT.md](FRIDAY_IMPORT_FORMAT.md)); an imported pack is written disabled and enabled only after it has really run in the sandbox.
- **Skills.**
  - **Skills page order:** the totals (Total, Built-in, Installed, Active, Ready, Learning, Idle), then **Install a skill** (Marketplace, Install defaults, From GitHub, Add from file; Zip and Folder from this PC; a git URL with Git clone), then **All Skills** (search, status, source and category filters; each row shows Built-in or Installed, the version and the level, with Disable or Enable, Details, Test and Remove), then **Create and test** (Forge, and a test input for the selected skill), then the learning progress.
  - A skill that ships with FRIDAY cannot be removed, only disabled; an installed one can be removed after a confirm and your approval. Refresh re-reads the skill folders.
  - FRIDAY's own tool-rich skills (each holds several related tools; logs and exit codes, paths, cron, dates, time zones and timestamps, versions, downloads, hashes, subnets, secrets, personal data, injected instructions, links, JSON, tokens, regex, diffs, colours, HTTP errors, CSV and tables, text cleaning, calendar files, Hinglish, the Indian GST, invoice, ID, rupees, percentage, EMI, SIP, fixed-deposit and bill-split maths, unit, size, base, port, IP and file-type lookups, UUID, JSON path, env-file and commit-message checks, word counts, naming-case and Markdown contents, age, day-planner and statistics, password and link safety checks, writing and meeting analysis, health and fitness arithmetic, maths, returns and Indian income tax, command and Windows help, study and exam planning, trip and electricity cost, data extraction and encoders) are Built-in and already enabled, and the built-in agents (the tool desks such as Log doctor, India desk, Math desk and Life desk, the shelf desks such as Career, Kitchen, Travel, Study, Legal, Code and Security, and the Skill desk that can use any skill), plus the template skills (career, cooking, home, travel, study, legal, writing, coding, construction, markets, reasoning and more). They also ship enabled, except the four that need web or file access, which stay off until you enable them. Agents run these skills in teams: name one in chat (for example "decode exit code 1603" or "add 18% gst to 5000") and FRIDAY runs it and answers from its result; Disable turns any of them off.
  - You can also manage skills by chat: "what skills do you have", "disable the secret scan skill", "remove the <name> skill", "install skills from <GitHub link>"; a change waits for your approval in Self-management like it does on this page. The full generated list, with the exact counts, is in [FRIDAY_SKILLS.md](FRIDAY_SKILLS.md).
  - Two asks in one sentence run two skills. The strip at the top of the page (Import into Skills) is the general importer, not a skill installer. Import JSON format: [FRIDAY_IMPORT_FORMAT.md](FRIDAY_IMPORT_FORMAT.md).
- **Plugins.**
  - **Plugins page order:** the totals (Total, Built-in, Installed, Active, Inactive, Updates), then **Install a plugin** (Marketplace, Install defaults, From GitHub, a file, a zip, a folder or a git repo; every pack is sandbox-tested and starts disabled), then **What your plugins noticed** (short notes the plugins leave, warnings first), then **All Plugins** (search, status tabs, a source filter and a category filter; each row shows Built-in or Installed, how many hooks it reacts to, an Enable switch, the version, the latest version after Check updates, and Details, Test and Remove), then **Create and test**.
  - Details says in plain words when the plugin runs (for example "after FRIDAY finishes answering") and what its permissions allow. Test fires the plugin's first hook once with sample data, even if it is disabled, and shows the note it wrote; it never changes the plugin's real counters. Built-in plugins cannot be removed, only turned off.
  - FRIDAY ships a library of small insight plugins: 20 are already on (session and daily counts, streak, peak hours, break and late-night reminders, answer speed, error digest, skill health, secret-in-error sniff and more; none needs a permission) and 9 that read your workspace folder (TODO radar, secret-leak radar, env example sync, README freshness and others) which stay off until you turn them on. The other shipped plugins are installed disabled as well.
  - In chat: "what plugins do you have", "what did my plugins notice", "tell me about the break reminder plugin", "turn off the break reminder plugin" (a change waits for your approval).
  - Lists show 60 at a time with Show more and Show all.
  - The eight hooks are real FRIDAY moments: start, quit, a message sent, an answer finished, an error, idle, a skill run, and a file change.
- **Models.** On the Models page you connect Ollama, LM Studio, llama.cpp, vLLM, and paste cloud keys (stored encrypted).

### Connectivity

- **FRIDAY Browser** is the in-app browser (a submit, login, or purchase click still asks).
- **Connectors** connect a service; "connected" means a live verify call succeeded.
- **Devices** finds Android, Bluetooth, and LAN devices.
- **n8n Automation** talks to an n8n instance you already host.

### Operations

- **Friday Hub:** build and release dispatch, the Revert Center, and capability imports that are health-tested before use.
- **Import & Build:** mixed intake. Bring a file, folder, archive or repository in locally; FRIDAY recognises it, places it and tests it.
- **Setup & Doctor:** the installation guide, the real diagnosis and guarded repairs; the Doctor rows are explained under Troubleshooting.
- **Install Manager:** toolchain, models and voice files; see Install Manager above.
- **Tasks:** goal, plan, tools, verification, and the to-do list below.
- **Projects & Workspaces:** scoped instructions, knowledge and sources for the work you do here. **Folders** (titled Primary folder) is the selected FRIDAY folder.
- **Sandbox, Terminal, Logs:** isolated trials with approval-gated upgrades; cmd, PowerShell, WSL, Git Bash and the FRIDAY virtual environment; kernel, main-process, IPC and disk logs.
- **To-do list.** Open Tasks: the **To-do** panel on top lists your to-dos. Type one ("call the bank tomorrow at 5pm"), tick it when done, delete it, or clear the finished ones. Saying "todo: ..." or "remind me to ..." in chat adds to the same list. It is built into the app; there is nothing to install.
- `/character` is the 2D companion page (`src/routes/character.tsx`); it is not a sidebar row.

## 10. Asking FRIDAY about this PC, about herself, and about what she may read

### What FRIDAY can tell you about this PC

Ask in English, Hinglish or Hindi, in chat or by voice: "what GPU do I have", "how much RAM do I have", "which Windows version am I on", "is Chrome installed", "what apps are running", "what is using port 8765", "show my displays", "any driver problems". She answers from a live read of this PC with no model, says "not measured" for anything she could not read, and never shows window titles, folders, serial numbers or addresses. Installed software is read from Windows' own list (portable programs that were never installed do not appear). These facts stay on this PC: if a model is asked about them, only a local model sees them. "notepad chalao" starts a program; if two apps match a name she lists them and asks which one.

### What FRIDAY can tell you about herself

Ask in chat or by voice, in English, Hinglish or Hindi: "what are your components", "show me your folder map", "what did you do last", "what is still unverified", "where is the router in your code", "how do you decide which model to use", "tum kaise kaam karti ho". She answers from her own live registries and her own documents, and quotes the file and line for a document. A part she could not read is reported as "not read"; she does not guess. Folder, source and document answers need the installed desktop app; the browser preview says so. Nothing is changed by these questions, and the text stays on this PC.

### Letting her read one more folder, and fixing herself

Say "add the folder D:\Notes to your read roots" (or in Hinglish). She files one request in Approvals; the folder joins her read list only after your yes, and it is read only. A whole drive, your home folder and key or system folders are refused. When she fixes her own files she tries the change on a copy first, names the tests that cover it, asks you before anything is written (unless you chose Full autonomy, where she works inside a short, named grant), keeps the old files so it can be undone, and never edits her approval code, tests or locks. Stop everything halts it at any step.

### What she offers on her own, and how to quiet it

She looks at herself and this PC every few hours while she is idle: a new or missing graphics card, a local runner that went missing, free disk space against a model you planned to download, a low battery before heavy work, a runner that keeps failing, a fault that keeps coming back. She says at most two short lines in twelve hours, never in your quiet hours, never while Stop everything is on, and not at all under Ask every time until you ask. When a safe skill or tool is installed but switched off and would help with what you just asked, she says so in her answer; she never turns it on herself. Decline the same kind three times and she stops offering it for two weeks. The switch for her morning and evening summary is in Settings.

A workflow with a schedule ("daily 9am", "every monday", "har somvar subah 8 baje", "monthly on the 5th") runs only when you have enabled it. A safe one runs as a dry run; one that writes or runs something waits in Approvals for your yes. Reminders understand "kal 5 baje", "parso shaam", "tomorrow 5pm", "in 2 hours".

## 11. Troubleshooting

If you are not sure where to start: open **Setup & Doctor** and scan, then **FRIDAY Status** for the subsystem that is red, then **Logs**. A setup step that could not finish shows under **Needs finishing** in Install Manager and Models with an Install or Repair button. If an update went wrong, Settings, Updates, History and safety restores a saved copy. If FRIDAY is doing something you do not want, press **Stop everything**.

| Symptom                                                                | Where to look                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Kernel not ready                                                       | Doctor and `runtime\.venv`; Setup may have set `PythonSetupPending`                                                                                                                                                                                          |
| The window said "Not Responding", or a toast said "ipc budget expired" | It should no longer happen after this upgrade; if it does, send `<root>\logs\main-stalls.jsonl`, the `startup:` line of `main.log`, and the **Start-up** row of Setup & Doctor. Not yet checked on a Windows PC                                              |
| Doctor: Start-up                                                       | Information only, never red: the last start's duration, its slowest step, its worst stall and the cold flags, and the median and slowest of the last 10 starts, read from `<root>\logs\boot-timeline.json`                                                   |
| Blur or glow looks lighter than before                                 | A weaker or battery-powered PC, or a window drawn in software, gets a lighter look by itself (see Appearance). Support can force a tier with `FRIDAY_PERF_PROFILE` set to `full`, `balanced` or `lean` for a comparison; there is no Settings control for it |
| No voice                                                               | Install Manager rows `faster-whisper` and `edge-tts`; Doctor and Voice diagnostics (dependency, loaded model, worker)                                                                                                                                        |
| Custom wake word silent                                                | Drop `{word}.onnx` into `<FRIDAY_ROOT>/models/wake`; `friday.onnx` is not used for other names                                                                                                                                                               |
| Neural TTS robotic or missing                                          | edge-tts needs the network; system speech is the fallback                                                                                                                                                                                                    |
| Chat empty, no models                                                  | Models page; local engine ports 11434, 1234, 8080, 8000                                                                                                                                                                                                      |
| Update not offered                                                     | Settings, Updates channel versus GitHub Latest; a SHA-256 mismatch refuses the install                                                                                                                                                                       |
| TEST EXE versus Official                                               | Different Windows appId; both can be installed                                                                                                                                                                                                               |
| Doctor: Recent errors in log                                           | Counts real errors only (kernel `INFO:` lines are logged at their own level); the scan reads the last 512 KB                                                                                                                                                 |
| Doctor: Internet or Cloud AI red while chat works                      | The checks use the same Chromium network stack as provider calls, with the Windows proxy and certificates. The internet check tries three hosts for 6 s each; a failing provider is re-probed once, and one that answered this session shows Warning         |
| FRIDAY Core or the recall model is missing or the wrong size           | Doctor does not check them. Open the Models page, or press repair on the `friday-core` row in Install Manager (it runs `node scripts/prefetch-models.cjs --core`); it is optional and FRIDAY works without it. Unverified on Windows                         |
| Doctor: Bundled runtime rows                                           | A pack inside the install is extracted the first time no installed Python or Node is found. Missing means the pack file itself is absent                                                                                                                     |
| Doctor: Voice layers                                                   | PASS or FAIL from the last voice check and the live Auto session; unchecked layers are one row with the steps                                                                                                                                                |
| Doctor: Window and kernel watchdog                                     | Warning only for a stall in the last 10 minutes                                                                                                                                                                                                              |
| Doctor: Content Security Policy                                        | The network meter's three hosts are allowed in `connect-src`; any other violation shows                                                                                                                                                                      |
| Self-Management issue count                                            | An optional add-on that is not installed (Graphviz, D2, comtypes, llama.cpp, a toolchain pack, the speaker file) is one fact line, not a critical issue                                                                                                      |
| Status: environment rows                                               | Node.js is the Node built into FRIDAY.exe; the registry never spawns FRIDAY.exe to read a version                                                                                                                                                            |
| Status: local provider "no answer within N s"                          | That engine is not running or is still loading                                                                                                                                                                                                               |
| Kernel log                                                             | Routine loopback and `/health` lines are left out; `FRIDAY_KERNEL_VERBOSE_LOG=1` keeps every line                                                                                                                                                            |
| Routing sync row                                                       | The planner leads with a pinned model only when it can answer on this PC                                                                                                                                                                                     |

## 12. Checking a Windows install

Run these on the Windows PC after `npm run setup` and `npm run build:win`. They stay **unverified** until that PC runs them; a Linux run does not pass them. If a step fails, send the step number, the on-screen text, and the newest `debug\reports\*` file. The release acceptance steps are in [RELEASE.md](../RELEASE.md).

**Voice** (Auto mode on, tray pause off, Mute microphone off; Manual and chat stay quiet throughout)

1. Say "FRIDAY, what time is it?" You hear a female Indian voice and the same answer is on screen.
2. Say "open chrome and" and pause. FRIDAY waits; finish the sentence and it takes the turn.
3. While FRIDAY speaks, say "stop": the voice stops and the microphone reopens. Say "continue": it resumes, or says nothing is left.
4. Say "do it" with no object: FRIDAY asks which one. Say "hey google, turn on the lights": FRIDAY ignores it.
5. A short, prompt "yes" confirms an action; a long sentence containing "yes", or a late one, does not.
6. Unplug the microphone, or deny it in Windows privacy: the status stops saying "available". Plug it back in, sleep and resume, or change the default device: the microphone reopens, or says it uses the default device.
7. Speak 5 normal sentences, a very short word, and a long paragraph: each appears with the right tag and none is dropped. Say a follow-up without the name within a few seconds: she answers. Talk to someone else, or say Friday as a weekday: she stays quiet. Speak over her: she stops and her own voice never appears as your words.
8. Turn Wi-Fi off: the reply still speaks in a female voice and the status names it. Turn Privacy mode on: no online voice. Turn on "Keep speech on this PC": a Neural voice does not speak that reply.
9. Open Teams or Zoom: listening pauses and FRIDAY does not talk over the call; close it and Auto listens again.
10. Say "remember to check the build", then "why did you do that", then "stop everything": the order is kept, the reason is spoken, and the work stops. Reopen FRIDAY: the order is still listed.
11. Leave the voice screen open for 10 minutes: no flicker or stutter. In Chat mode confirm the microphone is not used.
12. In a checkout, `npm run voice:check` exits 0 with one PASS, FAIL, or OPTIONAL line per stage; `npm run voice:install` downloads Supertonic, Smart Turn, and the English Moonshine weights into the FRIDAY folder. For Hindi, install **Hindi ear (IndicConformer, int8)** from the Models page: when Hindi is your speech language it hears first and faster-whisper answers if it cannot. Two more optional downloads: **Hindi fallback ear** (Whisper small Hindi fine-tune, CC-BY-4.0), used for Hindi only when the Hindi ear is not installed, and **Hinglish ear** (Hinglish in Roman letters, Apache-2.0), used only when you pick "Hinglish in Roman letters" under Recognition language. Neither is on by default. The voice check lists a pin row for each installed voice model.

**Models** (real keys)

1. Models shows each connected provider's models with a state and next step; free models verified by proof show as Free and nothing paid is selected.
2. Send a chat with only free models available: it answers and the Doctor shows "why this model". Repeat for code, a long document, and an image.
3. Remove one key, use a model your key cannot access, and hit a rate limit if you can: each gives a distinct message and a correct cooldown, and other models on that provider still work.
4. Start LM Studio with no model loaded, then load one; start and stop Ollama. The status follows within seconds and chat routes to the loaded model.
5. Privacy mode on: no cloud call. Paid off with the billing firewall: nothing paid is ever used silently.
6. Chat and Voice with the same question show the same lane, model, and reason in the Doctor.
