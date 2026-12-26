# FRIDAY — Master Roadmap

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

This document answers: where FRIDAY is going, which models and engines fit which PC, what is still to be built and when it counts as done, and which outside models, tools and services were taken or refused and why. It is for the owner and for whoever builds the next part.

- It is a plan and a research record, not a record of finished work. What exists today is in [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md); live gaps are in [FRIDAY_STATE.md](../FRIDAY_STATE.md); the Brain has its own plan in [FRIDAY_BRAIN.md](FRIDAY_BRAIN.md). Where this document and the code differ about today, the code is right.
- **Models, licences, prices and sizes age within weeks.** Each step reads the official page again before anything is built.
- **Nothing here is measured on the owner's PC.** Every speed and memory figure is a third-party figure until the step "Measure the PC" has run there.
- How sure a line is: **read** = the page itself was opened on the given date; **claim** = a blog, a vendor or a search result; **unverified** = not found or from general knowledge. Research date 2026-11-23 unless a line says otherwise.

## Contents

- [1. The target](#1-the-target)
- [2. One contract for every engine](#2-one-contract-for-every-engine)
- [3. The hardware ladder](#3-the-hardware-ladder)
- [4. Models and engines by ability](#4-models-and-engines-by-ability)
- [5. Cloud services](#5-cloud-services)
- [6. What is still to come](#6-what-is-still-to-come)
- [7. Risks and unknowns](#7-risks-and-unknowns)
- [8. Decisions of the owner](#8-decisions-of-the-owner)
- [9. Research decisions](#9-research-decisions)

## 1. The target

FRIDAY is the owner's own private assistant: **one Brain that feels like one model**. She listens, understands, thinks, researches, writes code, works the PC and websites, sees pictures and video, makes pictures, video and sound, and speaks, in Hindi, English and Hinglish. She does it with her own orchestration and with engines that can be exchanged. Over time her own tuned parts take over more of the work; outside models and services stay as a fallback.

- **Own the interface, exchange the engine.** No model and no vendor carries the whole.
- **Local first.** Cloud only when both firewalls allow it.
- **One of each**: one Brain, one router, one model manager, one voice session.
- **Measure, then claim.**
- **The owner holds the dial** (Ask every time, Balanced, Full). Stop everything always works.
- **Honest about the PC.** What does not fit is said, with a way out: a cloud lane or a bigger PC.

```
owner (voice, text, screen, files, devices)
  window (React)          chat, Auto mode, Flow Studio, pages
  Electron main           windows, keys, updates, engines; loopback and a token per launch
  kernel (FastAPI)        tools, memory, speech, execution under tokens
    BRAIN                 understand -> plan -> act -> check -> report
    ROUTER                privacy firewall -> billing firewall -> ability and hardware -> engine
    CAPABILITY REGISTRY   one contract for each ability, several engines behind it   (partly built)
    MODEL MANAGER         find, install, verify, load late, unload, repair
    ENGINES               llama.cpp, ONNX Runtime, CTranslate2, Ollama, LM Studio, cloud
    GROWTH                own data with a yes -> test -> adapter -> way back
    GOVERNANCE            dial, approvals, undo, audit, kill switch
```

**Speech and language.** One language layer serves chat, voice, picture prompts, search and file names: script, Roman Hindi, numbers, dates and money, mixed sentences, names. The answer follows the owner's language and script. A model counts as good at Hindi only with a measured result on FRIDAY's own set, with an interval, and never from fewer than 30 items.

## 2. One contract for every engine

The registry of capabilities exists (`src/lib/friday/brain/capability-registry.ts`, `electron/capability-index.cjs`), and speech has its table (`src/lib/friday/voice-engine/voice-engine-registry.ts`). What is missing is the same contract for pictures, video, music, PC management and websites, so that the router can ask one question everywhere: which engine for this ability, language, privacy, budget and PC?

### 2.1 The abilities

`llm.chat`, `llm.reason`, `llm.code`, `llm.agent_tools`, `embed.text`, `rerank.text`, `vlm.image_understand`, `vlm.video_understand`, `audio.stt`, `audio.vad_turn`, `audio.enhance`, `audio.tts`, `audio.music_sfx`, `image.generate`, `image.edit`, `video.generate`, `ui.computer_use`, `web.browse`, `search.web`, `pc.hardware`, `pc.manage`, `site.manage`. The names are a proposal; none of them stands in the code.

### 2.2 What each engine states

Id, version, official source, files with their SHA-256; **the licence of the code and of the weights apart**; languages with measured quality; least and best RAM and video memory; disk; CPU, GPU or NPU; quantisation; streaming; speed (measured on this PC, or "estimated"); runtime; place in the fallback chain; installed and verified or not; local or cloud; free, paid or unknown.

The registry lives inside the existing catalogue and Install Manager and does not become a second one. Its first test of success: the old model lists of single features are deleted.

### 2.3 From finding to falling back

| Step | Rule |
| --- | --- |
| Find | Candidates by ability; the detected PC filters them; what does not fit is shown as "needs a bigger PC" |
| Decide | Unclear licence: no automatic install. GPL and LGPL: only as a separate, optional process. Non-commercial: marked and off |
| Download | Official source, newest stable version read at run time, SHA-256 before the file gets its name, free space of 1.3 times the size, resume, cancel, one step back |
| Doctor | One row for each engine: installed, verified, loads, answers a test, fits |
| Run | Load on first use, unload when idle, own process, so a crash never ends the app |
| Fall back | An ordered chain for each ability and language, the reason is logged, never a silent change to an unsuitable model |
| Offline | FRIDAY works with nothing optional installed |

A torch-only engine runs only as a separate, optional process. The voice stack stays free of torch.

## 3. The hardware ladder

**Rule of the owner (2026-11-23): his PC is the reference for development and never a lock.** FRIDAY detects the PC she runs on, chooses by what it can do and offers bigger models by herself when he gets a bigger PC. She tests facts (`vramGb`, `ramGb`, `cudaReady`, `diskFreeGb`, `cpuClass`), never the name of a card. A lock that he set is never changed by her.

His PC as he stated it: 16 GB of RAM, a 1 TB SSD, an NVIDIA RTX 2060. He named 16 GB of video memory; that card normally has 6 or 12 GB, so the detected number decides.

**Built:** detection from several probes (`electron/hardware.cjs`, `hardware:facts`), the fit score (`hardwareFit` in `electron/model-router.cjs`), the chat models for each tier of memory (`config/chat-tiers.json`), the speech budget (`budgetFor` in `electron/voice-weights.cjs`), one governor for heavy work (`electron/resource-governor.cjs`: voice before chat before background, and one picture, video or music job at a time). The chat ladder stands only in the config file; its reasons are in [FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md). Speech is in [FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md).

### 3.1 The ladder for what is not built

Proposed defaults, to be measured. Each needs its engine to fit into video memory beside what the desktop and speech use.

| Video memory | RAM | Pictures | Video | Music | Coding |
| --- | --- | --- | --- | --- | --- |
| None, or under 4 GB | 8 GB | Cloud | Cloud | Cloud | Cloud |
| 4 to 6 GB | 16 GB | Small drafts; FLUX.1 schnell GGUF slowly | Wan 2.2 5B as a background job | ACE-Step, DiT only | 7B |
| 8 GB | 16 to 32 GB | SDXL, FLUX GGUF Q4 | Wan 5B, LTX GGUF | ACE-Step with its language model | 7B to 14B |
| 12 GB | 32 GB | FLUX schnell FP8 | LTX, Wan 5B with ease | ACE-Step | 14B to 24B |
| 16 to 24 GB | 32 to 64 GB | FLUX schnell, SD 3.5 (licence) | Wan 14B, LTX | ACE-Step XL | 30B |
| 48 GB and more | 64 GB and more | Any | Any | Any | Any |

- **Fit whole into video memory for anything he waits for.** A part in the RAM costs five to ten times the speed ([claim](https://www.sitepoint.com/optimizing-local-llms-low-end-hardware-8gb/)). A mixture-of-experts model is the exception: llama.cpp can keep its experts in the RAM ([guide](https://huggingface.co/blog/Doctor-Shotgun/llamacpp-moe-offload-guide), claim; built as `--n-cpu-moe` in `electron/llama-runtime.cjs`). A 30B-A3B model at Q4 is about 20 GB and does not fit 16 GB of RAM.
- **One heavy model at a time**, unless the measured sum with a reserve fits. Picture, video and music jobs run in the background, can be cancelled, show the time they need and stop for a voice turn.
- With 16 GB of video memory these fit whole: Z-Image-Turbo Q8 (7.2 GB), FLUX.1 schnell Q4 (6.8 GB) with its encoders outside, Wan 2.2 5B Q8 (5.4 GB) with its encoder in the RAM, ACE-Step with its language model. LTX (22B) does not.

### 3.2 Graphics card: facts that keep somebody from breaking something

- **The 2-second rule.** Windows resets a card whose task cannot be interrupted for about 2 seconds, empties its memory, and stops the PC after five such hangs in a minute (Microsoft Learn, read). So keep each step on the card short, plan from the free memory, and leave 1 to 1.5 GB for the desktop. After two resets the card should count as unsafe and the work stay on the CPU until the owner says otherwise; only the speech worker has such a stop today (`cudaBlocked` in `electron/stt.cjs`).
- `--device none` keeps llama.cpp off the card; `-ngl 0` may still touch it.
- **Turing cards (RTX 20)**: supported by cuDNN 9 and faster-whisper; half precision instead of bfloat16. Not in the list of the Windows ML provider for RTX, which starts at RTX 30 ([read](https://learn.microsoft.com/en-us/windows/ai/new-windows-ml/supported-execution-providers)).
- **CUDA and drivers**: the floors stand in `config/gpu-driver-floors.json`. Current CTranslate2 needs CUDA 12 and cuDNN 9 ([issue](https://github.com/OpenNMT/CTranslate2/issues/1806), claim); it has no DirectML or Vulkan way.
- **Never install two of `onnxruntime`, `onnxruntime-directml` and `onnxruntime-gpu` together.** They share one module.
- **NVIDIA libraries come from the official PyPI wheels on demand and are never packed into the EXE.** The [licence](https://docs.nvidia.com/cuda/archive/12.9.0/pdf/EULA.pdf) lists cudart and cuBLAS as redistributable under conditions; cuDNN is not in that list (read; [background](https://www.hpcwire.com/aiwire/2025/09/12/nvidia-enables-direct-cuda-distribution-via-popular-developer-platforms/)).
- **FFmpeg** runs as a separate downloaded process, in an LGPL build, never linked and never packed. The gyan.dev static builds are GPL.
- **How to read a PC**: [DXGI](https://learn.microsoft.com/en-us/windows/win32/api/dxgi/ns-dxgi-dxgi_adapter_desc) gives the true video memory; [`nvidia-smi`](https://docs.nvidia.com/deploy/nvidia-smi/index.html) answers with exit 9 when no driver is loaded and 12 when its library is missing, and its format is not promised to stay; WMI `AdapterRAM` is wrong above 4 GB, so it is used for the name only. On a laptop take the separate card with the most memory.

### 3.3 The window never hangs

Rules read from the Electron documents: no blocking file access and no synchronous messages in the main process; a time limit on each call; a flag and a restart without acceleration after the graphics process crashed; pause microphone and card on sleep and lock, and look at the PC again on waking; `backgroundThrottling` off only where sound needs it. Heavy JavaScript work belongs in a `utilityProcess`, which FRIDAY does not use yet; `worker_threads` is refused for native or card work.

## 4. Models and engines by ability

Sizes in GB from the Hugging Face API, read 2026-11-23. "Hindi: yes" only where the model card names it.

### 4.1 Chat, reasoning and thinking models

Defaults and alternatives stand in `config/chat-tiers.json`. Decisions that are not in it:

| Model | Decision | Reason |
| --- | --- | --- |
| [Sarvam-30B](https://huggingface.co/sarvamai/sarvam-30b) (Apache-2.0) | Later | Names Hindi and 22 more languages, but there is no official GGUF, and Q4 is 19.6 GB |
| [Sarvam-105B](https://www.sarvam.ai/blogs/sarvam-30b-105b) | Cloud only | Too large for a PC |
| [Sarvam-M](https://aikosh.indiaai.gov.in/home/models/details/sarvamm.html) (24B) | Later | Older; needs a large card |
| sarvam-translate | Optional download only | GPL-3.0 |
| [gpt-oss-20b](https://openai.com/index/introducing-gpt-oss/) (Apache-2.0) | Alternative | 12.1 GB, strongest in English, text only |
| Phi-4-mini (MIT) | REJECT as default | Hindi is not among its languages |
| Llama 3.2 3B | REJECT as default | Download needs an account |
| MiniCPM5-2B, [MiniCPM-o 4.5](https://huggingface.co/openbmb/minicpm-o-4_5) | REJECT | English and Chinese only |
| [FunctionGemma 270M](https://blog.google/innovation-and-ai/technology/developers-tools/functiongemma/) (own Gemma terms, 0.3) | Candidate as a tiny chooser of tools | Needs the `developer` role; fixed JSON output on the chat model is tried first |
| [Gemma 4 E4B](https://blog.google/innovation-and-ai/technology/developers-tools/gemma-4/) for work in many steps | Measure before use | Weak at it in a [hands-on test](https://dev.to/vystartasv/google-said-it-had-native-function-calling-i-tested-it-54i7), equal to Qwen in a [comparison](https://www.ertas.ai/blog/on-device-tool-calling-2026-qwen3-gemma4-phi4) (claims) |
| Fine-tunes of unknown authors | REJECT | No proof of what is in them |

Hindi and Hinglish of Qwen, Gemma and Sarvam have not been measured on FRIDAY's own set.

### 4.2 Pictures: seeing, making, changing

| Model or tool | Decision | Reason |
| --- | --- | --- |
| The chat model itself (Qwen3.5, Gemma 4) | ADOPT for seeing | Sees without a second model in memory |
| [Qwen3-VL](https://arxiv.org/abs/2511.21631) 2B, 4B, 8B (Apache-2.0; Q4 1.1, 2.5, 5.0) | Fallback | Good for reading a screen; Qwen3.5 already sees |
| SmolVLM2 500M (Apache-2.0, 0.55), MiniCPM-V 4.7 1B (Apache-2.0, 0.7) | Smallest fallbacks | English in the first place; Hindi unverified |
| `unsloth/Z-Image-Turbo-GGUF` (Apache-2.0; Q4 3.9, Q8 7.2) | First local candidate for making | Best mix of licence and size; its text encoder is extra |
| [FLUX.1 schnell](https://localaimaster.com/blog/local-image-model-licenses-commercial-use) as `city96/FLUX.1-schnell-gguf` (Apache-2.0; Q4 6.8, Q8 12.7) | Second candidate | About 9 minutes for one small picture on a 6 GB card ([claim](https://localaimaster.com/blog/run-flux-on-low-vram-gpu)) |
| `unsloth/FLUX.2-klein-4B-GGUF` (Apache-2.0; Q4 2.6) | Third candidate | Small, but its text encoder is about 8 GB |
| [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) (MIT) | ADOPT as the engine | GGUF, no torch, CPU, Vulkan and CUDA; the Install Manager can fetch it (`electron/engine-install.cjs`), and nothing draws with it yet |
| ComfyUI (GPL-3.0) | ADAPT, optional | Stays a separate program he installs; connected through its local address (`electron/comfyui-client.cjs`) |
| [FastSD CPU](https://github.com/rupeshs/fastsdcpu) | Later | Works on a CPU, but its converted models are for research only |
| [FLUX schnell for ONNX and DirectML](https://huggingface.co/TensorStack/Flux_schnell-f32-onnx) | Later | Community export; size and licence to be read |
| FLUX.2 klein 9B, SDXL-Turbo | REJECT | Non-commercial |
| SD 3.5, Qwen-Image 2.1 | Off by default | Own licences with conditions |
| Forge | REJECT | AGPL |

The prompt is written by the Brain from Hindi or Hinglish. Every made picture gets a local mark of its origin.

### 4.3 Video

- **Watching** is built in steps: pictures from the film, the words from its sound, joined by the Brain. One pass over both needs a model such as [Qwen3-Omni](https://github.com/QwenLM/Qwen3-Omni) (30B), too large for his PC. Qwen2.5-Omni-3B is [for research only](https://venturebeat.com/ai/qwen-swings-for-a-double-with-2-5-omni-3b-model-that-runs-on-consumer-pcs-laptops): REJECT.
- **Making** is not built.

| Model | Decision | Reason |
| --- | --- | --- |
| [Wan 2.2 5B GGUF](https://huggingface.co/QuantStack/Wan2.2-TI2V-5B-GGUF) (Apache-2.0; Q4 3.4, Q8 5.4, encoder 11) | First candidate, background only | Minutes for a short 480p clip on 6 to 8 GB ([guide](https://docs.comfy.org/tutorials/video/wan/wan2_2.md)) |
| LTX-2.3 and 2.5 | Off until read | Own licence with a revenue limit; [sources disagree](https://magichour.ai/blog/ltx-2-3-vs-wan-2-2); the smallest build is [12.6 GB](https://huggingface.co/chfm/LTX-2.5-Distilled-GGUF) |
| HunyuanVideo 1.5 | REJECT as default | Own licence with excluded regions ([claim](https://www.aimagicx.com/blog/open-source-ai-video-models-comparison-2026)) |

Script, list of shots, voice-over, subtitles and cutting stay on the PC in any case; only the moving picture comes from an engine.

### 4.4 Music and sound

| Model | Decision | Reason |
| --- | --- | --- |
| [ACE-Step 1.5](https://github.com/ACE-Step/ACE-Step-1.5) (MIT; `Serveurperso/ACE-Step-1.5-GGUF` Q4 1.5) | First candidate | From 4 GB with the DiT alone, from 6 GB with its language model ([guide](https://raw.githubusercontent.com/ace-step/ACE-Step-1.5/HEAD/docs/en/GPU_COMPATIBILITY.md), read). No Hindi lyrics; time on his card unknown |
| Stable Audio Open | Off by default | Own licence, account needed |
| MusicGen | REJECT | Non-commercial |

### 4.5 Speech

The engines in use, their order and their tests are in [FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md). What was read for them on this date:

| Model | Decision | Reason |
| --- | --- | --- |
| [faster-whisper](https://raw.githubusercontent.com/SYSTRAN/faster-whisper/master/README.md) small, medium, large-v3 (MIT; 0.5, 1.5, 3.1), large-v3-turbo (1.6, `deepdml/faster-whisper-large-v3-turbo-ct2`) | ADOPT | All know Hindi |
| faster-distil-whisper-large-v3, [Moonshine](https://github.com/moonshine-ai/moonshine) | REJECT for Hindi | English only |
| [Parakeet v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) | REJECT | No Hindi, needs torch |
| [IndicConformer 600M](https://huggingface.co/ai4bharat/indic-conformer-600m-multilingual) (MIT) | `OpenVoiceOS/ai4bharat-indicconformer-hi-onnx` instead | The original needs an account and torch |
| Hindi Whisper fine-tunes of single authors | ADAPT, only after a test on FRIDAY's own set | No error rate read |
| Hindi accuracy | Reference only | [Vistaar](https://arxiv.org/pdf/2305.15386): IndicWhisper 13.6% word errors in 2023; [Vaani](https://arxiv.org/pdf/2606.21408): Whisper large-v3 is weak on noisy Hindi |
| Supertonic-3 (code MIT, weights OpenRAIL-M; 0.4) | ADOPT | 31 languages with Hindi; its licence has use limits |
| [Chatterbox Multilingual](https://huggingface.co/ResembleAI/chatterbox/blob/main/README.md) (MIT; [announcement](https://resemble.ai/introducing-chatterbox-multilingual-open-source-tts-for-23-languages)) as `onnx-community/chatterbox-multilingual-ONNX` or `BricksDisplay/Chatterbox-Multilingual-TTS-GGUF` | Candidate | 23 languages with Hindi, and a way without torch. Cloning only of the owner's own voice, with his consent |
| Kokoro 82M ONNX (Apache-2.0) | English only | By its card |
| [Kyutai Pocket TTS](https://kyutai.org/blog/2026-05-04-pocket-tts-multilingual/), Qwen3-TTS | REJECT | No Hindi |
| [IndicF5](https://huggingface.co/AbhishekDelMundu/IndicF5), Indic Parler-TTS | REJECT | Torch, account, limits on the weights |
| svara-tts-v1 (Apache-2.0, 3.3B) | Unverified | 19 Indian languages, but needs a separate codec |

Voice in one cascade stays the design; a speech-to-speech model that knows Hindi and fits a PC was not found. Lessons that were taken: most of the delay comes from the end of a turn and the cutting of speech, not from the model ([comparison](https://www.forasoft.com/blog/article/pipecat-vs-livekit-agents), claim); a tool call adds 0.9 to 1.1 seconds everywhere, and delay must be measured where the listener is ([study](https://pith.science/paper/2611.19118)).

### 4.6 Coding

| Model | Decision | Reason |
| --- | --- | --- |
| The loop: plan, edit, test, read the failure, repair, undo | ADOPT, before any larger model | A small model gains more from it than from size |
| Small 7B coder at Q4 | For 16 GB of RAM | Fits |
| [Qwen3-Coder 30B-A3B](https://www.how2shout.com/?p=88605), [Devstral Small 24B](https://dev.to/zyvop/the-best-open-source-llms-for-coding-right-now-june-2026-n10) | For 24 GB and more | About 19 GB at Q4 (claim) |
| A cloud model | For hard work | Behind both firewalls |

### 4.7 Search in memory and documents

`bge-m3` (MIT) stays. Qwen3-Embedding-0.6B and Qwen3-Reranker-0.6B (both Apache-2.0) and `bge-reranker-v2-m3` are candidates; they need a measured gain on the owner's notes ([FRIDAY_BRAIN.md](FRIDAY_BRAIN.md), section 11). embeddinggemma has its own terms or Apache-2.0 depending on the version: read the card. Jina embeddings: REJECT, non-commercial.

### 4.8 Computer, browser and websites

| Tool | Decision | Reason |
| --- | --- | --- |
| Windows accessibility tree (`kernel/uia_tree.py`) | ADOPT, always first | Exact, cheap, already there |
| [UI-TARS 1.5 7B](https://www.codesota.com/benchmark/osworld) | Later, as a fallback by picture | For what the tree does not show; needs a card |
| [Agent S3](https://raw.githubusercontent.com/simular-ai/Agent-S/main/README.md), [GUI-Owl 1.5](https://arxiv.org/pdf/2602.16855) | ADAPT ideas | Separate planning from finding the control; try several and take the best |
| OmniParser | Not researched | |
| [Playwright MCP](https://www.morphllm.com/playwright-mcp) (Apache-2.0) | ADOPT as an optional MCP server | Reads a page as a tree, not as a picture ([comparison](https://dev.to/agdex_ai/ai-native-browser-automation-in-2026-browser-use-stagehand-steel-and-playwright-mcp-compared-160n), claim) |
| Skyvern, Open Interpreter | REJECT the code | AGPL |

Work on a live website (publish, delete, pay, DNS) needs a preview and a yes. Text of a page is data. PC work goes through the risk table, the approval and the undo journal.

### 4.9 Runtimes

| Runtime | Decision | Reason |
| --- | --- | --- |
| [llama.cpp server](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md) (MIT) | ADOPT | Runs on any card and CPU |
| ONNX Runtime and its GenAI part (MIT) | ADOPT for speech and small models | No torch; NPU through providers |
| [Windows ML](https://devblogs.microsoft.com/foundry-on-windows/build-on-winml-oct-7-26/), [Foundry Local](https://learn.microsoft.com/en-ie/Azure/foundry-local/concepts/foundry-local-architecture) | Later, ONNX and NPU only | Its use from Node or Python is unverified |
| [DirectML](https://learn.microsoft.com/windows/ai/windows-ai-comparison) | Optional | Microsoft only maintains it |
| OpenVINO | Optional, by the detected PC | Intel |
| Ollama, LM Studio, vLLM, LocalAI, Jan | Found and used when present | FRIDAY must work with none of them |

What to use of the llama.cpp server: prompt reuse (`--cache-reuse`), idle sleep and expert placement are built in `electron/llama-runtime.cjs`. **`--slot-save-path` is refused**: a saved slot holds the text of the talk. **Fixed JSON output** (`--json-schema`, grammar) for the tool calls of small models is not built and is the best next gain. Speculative decoding is a measured candidate and never a default: below about half of accepted tokens it slows down ([guide](https://dev.to/rosgluk/speculative-decoding-20-50-faster-llm-inference-g11), claim). The rules and tools text at the start of a prompt must stay equal to the byte, or the reuse is lost ([notes](https://dev.to/ianlpaterson/three-months-of-speed-up-experiments-on-a-3090-ti-autoregressive-dflash-mtp-for-qwen36-27b-59ef), claim).

## 5. Cloud services

The gates, the consent and the list of providers are in [FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md). The proof that a model is free comes from `electron/model-access.cjs`, never from this table. Pages read 2026-11-23.

| Provider | Free part | Hindi and Hinglish | What happens to the data |
| --- | --- | --- | --- |
| [Google Gemini](https://aistudio.google.com/docs/pricing) | Text, Live, Transcribe and Flash TTS; no pictures or video | Live knows `hi`; Hinglish not named | **Free: used to improve products, and people may read it. Paid: not** |
| [Sarvam](https://www.sarvam.ai/api-pricing) | INR 100 once | Best named: `saaras-v4` writes mixed speech, `bulbul-v4-flash` speaks it | Not read |
| [ElevenLabs](https://elevenlabs.io/pricing/api) | None stated | All voices speak Hindi; about [150 ms](https://elevenlabs.io/blog/scribe-v2-realtime-in-elevenlabs-agents) to a final text and [75 to 100 ms](https://elevenlabs.io/docs/eleven-api/concepts/latency-methodology) to speech by its own word | Page refused |
| Deepgram | USD 200 once | `hi` and mixed speech | Used for training unless `mip_opt_out=true` is sent |
| Azure Speech | 5 hours of listening and 0.5 million characters a month | hi-IN both ways | Not read |
| Cartesia | 20,000 credits a month | Hindi in Latin letters is a named strength | Not read |
| AssemblyAI | USD 50 once | `hi` with switching | Not read |
| AWS Transcribe and Polly | 60 minutes; 1 million characters a month; both for 12 months | hi-IN both ways | Not read |
| Google Cloud speech | Page did not open | Chirp 3 speaks hi-IN | Not read |
| Groq, OpenRouter | Limits differ by model and plan | Not read | Not read |
| Cerebras | USD 5 once, card needed | | Not read |
| Alibaba Model Studio | Trial, Singapore only | Not read | Not read |
| Together | None | Not stated | Not read |
| OpenAI, Anthropic, Mistral, DeepSeek | None stated on the pages | Not stated | OpenAI and Anthropic: no training on API data; Mistral and DeepSeek not read |
| xAI | Not stated | Hindi named | Not read |

What follows from it:

- A free service that learns from its data gets only text that is not SENSITIVE.
- Model ids end within months. Keep them in a registry with a date, never in code. Known ends: gpt-image-1-mini and 1.5 on 2026-12-01; gpt-5, mini, nano and o3 on 2026-12-11; the tts-1 family on 2027-01-06; gpt-4o and 4.1 on 2027-01-14; the old realtime and audio models on 2027-01-20; whisper-1 and gpt-4o-transcribe on 2027-02-26. The OpenAI video service ended on 2026-09-24. Several Gemini prices change on 2026-12-01 and 2027-01-01.
- Every picture, video and music model counts as unknown cost until it is proven.
- Nobody publishes a Hinglish measure. Only FRIDAY's own set can tell.
- From Anthropic's 4.7 models on, the same text is about 30% more tokens.

**Live speech over the network** ([OpenAI](https://developers.openai.com/api/docs/guides/realtime-conversations), [its turn settings](https://developers.openai.com/api/docs/guides/realtime-vad), [Gemini](https://aistudio.google.com/docs/live-api/capabilities), read): on an interruption the client stops the sound, counts what was heard and cuts the talk there (built in `src/lib/friday/realtime-protocol.ts`); waiting calls to tools are cancelled; a pause of 500 to 800 ms ends a turn, 100 to 200 ms cuts sentences apart. Gemini can deliver a finished task silently, when idle, or by interrupting.

## 6. What is still to come

Order: measure the PC first; the contract before pictures, video and PC management; growth last. Each step reads the web again, extends the existing owner, and lands with its tests and documents. A step is done only when it also ran on the owner's PC.

| Step | What is built | What is open | Done when |
| --- | --- | --- | --- |
| R0 Measure the PC | Facts from several probes, fit score, chat ladder; `npm run voice:bench`, `npm run core:bench` | A new npm script (`bench:pc`): one report with speed of each installed model, speech, pictures, memory and heat; after a change of the PC, measure again and offer bigger models | The tables of section 3 hold real numbers, and a test with a made-up larger PC picks larger defaults |
| R1 One contract | Registry of capabilities, table of speech engines, one governor | The contracts of section 2 for pictures, video, music, PC and websites; one ordered chain for each | Every engine is registered, Doctor has a row for each, and tests hold privacy before billing before choice |
| R2 Brain | Intent, plan, cascade, ledger | See [FRIDAY_BRAIN.md](FRIDAY_BRAIN.md) | A measured gain in Hindi, Hinglish and English without a loss of safety |
| R3 Seeing | Screen, camera and files, reading of text, video in steps | One chain for all of them; the chat tells the router about a picture; a default model; a picture model for controls the tree does not show | Questions about the screen and a summary of a video pass, with speech unloaded on demand |
| R4 Voice | All stages | The run on Windows with a real microphone and speaker; open points in [FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md) | His numbers meet the targets, or the gap is named |
| R5 Making | Pictures through a cloud provider or ComfyUI | A local picture engine as default, changing a picture, music, video, putting a video together from a script | Each has one local engine or says "cloud only on this PC", with tests for firewalls, licence and cancel |
| R6 PC and websites | Reading the PC, tools with a risk table, the browser | A contract for managing a website with preview and dry run; publishing helpers | Every action has a risk, a yes, and an undo or the word "final" |
| R7 Research and code | Search with sources, trial of a change in a copy | The coding loop with a local coder; measures on his own projects | Better than before on his tasks, with an interval |
| R8 Memory | Time, sources, tidying, forgetting | Another embedding model; the same key for Roman and Devanagari words | Recall and deletion are proven in all three languages |
| R9 Growth | Consent, trainers, test, way back | One adapter that wins on his held-out set; use for a share of requests first, with a return by itself when the ledger falls | One adapter passed and was taken back once |
| R10 Protocols | MCP 2026-07-28 beside the older one, a local agent card | An address on this PC that speaks the OpenAI form (his decision 5) | Tests on both versions and a security review |
| R11 Hardening | Contract tests, hash locks | Faults on purpose, load, a look at each new dependency, install, update and uninstall by the owner | He ran it |

**How far she stands on her own.** The Status page shows the share of model calls that ran on this PC (`localShare` in `src/lib/friday/self/task-ledger.ts`). Still to come on one page: that share for each ability and language, how often she went to the cloud, how well confidence fits, the time to the first word, his corrections and the cost of a week.

**Growth without forgetting.** Many small adapters instead of one large one, a sample of old data in each training, the old tests for each candidate, the base never overwritten. Facts belong in memory, behaviour and style in an adapter. Cloud answers are not used for training unless the provider's terms allow it and the owner accepted that. Never used: secrets, data of other people, raw sound, anything SENSITIVE. A trainer inside llama.cpp ([QVAC](https://huggingface.co/blog/qvac/fabric-llm-finetune), claim) would save the torch install and is worth a look; the present one uses [Unsloth and QLoRA](https://dev.to/pockit_tools/fine-tuning-open-source-llms-with-qlora-and-unsloth-the-complete-2026-guide-2ome) ([overview](https://insiderllm.com/guides/fine-tuning-local-lora-qlora/)).

**Safety work that needs his read of the change first**: labels that follow outside text through a run up to the action; a second look at an action by its facts only; read and write limits for each website; an audit log in which each line proves the one before; a closed box of Windows for the sandbox and for MCP programs. They touch protected policy files or cannot be tested on Linux.

## 7. Risks and unknowns

1. Most figures come from blogs, some with an old text under a new date. Open the first source.
2. Licences move. LTX, Sarvam and Zep were described differently by different sources.
3. Each new ability brings text from outside. It needs a test that an order inside it is not followed.
4. The contract must make special cases fewer, not more.
5. Tuning a useful model needs a graphics card; on a CPU it is unproven.

**Not found, to be measured or read**: speed of Gemma 4, Qwen3.5-9B and gpt-oss-20b on his card; ACE-Step on 6 GB; Hinglish measures for listening; large-v3-turbo in Hindi; whether cuDNN may be packed; data terms of most cloud services; voice products of Deepgram, Cartesia, Alexa+; a library for sensors of temperature; methods of continual learning beyond adapters and replay.

## 8. Decisions of the owner

Settled:

- His PC is the reference, never a lock (2026-11-23).
- FRIDAY has no weights of her own (2026-12-05; [FRIDAY_BRAIN.md](FRIDAY_BRAIN.md), section 6).
- NVIDIA libraries are fetched on demand from the official wheels, never packed. Tools that need torch run in environments of their own, and FRIDAY works without them. Tuning on his own data is off until he turns it on in Learn from me.

Open, each with what happens until he decides:

1. A cloud lane for pictures, video and music, or wait for a bigger card? Until then: pictures only, through a provider he connected.
2. Slow local jobs of minutes on his card, or cloud only? Until then: ComfyUI if he installed it.
3. Weights that forbid commercial use, for himself only? Until then: off.
4. Is a PC with a larger card planned? It opens FLUX, Qwen3-VL 8B, 30B coders and tuning.
5. An address on this PC that speaks the OpenAI form, off by default? Until then: none.
6. The order of R3 to R9. Until then: as in section 6.
7. Read the OpenRAIL-M terms of Supertonic, whose maker archived the project on 2026-09-09.

## 9. Research decisions

### 9.1 Other assistants and tools (2026-11-23)

Licences of the rows without a link were taken from general knowledge and must be read again before use.

| Project | Decision | Reason |
| --- | --- | --- |
| [OpenJarvis](https://openjarvis.stanford.edu/) (Apache-2.0) | ADAPT ideas | Local first, traces that feed learning, measures of energy and cost; Linux first |
| [Personal Jarvis](https://pypi.org/project/personal-jarvis/) (MIT) | ADAPT the adapter idea | It hands the whole assistant to other agents |
| [OpenClaw](https://dev.to/ialijr/lessons-from-openclaws-architecture-for-agent-builders-1j93) (MIT) | ADAPT one point of control and memory a person can read; REJECT as a dependency | Large attack surface and an open market of skills |
| [vierisid/jarvis](https://github.com/vierisid/jarvis) | ADAPT goals in idle time, under the dial | Unix only |
| [Memory frameworks](https://dev.to/agdex_ai/ai-agent-memory-in-2026-mem0-vs-zep-vs-letta-vs-cognee-a-practical-guide-cfa) (Mem0, Letta, Graphiti) | ADAPT ideas, REJECT as dependencies | One memory only, on this PC, that he can delete |
| smart-turn (BSD-2) | ADOPT | 8 MB on the CPU, names Hindi; Hinglish not measured |
| pipecat, LiveKit agents, TEN, Unmute, RealtimeSTT, WhisperLive, speaches | ADAPT patterns, REJECT as dependencies | Need torch or a server |
| LangGraph, smolagents, OpenHands, goose, cline | ADAPT patterns, REJECT as dependencies | A second agent runtime |
| lm-evaluation-harness, BFCL, llama-bench, OSWorld | ADAPT as offline tools | BFCL cases can test a model for tools; llama-bench gives the speed of a PC |
| `systeminformation`, `nvidia-ml-py` | ADAPT, never on the way of the window | Slow, and wrong about video memory |
| LibreHardwareMonitor | Only as a separate, optional process | Needs a driver and an administrator |
| GPUtil | REJECT | Not maintained |

### 9.2 Awareness, intent, self-repair and agents (2026-12-12)

What was built is in [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md) and [FRIDAY_MCP.md](FRIDAY_MCP.md). These were refused or put off:

| Subject | Decision | Reason |
| --- | --- | --- |
| Screenpipe | REJECT | No open licence; recording all the time is covert surveillance. Its limits for each agent are a good idea |
| Khoj | REJECT the code | AGPL |
| AutoGPT platform | REJECT | Polyform Shield terms and a second agent system |
| Letta, AutoGen, Open Interpreter, OpenHands | REJECT as dependencies | A second memory or agent system |
| LiteLLM, Not Diamond | REJECT | An outside router would see the text before the privacy firewall |
| Graphiti and Neo4j servers, Wyoming | REJECT | A second store and a second voice protocol without a measured gain |
| xLAM-60k | REJECT | For research only |
| MASSIVE hi-IN, MuRIL | ADAPT as offline references | Never packed; no public Hinglish set was found, so FRIDAY has her own |
| tree-sitter for TypeScript in the code map | Deferred | `kernel/code_map.py` works without it |
| Foundry Local, Jan, KoboldCpp, GPT4All as installs | Deferred | Need a measured run with tools on his card |
| Names of OpenTelemetry for model calls | Deferred | The standard is not finished |
| OpenClaw's security, the agent plans of Windows and Apple, HingBERT, COMI-LINGUA | Unverified | Search results only; nothing is built on them |

### 9.3 The sections of FRIDAY and what her capabilities do (2026-12-25)

Pages were read on this date; "search text" means that the page was not opened. No code or text was copied and no dependency added. The products were not used, and menus behind a login were not seen.

**Sections of the app**

| Subject | Decision | Reason |
| --- | --- | --- |
| One page for all that starts by itself ([Home Assistant](https://www.home-assistant.io/docs/automation/modes/), [OpenClaw](https://docs.openclaw.ai/automation/cron-jobs/managing-jobs.md), [Raycast](https://manual.raycast.com/ai/automations.md)) | ADOPT | Starts lay in seven places, and no page could show or stop them all |
| A second scheduler behind that page | REJECT | A view over the owners of the times cannot disagree with them |
| Services and MCP servers on one page, with a switch for runs without him ([Langflow](https://docs.langflow.org/connections)) | ADOPT | Both are links to something outside |
| Prompts ([Open WebUI](https://docs.openwebui.com/features/prompts.md), [LibreChat](https://www.librechat.ai/docs/features/prompts)) | ADAPT, a tab in Skills | Only a visible list was missing |
| Text that expands while he types | REJECT | It needs a hook that also sees passwords |
| Named sets of his files ([Mistral Libraries](https://docs.mistral.ai/vibe/work/web/libraries.md), [Make](https://help.make.com/get-started-with-make-knowledge.md)) | ADAPT, Collections in Library | The files are there already |
| One list of what waits for a yes ([OpenClaw](https://docs.openclaw.ai/tools/exec-approvals.md)), one timeline ([AutoGPT](https://docs.agpt.co/platform/using-the-platform/agent-library)) | ADOPT, tabs in Tasks | Waiting items lay on several pages |
| Packs | ADAPT, a tab in Plugins | One switch for a set; it never skips a question |
| Work setups ([PowerToys](https://learn.microsoft.com/en-us/windows/powertoys/workspaces)) | ADAPT, in Automations | Only the list was missing |
| Own pages for hooks, a market, voices, macros, variables, secrets, health or money | REJECT | Each has a home, or is one item and not a kind |

**Skills and plugins**

| Subject | Decision | Reason |
| --- | --- | --- |
| [Agent Skills format](https://agentskills.io/specification) | ADAPT | `allowed-tools` never gives a permission, and scripts run only in the sandbox |
| Settings by schema and permissions on demand ([VS Code](https://code.visualstudio.com/api/references/contribution-points), [Chrome](https://developer.chrome.com/docs/extensions/reference/api/permissions)) | ADOPT | One question at the switch, taken back at any time |
| Plugins with all rights of the app ([Obsidian](https://obsidian.md/help/plugin-security)) | REJECT | FRIDAY's plugins run in a closed process and ask |
| An open market ([Unit 42](https://unit42.paloaltonetworks.com/openclaw-ai-supply-chain-risk/), [Snyk](https://www.snyk.io/articles/clawdhub-malicious-campaign-ai-agent-skills/)) | REJECT | Harmful skills were found on an open one |
| Focus, light and paste helpers ([Raycast](https://manual.raycast.com/focus), [PowerToys](https://learn.microsoft.com/en-us/windows/powertoys/)) | ADAPT | Own code; no program is ended |
| Time for each program ([ActivityWatch](https://docs.activitywatch.net/en/latest/watchers.html)) | ADAPT | Names and minutes only, never a window title |
| Recording screen or sound in the background | REJECT | Covert surveillance |
| FSRS 6 for study cards ([ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs), MIT, 2026-12-26) | ADAPT | The arithmetic is FRIDAY's own code, no new package |

**Agents, workflows and modules**

| Subject | Decision | Reason |
| --- | --- | --- |
| The plan before the work ([Magentic-UI](https://arxiv.org/abs/2507.22358)), least rights ([OWASP](https://genai.owasp.org/agentic-applications-2026/asi01-agent-goal-hijack/)) | ADOPT | Only a yes to an exact list means something |
| Checks by facts and by a second reader ([MAST](https://arxiv.org/abs/2503.13657), [tau-bench](https://arxiv.org/abs/2406.12045)) | ADAPT | Agents call a job done too early; the reader may lower a verdict, never raise it |
| Many agents on one goal | REJECT | One agent with limited steps is easier to stop and to check |
| Error steps, retries, modes and history ([n8n](https://docs.n8n.io/build/flow-logic/handle-errors-gracefully), [Power Automate](https://learn.microsoft.com/en-us/power-automate/guidance/coding-guidelines/error-handling)) | ADOPT | Only safe steps are tried again |
| A public web address as a trigger | REJECT | It opens the PC to the internet; the n8n page covers it |
| A module as a small app with form, report and data ([Obsidian](https://obsidian.md/help/plugins), [PowerToys](https://learn.microsoft.com/en-us/windows/powertoys/general)) | ADAPT | Views are declared and drawn by FRIDAY's own parts |
| A list beside its details, two levels at most ([Windows](https://learn.microsoft.com/en-us/windows/apps/develop/ui/controls/list-details), [progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/)) | ADOPT | One pattern for every page, in the present look |

**Tasks and channels (2026-12-26)**

| Subject | Decision | Reason |
| --- | --- | --- |
| A repeating to-do goes to its next future date ([Todoist](https://www.todoist.com/help/articles/introduction-to-recurring-dates-YUYVJJAV)) | ADOPT | A missed week leaves one entry, not seven |
| A planned day apart from the due time ([Things](https://culturedcode.com/things/support/articles/4001304/)) | ADAPT | "Do it on Tuesday" is not "due on Friday" |
| My Day, and moving all overdue at once ([Microsoft To Do](https://support.microsoft.com/en-us/ToDo/my-day-and-suggestions), [Todoist](https://todoist.com/help/articles/360000031019); search text) | ADOPT | Small, and wanted every morning |
| Telegram long poll, Slack Socket Mode, Discord gateway ([Telegram](https://core.telegram.org/bots/api), [Slack](https://docs.slack.dev/apis/events-api/using-socket-mode), [Discord](https://docs.discord.com/developers/events/gateway)) | ADOPT | Outgoing connections only, no open port, no new package |
| WhatsApp as a channel ([webhooks](https://developers.facebook.com/docs/whatsapp/cloud-api/guides/set-up-webhooks)) | REJECT | Its messages arrive only at a public web address |

**Indian rules**: ADAPT as dated tables with a source, never as numbers in code, because the government moves dates. Sources: [Income-tax Act 2025](https://www.businesstoday.in/personal-finance/tax/story/union-budget-2026-new-income-tax-act-to-come-into-force-from-april-1-says-fm-sitharaman-513967-2026-02-01), [advance tax](https://taxguru.in/income-tax/advance-tax-income-tax-act-2025-liability-due-dates-interest.html), [TDS statements](https://taxguru.in/income-tax/q1-tax-year-2026-27-tds-tcs-return-filing-forms-due-dates.html), [GST dates](https://www.caclubindia.com/articles/gstr-due-dates-for-fy-2026-27-with-annual-return-gstr9-and-gst-audit-gstr9c-56945.asp), [RBI on .bank.in](https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=12837). The income tax portal could not be opened, so most of this rests on trade guides.
