# FRIDAY — Voice Engine

The one owning document for everything that hears or speaks: the microphone, the ears, the wake word, turns, the voice, the cloud lanes, the model files, privacy, and how all of it is measured. It says how the voice works now. The rules it obeys are in [AGENTS.md](../AGENTS.md) (Safety invariants), the live briefing is [FRIDAY_STATE.md](../FRIDAY_STATE.md), the steps for the owner are in [FRIDAY_USER_GUIDE.md](FRIDAY_USER_GUIDE.md), keys and firewalls are in [FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md).

**Evidence, said once for the whole document.** Everything here is built and unit tested on Linux with fake devices, fixtures and synthetic signals. A real microphone, a real speaker, a Bluetooth headset, a real GPU, a live cloud account, a real model download and the packaged Windows app are **unverified** for every section, unless a section names a check on the owner's PC. Every threshold is a starting value until his own recordings say otherwise. `npm run voice:stack` reads files and loads modules: it proves the pieces exist and are connected, nothing more.

**Words used here.** "Wired" means a live file calls it. "Shadow" means it runs beside the live decision, counts, and never acts. Paths without a folder are in `src/lib/friday/`; `voice-engine/` is `src/lib/friday/voice-engine/`; `<root>` is the FRIDAY folder the owner chose.

## Contents

- [1. At a glance](#1-at-a-glance)
- [2. Who may listen and speak, and what stops it](#2-who-may-listen-and-speak-and-what-stops-it)
- [3. The microphone](#3-the-microphone)
- [4. The ears: from sound to words](#4-the-ears-from-sound-to-words)
- [5. End of a turn, partial words and early work](#5-end-of-a-turn-partial-words-and-early-work)
- [6. Wake word, addressing and push-to-talk](#6-wake-word-addressing-and-push-to-talk)
- [7. Understanding and spoken approval](#7-understanding-and-spoken-approval)
- [8. Speaking](#8-speaking)
- [9. Interrupting her, and her own echo](#9-interrupting-her-and-her-own-echo)
- [10. Working while she talks](#10-working-while-she-talks)
- [11. Local, Cloud, Hybrid, Auto and the cloud lanes](#11-local-cloud-hybrid-auto-and-the-cloud-lanes)
- [12. Live conversation, realtime and Sarvam streaming](#12-live-conversation-realtime-and-sarvam-streaming)
- [13. What each PC gets](#13-what-each-pc-gets)
- [14. Model files, origins and licences](#14-model-files-origins-and-licences)
- [15. The workers, readiness and repair](#15-the-workers-readiness-and-repair)
- [16. Voice privacy and the owner's own voice](#16-voice-privacy-and-the-owners-own-voice)
- [17. Speed: stages and budget](#17-speed-stages-and-budget)
- [18. Commands, tests and checks on the PC](#18-commands-tests-and-checks-on-the-pc)
- [19. Research decisions](#19-research-decisions)
- [20. Not built, and owner decisions](#20-not-built-and-owner-decisions)

## 1. At a glance

One pipeline inside the app, not a second assistant. Local engines are the default. A cloud lane is used only when every gate lets it through, and SENSITIVE text never leaves this PC.

| Layer | What it is | Owner files | Section |
| --- | --- | --- | --- |
| Session | Auto mode runs every spoken turn; one event-driven state machine; a supervisor for stuck states | `assistant-mode.ts`, `voice-state.ts`, `voice-supervisor.ts`, `voice-heal.ts` | 2, 15 |
| Capture | One shared microphone stream, the front end (filters, echo, level), the voice gate | `voice-audio.ts`, `pcm-capture.ts`, `voice-engine/front-end-dsp.ts`, `speech-vad.ts` | 3 |
| Ears | The Hindi ear first, faster-whisper beside it, Hinglish and English ears, a streaming ear, an own Whisper folder | `kernel/hindi_ear.py`, `kernel/stt.py`, `kernel/whisper_ears.py`, `kernel/stream_ear.py`, `kernel/own_whisper.py`, `electron/stt.cjs` | 4 |
| Turn | Silence rules, Smart Turn, wake and addressing, spoken approval | `voice-stt.ts`, `kernel/endpointer.py`, `addressing.ts`, `wake-word.ts`, `voice-session.ts` | 5, 6, 7 |
| Voice | FRIDAY Voice Live first, FRIDAY Voice behind it, then the other voices; captions on the clock of the sound | `kernel/tts_pocket.py`, `kernel/friday_voice.py`, `kernel/voice_runtime.py`, `electron/neural-voice.cjs`, `voice-library.ts`, `tts-ladder.ts`, `voice-engine/spoken-captions.ts` | 8 |
| Cloud | Gated ears and voices; Live conversation | `electron/voice-cloud.cjs`, `electron/voice-mode.cjs`, `electron/stt-cloud-ear.cjs`, `electron/gemini-ear.cjs`, `electron/realtime-session.cjs`, `electron/sarvam-stream.cjs` | 11, 12 |
| Plan and files | What this PC can run, pinned downloads, one door for every session | `electron/voice-weights.cjs`, `electron/voice-pins.cjs`, `kernel/friday_runtime.py`, `kernel/voice_budget.py` | 13, 14 |
| Privacy | No raw audio kept by default; consent; the encrypted voiceprint | `electron/voice-privacy.cjs`, `electron/voice-enroll.cjs`, `electron/voiceprint.cjs` | 16 |
| Inventory | One registry of every engine | `voice-engine/voice-engine-registry.ts`, `voice-engine/voice-engine-table.ts` | 4, 8 |

**The smaller parts.** In `src/lib/friday/voice-engine/` unless a folder is named.

| Subject | File |
| --- | --- |
| Microphone and speaker choice; sample formats; frames for the live wake score | `audio-devices.ts`; `audio-format.ts`; `voice-frame-assembler.ts` |
| The short sound before the first clause, and what plays it | `instant-ack.ts`, `ack-player.ts` |
| "Do this in the background", what is said about such work, the rows of the panel | `background-request.ts`, `task-announcer.ts`, `src/lib/friday/voice-task-rows.ts` |
| Cloud speech from the page: ask the router, count, call; the stored limits | `voice-cloud-client.ts`, `voice-cloud-settings.ts` |
| Cloud ear uploads counted in the main process | `electron/voice-ear-usage.cjs` |
| Sarvam streams on the page's side; one stream that answers like a single call | `sarvam-realtime-stt.ts`, `sarvam-streaming-tts.ts`; `streaming-speak.ts` |
| Live conversation joined to the real microphone, speaker and stores | `realtime-voice-live.ts` |
| Which session, turn and generation a piece of sound belongs to | `voice-contracts.ts` |
| Measuring the barge-in detector; the record of a 30-minute session | `shadow-evaluation.ts`, `soak-recorder.ts` |
| What the bar of the Auto window says | `src/components/friday/voice-live-status-model.ts` |
| Install and download decisions shared by all roads | `electron/voice-install.cjs` |
| The fallback server whisper.cpp | `electron/whisper-cpp.cjs` |
| Roman Hindi to Devanagari, word by word (Lekhani data, Apache-2.0) | `kernel/lekhani_translit.py` |
| Devanagari to Roman letters for captions and chat | `roman-caption.ts` |
| One press for where voice runs; the state of Live talk with its reason and repair | `voice-setup.ts`, `live-status.ts` |
| His own voices; a voice made from words; the one list of her voices | `electron/own-voices.cjs`; `electron/voice-designer.cjs`, `kernel/voice_designer.py`; `src/lib/friday/her-voice.ts` |
| How long and in which mood the answer of this turn is said | `spoken-manner.ts` |
| What answers somebody else | `guest-turn.ts` |
| The Test of hearing, thinking and speaking | `electron/voice-turn-test.cjs`, `turn-test.ts` |

**The registry.** `voiceInventory(facts)` turns the registry into one list of states (ready, needs download, unchecked, online lane, not connected, candidate, last resort) that Settings, the Doctor `Speech engine` row and the Brain's voice block read. `isUsable` says "the owner can pick it"; `isDefaultEligible` says "Auto may choose it" (the order is `chainFor`). An own ear stays a manual pick beside the default order until `npm run voice:bench` shows a win. An engine is usable only with a live wrapper and a self-test. Parity tests hold the Python lists (`core/__tests__/voice-engine-kernel-parity.test.ts`), the main-process lanes (`voice-cloud-parity.test.ts`) and the speech catalogue (`voice-catalog-parity.test.ts`, `voice-engine/voice-catalog-wiring.ts`) to it.

**What she knows about her own voice.** `brain/voice-observe.ts` and `voice-awareness.ts` add one small voice block to a turn only when the question is about ears, voices, lanes or engines. "Can you hear me" and "which speech model are you using" are answered from the live session.

**Where the owner sees and sets it**

| Place | What is there |
| --- | --- |
| Settings > Voice (`settings/VoiceSettings.tsx`) | How she sounds, listens and behaves. Ten tabs: Overview (health, where speech runs, her voice, my voice, the switches used most, the Test, talking with her), Hearing (wake word, languages, caption letters, live words), Speaking, Voices & words (all voices, upload or make one, pronunciation), Microphone, Clean-up, Turn taking, Engines (one pick for each job, Auto by default), Cloud voice, Privacy (my voice, consent, notes). "Reset voice defaults" asks first and names what it resets and keeps |
| Models > Voice (`models-voice.ts`) | Which model or engine does it: where speech runs, the brain of voice (Same as Chat or its own choice), the ears and voices of this PC, the language packs (English, Hindi, Hinglish) with progress and Cancel, the Test. It writes the same stored settings, never turns paid access on, never shows a key, never opens the microphone. A row nothing runs reads "Not wired yet" |
| Auto window | The phase chip, the named ear and speaker line, a level meter without a timer, quick controls (the bar is one row; what does not fit goes into More), the model of voice, the voice mode, a row of notices each with its repair button, a box to type in, and a Voice engine panel that mounts the same pickers as Settings |
| Voice diagnostics (`voice-diagnostics-rows.ts`) | Hearing, plan, actual model and device, GPU speech, load time, fallbacks, stage times, the silent self-test, a sixteen-item matrix that never passes what nobody measured |
| Mic test and voice test | The mic test names the ear, the language and the real-time factor of a 3 s clip; the voice test says three lines (Roman Hinglish, Devanagari, English) and names the engine of each |
| Doctor | `Speech engine`, `ears-vad`, `ears-turn`, `ears-clip`, `ears-agc`, `ears-denoise`, `ears-scene`, `ears-bargein`, one pin row for each installed model, Restore for a folder kept from before |

## 2. Who may listen and speak, and what stops it

- **Auto mode is the only microphone and speech session** (`microphoneAllowed`, `spokenReplyAllowed`). Chat and Manual never open the microphone. There are two other uses of it, both the owner's own press: the microphone button in Chat (dictation), and Record in Settings > Voice > My voice. A turn typed in Chat stays text even when Auto opens while it streams (`reply-surface.ts`); a line typed into the box of the Auto window is answered aloud.
- **Sunao** (`SunaoButton.tsx`, `read-aloud.ts`, `readAloud` in `assistant-mode.ts`) is the only speech outside Auto: a press on a finished answer reads it aloud, a second press stops, a press on another answer moves there. It never opens the microphone. A private or sensitive answer is read only by a voice of this PC. Code is left out; lists and tables are read line by line. Stop everything refuses it always, Mute only in Auto. A failure is written under that answer. For the same reason every Hear button in Settings works only while Auto is on, and the page offers "Turn on Auto to hear her". Tests: `chat-read-aloud.test.ts`, `sunao-button.test.ts`.
- **Mute** closes the microphone and the voice. `setMuted` is its only writer: recognition stops, the shared capture is let go, the status says so. Unmute reopens only in Auto, not paused, not stopped. Mute does not touch the Brain, tasks or hands-free. Test: `core/__tests__/voice-mute-capture.test.ts`.
- **Pause listening** (the tray's kill switch for the microphone) releases the microphone track and cancels every desk task. The main process mutes the speech worker at once and unmutes it only when the window reports its real state, so a refused Resume corrects the tray.
- **Stop everything** (`autonomy.stopEverything`, followed by `followKillSwitch`) closes the microphone, cuts speech, and drops queued requests, waiting confirmations and read-backs. `handleHeard`, `dispatch` and `speak` each read the switch again at their last point. It holds across a restart: Auto started under it does not open the microphone. Resume reopens the microphone only if the switch closed it. The spoken command (English, Roman Hindi or Devanagari, the whole line, wake word optional) works before any open question; "stop all the music" and "don't stop everything" do not trigger it. Tests: `voice-stop-everything.test.ts`, `voice-stop-while-question-open.test.ts`.
- **Stop speaking** (HUD, tray, or a plain "stop", "ruk jao", "chup") silences only the reply being said; the microphone stays open and tasks go on.
- **Sleep and screen lock** cancel speech and release the microphone; wake or unlock opens it once (`onSystemResume`). Test: `voice-system-power.test.ts`.
- **Closed on purpose is said in words.** Reset microphone and Record answer Muted, Paused or Stopped instead of doing nothing. Words that arrive after Mute, pause or Stop everything are dropped before any caption, tone or learning.
- **Leaving Auto** clears the queue, a paused reply, a spent wake, a translation and a running note. Quitting the app stops every worker (section 15).
- **Tray:** Open FRIDAY, Pause listening, Mute voice, Stop speaking, Open voice settings, Version, Quit. Its tooltip is the one listening status line.

One pure `listeningStatus()` (`voice-health.ts`, wording in `ear-lines.ts` in English, Hindi and Hinglish) feeds the centre card, the Intent line, the Auto bar, the phase chip, the empty transcript line and the tray. Its order: Stop everything, pause, mute, microphone, ear.

## 3. The microphone

`VoiceGate` in `voice-audio.ts` owns the one stream and the one audio context. Everything else joins it as a named holder. The pure rules sit in `mic-truth.ts`, `mic-faults.ts`, `mic-preflight.ts` and `pcm-capture.ts`. Test: `core/__tests__/mic-managed.test.ts`.

### Opening, faults and recovery

- **The saved microphone stays the owner's choice.** A fallback that opened instead never replaces it; Auto says "Using the default microphone until the one you chose returns." Relaxed open steps keep his echo, noise and gain choices; only the last step is bare.
- **A refused permission is not retried in a loop.** Other faults reopen with a growing, capped delay (2 s at least), and a fault that stays is tried again every minute. When the gate gives up, Auto shows one plain line and sets the ear not ready.
- **A live stream that sends no sound is named.** 2.5 s of exact digital silence that never carried sound since it opened, or a track muted for more than 1.5 s, raises a fault with Retry and the Windows privacy link. Silence heard while she speaks does not count, and nothing is reopened. Windows' own answer (`micAccessStatus`) is asked once and can only add the privacy line; an unknown answer is never reported as granted.
- **Hot-plug** opens the microphone once (400 ms debounce, `openedRecently` 1.5 s), and the same event routes the playing voice to the saved speaker again.
- **Watchdogs.** The capture worklet is trusted only after its first frame. No frames for 3 s, or a processor error, rebuilds once, then falls back from the worklet to the analyser, then says the ear is not ready. A suspended audio context is resumed, a closed one rebuilt from its holders (event-driven, no timer).
- **Quiet microphone.** Two times software gain, applied to the samples the ear hears too, until the room stays above 0.006 for 3 s. Whether it helps recognition is unmeasured.
- **Speech detection runs on the clock of the sound**, not of the screen: each 20 ms frame of the worklet is judged once, also after a stall, and phrases close on that clock (`CaptureStamper` in `pcm-capture.ts`). Over her voice the bar is higher and the count falls more slowly, so that "ruko" is not lost between its syllables.
- **A call** holds listening. It is checked every 10 s while held and every 30 s otherwise, and on focus, wake and a device change; a browser that crashed is not a call. **Listen anyway** or the talk key lifts the hold for that call.
- **Check microphone** runs a preflight in named states (Windows privacy, device list, short capture) with an open-privacy button. It never opens a closed microphone.
- **Bluetooth.** When her voice and the microphone are the same headset, the headset drops to its thin call profile while the microphone is open. The plan advises a built-in or USB microphone and the headset for playback only; nothing is switched.

### The front end

| Stage | Owner | What it does |
| --- | --- | --- |
| Clip meter | `voice-engine/front-end-dsp.ts` | Counts samples at 0.999 of full scale; flags 0.1 % of a second or 5 runs of 3. Changes no audio |
| High-pass | same | 2nd-order Butterworth at 85 Hz (an 80 Hz corner is only 17.1 dB down at 30 Hz) |
| Echo | `voice-engine/audio-aec.ts`, `echo-live.ts`, `echo-reference.ts` | Section 9. The level control runs strictly after it, so the filter never sees a gain change |
| Own level control | `front-end-dsp.ts` | Only when `agc` is `own`: target -20 dBFS, gain -12 to +12 dB, attack 10 ms, release 500 ms, limiter at -3 dBFS |
| Decimator | `front-end-dsp.ts`, `pcm-capture.ts` | Windowed-sinc filter to 16 kHz; five faults return to the older path |
| Clean-up copy | `kernel/denoise_onnx.py` | A denoised copy for the speech engine only. The gate, Smart Turn, the room score and the speaker score read the raw audio |

The capture worklet posts 20 ms batches; the renderer feeds the kernel; the kernel never opens a microphone.

### Settings: `voice.ears`

Shape version 1 (`preferences.ts`, `sanitizeVoiceEars`). Missing keys fill from the defaults, numbers clamp, and `electron/stt.cjs` clamps again before the worker.

| Key | Values | Default | Meaning |
| --- | --- | --- | --- |
| `hpf` | on, off | on | The 85 Hz high-pass |
| `agc` | `browser`, `own`, `off` | `browser` | Who levels the volume; `own` turns the browser's off so the two never stack |
| `clipWarn` | on, off | on | The clip meter |
| `vad` | `auto`, `silero`, `energy` | `auto` | `auto` is Silero when its file is there, else the energy gate |
| `vadStart` | 0.2 to 0.9 | 0.5 | Speech probability that opens a phrase |
| `vadEnd` | 0.05 to `vadStart` minus 0.05 | 0.35 | Probability under which the phrase is over |
| `minSpeechMs` | 60 to 400 | 120 | Shortest sound that counts (Silero's own 250 ms would drop "haan") |
| `preRollMs` | 200 to 1000 | 500 | Audio kept from before the speech began |
| `eagerness` | `eager`, `normal`, `patient` | `normal` | Pause presets (section 5) |
| `eagerTurn` | on, off | on | Start a draft at a likely end of turn (section 5) |
| `denoise` | `off`, `gtcrn`, `dpdfnet2` | `off` | Clean-up copy; a stored `rnnoise` reads as `gtcrn` |
| `scene` | `off`, `score` | `score` | Room score |
| `otherVoice` | `off`, `score`, `hold` | `score` | Speaker tag; `hold` also asks for the wake word |
| `pcAudioRef` | on, off | off | Ask Chromium to cancel the whole PC's sound (section 9) |

### The listening plan

After one real read of this PC (processor class, cores, memory, GPU, the kind of headset) `voice-engine/audio-plan.ts` picks echo handling, how strict the voice gate is while she speaks (normal, careful, strict; it only raises the bar), noise suppression and tuning. The PC class uses the same `ramSlack` as setup, so a 15.8 GB PC counts as 16 GB.

- Clean-up engine: `gtcrn` for a weak or standard PC, `dpdfnet2` first for a strong one, `off` in a quiet room. The plan's choice travels with every request (`cleanDenoiseAsk` in `electron/stt.cjs`, `prepare_audio` in `kernel/stt.py`); a missing model returns the audio unchanged, with no other engine in its place.
- Tuning steps the ear size and early-close eagerness from the measured decode time, with hysteresis and a cooldown; the limits are in `config/voice-audio-tuning.json`.
- The owner's pins (`voice.audioPins`) always win. Before the first read the older behaviour holds. Doctor rows: `audio-plan`, `audio-echo`, `audio-noise`, `audio-tuning`.
- Before trusting the quiet-room `off`, run `python kernel/ears_eval.py --denoise-ab` on the owner's recordings. A cleaner is kept only when the word error does not worsen by more than 0.5 point and no-speech clips do not produce more words.

## 4. The ears: from sound to words

### Which ear hears a turn

`kernel/stt.py` makes one decision per utterance (`route_turn`, `decide_route`), and the partial words and the final come from the same plan. A declared language wins; under Auto the Hindi ear and the clip itself decide.

| Language chosen | First ear | If it cannot |
| --- | --- | --- |
| English (`en-IN`, `en-US`) | Whisper locked to English behind a floor; a short clip (4 s or less) is read by the base model first. A certified own English ear reads before it when installed | A reading under the floor (Hindi said anyway) is heard again without that lock |
| Hindi (`hi-IN`) | The Hindi ear (Devanagari) | Whisper locked to Hindi, or the Hindi Backup ear when only that is installed |
| Hinglish in Roman letters (`hi-Latn`) | Ear Hinglish Pro, else Ear Hinglish | Whisper |
| Auto (the default) | The Hindi ear reads first. A line it is sure of needs no language guess; one it can make no Hindi of goes to Whisper locked to English; for any other the clip is asked for its language, and the Hindi reading can outvote a wrong guess (`outvotes_cue`) | Whisper, when the Hindi ear is unsure (mean token log-probability under -0.40, or -0.33 under Auto) |

- **Hindi and Hinglish never reach an English-only ear**, whatever the turn before was (`english_final_allowed`). Tests: `kernel/tests/test_stt_ear_routing.py`, `core/__tests__/voice-engine-router.test.ts`.
- **Whisper never guesses the language of a spoken turn** (`closed_language`): clear English is locked to English, everything else to Hindi. On 45 clips the open guess made 45.4 errors in a hundred words, the lock 27.6 (2026-12-27, Linux). Left open: recordings over 30 s, a named third language, Roman Hinglish script, and "Check the language on every phrase".
- **One-word lines** ("haan", "ruko", "stop") are read at once by the Hindi ear (`short_final`).
- **His own Whisper folder** (`voice.ownEar`, empty; `kernel/own_whisper.py`). A folder in faster-whisper form (`model.bin`, `config.json`, `tokenizer.json`) that he added in Models can be picked with **Use as ear** after it heard FRIDAY's test line. It then reads every turn of this PC, in every language. When it cannot open, the ears of the plan hear that same turn, and Models > Voice > Ears shows the reason and the way back.
- **Hinglish script** (`voice.hinglishScript`, default Devanagari). With Roman letters, a mixed turn goes to the Hinglish lane and never to the Devanagari ear.
- **Prompts are a word list only:** the owner's names and words, never a sentence. They reach Whisper as `hotwords`, and the Hindi and streaming ears as a capped bonus (`kernel/context_graph.py`, `kernel/ctc_decode.py`), so a boost cannot invent a word the sound does not support.
- **A pick by hand** (`voice.earEngines`, one ear for Hindi, English and Hinglish; `kernel/ear_pick.py`) only puts that ear first, and only for a language it can read. The reply says which ear really heard.
- **An ear that fails steps aside.** Every load asks `admit` for memory first; a refusal, an error or an empty read hands the turn on. Three slow reads in a row (slower than real time) hand that ear's turns to the usual one.

The ladder as data (`EAR_LADDERS` in `voice-engine-table.ts`, rule in `earLadderFor`): Hindi: `hindi-ear`, `hindi-vaani-ear`, turbo, `shruti-ear`. Hinglish: `hinglish-ear-pro`, `hinglish-ear`, turbo, `shruti-ear`. English: `parakeet-ear`, `moonshine-ear`, `moonshine-en`, turbo. A cloud ear is last, and only when both firewalls allow it. `hindi-vaani-ear` has no loader, so no plan downloads it.

**Three engines carry "Swift". Read this before comparing rows.**

| Name in the app | Engine | Id | Runner |
| --- | --- | --- | --- |
| FRIDAY Ear Swift | Shruti ONNX (`udgamlabs/Shruti-ONNX`) | `shruti-ear` | ONNX Runtime |
| FRIDAY Ear Hinglish | Oriserve Swift, a Whisper-base fine-tune (`MSpider3/whisper-hindi2hinglish-swift-ct2`) | `hinglish-ear` | CTranslate2 |
| FRIDAY Ear Hinglish Pro | Oriserve Apex, a turbo fine-tune | `hinglish-ear-pro` | CTranslate2 |

Every engine row carries `needsScript` (`devanagari`, `latin` or `any`); the script policy reads it after the ear.

**The optional large Hinglish ear** (`voice.hinglishEar`, stored word `trelis`, id `hinglish-ear-trelis`) writes Hindi in Devanagari and English in Latin letters in one line. It listens only when the switch asks for it, every pinned file is there at its exact size, and `nvidia-smi` reads 4 GB of video memory or more (`trelis_verdict` in `kernel/whisper_ears.py`; `FRIDAY_HINGLISH_EAR_FORCE` skips only the hardware check). Its marker is token id 51866, written by number because `tokenizer.json` stops at 51865. A live pass never decodes with it.

### Before and after the ear

- **Speech gate** (`kernel/vad_onnx.py`): Silero, 512-sample frames. Speech opens at 0.5 after three frames (96 ms), closes under 0.35, and the 500 ms before the start come with it. A failure drops to the energy gate. The newest Silero file scores a little stricter; the thresholds are pinned by a test and move only with a measurement.
- **Quiet clips** are lifted toward -26 dBFS (`normalize_gain` in `kernel/voice_runtime.py`), the level at which the Hindi ear read best on 93 clips. Silence is never lifted.
- **The near voice.** A television or a talk behind him does not keep his turn open, and what lies far below his voice at the start or the end of the clip is cut off before it is read (`near_clip`).
- **Text gate** (`kernel/transcript_gate.py`): a compression ratio above 2.4 is a repetition loop; under 0.3 voiced share or 120 ms voiced is not speech (600 ms voiced always is); stock sign-offs in English, Hindi and Roman Hindi are dropped only when short and weakly supported; a CTC reading needs a token confidence of 0.35.
- **Short clips.** A reading under 600 ms counts only when it is a command word (`haan`, `nahi`, `ruko`, `stop`, `ok`) or has confidence 0.6. A short final (8 s or less) decodes at temperature 0 without timestamps.
- **Long speech.** Over 30 s the audio is cut at silences into pieces of 25 s at most with 1 s overlap. A segment stays open for up to 5 minutes.
- **Room and speaker score** (`kernel/ear_scene.py`, scores only): each 1.5 s is speech, music, TV or noise. A music or TV score of 0.6 raises the gate and drops a final of one word. The speaker score compares with the owner's voiceprint: owner from 0.45, other under 0.30, unknown between. **A speaker match never approves anything and never lowers a bar.** With `otherVoice: hold`, a turn from another voice or a TV without wake word, push-to-talk or open conversation is held back (`noteHold`); a stop phrase never is.
- **Hindi punctuation** (`kernel/hindi_punct.py`) adds danda, comma and question mark to the Hindi ear's text and never changes a word.

### The streaming ear

`voice.streamEngine` is `off`, `auto` (the default), `nemotron` or `stream-ear-nemotron`. It gives partial words while the owner speaks, and its final text when it kept up.

- **Engine:** Nemotron 3.5 ASR streaming 0.6B (ONNX int8, 320 ms chunks), run by FRIDAY's own loop (`kernel/transducer_loop.py`, `mel_frontend.py`, `rnnt_decode.py`) with numpy and onnxruntime only. About 760 MB on disk, 1,161 MB peak memory on Linux.
- **`auto`** uses it only on a PC with 4 cores or more whose bench computes a 320 ms chunk in 160 ms or less at the 95th percentile, best of three runs. A slow verdict is measured again after 30 minutes and then once a day; a pass is kept. Memory is not a gate. An engine measured slower than 0.6 of real time is skipped (`stream-ear-rtf.json`). A named engine is the owner's choice and is not gated. Every pinned file must be there at its exact size.
- **Language.** A turn in Auto or Hinglish opens it in its automatic slot, never in English. Hindi locks the slot inside a turn, English never does: after an English start the Hindi half was lost. A final it heard as English, when nobody chose English, is checked by the Hindi ear.
- **No turn waits for it to load.** A cold ear answers "warming" and loads beside the turn, which is read the ordinary way.
- **Fallbacks inside it:** Whisper LocalAgreement-2 (`kernel/la2_partials.py`, `stream_commit.py`) for English, Hindi and Hinglish, and the Hindi ear for Hindi. A segment whose script disagrees with its language is decoded once more (4 segments, 15 s at most).
- **Any refusal, stall or empty final ends the stream** and the same audio is read the ordinary way (`voice-engine/stream-session.ts`). Partial words never reach the Brain as his line; they may only start a draft (section 5).
- **Channels:** `voice:stt-stream-warm`, `-open`, `-feed` (1 MB a call at most), `-close`; a stream idle for 15 s is dropped. The Doctor row is `stream-ear-nemotron-pin`.
- Setup fetches it only where `streamEarDecision` says the PC can carry it; a failed fetch is a note that names the fallback.

### The words on the screen

- **Script policy.** The ear writes Hindi in Devanagari and English in Latin letters, and the Brain, the memory and the corrections read it so. `voice-engine/language-segmenter.ts` and its Python twin `kernel/language_segmenter.py` are held together by `core/fixtures/voice-hinglish-script.json`. Known gap: "Dr. Sharma" splits at the dot in the Python twin.
- **Caption letters** (`voice.captionScript`, Roman by default; `voice-engine/roman-caption.ts`, `use-caption-text.ts`) change only what is shown: her lines, his own lines, the growing line and the copied transcript. The stored text and the voice stay as they are.
- **Tidy** (`voice.tidyDictation`, on; `voice-engine/transcript-tidy.ts`) cleans only the words shown: fillers, spoken punctuation, "two, actually three", numbered lists after the word list or suchi. The Brain gets the words as heard. It returns every change it made and never touches quotes, code, links or paths. Limits: without a pause "actually" is not a correction, and a correction that does not repeat the phrase replaces only the last word.
- **Numbers** (`voice.itn`, on; `voice-engine/hinglish-itn.ts`) shows spoken numbers, times and money as digits.
- **Captions** say "hearing" while partial and name a script other than Latin; the list keeps 40 lines. "delete heard" asks twice. `voice.heardKeepMin` (10) and `voice.heardKeepRows` (40) bound the heard log; zero turns it off.
- **Shared tables.** `config/hinglish-lexicon.json` (version `hinglish-lex-4`) is the one word table of the window, the kernel and the scorer: Roman Hindi words with their Devanagari, words that are English too, and more sure words that the English gate of the Hindi ear does not count, because its limits were measured without them. A Roman word that is not in it may be spoken as English; `config/sensitive-markers.json` the one table of sensitive words. Doctor shows a repair row when either is missing. `scripts/build-hinglish-lexicon.cjs` only proposes entries.

**Own modules beside the packages.** `kernel/turn_features.py`, `speech_segments.py`, `text_norm.py`, `nemo_ear.py`, `context_graph.py` and `wake_features.py` do in our own code what `faster-whisper`, `onnx-asr` and `openwakeword` did. The packages stay installed as the fallback; they leave only after parity on the owner's PC.

## 5. End of a turn, partial words and early work

### When a turn is over

- The plain pause is 420 ms in an open conversation, 700 ms while waiting for the wake word, plus 780 ms when the text trails off ("matlab", "aur", a digit, a spelled letter), and never longer than the preset or `voice.turn.maxWaitMs` (2400 ms).
- **Smart Turn** (`kernel/voice_runtime.py` `score_turn`) is asked once after 240 ms of quiet, in the speech worker. 0.6 or more closes the turn at 280 ms, but never inside a wait the text asked for; under 0.5 waits; no score, a busy worker or no file leaves the silence rules alone. The two pure rules are `turnHoldAfterScore` and `turnHoldPlan`; every case is pinned in `core/__tests__/voice-turn-end-decision.test.ts`. The score never waits behind a model load.
- `eagerness` maps to base and longest wait: eager 300 and 1,600 ms, normal 500 and 3,000 ms, patient 800 and 6,000 ms. Normal keeps the 420 and 700 ms above.
- **Words can end a pause.** The end-of-turn model scores Hindi orders very low, so when it doubts, the words so far are read early; a whole order, question or short answer (`soundsWhole` in `addressing.ts`) then closes the turn, and that reading is the answer.
- **Half a sentence waits.** "mujhe na ... ek baat poochni thi" is held (0.5 s, or 2.5 s while he speaks on) and answered as one line. A stop, her name alone, or a short answer to a question of hers is never held.
- **One final, one turn** (`voice-engine/final-dedupe.ts`): the same words from the same utterance, or within 4 s with no reply between, are dropped. A stop word and a short answer to an open approval always pass. "haan" and "हाँ" are different keys.
- The pure turn engine (`voice-engine/turn-engine.ts`) and the interruption classifier run in **shadow**. The shadow sees scrubbed text only and is dropped on Auto exit, Stop everything and mute. A decision moves to it only after its counts on the owner's PC are read.

### Words before the end

- **Live words** (`voice.liveWords`, on): the streaming ear gives them where it runs. Elsewhere about every 0.5 s of new audio is read by the loaded local ear, only on a graphics card or where a reading takes 700 ms or less; a word that two readings agree on is settled, the rest is dim (`transcript-stabilizer.ts`, `live-words.ts`). It never loads a model, never runs two passes, stops when speech stops, and never starts an action. A phrase that mixes Hindi and English is not split word by word. A settled stop word is seen while she speaks.
- **Early read of the closing pause** (`voice-engine/provisional-decode.ts`): after a score of 0.5 or more in quiet, or when the words may settle a doubtful pause, the audio so far is read once. If speech resumes the read is cancelled; if the turn closes on the same audio that read is the final. The `cancel` op stops it between segments, never a final decode. It is skipped when finals average over 1.2 s or a third of the last 8 reads were wasted, runs only on the loaded local worker, and never while clips are kept for diagnostics. The first model window cannot be interrupted, so a cancelled read can delay the final (measured on Linux: 0.5 to 2.6 s; a kept read saves 0.13 to 0.53 s).
- **Early start** (`voice.eagerTurn`, on): the Brain may start a text-only draft (no tools, no approval, no memory write, no history row, 10 s). It runs on a model of this PC, on a proven-free cloud model only when the brain of voice is set to Cloud, and not at all on a PC too slow for it. `eagerAllowed` refuses it while muted, paused, stopped, speaking, in privacy mode, for a sensitive line, an order or a live-data question, and with "Only answer my voice" on. `adoptDraft` keeps it only when the final words are equal and privacy, paid access and autonomy did not change; anything else discards it. Tests: `voice-eager-guards.test.ts`, `brain-draft-mode.test.ts`, `kernel/tests/test_chat_ephemeral.py`.

## 6. Wake word, addressing and push-to-talk

- **FRIDAY ships no wake model.** Her name is matched in the transcript (`wake-word.ts`): Latin spellings, Devanagari, two-token forms and call words (suno, oye, arey, ऐ). "Thank god it's Friday" and "today is Friday" are not her name. The status then reads "listening by transcript"; nothing is healed or installed.
- **Hands-free starts off.** Only a stored `true` opens it. Off means the wake word is needed again.
- **The wake guard** (`wake-guard.ts`, `voice.wake`): at least 240 ms of speech; 5 s cooldown after a false wake; her own voice plus a 700 ms tail never wakes her; steady noise for 6 s, or 20 s without a break (a TV), raises the threshold by 0.2 and decays over 10 s; a music or TV scene raises it by up to 0.15. The raised threshold never stops a name read in the transcript (its score is 1); the lock, the cooldown, her own voice, too little speech, and in a TV or music scene a missing second witness still refuse it. Its "she is speaking" state ends by itself after 20 s, so a failed voice cannot lock the owner out. While the capture is not ready it lets the line through to the normal rules.
- **A leading "Friday" in a partial** wakes her early in Auto, after the weekday and other-person checks. It never dispatches or approves anything.
- **Addressing** (`addressing.ts`; the owner's decisions are in [FRIDAY_STATE.md](../FRIDAY_STATE.md), Deliberate design decisions). `voice.addressMode` is `name-only`, `conversation` (default) or `meant-for-me`. The follow-up window (`voice.addressWindowSec`, 8 s, up to 60, or off) takes a short line, a social line or a line said to "you". With hands-free on, the attention window (`attentionWindow`, 45 s, 10 to 300) keeps the same follow-ups open after she last woke or answered; after it a line without her name counts only when it stands as a request (`standsAsRequest`), never beside other voices of the room. The line after a name-only wake is the command, unless it is said to another person. Every refusal runs first: reported speech, her own plan, another person, her own echo, a dismissal, Friday as a weekday. Reading `needsWake` can only refuse a turn.
- **Ambient lines** reach a cloud prompt only when the owner switched it on (`voice.allowAmbientCloud`, off) and privacy mode is off.
- **Push-to-talk** (`voice.listenStyle`, key `voice.pttKey`, Ctrl+Space): a real key hold inside Auto. The 500 ms pre-roll keeps the first syllable; after release the segment stays open for `voice.pttTailMs` (350 ms); a tap under 250 ms is ignored; a stuck hold ends after 120 s. From another app the shortcut can only toggle, because Electron reports no key release.
- **Idle auto-end** (`voice.idleAutoEndSec`, 0 is never) ends Auto and never opens anything. Quiet hours silence spoken wake lines.

**A trained wake model, when there is one.** `voice.liveWake` (off) scores the shared capture in 80 ms frames (`WakeFrameScorer`, `electron/wake-engine.cjs`): two hot frames, `max(manifest threshold, 0.5)`, 1.5 s latch, nothing while muted, paused or speaking. The engine is read from the model's manifest, never its file name. The kernel (`production_status`), the installer copy and `scripts/verify-build.cjs` accept only a model marked `production`. `scripts/train-friday-wake.py` (`validate`, `record`, `train`, `train-embed`, `evaluate`) sets that mark only for attested real speech: 60 takes from 3 speakers, 20 minutes of negatives with 10 near misses, held-out false rejection at 5 % or less and 0.5 false accepts an hour or less. `testing/wake-fixture/` is a labelled synthetic fixture and is refused. `python kernel/wake_word.py --eval POSITIVES NEGATIVES` tests a model. The embedding model `wake-embed` has no vendor digest, so its row reads "Not available" without a Download button until the release lists one (`core/__tests__/installer-no-vendor-digest.test.ts`).

## 7. Understanding and spoken approval

- **Command lane** (`voice-engine/command-lane.ts`, `voice.understanding.commandLane`, on): stop, mute and open only, and open only for names in `voice.vocabulary`. It never bypasses the wake gate, and an open still goes through the normal risk path.
- **Self-repair** (`voice-engine/self-repair.ts`, on): "open Chrome, no, Notepad" runs the repaired line; a consequential repair is read back and waits for a fresh yes. It never runs on an answer.
- **Addressedness** (`voice-engine/addressedness.ts`): a TV, another voice or a doubtful decode may only add a wake requirement.
- **Doubt.** When the ear was unsure (0.45, or 0.55 for a clipped line) she asks one short question instead of acting, never twice in a row, and **never says a heard secret or digit run back**. A read-back needs a doubtful transcript, one a turn, with a 60 s cooldown.
- **Hints to the Brain** (`brain/turn-hints.ts`): language, mix, confidence, eager, clipped. They carry no authority.
- **Hinglish first.** She answers in the language he spoke; while nothing is known of it, in Hinglish. The model writes spoken Hindi in Devanagari for the voice, and the screen shows it in his caption letters. Her fixed lines (the time, a tool's result, a refused step, why no model answered) follow the same rule (`brain/own-hinglish.ts`); long texts of tools and pages stay English. A new fixed line needs its words in the lexicon.
- **A bare "haan" or "achha" is an answer.** Only a real hum (hmm, uh) is hummed back at.
- **Who is asked, and when.** `voiceNeedsConfirmation` (`voice-session.ts`) asks for irreversible actions always, cautious ones on Balanced, broad ones on Ask every time. `voice.confirmLevel` is `rare` (default), `normal` or `always`. "What time is it, delete my files" is judged clause by clause.
- **Voice preferences by voice** ("speak slower", "call me ...") are staged, read back and stored only after a short yes within 30 s; they can be listed and forgotten (`brain/voice-preferences.ts`). Spoken due dates are read by `speech-parse.ts`.

**What counts as a yes.** Every rule fails safe. Tests: `voice-approval-safety.test.ts`, `voice-approval-speaker.test.ts`, `voice-yes-allowlist.test.ts`, `voice-turn-sim.test.ts`.

- A no beats a yes in the same line ("okay cancel that", "ok nahi"). "not now", "baad mein", "why not" and "not a problem, go ahead" are a no; laughter is unclear. One table (`confirmationVerdict`) serves every approval place, in English, Hindi and Hinglish.
- A yes counts only when it began after the question, or the full read-back, finished sounding. An unknown start is early. A read-back that was cut is asked again in full.
- The window is `voice.approvalTtlSec` (30 s, 10 to 60). A lapsed one is dropped and said once.
- A clearly different voice is refused ("confirm on the desktop"), the approval keeps waiting, and anybody's no cancels. A turn from a recogniser without audio counts as unverified and cannot approve. Her own playback, a TV or music can only refuse.
- Mute, pause and Stop everything drop every waiting approval.
- A spoken yes never turns hands-free on and never changes paid policy: those need a tap or typed yes. An app restart or shutdown asked by a background task is asked aloud once (120 s); a foreground one, and every write or exec tool approval, stays on the screen.
- `voice-engine/confirm-digest.ts` reads the full digest only when the order names an amount, a person or a place. One spoken correction is applied and read back; a second cancels.

## 8. Speaking

### Which voice speaks

`SPEAKING_LADDER` in `tts-ladder.ts` is the order: her own voice on this PC (`supertonic`, the slot of FRIDAY Voice Live and of FRIDAY Voice behind it), the light Hindi voice, Kokoro, the online Neural voice (`edge`), Sarvam, Azure (both keyed), the Windows voice (`sapi`), the page's own speech (`browser`). Captions are the last step.

- **FRIDAY Voice Live is the default** online, offline and in privacy mode. The owner chose its voice by ear out of seven. Where it cannot speak, FRIDAY Voice does. The online voice speaks only on the owner's pick, in Speaking mode Cloud, or when neither can; never for a private or sensitive line. The Windows voice is last. Tests: `tts-ladder-default-voice.test.ts`, `voice-default-voice.test.ts`.
- **One reply, one engine.** The engine changes only between replies or, after a failure, with a caption that names the fallback. A local clip is tried once more first (`voice-engine/tts-provider.ts`, at most 2 voices a clause). One exception: when the live voice breaks off, FRIDAY Voice goes on once from the word it had reached.
- **Picks by hand:** `voice.speakingEngine` (Auto or one engine), `voice.ttsEngine`, `voice.engineVoices` (a voice for each engine and language). A pick that cannot work falls back with a visible note and never bypasses a firewall. The Windows voice cannot follow the chosen speaker (a browser limit; the page says so).
- **Kernel chain** (`kernel/tts_chain.py`): FRIDAY Voice Live, FRIDAY Voice (Supertonic 3), Kokoro, Windows. A voice slower than real time three clips in a row is skipped for the session. The answer lists the voices it tried.
- **Kokoro has no working runner.** sherpa-onnx ends the process on these graphs, so `kernel/tts_kokoro.py` stays out until a probe in a child process passes, the plan never fetches it, and the row says why FRIDAY Voice spoke instead. `FRIDAY_PREFETCH_KOKORO=1` fetches it anyway.
- **FRIDAY Voice Lite** (`hindi-light-tts`, `kernel/tts_hindi_light.py`, `voice.hindiLightVoice`, off) reads only lines that are all Devanagari. It is an optional download.
- **Cloud voices** (section 11): each provider has one fixed default voice (`DEFAULT_CLOUD_VOICE_BY_PROVIDER`; the owner changes it in `voice.cloudVoiceByProvider`): Gemini Laomedeia (the nearest to her own by its description; then Leda, Aoede, Sulafat, Achird), OpenAI marin, Azure and edge-tts Swara, Sarvam priya. No provider page states a Sarvam speaker's gender, so choose by ear.
- **One list, one value** (`her-voice.ts`): FRIDAY, her sisters A, C, D, E, F and G, his own voices, then the voices of other engines. The last pick wins, wherever it was made.

### One identity on every engine

`identityFor(engine, language, settings)` (`voice-engine/identity-for.ts`) gives the voice id, pace, a pitch offset of at most 2 semitones, the style, how delivery tags are written for that engine, and an `identityVersion` that is part of every audio cache key. `PROFILE_ENGINES` (`voice-engine/friday-voice-profile.ts`) lists what each engine honours. A shared finishing step (`Finisher` in `kernel/voice_fx.py`, `voice-engine/voice-finish.ts` for cloud clips) matches loudness and tone; the online voice's mp3 only moves volume. None of the voices she comes with copies a real person.

- **Delivery:** rate 0.97, pitch 1.00, volume 1 are the neutral sliders; pitch goes from -2 to +2 semitones in steps of 0.25. The online voice gets `(pitch - 1) * 150` Hz, at most 40 (`voice-presets.ts`). `setVoiceDelivery` writes the active library voice too, or its own copy would win.
- **Mood** (`voice.voiceMood`, Auto by default): Playful, Cheerful, Gentle, Calm or Natural sets the recipe, the pace, a small pitch offset and the tone line of the prompt. On Auto she is playful in small talk, natural at work, and gentle after a failure or a tense voice. An older preset or style became the mood it meant, once.
- **Online voices:** Swara for Hindi, Neerja for English. An explicit library voice wins, then `voice.hindiVoice` and `voice.englishVoice`.
- **Expression** (`voice.expressiveSpeech`, on; `voice-engine/expression.ts`): a question rises, an apology softens, a few percent. The local voice takes rate and volume, no pitch.
- `voice.loudnessTrimDb` (-6 to +6 dB), `voice.whisperMode`. `voice.duckOthers` lowers other programs while she speaks.
- **Tone heard** (`brain/channel-mood.ts`, the kernel's `voice_prosody`) is a cue for wording only, never a diagnosis and never a reason to act. Building the voice profile gives it the owner's usual pitch and loudness.

### FRIDAY Voice Live

`kernel/tts_pocket.py` runs the multilingual Pocket TTS as an int8 ONNX export (146 MB) with onnxruntime, numpy and sentencepiece, without torch. It makes 80 ms of sound a step, reads Hindi in Devanagari with English words inside it in one breath, and is heard while it is still being made.

- **Voices** are small files in `kernel/voices` (data that ships, no weights): FRIDAY, her calm and her cheerful clip, and the six sisters. A mood picks the clip; F1 to F5, M1 and M2 stay with FRIDAY Voice.
- **The stream** (`speak-stream`, `voice:neural-speak-stream`, frames on `voice:pcm-frame`) serves every local voice in the same form; FRIDAY Voice is cut into slices for it. Speed and pitch are changed while it streams. A stop takes effect within one step.
- **A first short word was swallowed**, so every piece starts with a comma and the silence of that breath is cut away again. Abbreviations are read letter by letter with Hindi letter names, and a sign the model does not know is read or removed.
- **Word times** come from the model itself (47 ms mean distance from a recogniser on 42 words); without them they are estimated.
- **When it rests.** Three failures in a row rest it for 60 s, then 5 minutes; three clips slower than speech rest it for 5 minutes, but never when FRIDAY Voice is not installed. A broken file is named with the repair in Models. `FRIDAY_LIVE_VOICE=0` switches it off.
- **Measured** on Linux, 4 shared busy cores, no card, 2026-12-26: first sound mostly 60 to 235 ms, work time 0.33 to 0.76 of the speech, stop 42 to 49 ms, warm-up 1.4 to 2.4 s. A recogniser read back 9 of 12 lines right. The owner heard the voice itself, not this int8 export, nor the calm and cheerful clips.

### His own voices, and a voice made from words

- **Upload a voice** (Voices & words; `electron/own-voices.cjs`): a sound file of up to 60 MB is checked on this PC (readable, 4 s of speech at least, not clipped, not noisy, one speaker where FRIDAY Speaker is installed) and becomes a voice for FRIDAY Voice Live. He must tick that it is his own voice or that he has the person's permission. It lies in `<root>/voices/library/<id>/` as `voice.wav`, `voice.npy` and `voice.json` with its origin (`own`, `uploaded`, `made`) and consent. 50 voices at most. Rename, Export, Remove.
- **Make a voice** (`electron/voice-designer.cjs`, `kernel/voice_designer.py`): the optional kit FRIDAY Voice Designer in the Install Manager, never part of setup. It is VoxCPM2 in an environment of its own (`runtime/FRIDAY_Voice_Designer`, weights in `models/voice-designer`). It needs 15 GB of memory, 7.5 GB of it free for the job, 14 GB of disk and a download of about 7 GB; a PC under that is refused before the download. Only words go in, and a description that names a person is refused. One job makes three voices to choose from, then its process ends. Measured on Linux with 3 threads: 81 to 211 s a voice.
- **Other files.** A voice model file (ONNX, Safetensors) that he adds has no engine; the page says so. An imported file of an older FRIDAY must be imported again, because no consent is on record for it.

### FRIDAY Voice

The second voice of this PC, for the languages, presets and moments the live voice does not cover. `kernel/friday_voice.py` runs the four pinned Supertonic 3 graphs with numpy and onnxruntime only. The old `supertonic` package stays as the fallback for a whole request, never inside an utterance.

- **Recipes** (`kernel/voice_persona.py`, `kernel/friday_voice_recipes.json`): `friday` blends the F2, F1 and F4 presets (0.70, 0.15, 0.15), 5 steps, speed 0.97. `friday-bright` and `friday-calm` lean on it; F1 to F5, M1 and M2 pass through. The recipe version is in the cache key, so old audio is never replayed. A fallback reply is never cached.
- **Post chain** (`kernel/voice_fx.py`): high-pass, equaliser, compressor, de-esser, limiter; any chunking gives the same sound.
- **Requests.** `speak-pcm` returns raw samples (`trusted`, `first`, `pauseMs` 0 to 1200, `seq`, `utt`, `engine`) and answers with the engine that spoke, `voiceId`, `recipeVersion`, `wordTimes` and a fallback code. It writes no file, is local only, and has no Windows fallback inside it. `warm-up` opens the engine and runs one clause.
- **Cancel** is by utterance (`voice:neural-cancel-pcm`): the worker stops between language spans, the main process drops a late result, and the worker stays alive. A single-script clause of up to 500 characters finishes its one call before it is dropped. A cancelled answer is not a failure.
- **Measured** (Linux 4-core CPU, not the owner's PC): real-time factor 0.23; first clause 367 ms warm; two threads as fast as three; by clause length 3 words 289 ms, 6 words 403 ms, 12 words 1017 ms, so a short first clause is the lever. Read-back by a recogniser: WER 4.6 %, CER 1.4 % on 40 sentences; Roman Hinglish CER baseline 0.174. Median pitch 202 Hz. **Nobody has listened**: sweet, warm and natural are for the owner's ears (`python kernel/tts_eval.py sweep --model-dir <folder> --out <folder> --save-audio`).

### The words with the sound

One caption row stands for one answer. A word is shown when its sound begins, never before, for this PC's voice and for a cloud voice alike (`voice-engine/spoken-captions.ts`, `speech-rows.ts`). Where a cloud gives no word times (Gemini Live), they are estimated from the length of the sound and can be a word or two off (`live-caption-clock.ts`).

- When she is stopped, sound, caption, chat and memory end at the same word; the chat then says "You stopped her here" with **Show the rest**. After a nod she goes on in the same row.
- What is only for the screen (code, the rest of a long list) appears when she has finished. A finished answer stands once: the Compact window opens to Expanded for code, more than three points or more than 260 characters, and closes again with the next short answer.
- Measured in headless Chromium with a stand-in voice: 12 words came 29 to 69 ms after their sound, none before it.

### From text to speech

1. **Clean text** (`voice-engine/text-normalizer.ts`): no markdown, code or links. Numbers, rupees (lakh, crore, paise), dates, times, ordinals, percent and phone numbers become words in the language of their span. Supertonic refuses Devanagari digits, so numbers must be words before speech. Known gaps: English dates say "two thousand twenty six", numbers from 10**9 stay digits.
2. **Speech Prep** (`voice.speechPrep`, on; `voice-engine/speech-prep.ts`, `speech-prep-lexicon.ts`): in a sentence with Devanagari, up to three English words in a row are written in Devanagari; Roman Hindi is, only when the Hindi voice speaks and at least half the words are surely Hindi. An English sentence, quotes, code, paths and names with digits are never changed.
3. **Kernel front end** (`kernel/tts_frontend.py`, `kernel/voice_text_frontend.py`): clauses, numeric dates, titles (Dr., डॉ.) that never end a sentence. Roman Hindi is read in this order: the hand-checked table, `config/hinglish-lexicon.json`, the place names, then the Lekhani data (`models/lekhani-hi`). An unknown word stays as written; it never invents a spelling. The state is `ready`, `missing-data` or `off` (`FRIDAY_TTS_FRONTEND=0`); a clip with Latin letters made while it is not ready is played and not kept.
4. **Pronunciation** (`voice.pronunciations` over `config/voice/pronunciation-map.json`): the owner's word wins everywhere. The Hindi forms were written from knowledge and never heard; correct one here.
5. **Delivery tags** (`kernel/tts_delivery.py`, `voice-engine/delivery-tags.ts`): `warm`, `soft`, `excited`, `calm`, `slow`, `fast`, `pause`, `breath`, `sigh`, `laugh-soft`. They act only in FRIDAY's own words, never in text from a tool, page, file or person, and never show on screen. The engine's own angle tags stay off because it reads them aloud.
6. **Clauses** (`splitSpokenSentences`, `voice-engine/clause-chunker.ts`): the first is cut small (`voice.fastFirstClause`, on: 4 to 8 words), never inside a number, name, link or quote. The next clauses are made while one plays, three at most or about 3 s of speech, in order (`voice-engine/speech-pipeline.ts`). The first cut never tears a Hindi verb ("rehti | thi").
7. **Playback** (`voice.pcmPlayback`, on; `voice-engine/pcm-clip-player.ts`): gapless, 8 ms joins, for finished clips and for streams. The first failure turns raw playback off for a cool-down and speech goes on through the file path; the reason is in Voice diagnostics. An audio-element clip has a deadline of its length plus 5 s (`playback-deadline.ts`).

**How much is said** (`voice.replyLength`, `voice-engine/spoken-manner.ts`). Short (default) asks for one or two sentences, Normal for about three, Long for up to six; a line that asks for detail ("detail mein", "samjhao") gets the long answer once. A net under it stops at 3, 4 or 7 sentences with "The rest is on screen." (`brain/cognitive-route.ts`). Captions and the chat keep the whole text. Approvals and digests are never capped. A voice turn asks the model for no thinking (`kernel/reasoning_control.py`).

### The prompt of a spoken turn

An engine keeps what it has read as long as the next prompt begins the same way, and a processor reads only 100 to 150 tokens a second. So the prompt (`kernel/spoken_turn.py`, `conversation-style.ts`) has three parts: a head that is the same in every turn (who she is, his rules, the voice rules), the talk so far, and one last message with the notes of this answer (clock, memory, mood, language) and his words. When Auto starts, the head is read ahead (`chat.prime`).

- **Tools.** A spoken turn on this PC carries only tools that the desktop's own router named for that line, three at most; plain talk carries none, and is told so. A cloud model gets its usual short list. Tool definitions stand first in the template, so the first turn with a tool reads the whole head again.
- **Measured** on Linux with a real llama-server and `qwen3.5:0.8b`, 2026-12-27: 1,707 tokens read ahead once, then 57 to 160 tokens a spoken turn, also after a tool turn and after a typed chat between.

The spoken prompt carries the tone and humour from Settings; the persona asks for a sweet, playful, friendly woman's voice with feminine Hindi forms and "aap", the same character as in chat, who never claims to be human (`conversation-style.ts`). A voice turn is told the truth about the web: live results are attached when needed, and she does not claim a search she did not make. A streamed private reply keeps every clause off a cloud voice.

## 9. Interrupting her, and her own echo

### Interrupting

The gate is `voice.interruptGate` (on; `voice-engine/interruption-controller.ts`):

- His voice lowers hers at once (level 0.3). After 600 ms of real voice she **pauses**, and the words decide.
- A nod ("hmm", "haan", "theek hai"), a cough, her own echo, or no words within 1200 ms: she goes on from the start of that sentence.
- Two real words over 400 ms, a stop or hold word, a refusal, an answer to her open question, or 2.5 s of voice without words: the foreground reply stops. Tasks go on.
- A final line that is not a nod or her echo is always his turn ("nahi", "kya").
- **A stop from anybody is obeyed**, also with "Only answer my voice" on.
- The history keeps only what was heard, cut at the last word heard (`voice.trimHistoryToPlayed`, on; `voice-engine/played-text.ts`), marked as interrupted.
- An interruption releases every clip that will not play, refuses late samples of the old answer, and opens a fresh connection for the next one.
- One reply is one speaking phase: the echo guard stays up between its clauses and falls 300 ms after the last sound.
- The Windows voice cannot be lowered, and it exposes no level.

The opt-in ladder (`BargeLadder`, off until it is tried with the owner's microphone) lowers her at 150 ms and stops her at 500 ms or one real word, only on echo-cleaned speech. Without a clean source the default gate decides and the Doctor row `ears-bargein` says "on, but not active". The acoustic `BargeInDetector` runs in shadow; `shadowVerdict` needs 50 live pauses, 2 hours of playback, 3 sessions and 95 % agreement before a person may consider switching.

### Echo

| Layer | State |
| --- | --- |
| Browser echo control | The strict open asks Chromium for `echoCancellation: "all"` (the whole PC's sound); relaxed steps ask for `true`. The Doctor row says what the live track reported |
| Speaking guard and self-echo filter | Always on: a louder-than-echo test, and a transcript of her own words is dropped. The echo window follows the clip length |
| FRIDAY's own canceller (`voice.echoReference`, off) | `voice-engine/audio-aec.ts` with the played samples as reference. A frame counts as cancelled only after 250 ms at 3 dB or more. Works only for the raw-sample path. It stays off until an A/B on the owner's speakers and headset |
| Kernel canceller | `kernel/echo_canceller.py` (`pyaec`, or `aec-audio-processing` by `FRIDAY_AEC_BACKEND`) only measures (`voice:echo-shadow`) and gates nothing |

On simulated rooms the own canceller gives 32 to 51 dB; a simulated room is not a real one. Whether Chromium cancels WebAudio output like an audio element is unknown.

## 10. Working while she talks

The Brain runs one full turn at a time, so talking and working overlap like this:

- **Every final line has one route** (`voice-engine/utterance-router.ts`). Task words (cancel, pause, resume, status, cancel all) act on the task desk by name, number or "the last one"; an unclear one gets one question. The router never approves.
- **A remark or a short harmless question** is answered at once by the quick lane (`brain/quick-lane.ts`): ephemeral, no tools. The answer is an aside and never moves the running reply's clock. **Any other request** is acknowledged and queued, at most three.
- **Background tasks** ("background mein … karo"): `voice-engine/task-orchestrator.ts` and `voice-tasks.ts`, one worker. `voice.tasks.maxParallel` is stored and held at 1. The panel on the Auto page (`VoiceTaskPanel.tsx`) has Cancel, Cancel all, Pause, Resume, Retry, Yes and No. After a restart a live task is INTERRUPTED and she asks once whether to redo it; a private one is not saved.
- **One speech queue** (`voice-engine/speech-arbiter.ts`): approval, then direct answers, then progress, then chatter. A clause in play is never cut; nothing starts within 600 ms of his voice.
- **Narration** (`voice-engine/narration-policy.ts`, `voice.tasks.narration`): one acknowledgement, real milestones, failure once with its cause, "Done" once. Never links, paths, code, secrets or invented percentages; a sensitive task gets a neutral line. Calls, Do not disturb and quiet hours keep it off the speaker and leave a digest.
- **Spoken status of a long task:** first at 8 s, then at least 20 s apart, four at most.
- **Instant acknowledgement** (`voice.instantAck`, on): 600 ms after the end of his sentence, a short pre-rendered local sound, only when the answer is expected later than that. Its wording can never be a yes or a no.
- **Who stops what:** the stop word and an interruption end the foreground reply; "cancel the task" ends that task; pause and Stop everything end all of it (`brain.stop("foreground")`, `stop({ taskId })`, `stop()`).
- **Notes, meetings and live translation by voice** (`voice-notes.ts`): text only, one at a time, a visible banner with Stop, minutes written by the Brain (its privacy firewall decides on a cloud model), kept `voice.notesRetentionDays` (30). Who said a line is not recorded.

## 11. Local, Cloud, Hybrid, Auto and the cloud lanes

Listening (`voice.earMode`), speaking (`voice.speakerMode`) and the brain for voice (`voice.stageModes.brain`) each have a mode; `voice.engineMode` is only the start value of an older install. The page shows one word for the three: Auto, Local, Cloud, Hybrid, or **Custom** when they differ, with a row each for hearing, brain and speaking (`voice-engine/voice-setup.ts`; nothing is stored twice). The rules are one pure table, `voice-engine/voice-mode.ts`, mirrored in `electron/voice-mode.cjs`; a test runs both on the same cases. A mode never opens a gate.

**One press, one yes.** Choosing Cloud or Hybrid, or a part of Custom on Cloud, asks first, and only for what would newly leave this PC: "Your microphone audio goes to Google. With a free key Google may read it and use it to improve its products." With his yes the same press switches cloud voice on, allows Gemini when no provider he already uses can serve the part, and sets limits only where none stood (200 requests a day, 3,000 a month, 600 minutes of sound a month). It never touches paid access, a spend limit, privacy mode or a limit he set. A part that stays here says why, with one press that repairs it.

| Mode | What it does |
| --- | --- |
| Local | No cloud request of any kind. The brain of a spoken turn stays on this PC |
| Cloud | A connected lane that passes every gate goes first; this PC follows once when it fails. The brain is a cloud model. Live talk is part of it (section 12) |
| Hybrid | This PC goes first. A clip the local ear was unsure of (confidence under 0.55 or log probability under -1.0) is read again by an allowed lane. When the local ear is known to be slow, both read and the first sure answer wins. A cloud voice is asked only after the local voice could not. The brain is chosen as in Hybrid of Models |
| Auto (default) | Ear and voice on this PC. A cloud ear fills in only while this PC's ear is loading, failed or slow (over 2.5 s). The brain follows his model choice; on a PC whose first word would take more than an estimated 3 s it starts on a proven-free cloud model, with the reason in the routing line |

**The gates, in order.** Privacy mode off; the text not SENSITIVE (classified in the main process); the stage mode; cloud voice on; the provider on the owner's allowed list; the billing firewall (`PAID_PROVIDERS` stay hidden until paid access is on and approved with a spend limit above zero); a key in the encrypted store; the quotas (a limit of 0 means none). The first one that fails is the reason shown. `electron/voice-cloud.cjs` checks them again for every call, and `electron/neural-voice.cjs` (`edgeRefusal`) does so for edge-tts. When a stage stays here, the page says so: `stayed local, privacy mode`, `stayed local, sensitive`, `stayed local, voice mode is Local`. Cloud voice starts off, with every quota at 0.

**After the update** to these modes a stored brain of Cloud or Hybrid became Auto once (it only followed the chat before), unless Live talk was already on. He picks Cloud again to send spoken turns out.

**The lanes** (`CLOUD_LANES`): ears OpenAI, Groq and Sarvam (connected), OpenRouter and Gemini (connected); voices Sarvam, Azure Speech and Gemini (connected). Listed and closed, "not connected here yet": Azure and Deepgram and Cloudflare as ears, Google Chirp 3 HD and ElevenLabs as voices. The ears other than Gemini, and Sarvam's voice, are paid or have no free-allowance proof. Azure F0 has an official free allowance; Gemini is asked per model whether it is free, so one free key can serve ear, voice and Live talk.

- **When a clip is uploaded.** Only a final read, only in Cloud, Hybrid or the Auto fill, and only when a person clearly speaks to her (wake word, hands-free, an open conversation). Room speech, early reads and the mic test never leave. A missing `localOnly` means local.
- **The Gemini ear** gives live words and one finished sentence over a socket (`electron/gemini-ear.cjs`), or reads one finished clip (`electron/voice-cloud.cjs`), so a PC without a local ear still hears. The stream rests after 90 s without speech and is renewed in a pause after 9 minutes.
- **The Gemini voice** plays while it is made; when the stream fails, the whole line is asked for once. The mood goes beside the words, never into them.
- **Keys.** The OpenAI, Groq, OpenRouter and Gemini lanes use the key saved in Models, read in the main process. The page never sees one.
- **Failure** (`electron/stt-cloud-ear.cjs`): a request ends after 15 s; a hard failure rests the lane for 60 s, doubling to 10 minutes; a bad clip does not. The lane is not tried twice in one utterance. The page shows `Resting for N s after a failure`.
- **Model ids are read at run time** (`createModelResolver`, cached 24 h). Defaults until then: `gpt-transcribe`, `whisper-large-v3-turbo`, `openai/gpt-transcribe` (OpenRouter, unverified), `gemini-transcribe-1`. A 404 is retried once with the newest listed id.
- **Use** is counted by the main process in `<root>/config/voice-ear-usage.json` (UTC day and month).
- **Speaking mode Cloud:** the keyed voice he chose, else the first usable of Gemini, Sarvam and Azure, then edge-tts, then this PC's voice, then Windows. edge-tts is an unofficial service: a free fallback, never relied on.
- **The brain** is chosen by `electron/model-router.cjs` and held to both firewalls again by `kernel/router.py`. The first word has a per-candidate first-delta deadline (`electron/stream-watchdog.cjs`: 15 s cloud, 20 s warm local, 60 s cold) and a second safe leg starts after 1.2 to 3 s. A voice turn does not wait for the catalogue refresh or a live probe. When the cloud brain failed and a local one answered, one caption says it.
- **Waiting for paid access** is said on the page; a key alone does not open a paid ear.
- Voice diagnostics shows "heard by" and "answered by" for the last turn (`voice-engine/heard-answered.ts`). `voice:mode-status` feeds the page; it is read on open, on Retry and after a change, never on a timer.

**What each provider's own page said**

| Provider | Facts used here |
| --- | --- |
| Sarvam | `POST /text-to-speech` (`bulbul:v3` with 37 names, `bulbul:v4-flash` with personas, 2,500 characters, pace 0.5 to 2.0, 8 to 48 kHz); `POST /speech-to-text` (`saaras:v4`, `codemix` keeps English words in Latin letters, under 30 s). Header `api-subscription-key`. `bulbul:v2` is retired. Only a one-time signup credit, so treated like paid |
| Azure Speech | `https://<region>.tts.speech.microsoft.com/cognitiveservices/v1`, SSML, `Ocp-Apim-Subscription-Key`, 24 kHz WAV. The owner sets region and voice |
| Gemini | One key. Speech: `generateContent` with an audio answer, the newest listed TTS model the billing record calls free. Ear: `gemini-transcribe-live-1` (stream) and `gemini-transcribe-1` (clip), free of charge on the Free tier of the pricing page (2026-12-26), where Google may use the content to improve its products |
| OpenAI | `whisper-1`, `gpt-4o-transcribe` and `gpt-4o-mini-transcribe` shut down on 2027-02-26, `tts-1`, `tts-1-hd` and `gpt-4o-mini-tts` on 2027-01-06; `gpt-realtime`, `gpt-realtime-mini` and the gpt-4o realtime models on 2027-01-20; `gpt-realtime-2` and `gpt-live-1` on 2027-06-01. The resolver takes the newest listed id, and a retired realtime name is mapped when a session opens |
| OpenAI and xAI realtime | `wss://api.openai.com/v1/realtime`, `wss://api.x.ai/v1/realtime`, Bearer key. xAI's 24 kHz PCM16 comes from secondary sources only |

## 12. Live conversation, realtime and Sarvam streaming

**Live conversation** (Live talk; `voice.liveConversation`, off; `voice-engine/live-conversation.ts`, `live-conversation-glue.ts`) is speech to speech through Gemini Live inside Auto mode. It opens no second microphone, and it runs only where the voice mode is Cloud or Auto. Never run with a real key.

- **Starting.** `cloudOpenGate` in `electron/realtime-session.cjs` needs his yes and privacy mode off. Without a named model, main picks the newest Live model the provider lists that is proven free; a used-up or vanished one rests and the next is taken; a paid one needs paid access. A start counts only when the engine says the session began, within 8 s; what he says meanwhile is kept and sent when it opens.
- **Nothing he said is lost.** An engine that shows no sign of an answer within 4 s, or drops, hands the same words to the ordinary turn of this PC. A failed lane rests 1, 2, 4, 8, then 10 minutes and is asked again by the next words for her, or by "Try again".
- **What leaves the PC.** No sound before her name, hands-free or an open conversation; then up to 1.5 s from before it goes with it. Nothing in a call, after a private turn, while a yes or no is waited for, or while the voice of this PC speaks. With "Only answer my voice" on, no sound leaves at all: each sentence is checked here first and goes out as text.
- **Every reason has one line and one repair** (`live-status.ts`, `LiveTalkLine.tsx`): no key, a refused key, a limit, privacy, no network, no free model, and the rest. The connection rests after 90 s of silence and is renewed in a pause.
- It carries the persona of chat and local voice, with his mood and answer length, a memory digest without sensitive lines, and the language he chose. It is offered 25 everyday tools at most, plus `ask_friday` (her own Brain with its firewalls and approvals; a private answer is only said to be on the screen) and `stop_task`. Every call goes through `live:tool-call` and the one tool gate. A write or exec action answers "needs the owner".
- Finished turns join the one chat and its memory; an interruption cuts sound, caption and record at the same word.
- Mute, pause, Stop everything, leaving Auto and a privacy change close it at once.
- The key goes in a header; a socket that closes before it opened is tried once with the key in the query, as Google's own SDK does.

**The realtime session** in Settings > Voice (OpenAI, xAI, Gemini; `realtime-client.ts`, `voice-engine/realtime-voice.ts`) is a separate chat with the provider: no FRIDAY tools, no memory, no approvals, not part of Auto. The owner names the model. The microphone is resampled to 24 kHz; a barge-in flushes the speaker and reports the milliseconds heard; a lost link reconnects three times; it renews at 55 minutes (Gemini 9 minutes on older Live models). `electron/realtime-adapters.cjs` translates Gemini's words. The local canceller runs on it.

**Sarvam streaming** (`electron/sarvam-stream.cjs`; three switches, all off): live captions that draw words only; streamed speech over one socket (a `bulbul:v4-flash` persona, clauses joined, the one-shot call as fallback); and "Sarvam's final text starts the turn" (`voice-engine/stt-authority.ts`).

- A stream is ready only on the socket's own open; text before it is refused, and a socket not open in 10 s is dropped.
- With the third switch the local final waits 1.5 s for Sarvam's. A partial never starts a turn, a second copy is dropped, a closed gate or lost stream releases the local text at once. The provider's billed seconds go into the ledger once.
- Turning on privacy mode closes captions and streaming at once.
- Codecs: mp3 by default; mp3, wav, aac and flac on `v4-flash`. Opus is listed by the provider and not used.

## 13. What each PC gets

`budgetFor` in `electron/voice-weights.cjs` decides from **total** memory and the card's **total** video memory. The same table is in `voice-engine/hardware-profile.ts` and `select_model` in `kernel/stt.py`; `core/__tests__/voice-hardware-budget.test.ts`, `voice-vram-budget.test.ts` and `kernel/tests/fixtures/stt_vram_parity.json` hold them equal. The chat models are never subtracted. Free memory only guards a load at run time.

| PC | Live ear | Optional parts setup fetches |
| --- | --- | --- |
| 8 GB, CPU | `small`, int8 (a low-end processor: `base`) | Ear Hinglish, Denoise Lite, Speaker, Ear English |
| 16 GB, CPU | `small`, int8 | Ear Hinglish Pro, Denoise Lite, Speaker, Ear English |
| 24 GB and 8 real cores, CPU | `small`; turbo int8 only after a measured bench at 0.5 of real time or faster | the same, and turbo once for the bench |
| NVIDIA from 1.2 to 3.5 GB of video memory | `small` on the card, int8_float16 (float16 from 3 GB) | as the CPU row of its memory |
| NVIDIA from 3.5 to 11 GB | the CPU row: the card belongs to the brain | as the CPU row of its memory |
| NVIDIA from 11 GB, 8 GB of memory | `large-v3-turbo` on the card beside the brain, int8_float16; float16 from 30 GB | Ear Hinglish Pro, FRIDAY Denoise, Speaker |
| AMD, Intel, a failed proof, or compute capability under 6.1 | the CPU row | speech on those cards is not built |

Every PC also gets Silero, Smart Turn, FRIDAY Voice Live, FRIDAY Voice and the Hindi ear, and Hindi punctuation unless the profile is lite. A PC under 8 GB stops at setup. `large-v3` needs 8 GB of video memory and loads only when the owner picks it. A large ear he picks himself may open on a card under 11 GB while there is room.

- **Compute type** follows the card: float16 and int8_float16 from compute capability 7.0, int8_float32 from 6.1. The CUDA libraries are installed from 7.5 up. The load steps int8_float16, float16, then CPU int8.
- **A GPU size is planned only on proof**, never on a card's name: the kernel's own `cuda_runtime_ready` (cuBLAS 12 and cuDNN 9 found) or, while setup installs them, a deferred row (`gpuDeferred`) with `small` on the CPU meanwhile. After a big size lands on the CPU by itself, `small` opens instead (`stepDown`); the owner's own pick opens as asked.
- **GPU proof** (setup, voice packs step; `kernel/gpu_proof.py`, `scripts/gpu-speech-proof.cjs`): opens the planned size on the card and decodes a generated clip, 60 s at most, offline. The answer is in `<root>/runtime/gpu-smoke.json`. A failed proof of the last 7 days keeps speech on the CPU and Doctor says so. The CPU bench writes `<root>/runtime/stt-cpu-bench.json`; its clip is a tone, so the number is about the encoder. Which CUDA wheels setup installs, and how they are checked, is in [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md). The graphics choices of the window (Acceleration, Compute) are in [FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md).
- **At load time** the kernel wants the ear's size plus 0.5 GB of free video memory (`cuda_load_plan`), else int8_float16, a smaller ear that is on disk, or the CPU. The sizes in `EAR_VRAM_GB` are estimates.
- **Memory for speech** (`speechCapGb`): 4, 5, 8 and 12 GB on a PC of 8, 16, 32 and 64 GB. One recogniser and one voice stay loaded.
- **Threads** come from one place, `kernel/voice_budget.py` (caps: final reader 6, streaming 4, voice 4; `FRIDAY_STT_THREADS` overrides), inside the share of the cores that `electron/cpu-topology.cjs` gives to speech: 6 of 8 with the brain on the card, 3 of 8 with it on the processor. While Auto listens, the ear runs at normal priority; the voice always does.
- **The owner's own size** is `voice.sttSize` (`auto`, or one size). It is loaded as asked; `voice.sttMultilingual` (off) checks the language again on every phrase.
- **What was left out and why** is in the plan's `decisions` (a quiet Doctor record): Kokoro, eSpeak NG data, turbo without a bench, GPU voices without a card.
- `node scripts/prefetch-models.cjs --voice --dry-run` (`npm run voice:install`) prints the profile. `FRIDAY_PREFETCH_VOICE_BUDGET=0` opts out, `FRIDAY_PREFETCH_STT_BIG=1` adds turbo.
- **The speed tiers** T8, T16, T32 and G6 (`speechTierPlan`) name a fast and a best ear for each language (G6 is an NVIDIA card with 11 GB or more); every speed figure in them is a starting value.

| Environment variable | What it does |
| --- | --- |
| `FRIDAY_GPU`, `FRIDAY_STT_CUDA` | Speech on the card (1), never (0), or only an ear he picked himself (`own`); set by the app from the plan |
| `FRIDAY_STT_VRAM_GB` | The card's total video memory the plan used (`FRIDAY_STT_VRAM_LEFT_GB` is the old name) |
| `FRIDAY_STT_MODEL`, `FRIDAY_STT_MODEL_PATH` | The size or folder a check opens |
| `FRIDAY_STT_WORD_TIMESTAMPS` | Word times on every read (slower) |
| `FRIDAY_CLOUD_SPEECH` | Lets the kernel's own speech route (the phone) use edge-tts when no local voice answered; the privacy check still runs |
| `FRIDAY_RUNTIME_OPTIMIZED_CACHE` | The graph cache of the runtime (off) |

The chat models, which of them speaks, and the runners (llama.cpp first) are in [FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md), Hardware plan.

## 14. Model files, origins and licences

- **Pins** (`electron/voice-pins.cjs`): every model has its repository, files, sizes and SHA-256. The choice of repository and files lives here; revision and digest come from the resolver's record of the official source. When the newest commit lacks a file the engine needs, the old one is kept and a notice says so. `config/version-caps.json` holds the machine-checked holds (the Moonshine file set is one).
- **Download:** a `.part` file, SHA-256 checked, then renamed; 1.3 times the size must be free; foreign files go to `<root>/cache/quarantine`; a `.friday-pin.json` marks a good folder. A changed revision keeps the old folder as `<id>.prev`, put back when the new one fails. Only the files that failed are fetched again. The renderer can never supply a file list.
- **Order of sources:** a local build, the official repository, ModelScope (the five Systran sizes, turbo, supertonic-3 and smart-turn match the pins), and the opt-in mirror `FRIDAY_HF_MIRROR=1` for helpers. The other repositories have no second road when Hugging Face is down.
- **A renamed repository** is accepted only when the new name is listed (`otherNames`); "the same name under any owner" is never accepted.
- **Folders** are `<root>/models/<catalogue id>` and `<root>/cache/stt/<size>`, never renamed. `core/__tests__/voice-pin-folders.test.ts` holds the plan and the kernel to the same folder.
- **FRIDAY builds, converts, hosts and ships no weights** (owner's order, 2026-12-05). The files in `kernel/voices` are voices, not weights. Ear Hinglish Pro installs only from the community int8 conversion `abhayhadez/anchor-hinglish-apex-ct2` at commit `e41e8d4018b2`, labelled "community conversion, unmeasured".
- **Every session opens through one door**, `open_session` in `kernel/friday_runtime.py` (`config/friday-runtime.json`): the role's thread budget, one hash per file stamp, CPU when the chosen provider cannot open. Only the `supertonic` package opens its own. The graph cache is off. `kernel/ort_providers.py` names CUDA then CPU, never TensorRT. `node scripts/build-friday-runtime.cjs` can build the engine from source (optional, never run). The onnxruntime CPU row reads Ready (GPU build) or Ready (DirectML build) and never replaces such a build.

### Origins and licences of the voice models

The app shows only FRIDAY names; no other developer's note, credit or licence text appears in the app or in code (`core/__tests__/voice-friday-names.test.ts`). The origins live here, the machine fields (`licenseRecord`) in `electron/voice-pins.cjs`. FRIDAY redistributes no weight: setup and the app fetch each file from its official source onto the owner's PC. The duties below fall on whoever redistributes a copy, and a copy must first pass `bundleAllowed()`, which refuses GPL, LGPL, AGPL, non-commercial, share-alike and unknown licences.

| FRIDAY name | Upstream repository | Licence | If a copy is redistributed | Checked |
| --- | --- | --- | --- | --- |
| FRIDAY Ear (tiny, base, small, medium, large-v3) | Systran/faster-whisper-* (OpenAI Whisper, CTranslate2) | MIT | keep the copyright and permission notice | 2026-11-27 |
| FRIDAY Ear large v3 turbo | dropbox-dash/faster-whisper-large-v3-turbo | MIT | keep the copyright and permission notice | 2026-11-27 |
| FRIDAY Ear Hindi | OpenVoiceOS-Model-Exports/ai4bharat-indicconformer-hi-onnx (old name OpenVoiceOS/..., redirects) | MIT | keep the copyright and permission notice | 2026-12-13 |
| FRIDAY Ear Hinglish | MSpider3/whisper-hindi2hinglish-swift-ct2 | Apache-2.0 | keep the licence copy and upstream notices | 2026-11-27 |
| FRIDAY Ear Hindi Backup | collabora/faster-whisper-small-hindi | CC-BY-4.0 | credit the author, link the licence, say it was modified | 2026-11-27 |
| FRIDAY Ear Hindi Large | bjollans/whisper-large-v3-vaani-hindi-ct2 | Apache-2.0 | keep the licence copy and upstream notices | 2026-11-27 |
| FRIDAY Ear Hinglish Large | nikh360pro/capsbro-hinglish-ct2 | Apache-2.0 | keep the licence copy and upstream notices | 2026-11-27 |
| FRIDAY Ear Live | soniqo/Nemotron-3.5-ASR-Streaming-Multilingual-0.6B-ONNX-INT8 | NVIDIA Open Model License (pinned copy); OpenMDW-1.1 (upstream card) | keep a copy of the agreement | 2026-11-28 |
| FRIDAY Ear English | istupakov/parakeet-tdt-0.6b-v2-onnx (NVIDIA Parakeet TDT 0.6B v2, ONNX export) | CC-BY-4.0 | credit the author, link the licence, say it was modified | 2026-11-27 |
| FRIDAY Ear Swift | udgamlabs/Shruti-ONNX | Apache-2.0 | keep the licence copy and upstream notices | 2026-11-27 |
| FRIDAY Ear Quick (and its vocabulary) | moonshine-ai/moonshine, moonshine-ai/moonshine-tiny | MIT | keep the copyright and permission notice | 2026-11-27 |
| FRIDAY Ear Hinglish Pro | Oriserve/Whisper-Hindi2Hinglish-Apex (community CTranslate2 int8 conversion) | Apache-2.0 | keep the licence copy and upstream notices, say it was converted | 2026-11-28 |
| FRIDAY Punctuate Hindi | 1-800-BAD-CODE/punct_cap_seg_47_language | Apache-2.0 | keep the licence copy and upstream notices | 2026-11-27 |
| FRIDAY Voice Live | [btxev3/pocket-tts-onnx](https://huggingface.co/btxev3/pocket-tts-onnx), folder `indic-thanushttk`: the int8 ONNX export of [Pocket TTS multilingual](https://huggingface.co/Thanushttk/pocket-tts-multilingual) by Thanushttk, a fine-tune of [Pocket TTS](https://huggingface.co/kyutai/pocket-tts) by Kyutai with its Mimi codec | [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) | credit all three makers, link the licence, say it was modified (fine-tuned and converted). Kyutai's terms: no voice is copied without the person's consent | 2026-12-26 |
| The voices in `kernel/voices` | Made for FRIDAY from written descriptions with [openbmb/VoxCPM2](https://huggingface.co/openbmb/VoxCPM2); calm and cheerful from lines the FRIDAY voice spoke. No recording of a real person | model Apache-2.0 | say what they were made with | 2026-12-26 |
| FRIDAY Voice Designer (optional) | [openbmb/VoxCPM2](https://huggingface.co/openbmb/VoxCPM2) and the `voxcpm` package, with PyTorch, on demand in an environment of their own | Apache-2.0 | keep the licence copy and upstream notices | 2026-12-26 |
| FRIDAY Voice | Supertone/supertonic-3 (upstream archived 2026-09-09, no more fixes) | OpenRAIL-M weights, MIT code | pass the use limits to every recipient, keep the licence | 2026-11-27 |
| FRIDAY Voice Lite | sulabhkatiyar/indic-tiny-tts-hindi | CC-BY-4.0 (vocoder MIT) | credit the author and the training dataset, link the licence | 2026-11-27 |
| FRIDAY Denoise | Ceva-IP/DPDFNet | Apache-2.0 | keep the licence copy and upstream notices | 2026-11-27 |
| FRIDAY Denoise Lite | OpenVoiceOS-Model-Exports/gtcrn (old names TigreGotico/audiosronnx-gtcrn, AudioSRonnx/gtcrn, redirect) | MIT | keep the copyright and permission notice | 2026-12-13 |
| FRIDAY Speaker | [Wespeaker/wespeaker-ecapa-tdnn512-LM](https://huggingface.co/Wespeaker/wespeaker-ecapa-tdnn512-LM) (WeSpeaker, ECAPA-TDNN512-LM trained on VoxCeleb), used unchanged | CC-BY-4.0 | credit the author, link the licence, say whether it was modified | 2026-12-26 |
| FRIDAY Listen Gate | snakers4/silero-vad (official release) | MIT | keep the copyright and permission notice | 2026-11-27 |
| FRIDAY Turn | pipecat-ai/smart-turn-v3 | BSD-2-Clause | keep the copyright notice and conditions | 2026-11-27 |
| Lekhani Hindi data | udgamlabs/Lekhani | Apache-2.0 | keep the licence copy and upstream notices | 2026-12-04 |
| FRIDAY Core | ggml-org/gemma-4-E4B-it-GGUF (Gemma 4 E4B) | Apache-2.0 | keep the licence copy and upstream notices | 2026-11-27 |
| FRIDAY Core Q | ggml-org/Qwen3.5-4B-GGUF (Qwen3.5 4B) | Apache-2.0 | keep the licence copy and upstream notices | 2026-11-27 |
| FRIDAY Recall embedder | ggml-org/bge-m3-Q8_0-GGUF (BAAI bge-m3) | MIT | keep the copyright and permission notice | 2026-11-27 |

The Core and Recall rows are read from `config/friday-core.json`. The Listen Gate and Turn files are fetched by `electron/voice-weights.cjs` with their own hashes.

## 15. The workers, readiness and repair

### Two long-lived workers

`electron/voice-worker.cjs` owns the Python child of the ear (`kernel/stt.py --serve`) and of the voice (`kernel/voice_runtime.py --serve`): one JSON line a request, one start at a time, a soft timeout means slow, a hard one stops the process tree. Three crashes in 60 s open a breaker for 5 minutes, then one try. Paths are scrubbed from every error. Both stop with the app.

- **Order of the warm-up:** ear, her voice, chat model; on a small PC one after the other (boot stages "Preparing speech recognition" and "Preparing FRIDAY Voice").
- **A clip is not lost** to a busy, restarting or broken worker: the same clip is tried again, for up to 10 s while it restarts, and a reading that goes quiet on a loaded worker is given up after 60 s.
- **The ear stays loaded in live Auto**, through high memory pressure; only critical frees it (`voiceEngineIdleMs` in `electron/model-residency.cjs`). Elsewhere the worker drops its model after 10 idle minutes and the next turn loads it. Memory pressure is high under 15 % free and critical under 7 %; under pressure an automatic big model is refused (`low-memory`), the owner's own pick is not.
- **Loading.** The first load of a run may take 300 s, and up to 600 s while it shows progress; later loads 180 s; no progress for 90 s is a stall. After 30 s it is reported as "still loading". The first start waits 3 s for the plan of this PC (`<root>/runtime/voice-budget.json`). The ear books its video memory before it starts and waits 2.5 s at most for a chat model to leave; the voice warms after the ear.
- **Which size is opened:** the planned one, else the nearest installed; a size behind it is fetched only when the owner chose it. A worker that finds itself unloaded loads again. The same plan never restarts it; a changed plan does, twice a minute at most.
- **A card is blocked only for a real CUDA death:** 7 days when the CUDA libraries are the cause, 24 hours for a native fault or a second unexplained crash. A deadline, a stop or exit code 0 or 1 never blocks. The turn is read again on the CPU with a CPU size. A newer passed proof, **Retry on GPU** (`voice:retry-gpu`) or a repair that worked clears it.
- **Keep warm** (`voice.prewarm`, on): one pass after Auto opens the microphone, and the voice again at each onset, every 30 s at most. Never in Chat or Manual, muted, paused or stopped.
- **Channels:** `voice:ear-facts` gives the status without a probe or a load; `voice:verify` is a long job; `voice:budget`, `voice:restore`, `voice:repair`, `voice:repair-cancel` do what they say.

### Ready means ready

- Ready is **only** a loaded, verified faster-whisper ear. Windows speech stays degraded: it may use Microsoft's online service, reads a clip only inside a session that already runs, never in privacy or Local mode or for SENSITIVE text, and it cannot start Auto. After it comes wake-only, which invents no transcript. A cloud ear is not a rung.
- **A state that is not ready always carries a measured reason** (loading with seconds, stopped, could not load, unloaded when idle). Loading, resting and not running yet are never a fault: no red line, no repair, no spoken failure. A resting ear is warmed again three times, then reported.
- The names are plain: `Speech-to-text: faster-whisper large-v3-turbo · GPU (int8_float16)`, "loading model 12 s", "CPU because ... (since ...)".
- A speaking failure never replaces a hearing fault; it stands in the Voice diagnostics tts row.

### Fix voice

- `voice-readiness.ts` decides from the row's id, never from its text, what is a defect. Optional parts that are not installed are never one; an installed part that fails its pin or does not open is.
- **The check is read-only**; it downloads nothing and removes nothing. **The repair is one awaited run** (`electron/voice-repair.cjs`): speech engine, voice engine, weights (only the bad files, named, with Cancel), voice model, the ear (it waits until it listens, 120 s), the microphone in Auto only, the local service, the Windows privacy page. It ends with the check again, and the words come from that.
- `voice-heal.ts` allows three tries in ten minutes for a fault class; only completed failures count, and his own press gives a fresh budget. A pin mismatch has its own class. Speech packages are read before pip runs, and the newest version is shown, never forced.
- **The supervisor** (`voice-supervisor.ts`) pulls Auto out of a stuck state: transcribing 75 s, thinking with no turn 30 s, speaking without sound 45 s, starting 45 s, speech detected 90 s, waking 120 s, error 120 s; once a minute, said after three stalls. It drops the playback, not only the label, and says Listening only when the microphone is open. It ticks on the microphone's own beat.
- **The silent self-test** sends her own voice's sound straight to the live ear: no speaker, no microphone. Level 0.5 is required, 0.05 and 0.008 are advice. It proves the voice and the running ear, not the room.
- Buttons appear only when they can act. `EarFaultPanel` has Retry, Cancel download and "Use another installed size now".
- Setup and Doctor treat a missing voice part as a notice, never a stop. Doctor's Hindi and Hinglish lines only warn, so SETUP PASS does not prove Hindi speech (`scripts/voice-smoke.cjs`; `FRIDAY_VOICE_SMOKE_LANGS=0` skips them).

## 16. Voice privacy and the owner's own voice

**No raw audio is saved by default.** `electron/voice-privacy.cjs` knows every place that can hold voice data:

- enrolment samples, `<root>/preferences/voice-enrollment` (plain WAV, so he can play and delete them), and the encrypted profile, which also holds numbers of FRIDAY's own voices and, when he allows it, of turns it learned from;
- the last spoken clips, only with "Keep my spoken clips for diagnostics" (`voice.keepUtteranceWavs`, off; 1 to 90 days, default 7), in `<root>/debug/reports/utterances`;
- the hearing log, `<root>/debug/reports/voice-hearing.jsonl` (words, not audio), the caches of spoken replies, and the voices of her library that were made from his own voice;
- the consent record, `<root>/preferences/voice-privacy/consent.json` (a time and a notice number).

A sample or a voiceprint needs the consent record. **Delete voice data** and **Delete my voice data** do the same: they remove all of the above, also raw clips a crash left behind, and the record; they never follow a link out of their folders, and name what stayed. A profile that is still being built when he forgets it does not come back. The kernel's read tools refuse all these files (`kernel/file_tools.py`). "Keep speech on this PC" also stops the questions to a cloud model about which models fit.

**My voice** (Settings > Voice; `OwnVoiceGuide.tsx`, `VoiceEnrollment.tsx`, `voice-enroll-recorder.ts`, `kernel/voice_enroll.py`): after his consent, 11 lines one after the other, 12 s each at most, 16 kHz mono; each stops by itself after 1.2 s of silence. A thin, quiet or clipped one is refused with the reason. The other lines stand under All recordings. From them:

- a **voiceprint** of FRIDAY Speaker. Every line is then **owner, other, herself or unsure**. His own line is measured from his held-out recordings (0.38 to 0.50 cosine; Relaxed and Strict move it by 0.07); other is under 0.30, or under 0.22 for less than 1.2 s of voice. Without the model file a basic check stands in, and the page says so. A profile of an older FRIDAY is rebuilt by itself once the file and the recordings are there. Rebuild it after changing the microphone.
- **herself:** three lines of each of her voices teach it her sound, so her echo is never taken for him.
- Measured on 22 speakers of clean read speech (none of them speaks Hindi): after 1 s of voice he was known in 99.0 % and a stranger taken for him in 0.1 %; after 2 s 100 % and 0.32 %. A room and a microphone will be worse. It is a convenience, **not a lock**: a recording or a clone of his voice passes every such check, so it never approves anything.
- a **personal wake template**, used only when every held-out take passes and none of his other sentences matches;
- one speaker centroid for the room score, kept in `safeStorage`, read only by the main process.

| Switch | Default | Effect |
| --- | --- | --- |
| Recognise my voice | on | A clearly different voice cannot run or approve a command that needs confirmation. A match never approves |
| Only answer my voice | off | Another and an unsure voice are ignored, a line without a score counts as unsure; let through are a very short line with her name and lines within 60 s of a clear one of his. "Aapki awaaz pakki nahi hui, dobara boliye." stands on the screen. A stop is always heard. It needs a saved voice |
| When somebody else speaks to her | silent | With the switch above: silent, or one polite line a minute to somebody who called her by name |
| Learn my voice from our talks | off | Turns that are clearly his add numbers, never sound, 20 at most |
| Wake on my own recordings | on | A line of 3 words or fewer that matches the template wakes her |
| Words and names to expect | empty | Hints for the ear, kept on this PC |

**A guest gets an answer and nothing of his.** With a saved voice, a line from another voice never enters the Brain (`voice-engine/guest-turn.ts`): a separate call answers it that is given no memory, history, file, screen or tool, and nothing of it is kept or learned.

**A voice she speaks with, made from his own recording,** is a voice of the library (section 8, His own voices) with its own consent. The older clone gate (`clone_plan` in `kernel/voice_enroll.py`, `grantCloneConsent`, folder `<root>/models/voice-tuned`) has no screen; Delete voice data still clears it.

**Voice tuning trainer** (`kernel/finetune_voice.py`, off). It tunes a local Whisper checkpoint on recordings he agreed to one by one, on this PC. It needs `brain.learn.adapters` and `brain.learn.voice`, 8 training clips, 5 held-out clips and 30 held-out words. The result is kept only when the held-out error did not rise, promoted only when it fell, and the base ear is never touched. `kernel/voice_merge.py` checks licence, architecture and hashes of any imported ear. No route loads a tuned ear yet.

## 17. Speed: stages and budget

`StageClock` in `voice-engine/latency-monitor.ts` stamps each stage of a turn; Voice diagnostics shows the percentiles, and "off" or "not measured" instead of an invented figure. The 800 ms budget is only the verdict line there, never a deadline.

- Hearing has its own clocks, so a new voice onset does not wipe the reply's. "Spoken" is marked by turn id at the first real sample. `micSpeechEnd` is an estimate (confirm time minus the hold). An audible stop is the stop asked of the player, not measured at the speaker.
- Main figures: `endToFirstAudible`, `finalToFirstAudible`, `brainTokenToFirstAudible`, `wakeToFirstSound`.

| Stage | Today | Target (a hypothesis) |
| --- | --- | --- |
| End of turn | 280 ms after a sure score or a whole line, else 420 to 700 ms | 200 to 250 ms with overlap |
| Recognition | one decode after the hold, or the early read | 150 to 300 ms |
| Brain | warm model, its head read ahead; a draft may start before the final | draft before the final |
| First clause | 4 to 8 words or a comma | the same |
| Speech | streamed; first sound mostly 60 to 235 ms on Linux | first chunk within 150 ms |
| Whole turn | unmeasured on his PC | first sound within 1000 ms at the median |

The cost of FRIDAY's own code, with every device faked (`core/__tests__/voice-software-latency.test.ts`): a stop settles in 0.014 ms at the median, a new line reaches the player in 1.2 ms.

**The whole loop, measured** with `npm run voice:loop` (Linux, 4 cores, no card, a stand-in brain with its first word after 0.4 s, synthetic voices), one complete run on 2026-12-27: all 15 scenarios passed. End of his speech to her first sound 1.91 s typical, 3.24 s slow, where the first sound may be the instant acknowledgement; end of turn 420 ms, final words 734 ms, first byte of the voice 129 ms. 31 of 38 lines at the desk and 4 of 7 in a bad room had the wanted words, word error 15 %. The machine did other work in the first minutes, so the times are on the slow side.

**The Test** (Settings > Voice, Models > Voice, Doctor > Checks) runs speaking, hearing and thinking through the lanes a real turn takes, without a microphone and without a sound. A part of this PC runs twice (first and warm), a cloud part once and only after a yes that names what goes to which model, also in Auto. It names the slow part with one press that repairs it (targets: hearing 400, thinking 600, speaking 300 ms) and keeps the last five results.

Instant acknowledgement, live words and the early draft are on since `voice.defaultsRev` 2, once for existing installs too. Live wake, the barge-in ladder and the turn engine stay off or in shadow until his own numbers are read.

## 18. Commands, tests and checks on the PC

| Command | What it does |
| --- | --- |
| `npm run voice:stack` | Every runner, model, package, router, gate and connection, from the files; exit 1 on a gap |
| `npm run voice:check` | `kernel/voice_runtime.py --check` |
| `npm run voice:install` | Fetches the voice models this PC's profile carries (`--dry-run` only prints) |
| `npm run voice:eval` | Word and character error on a frozen held-out set; refuses a number the manifest does not back |
| `npm run voice:loop` | The whole loop without a microphone: starts the real app on a throwaway folder that only links to the models, speaks synthetic lines into the page and measures the sound that comes out. 15 scenarios: cold, lines, follow, hands-free, interrupt, talkover, echo, quiet, ear-crash, voice-crash, brain-crash, no-model, full-memory, cloud, slow-brain (`--only`, `--brain ollama`, `--ear`, `--out`; `node scripts/voice-loop-proof.cjs list`). Exit 1 names the scenario that failed. It proves nothing about a real room, the browser's echo removal, Windows or a card, and no test runs it |
| `npm run voice:bench` | Engines side by side on his recordings, and `stt-stream` for the streaming ear; exit 2 refused, 3 no data |
| `npm run voice:readiness` | Training levels 1 to 3 as PASS, PARTIAL or UNVERIFIED |
| `python kernel/ears_eval.py --owner` | Gate, onset, premature cuts, false turns an hour; `--denoise-ab` compares the cleaners |
| `python kernel/tts_eval.py sweep` | Ranks voice recipes and writes clips to listen to |
| `python scripts/wake-soak-eval.py` | Scores a wake bed: 6 hours, 60 positives, 0.5 false accepts an hour, 5 % missed at most |
| `node scripts/voice-hardware-validate.cjs plan` | The scripted hardware check (`init`, `score-stt`, `soak`, `check`) of `config/voice-hardware-validation.json`; VERIFIED only for a complete report from the installed Windows app |

His recordings stay in `<root>/voice-eval` and are never committed.

**Where the tests are.** `npm run where -- <file>` names the tests of a file. The main groups in `core/__tests__/`:

| Subject | Tests |
| --- | --- |
| The whole Auto controller driven with heard lines | `voice-auto-flow.test.ts`, `voice-round6.test.ts` to `voice-round8.test.ts`, `voice-offline-turn.test.ts`, `voice-lifecycle-faults.test.ts` |
| Ears, plan, worker | `stt-every-pc-kind.test.ts`, `stt-idle-reload.test.ts`, `stt-cuda-block.test.ts`, `stt-one-plan.test.ts`, `ear-loading-not-error.test.ts` |
| Cloud gates | `voice-cloud.test.ts`, `voice-mode.test.ts`, `stt-cloud-ear-safety.test.ts`, `voice-mode-auto-cloud-fill.test.ts`, `realtime-gate-free.test.ts`, `live-conversation.test.ts` |
| Speaking | `voice-first-sound.test.ts`, `voice-cancellation.test.ts`, `voice-identity.test.ts`, `voice-spoken-cap.test.ts`, `voice-delivery-tags.test.ts` |
| Interruption and echo | `voice-barge-gate-live.test.ts`, `voice-aec-room.test.ts`, `voice-echo-all-mode.test.ts` |
| The hearing loop, whole lines, one speaking phase | `voice-loop-sim.test.ts`, `voice-whole-lines.test.ts`, `voice-reply-phase.test.ts` |
| Words with the sound, Sunao, Live talk | `speech-rows.test.ts`, `voice-caption-sound.test.ts`, `sunao-button.test.ts`, `live-conversation-e2e.test.ts` |
| Her voices, his voices, guests, the Test | `voice-live-stream.test.ts`, `own-voices.test.ts`, `voice-designer.test.ts`, `voice-guest-turn.test.ts`, `voice-turn-test.test.ts` |
| Repair and truth | `voice-readiness.test.ts`, `voice-no-silent-failure.test.ts`, `voice-ear-explained.test.ts`, `voice-honest-status.test.ts` |
| Kernel (`kernel/tests/`) | `test_stt_ear_routing.py`, `test_stt_vram_guard.py`, `test_friday_runtime.py`, `test_runtime_single_door.py`, `test_wake_training.py`, `test_hinglish_frontend_twin.py`, `test_tts_pocket.py`, `test_voice_enroll.py`, `test_own_whisper.py`, `test_spoken_turn.py` |

**Hardware checklist (only his PC can do these)**

| Check | How | Where to read it |
| --- | --- | --- |
| Echo is not taken for a command | Let her talk a minute on speakers without speaking | The captions stay free of her own words |
| Speak while she speaks | "ruk jao" in the middle of a sentence | She stops within about 300 ms (a target) |
| Long session | Auto for 30 minutes | Voice diagnostics soak record; dropped frames, memory |
| My voice | Record, build, Test; then "Try with somebody else" | His line reads as owner, theirs does not |
| Another person says yes | Ask for a deletion, let somebody else say yes, then say it himself | Theirs is refused, his runs it. Note how short a "haan" is still scored |
| Stop everything | While she listens, and while she speaks; then Resume | The microphone light goes off, the voice stops at once |
| Her voice | One answer in each mood, and one with an abbreviation such as PDF | His ears: is it still the voice he chose, and are the letters clear |
| Unplug the microphone | Pull it, plug it back | She reopens it, or says why not |
| Hindi voice and numbers | A reply with ₹1,50,000 and 25/01/2026 | His ears; fix a word in the pronunciation list |
| Speech models | Settings > Voice > "Which speech model hears you best", with his recordings | Word error for each size |
| GPU | Voice diagnostics with Auto on | `GPU speech`, the model, the device, the load time |
| Cloud lanes | A key, the provider allowed, one try each | "heard by", "answered by", the ledger |
| Sarvam streaming | Captions on, then streamed speech | Words while he speaks; first-chunk time |
| Windows build | [INSTALL.md](../INSTALL.md) | The packaged audio worklet, tray, hotkey |

## 19. Research decisions

ADOPT is in FRIDAY. ADAPT is the idea, used inside a module of ours or kept for later. REJECT is not added. The date is the day the page was read; "plan" marks a line of the 2026-12 research plan whose page was not fetched again, so it is unverified. Vendor numbers are leads. No new dependency came from a line that does not say so.

### Ears

| Subject and source | Date | Decision | Reason |
| --- | --- | --- | --- |
| [IndicConformer Hindi int8 ONNX](https://huggingface.co/OpenVoiceOS-Model-Exports/ai4bharat-indicconformer-hi-onnx) | 2026-11-22, 12-13 | ADOPT | MIT, 138 MB, no torch; on 6 clean synthetic lines word error 0.045 against 0.59 for Whisper small. AI4Bharat's own repository needs a NeMo fork: REJECT that road |
| [onnx-asr 0.12.0](https://pypi.org/project/onnx-asr/) | 2026-11-22 | ADOPT | MIT, needs only numpy and onnxruntime; our own runner `kernel/nemo_ear.py` is beside it |
| [IndicConformer 600M](https://huggingface.co/ai4bharat/indic-conformer-600m-multilingual), Indic-Transcribe, IndicWhisper | 2026-11-22, plan | REJECT | Gated (HTTP 401), so no unattended download; look again if the owner adds a token |
| [Swift CT2](https://huggingface.co/MSpider3/whisper-hindi2hinglish-swift-ct2) as Ear Hinglish | 2026-11-22 | ADAPT, optional | 78 MB, Roman output, decode language `en`; only the Roman road uses it |
| [Apex](https://huggingface.co/Oriserve/Whisper-Hindi2Hinglish-Apex) as Ear Hinglish Pro | 2026-11-27, plan | ADOPT, first for Roman Hinglish | On 50 code-mixed clips word error 29.1 against 81.4 for turbo, but 10.5 against 4.4 on English and 30.3 against 26.6 on Hindi, so never the default script. Its card replaces [Prime](https://huggingface.co/Oriserve/Whisper-Hindi2Hinglish-Prime) (REJECT) |
| [Collabora small Hindi](https://huggingface.co/collabora/faster-whisper-small-hindi) as Hindi Backup | 2026-11-22 | ADOPT, optional | Runs on the shipped engine; stands in only when the Hindi ear is missing |
| [Trelis Hinglish preview](https://huggingface.co/Trelis/whisper-hinglish-preview) | 2026-11-26 | ADAPT, opt-in, GPU | One line in two scripts; word error 22.4 % on 40 clips against 68.8 % for small, with contamination possible. The security review was PASS WITH CONCERNS, findings fixed |
| [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) | 2026-11-22 | REJECT for Hindi | 25 European languages; v2 stays the English ear |
| [Moonshine v2](https://arxiv.org/html/2602.12241) | 2026-11-08 | ADAPT, English only | Small and fast, no Hindi. Its file set follows `moonshine-voice` |
| [Nemotron 3.5 streaming ONNX int8](https://huggingface.co/soniqo/Nemotron-3.5-ASR-Streaming-Multilingual-0.6B-ONNX-INT8) | 2026-11-26, 11-28 | ADOPT, streaming ear | The only streaming model found with Hindi and English that runs on a CPU. The pinned copy carries the NVIDIA Open Model License, the upstream card has moved to OpenMDW-1.1; both recorded, neither is non-commercial or copyleft |
| [Whisper streaming, LocalAgreement-2](https://github.com/ufal/whisper_streaming), [paper](https://arxiv.org/html/2307.14743), WhisperLiveKit | 2026-11-23 | ADAPT | The policy only, without torch |
| [large-v3-turbo](https://github.com/SYSTRAN/faster-whisper/blob/master/faster_whisper/utils.py), an [Indic study](https://arxiv.org/pdf/2606.09335) | 2026-11-08, 12-27 | ADOPT on a card from 11 GB | MIT; below that the card belongs to the brain. No public Hinglish number, so his recordings decide any other default |
| [RealtimeSTT](https://github.com/KoljaB/RealtimeSTT), [Home Assistant Assist](https://developers.home-assistant.io/docs/core/entity/assist-satellite) | 2026-11-08 | ADAPT, nothing new | The same parts exist here; a false wake there is why a live wake covers one line for 8 seconds |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) | 2026-11-23 | ADAPT, a separate fallback | The same weights, so Hindi is no better at equal size |
| faster-whisper `hotwords`, `hallucination_silence_threshold`, `multilingual` | 2026-11-22 | ADOPT, ADAPT, ADAPT off | Free when the list is empty; needs word timings, off; untested on his speech, off |
| Whisper with the language left open for Hinglish (own run, 45 clips) | 2026-12-27 | REJECT | 45.4 errors in a hundred words against 27.6 locked to Hindi |
| Merging ears (linear, task arithmetic, TIES, DARE) | 2026-11-27 | REJECT | Every merge was 5.6 to 38.2 points worse than the best single ear. A merge is adopted only within 1 point on every language |
| [Whisper hallucination study](https://arxiv.org/html/2501.11378v1), [decode gates](https://github.com/openai/whisper/blob/main/whisper/transcribe.py) | 2026-11-26 | ADOPT | A voice gate first, then thresholds, a phrase list last |
| Qwen3-ASR, Voxtral Mini Realtime | 2026-11-28, 12-06 | ADAPT later | Need a Hindi and Hinglish measurement on our fixtures; Voxtral is bound to a GPU |
| Language told by script and the Roman-Hindi word list; fastText lid218, speechbrain | 2026-11-23 | ADOPT; REJECT | fastText is CC BY-NC and reads text only; speechbrain needs torch |
| indic-lekhan and Hindi-Hinglish zipformer, distil-whisper, SenseVoice, Vosk Hindi, Shunya, AssemblyAI, Cartesia, Gnani ears | 2026-11-23, plan | REJECT | No runner without torch or sherpa-onnx, English only, no Hindi evidence, or an unclear licence or price |
| Hinglish measure [PIER](https://arxiv.org/abs/2501.09512), Fleurs Hindi as the unattended set | 2026-11-28 | ADAPT, ADOPT, not built | A better number for code-switching; Fleurs needs no token. Kathbath and Vistaar only with his token |

### Gate, turn, wake, speaker, noise, echo

| Subject and source | Date | Decision | Reason |
| --- | --- | --- | --- |
| [Silero VAD](https://github.com/snakers4/silero-vad) | 2026-11-26, 12-06 | ADOPT | MIT, 2.3 MB, no torch; the newest release is read at run time and held to its digest |
| TEN VAD, TEN turn, LiveKit text turn model, AST, Demucs, Krisp | 2026-11-26, 11-28 | REJECT | Too large, extra licence conditions, or cloud |
| [Smart Turn v3.2](https://huggingface.co/pipecat-ai/smart-turn-v3) | 2026-11-26 | ADOPT | BSD-2, 8.7 MB, Hindi among 23 languages |
| [Deepgram Flux eager end of turn](https://developers.deepgram.com/docs/flux/voice-agent-eager-eot), [LiveKit turn tuning](https://docs.livekit.io/agents/logic/turns/tuning/) | 2026-11-23 | ADAPT | Early work that is cancelled when speech resumes and adopted when equal; on this PC only by default, because it costs 50 to 70 % more calls. REJECT killing the worker to cancel, or a second worker |
| [AssemblyAI turn detection](https://www.assemblyai.com/docs/speech-to-text/universal-streaming/turn-detection), [ElevenLabs eagerness](https://elevenlabs.io/docs/conversational-ai/customization/conversation-flow), [OpenAI realtime VAD](https://developers.openai.com/api/docs/guides/realtime-vad) | 2026-11-26 | ADAPT | One turn id with full partials, three presets, played milliseconds |
| [LiveKit adaptive interruption](https://docs.livekit.io/agents/logic/turns/adaptive-interruption-handling/), [Pipecat interruptions](https://docs.pipecat.ai/pipecat/fundamentals/interruptions) | 2026-11-07 | ADAPT | Nods and noise resume, tasks go on. No trained classifier: no real data yet |
| [Follow-up from the words](https://arxiv.org/abs/2411.00023), [Amazon](https://www.amazon.science/blog/how-alexa-knows-when-youre-talking-to-her) | 2026-10-26 | ADAPT | `followUpFits` reads the words and the earlier line; no second model |
| [openWakeWord](https://github.com/dscripka/openWakeWord) | 2026-11-08, 12-06 | ADAPT the method, REJECT its models | Pretrained models are CC BY-NC-SA and English. The release lists no digest; the Hugging Face copy `harvestsu/openwakeword-onnx` is not the publisher and is never trusted for one |
| Porcupine, Kyutai DSM, NeMo cache-aware | 2026-11-23 | REJECT | A vendor key, no Hindi, torch |
| [WeSpeaker ECAPA-TDNN512-LM](https://huggingface.co/Wespeaker/wespeaker-ecapa-tdnn512-LM), [Personal VAD](https://arxiv.org/abs/1908.04284) | 2026-12-26, 11-26 | ADOPT, ADAPT | From its own publisher; 22 ms of processor time for 2 s of speech against 678 ms for the int8 [ResNet34](https://huggingface.co/onnx-community/wespeaker-voxceleb-resnet34-LM) it replaces, and fewer strangers pass. [CAM++](https://huggingface.co/Wespeaker/wespeaker-voxceleb-campplus-LM) (42 to 46 ms) is the alternative. ReDimNet2-B0: REJECT (no ONNX file, no stated licence of the weights) |
| [DPDFNet](https://huggingface.co/Ceva-IP/DPDFNet), [GTCRN](https://github.com/Xiaobin-Rong/gtcrn) | 2026-11-26, 12-18 | ADOPT | Small streaming cleaners on onnxruntime; real-time factor 0.16 and 0.06 on Linux |
| RNNoise (`pyrnnoise`), [DeepFilterNet](https://github.com/Rikorose/DeepFilterNet) | 2026-12-18 | REJECT | Double the two above; a stored `rnnoise` reads as `gtcrn` |
| `echoCancellation: "all"`: [intent to ship](https://groups.google.com/a/chromium.org/g/blink-dev/c/x5nfoaUAUWY), [MDN](https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/echoCancellation), [Electron 45](https://electronjs.org/blog/electron-45-0) | 2026-12-18 | ADOPT | Chromium 141 and later; ask, fall back, read the answer |
| [Chromium's native Windows canceller](https://developer.chrome.com/blog/more-native-echo-cancellation), [Windows AEC filter](https://learn.microsoft.com/windows-hardware/drivers/audio/aec-system-filter), [loopback capture](https://electronjs.org/docs/latest/api/desktop-capturer) | 2026-12-18 | REJECT for now | "Not promising"; a single secondary source; a screen-share permission |
| [pyaec](https://pypi.org/project/pyaec/), `aec-audio-processing` 1.0.1 | 2026-11-22, 11-28 | ADOPT, optional | Repository MIT and BSD; the pyaec wheel has no licence field. No Python 3.14 wheel for the second |
| WebRTC audio module as a native binding | 2026-11-07 | REJECT for now | No maintained Node or Electron binding |
| A changed default for browser noise suppression or gain | 2026-12-18 | REJECT | No measured gain for recognition was found |
| Electron `getMediaAccessStatus`, [Firefox bug 1752163](https://bugzilla.mozilla.org/show_bug.cgi?id=1752163) | 2026-12-18 | ADOPT, ADAPT | One input, never the whole truth; a silent live stream is detected instead |

### Voices

| Subject and source | Date | Decision | Reason |
| --- | --- | --- | --- |
| [Pocket TTS multilingual](https://huggingface.co/Thanushttk/pocket-tts-multilingual) as [int8 ONNX](https://huggingface.co/btxev3/pocket-tts-onnx) | 2026-12-26 | ADOPT, first voice | Streams on a processor, reads Hinglish in one breath, needs no torch, CC-BY-4.0. The torch package and [Kyutai's native program](https://github.com/kyutai-labs/pocket-tts): REJECT (slower here, no word times). The [GGUF copy](https://huggingface.co/codebucketsolutions/pocket-tts-multilingual-GGUF): ADAPT as a second source, not wired |
| [VoxCPM2](https://huggingface.co/openbmb/VoxCPM2) | 2026-12-26 | ADOPT, optional | Makes a voice from a description, Apache-2.0. Too large and slow to speak live, so only the designer uses it |
| [Supertonic 3](https://huggingface.co/Supertone/supertonic-3) | 2026-11-22 | ADOPT, second voice | 31 languages with Hindi, ONNX, no phonemiser. [Archived upstream](https://github.com/supertone-oss-archive/supertonic); OpenRAIL-M use limits |
| [Kokoro 82M](https://huggingface.co/hexgrad/Kokoro-82M) | 2026-11-26, 12-18 | ADAPT the voice blending; REJECT as an install | No runner that gives audio here; Hindi voices graded low. sherpa-onnx (Apache-2.0, 2.0.4) stays installed for it by decision D-2 |
| [indic-tiny-tts-hindi](https://huggingface.co/sulabhkatiyar/indic-tiny-tts-hindi) | 2026-11-22 | ADOPT as Voice Lite; REJECT its lexicon | Real-time factor 0.08 to 0.13; its licence does not cover the word data, so ours is written by hand |
| [Piper](https://github.com/OHF-Voice/piper1-gpl) Hindi, [MMS-TTS](https://huggingface.co/facebook/mms-tts-hin), Voxtral TTS | 2026-11-26, 12-13 | REJECT | Non-commercial voices; the maintained Piper package is GPL |
| Indic Parler-TTS, [IndicF5](https://huggingface.co/ai4bharat/IndicF5), Orpheus, Qwen3-TTS, [Chatterbox](https://huggingface.co/onnx-community/chatterbox-multilingual-ONNX) | 2026-11-23, 12-06 | REJECT for now | Torch, too heavy for a CPU, or no Hindi; Chatterbox clones from a reference clip |
| [Indus Pocket TTS](https://huggingface.co/Indus-Labs/indus-pocket-tts) | 2026-11-26 | REJECT for now | Torch, one real speaker's voice, terms that conflict with our rules |
| Voice cloning in the cloud, Supertonic Voice Builder, a default voice conversion | 2026-12-13, 12-15 | REJECT | Uploads his voice, or copies a person |
| int8 graphs of the voice and the streaming ear (`kernel/voice_derive.py`) | 2026-11-27 | REJECT for now | Speed gain below the 25 % bar; the text and duration pair passes and waits for his ears |
| Equaliser, compressor and de-esser in our own numpy; `pyworld` | 2026-11-26 | ADOPT; REJECT | Our chain needs no package; `pyworld` is a native wheel that may fail on Windows |
| First audio before the clause ends, for Supertonic | 2026-12 | REJECT | 11 % at best, and read-back got worse. The live voice streams by design |
| [punct_cap_seg 47](https://huggingface.co/1-800-BAD-CODE/punct_cap_seg_47_language) with `sentencepiece` 0.2.3 | 2026-11-22 | ADOPT, optional | Hindi punctuation without torch (Apache-2.0, 1.7 MB wheel, not bundled) |
| [misaki](https://github.com/hexgrad/misaki), [IndicXlit](https://github.com/AI4Bharat/IndicXlit) | 2026-11-26 | ADAPT the ideas | No Hindi; 55 to 61 % right. Our lexicon and rules won |
| Clause flush, cut at what was heard, reading the backlog ([ElevenLabs](https://elevenlabs.io/docs/models), [Cartesia](https://docs.cartesia.ai/build-with-cartesia/tts-models/latest)) | 2026-11-26 | ADAPT the idea | Their voices are cloud |
| Token streaming into speech ([Pipecat](https://docs.pipecat.ai/pipecat/learn/text-to-speech)); keep-warm | 2026-12-20 | REJECT; ADOPT | Whole clauses sound better; a cold model is the main cost |
| One fixed tool list in every spoken turn; tools called by a line of text (own run, `qwen3.5:2b`, 3 to 6 requests each) | 2026-12-27 | REJECT | The fixed tool was called for "tum kaisi ho", and with text the answers were invented. ADOPT real definitions only for a tool the router named |
| Swara and Neerja delivery ([Microsoft](https://learn.microsoft.com/en-us/answers/questions/5729867/pronunciation-issue-when-generating-audio-from-ssm)) | 2026-11-17 | ADAPT | They infer their own intonation; small changes sound better |

### Cloud and training

| Subject and source | Date | Decision | Reason |
| --- | --- | --- | --- |
| Node's WebSocket with headers | 2026-11-07 | ADOPT | No new dependency |
| [OpenAI Realtime](https://developers.openai.com/api/docs/guides/realtime-conversations), openai-node source | 2026-11-08 | ADOPT | 60-minute limit, truncate by milliseconds; the beta header only for a preview model |
| [OpenAI speech to text](https://developers.openai.com/api/docs/guides/speech-to-text), [deprecations](https://developers.openai.com/api/docs/deprecations) | 2026-12-16, 12-18 | ADAPT | Ids are read at run time. OpenAI as a speaker: REJECT (tuned for English, paid) |
| [Groq](https://console.groq.com/docs/speech-to-text), [OpenRouter](https://openrouter.ai/docs/features/multimodal/audio) ears | 2026-12-20 | ADOPT, ADAPT | Paid gate: no free-plan proof |
| [Gemini speech](https://ai.google.dev/gemini-api/docs/speech-generation), [Live sessions](https://ai.google.dev/gemini-api/docs/live-session), googleapis/js-genai | 2026-11-07, 12-26 | ADOPT | Free per model on proof ([pricing](https://aistudio.google.com/docs/pricing), [transcribe-live](https://aistudio.google.com/docs/models/gemini-transcribe-live-1), [Live](https://aistudio.google.com/docs/live-api/capabilities)); Live only in Auto. It replaces the REJECT of a Gemini ear of 2026-12-16 |
| [LiveKit](https://docs.livekit.io/agents/multimodality/text.md) as a runtime | 2026-12-26 | REJECT | A media server and an agent worker for many users; on one PC the sound takes a longer way to the same Gemini |
| OpenAI gpt-live | 2026-12-26 | ADAPT later | Paid, another address and adapter |
| [Azure text to speech](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-text-to-speech); [short-audio ear](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-speech-to-text-short) | 2026-11-07, 12-16 | ADOPT; ADAPT, not built | The ear needs a resource name, a language each time and 16 kHz mono |
| Sarvam [models](https://docs.sarvam.ai/api-reference-docs/getting-started/models), [speech to text](https://docs.sarvam.ai/api-reference-docs/speech-to-text/transcribe), [text to speech](https://docs.sarvam.ai/api-reference-docs/text-to-speech/convert), [streaming ear](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/realtime-streaming), [streaming voice](https://docs.sarvam.ai/api-reference/text-to-speech/stream) | 2026-11-08, 12-13 | ADOPT, paid gate | Hinglish `codemix`. `config.update` and `ping` shapes are not on the page |
| Google Chirp 3 HD, ElevenLabs, Deepgram, Cloudflare | plan | ADAPT, hidden | No proof of a free allowance. Deepgram's and Cloudflare's voices have no Hindi: REJECT |
| Every clip to the cloud first with no local safety net; billed probes of a lane | 2026-12-12, 12-15 | REJECT | One failed call would leave him without a voice |
| [PEFT LoRA](https://huggingface.co/docs/peft/main/en/package_reference/lora), [CTranslate2 converter](https://opennmt.net/CTranslate2/guides/transformers.html) | 2026-12-05 | ADOPT, ADAPT | Small adapter, merged; our own numpy converter. Hosted fine-tuning: REJECT |
| `onnx` 1.23.2 (Apache-2.0) | 2026-11-27 | ADOPT for the derive tool only | Installed on demand, not in the requirements |
| [Picovoice on failure modes](https://picovoice.ai/guide/voice-agents/common-failure-modes/) | 2026-11-09 | ADOPT | State in code, never a silent failure, hand over with context |
| GPU wheels from [PyPI JSON](https://pypi.org/pypi/onnxruntime-gpu/json), [CUDA provider requirements](https://onnxruntime.ai/docs/execution-providers/CUDA-ExecutionProvider.html) | 2026-12-06 | ADOPT | Read at install time with SHA-256; the newest version that has a Windows wheel. An unhashed install only as the announced fallback when PyPI cannot be read |
| DirectML for AMD and Intel; Vulkan in llama.cpp; Windows ML, OpenVINO | 2026-12-12, plan | ADAPT; REJECT for now | `kernel/ort_providers.py` can choose DirectML, unproven until such a card runs it; the others need a measured card |
| `nvidia-smi` as the memory reader; an NVML package | 2026-12-13 | ADOPT; REJECT | One reader already exists |

## 20. Not built, and owner decisions

What is open in voice, what is not built, and what waits for the owner's word stand in one place: [FRIDAY_STATE.md](../FRIDAY_STATE.md), under [Known gaps](../FRIDAY_STATE.md#voice-listening-speaking-and-language), [Next priorities](../FRIDAY_STATE.md#voice-listening-speaking-and-language-1) and [Start here](../FRIDAY_STATE.md#start-here-what-only-the-owner-can-unblock). What was refused for good is in section 19.
