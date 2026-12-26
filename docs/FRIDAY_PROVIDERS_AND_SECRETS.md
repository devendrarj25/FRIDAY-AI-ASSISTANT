# FRIDAY — Providers, Models & Secrets

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Current shipping version: 1.3.5.7**

How FRIDAY reaches a model, where keys live, what is free, which model a turn gets, what each PC runs, and how models are downloaded and kept in memory. For the owner, and for whoever changes `electron/models.cjs`, `electron/model-access.cjs`, `electron/billing-firewall.cjs`, `electron/privacy-firewall.cjs` or `kernel/router.py`. Voice lanes are in [FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md), the services she connects to in [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md) (registry: `electron/connectors.cjs`), the threat model in [SECURITY.md](../SECURITY.md).

**Evidence, once for the whole document.** Everything is unit tested on Linux with fake networks, probes, engines and clocks. A live key, a real GPU, a real Ollama pull and Windows itself are **unverified** unless a line says otherwise. Every idle time, margin, score and speed is an estimate until it is measured on the owner's PC.

**Contents**

- [1. Local engines](#1-local-engines)
- [2. Cloud (`CLOUD` in `electron/models.cjs`)](#2-cloud-cloud-in-electronmodelscjs)
- [3. Keys](#3-keys)
- [4. Firewalls](#4-firewalls)
- [5. Free vs paid cloud models](#5-free-vs-paid-cloud-models)
- [6. One routing contract](#6-one-routing-contract)
- [7. Local launcher offers](#7-local-launcher-offers)
- [8. Completeness matrix](#8-completeness-matrix)
- [9. Research decisions](#9-research-decisions)
- [10. Provider status](#10-provider-status)
- [11. The facts of this PC and the graphics card](#11-the-facts-of-this-pc-and-the-graphics-card)
- [12. Hardware plan: chat models and the context window](#12-hardware-plan-chat-models-and-the-context-window)
- [13. Memory: governor, leases and idle times](#13-memory-governor-leases-and-idle-times)
- [14. Downloads, Ollama and the Install Manager](#14-downloads-ollama-and-the-install-manager)
- [15. Not built](#15-not-built)

## 1. Local engines

No API key. `electron/models.cjs` finds them. `ensureService` and `startEngine` in `electron/startup.cjs` start one, and it counts as running only after the real probe answers. `<FRIDAY_ROOT>/config/services.json` `autoStart` wins when present, an empty list included.

All ids, ports, wires, health paths, aliases and load, keep-alive and offload flags are one table, `kernel/local_engines.json`, read by `kernel/local_engines.py` and `electron/local-engines.cjs`. **A new engine is one new row.** A bad row is skipped; a missing or malformed file falls back to Ollama, LM Studio and llama.cpp.

| Id | Name | Default address | Install | Started by FRIDAY |
| --- | --- | --- | --- | --- |
| `ollama` | Ollama | `http://127.0.0.1:11434` | winget `Ollama.Ollama` | yes, `ollama serve` |
| `lmstudio` | LM Studio | `http://127.0.0.1:1234` | winget `ElementLabs.LMStudio` | yes, `lms server start` when `lms` is on PATH |
| `llamacpp` | llama.cpp | `http://127.0.0.1:8080` | setup, or winget `ggml.llamacpp` | the chosen GGUF, or the only one in `<FRIDAY_ROOT>/models`; with several and no choice she does not guess |
| `vllm` | vLLM | `http://127.0.0.1:8000` | pip `vllm` | the chosen safetensors folder, or the only one; never a GGUF |
| `localai` | LocalAI | `http://127.0.0.1:8081` | native `local-ai` (Linux, macOS); on Windows the vendor offers Docker only | yes, when `local-ai` is on PATH |
| `jan` | Jan | `http://127.0.0.1:1337`, CLI `:6767` | winget `Jan.Jan` | no; Settings > Local API Server in Jan. `FRIDAY_JAN_ENDPOINT` or a set address wins |
| `koboldcpp` | KoboldCpp | `http://127.0.0.1:5001` | official release `koboldcpp.exe` | no; it needs a model file |
| `transformers` | Hugging Face runner | `http://127.0.0.1:8083` | Install Manager; its own environment in `<FRIDAY_ROOT>/runtime` with PyTorch | yes, offline, with `HF_HOME=<FRIDAY_ROOT>/models/huggingface`; imported folders are linked in by repository id |
| `gpt4all` | GPT4All | `http://127.0.0.1:4891` | official installer | no; Settings > Application > Enable Local API Server |
| `mlx` | MLX-LM | `http://127.0.0.1:8082` | pip `mlx-lm`, macOS only | never listed or started on Windows |

- Without `services.json` she starts `ollama`, `lmstudio` and `localai`, and every engine whose `engineStatus().canStart` is true.
- llama.cpp health is `GET /health`; OpenAI-style engines use `GET /v1/models`; Ollama uses `/api/tags`, `/api/chat`, `/api/pull`, `/api/show`. Inventory, detector, Test Provider and service health use the same address candidates, so they cannot disagree.
- A Hugging Face GGUF lands in `<FRIDAY_ROOT>/models` even when Ollama is down. An `ollama` source needs the daemon.
- `electron/model-routing-local.cjs` marks a local model that cannot answer ("not loaded in LM Studio", "not available"), so the trace always says why. A pulled Ollama model that is not in memory stays routable.

## 2. Cloud (`CLOUD` in `electron/models.cjs`)

Twenty named providers and `openai-compatible` (any base URL, optional key): `openai` OpenAI, `anthropic` Anthropic, `gemini` Google Gemini, `groq` Groq, `mistral` Mistral, `cohere` Cohere, `deepseek` DeepSeek, `nvidia` NVIDIA NIM, `fireworks` Fireworks AI, `deepinfra` DeepInfra, `cerebras` Cerebras, `sambanova` SambaNova Cloud, `moonshot` Moonshot (Kimi), `zhipu` Z.ai (GLM), `huggingface` Hugging Face Inference, `together` Together AI, `xai` xAI (Grok), `perplexity` Perplexity, `nebius` Nebius Token Factory, `openrouter` OpenRouter.

**To add a provider,** enter it in all of these:

1. `CLOUD` in `electron/models.cjs` (addresses);
2. a file in `electron/handlers/`, listed in its `index.cjs`;
3. the evidence and the classifier in `electron/model-access.cjs` (free only with official proof);
4. the label in `electron/model-router.cjs`;
5. `PROVIDER_SURFACES` in `kernel/router.py` (the chat wire);
6. the id type and the row in `src/lib/friday/model-catalog.ts`;
7. `src/lib/friday/free-board.ts`, when it is proven free.

Then add its official chat address to `REFERENCE` in `core/__tests__/provider-dispatch-contract.test.ts`, which holds 1 against 5 for every provider, and in `kernel/tests/test_provider_routing.py`, and its name to the list above. `local-cloud-routers`, `provider-id-parity`, `models-page-audit` and `docs-honesty` fail for a provider that is missing in 2, in 6 or in this document. `npm run docs:sync` writes the generated lists.

Azure OpenAI, Bedrock, Vertex and "Custom" have no dispatcher: their rows say "no connector yet" and refuse Connect and Test (`UNSUPPORTED_CLOUD`). A gateway that speaks the OpenAI protocol is reached through `openai-compatible`. Not added: **GitHub Models** (retired 2026-07-30, HTTP 410) and **Cloudflare Workers AI** (the account id sits in the chat URL and there is no model list there).

Pictures come from `electron/image-generation.cjs` (OpenAI, Together AI, xAI, Gemini, DeepInfra, Hugging Face `hf-inference`), through the same two firewalls, free before paid, kept in `<FRIDAY_ROOT>/assets/images` only when the answer is really an image. Network calls use `electron/net-fetch.cjs` (Windows proxy and certificates).

## 3. Keys

Secrets are kept under `<FRIDAY_ROOT>/security/credentials` and in `<FRIDAY_ROOT>/config/provider-keys.json`, encrypted by Electron `safeStorage`. The window never holds a decrypted key. "Connected" is shown only after a live list or probe succeeded; it means the key works and the catalogue was read, not that a free model has answered.

`electron/secret-box.cjs` is the only module that talks to `safeStorage`, and only through its asynchronous functions (Electron 46 removes the others). Test: `core/__tests__/secret-box-async.test.ts`.

- **Format:** `{ "<id>": { "enc": "<base64>" } }`. An old plain string is still read. Going back to a build before the asynchronous functions, after new secrets were saved, is not supported.
- **Reading:** after start, `primeSecretStores` opens every secret into memory within 5 seconds. A secret not opened yet reads as "not set".
- **Writing** is queued for each file, re-reads it, and replaces it whole. A failed write leaves the old file. A file that is not valid JSON is never overwritten.
- **No silent plain text.** Without encryption a packaged app refuses the save. Only an unpackaged developer build may store a plain string, marked `encrypted: false`.
- **Rotation:** when the system asks for it, the entry is encrypted again in place, only if nothing else changed it.
- **A keystore that never answers** fails that one save after 10 seconds. A secret of another PC or Windows account stays in the file, reads as empty, and survives later saves.
- Whether Windows opens secrets written by an older build is Electron's documented behaviour and was not checked here.
- **One key, several jobs.** A key saved in Models for OpenAI, Groq, OpenRouter or Gemini also serves that provider's voice lane, read in the main process and behind every voice gate ([FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md), section 11). The Hugging Face token is sent to huggingface.co and hf.co only, for gated downloads.
- The Models page hands a typed key to the main process once and keeps only the word "stored" (`core/__tests__/models-key-not-kept.test.ts`).

### Optional keys for toolkits

None is needed for a normal answer. Save one with Tools, Secrets Vault (`set`, which asks); the main process puts it into the request over https and neither the toolkit nor a model sees it.

| Vault id | Used by | Sent as | What it adds |
| --- | --- | --- | --- |
| `nvd.key` | Security Advisories | header `apiKey` to services.nvd.nist.gov | faster CVE look-ups |
| `openalex.key` | Papers | `Authorization: Bearer` to api.openalex.org | OpenAlex as a further source |
| `datamuse.key` | Knowledge & Dictionary | in the request to Datamuse | needed from 1 February 2027 |
| `otp.<name>` | Private Files | never sent | a two-step sign-in key, written by `otp_add` |

A tool the owner added names its own keys in `requires.secrets`; they are typed in that tool's Settings and kept as `tool:<id>:<key id>`, each for one https host. Changing the host needs the key again ([FRIDAY_CAPABILITIES.md](FRIDAY_CAPABILITIES.md)).

### Keys of services, channels and MCP servers

- A service's key is typed on Connectors & MCP and kept in the same store; chat never asks for one. The n8n address and key are set there too, and only there.
- A channel uses the key of its service. Slack needs an app-level token (`connections:write`) beside the bot token.
- An MCP server's secret values are kept as `mcp.<id>.env.<NAME>` and `mcp.<id>.bearer` ([FRIDAY_MCP.md](FRIDAY_MCP.md)).
- **Export everything** (Settings, Backup & Restore) holds no key, no n8n address, no favourite model or routing choice, and not the autonomy dial.
- A saved terminal command, a rule or a prompt that looks like it holds a key is refused.

### GitHub update token

A public repository needs no token. For a private one a read-only token is enough: Contents: Read-only (fine-grained) or `repo` (classic).

- **In the app,** Settings > Updates stores it as `github.update.token`. Friday Hub's write token is a different one, `github.token` (more repositories: `github.token.<id>`). The window learns only whether each is stored.
- **It is the only credential updates use.** FRIDAY never reads `GITHUB_TOKEN`, a gh login or a git credential helper. It goes only to `https://api.github.com`, never over http, to a CDN or after a redirect. Updates send GET requests only.
- **A token GitHub rejects** is kept, and the request is tried without it (`tokenIgnored`). `github:token-test` returns validity, scopes, expiry and requests left, never the token. A `Retry-After` is a wait, not a refusal.
- **For the folder update** (`electron/root-update.cjs`) the token reaches git only through the environment of the git process, scoped to `https://github.com/`, with an emptied credential helper (git 2.31 or newer). It is never an argument, a file, `.git/config`, a URL, a log or a result.
- **In a CMD window** `npm run update:root` cannot open `safeStorage`, so for a private repository it asks once as hidden input (three tries). It lives in memory for that run.

## 4. Firewalls

Both run before every request that leaves this PC, in the main process and again in the kernel.

**Billing** (`electron/billing-firewall.cjs`, `kernel/billing.py`; cost policy `src/lib/friday/brain/cost-policy.ts`; shared cases `core/fixtures/billing-access-records.json`)

- A paid or unknown-cost model is never a silent default. Every local engine id is free.
- A cloud model is free only with official evidence in `electron/model-access.cjs` (section 5) or a verified free probe. A listed model, a name with "free" in it, or a saved key is not evidence.

**Privacy** (`electron/privacy-firewall.cjs`, `kernel/privacy.py`; one table, `config/sensitive-markers.json`)

- SENSITIVE is a hard stop. Money data means a real card number (Luhn), an Aadhaar-shaped group, a PAN, or such a word followed by an identifier. The blocked line names the signal.
- The whole of the owner's text is read, whole and in parts: prompt, attachments, recalled memory (400,000 characters at most). A cut text counts as private.
- Spoken codes are covered: digit runs, number words, Devanagari OTP, CVV and passcode, "verification code" before 4 to 8 digits. How often that is wrong on real speech is unverified.
- Recalled memory reaches the model as quoted data. `src/lib/friday/brain/quoted-data.ts` lists what counts as the owner's own text; every other source is outside data.
- What a tool read is screened too, also in the history. A tool that read a password keeps the turn on this PC; a cloud model in the middle of a turn gets "withheld" with the reason. A safe network action cannot start with a secret in its arguments. The Live conversation counts as cloud.
- Tests: `core/__tests__/egress-full-prompt-screen.test.ts`, `core/__tests__/privacy-spoken-otp.test.ts`, `core/__tests__/memory-quoted-data.test.ts`, `core/__tests__/tool-attacks.test.ts`, `kernel/tests/test_privacy_markers.py`, `kernel/tests/test_privacy_redos.py`, `kernel/tests/test_tool_attacks.py`.

**What is local.** A model is local, and free, only when its address is loopback or the engine host set in this process's environment (`OLLAMA_HOST` and the like in `kernel/local_engines.json`). The host is read from the URL at each call, never from a model row, the window or a kernel message, so a forged row is billed unknown and treated as outside. The window cannot add, change or remove the `friday-core` row. Tests: `core/__tests__/locality-rule.test.ts`, `kernel/tests/test_locality_rule.py`.

**The path of one turn.** `resolveChatModels`, `streamOnceRaw`, `authoriseProviderRequest` (privacy, then billing), then the kernel's `chat.stream`, where `_stream_one` in `kernel/router.py` checks both again. The only request outside is the free-candidate probe (`lazyVerifyForRoute` in `electron/models.cjs`): a fixed prompt without user content, only to a model that may be free, never on a private turn or offline. It is how a model becomes verified. The phone path reads the desktop's published snapshot with its `privacy` mark.

## 5. Free vs paid cloud models

`electron/model-access.cjs` decides. One catalogue, one router.

- **Modes:** `ZERO_COST` (the official price is $0), `FREE_QUOTA` (a free plan's quota), `FREE_CREDIT` (trial, promotional or grant credit), `PAID`, `UNKNOWN`. Credit the owner paid for is never free.
- **Proof, not signs.** A name, a `:free` suffix, a free signup, web or Studio use, or a successful call never turns `UNKNOWN` into free. The owner can declare a key's plan free himself.
- **Free-only never widens.** With no free model the answer is `NO_FREE_MODEL_AVAILABLE`. HTTP 429 is a rate limit, HTTP 402 stops the call; neither changes what the price record says. A spent credit is `EXHAUSTED`, never billed.
- **Verified** means a small real chat turn worked (`probeModel()`, streamed and plain, kept about 30 minutes). Only a candidate the turn could use is probed.
- **Fresh evidence.** Pricing pages are read at start, daily, after sleep and on Refresh now, never in privacy mode or offline. An old copy keeps a model it proved free as free, marked `cached <age>`; no proof stays unknown. A page that no longer matches its marker leaves the last table and its date. `KNOWLEDGE_CHECKED_AT` is the date of the built-in knowledge; `npm run pricing:status` lists the age of each source.

| Provider | How free is decided |
| --- | --- |
| OpenRouter | Every price field of the catalogue is zero. `openrouter/free` is the free router. A `:free` id without a zero price is not proof |
| Groq | [Models](https://console.groq.com/docs/models) lists prices only, so an id is `PAID` or `UNKNOWN` until the owner presses **Treat key as free tier** |
| Gemini | [Pricing](https://ai.google.dev/gemini-api/docs/pricing): families whose Standard input is "Free of charge" are `FREE_QUOTA`; a paid project overrides that. Ids that are not on the page stay unknown |
| Hugging Face | Chat goes to `https://router.huggingface.co/v1`. A `$0` route is `ZERO_COST`. The monthly credit of a free account is no price, so the rest stays `UNKNOWN` |
| Cohere | [Rate limits](https://docs.cohere.com/docs/rate-limits): trial keys (1,000 calls a month) are the free sign, production keys are paid. Deprecated models are dropped; the next page of the list is not read |
| xAI | The prices in its own `/v1/models` |
| Cerebras, Fireworks, Together, Nebius, SambaNova, Moonshot, DeepInfra | Account credit only when it is trial, promotional or a grant; a `$0` price is `ZERO_COST`. None has a lasting free tier |
| Z.ai | [Pricing](https://docs.z.ai/guides/overview/pricing): `glm-4.7-flash`, `glm-4.5-flash`, `glm-4.6v-flash` are free |
| Mistral | [Pricing](https://mistral.ai/pricing/api): metered. Studio and web use are not API-free |
| NVIDIA | [llms.txt](https://build.nvidia.com/llms.txt): a listed model without a price is `FREE_QUOTA` (free trial, no card) |
| DeepSeek, OpenAI, Anthropic, Perplexity | Metered. A consumer plan is not API access |

### Voice lane descriptor

Each cloud voice lane in `src/lib/friday/voice-engine/voice-provider-router.ts` names `costProof` (`official`, `cached`, `trial`, `none`), `trainsOnData`, `region` and `codemixMode`. It never switches a lane on. `none` and `trial` are treated like paid: hidden and refused until paid access is on. Test: `core/__tests__/voice-lane-descriptor.test.ts`. A security review of this table is open.

| Lane | costProof | trainsOnData | Source |
| --- | --- | --- | --- |
| gemini | official | yes | The pricing page names a free tier and says the data improves the provider's products |
| sarvam | trial | unknown | A one-time signup credit only (read 2026-11-27); region `in` |
| azure-speech | official | unknown | A free allowance is named; its size is the owner's setting |
| anthropic, openai, xai | none | unknown | No free voice allowance proven |

The lanes, their gates and default voices are in [FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md), section 11.

## 6. One routing contract

Chat, voice, Auto, Manual, Multi, the phone, tasks, agents and tools share one contract: `src/lib/friday/model-routing-contract.ts`, mirrored in `electron/model-router.cjs`. The main process chooses; `kernel/router.py` runs the chosen ids and checks them again. `core/__tests__/routing-contract-parity.test.ts` fails when the two lists differ.

- `routeMode`: `auto`, `local-only`, `cloud-only`, `hybrid`, `manual`, `multi`
- `costPolicy`: `free-only`, `free-first`, `balanced`, `quality-first`, `paid`, `paid-only`
- `qualityTarget`: `balanced`, `fastest`, `best-quality`, `cheapest`, `private`, `reliable`, `deep-reasoning`, `research-grade`, `local-preferred`, `cloud-preferred`, `diverse`
- `strategy`: `auto`, `single`, `fallback`, `parallel`, `race`, `cascade`, `pipeline`, `primary-critic`, `primary-verifier`, `candidate-judge`
- `task` and `requirements` (streaming, tools, vision, context, locality, privacy, strict evidence, inferred evidence allowed), `selectedModelIds`, `selectedProviderIds`

**Order of a choice.** Hard filters first: route mode, privacy, locality, provider, usable at all (connected, not retired, quota, cooldown, cost, a chat model), cloud allowed, role, streaming, tools, vision, context, evidence. Then the score. `private` is a hard local filter; together with `cloud-only` the pool is empty and says so. A quality target only moves the score. `planRoute` returns the same ids as `selectEligible`, a stable plan id and a reason for every model it dropped.

**What the modes mean**

- **Auto** takes the best eligible model on either side; it prefers no provider by name. When both sides have three measured samples, the faster goes first (`measuredLaneOrder`), and only proven-free cloud models count.
- **Local only** and **Cloud only** stay on their side. **Hybrid** tries this PC first and the cloud only when nothing here can answer. The owner's mode is never translated into another.
- **Manual:** the picked model goes first, then `fail-closed` (nothing else), `local-fallback` (the app's default) or `fallback-allowed`. A paid or unknown model stays gated and a private turn stays here under each of them. On the phone Manual is fail-closed.
- **Multi:** second opinion, critic, verifier, judge or pipeline run as separate steps on typed turns with two or more picks, only with the multi-model switch in Settings > AI. Models that work at once come from different providers first.
- **"Use Groq", "gemini se pucho"** pins one turn (`src/lib/friday/brain/model-request.ts`); a bare mention does not. The billing firewall still decides.
- An unknown-cost model stays out of automatic routing until the owner declares it or sets `spendCapUsd` on it; it is then treated as paid.

**When a model fails**

- 400 and 422 are the request's fault: no retry, no cooldown. A 429 waits what the provider names (one hour at most); without a number 20 s, growing to 80 s; a daily limit rests an hour, and OpenRouter's free daily cap rests all its free models. A wait of 3 seconds or less is taken in place once. 5xx and timeouts may be retried.
- Next: the same model elsewhere, a sibling at that provider, the same family elsewhere, then any model that already passed both firewalls. A refusal, a failed tool call or a broken format moves on without a cooldown. A content filter or a region block does not move on.
- Three provider errors quarantine a model; one good probe frees it. A bad key or a stopped engine skips that side. A broken catalogue refresh keeps the previous list.
- The message names what happened: "Ollama not running" is not a missing tag, and OpenRouter's "data policy" 404 is an account setting.
- When no live model can answer and nothing was pinned, nothing is sent and one line says it in the owner's language. A catalogue id that is not live is never used instead.

**Fit to the window.** `model_window` is the window really sent, and `fit_messages` trims to it by priority. The owner's message, the identity and his rules are never trimmed. On an overflow the turn is compacted once, then the next model gets the whole turn; the message says "too long for X's Nk window". A context error never cools a model down. A paid model's compacted retry runs under the same one-shot grant.

**Voice turns** use the fast local model (role `fast`, the tags in `config/chat-tiers.json` `voice.tags`): +8 on the voice surface and lane `quick`. It keeps the turn while its window is 4096 or more. `escalate()` sends hard work up: generation, hard reasoning, long code, a context over 32K tokens, audio over 30 s, video over 60 s. Going up means a heavier local model first, then the cloud behind both firewalls. A closed road up stays with the local answer.

**Instant answers** about models and tools fire only for a short direct question (9 words at most). Everything else goes to the chat model.

**Pictures, sound and video** go through `route_generation()`: up to three candidates, best first, under the same firewalls. The main process removes `explicitPaid` from anything the window sends, so a paid pick can only be the owner's.

**Catalogue refresh:** one file a provider, on start when older than 24 hours, daily, on Refresh now, after a model 404 and after sleep. A health probe spends nothing. Prices count 30 minutes, entitlement and catalogue rows 10, a good probe 30. A changed key, address or mode clears at once. Repairs that would rotate a key, change privacy, upload weights, open a paid provider or replace a pinned model stay with the owner.

**Spending:** `recordSpend` adds one charge by day and month; `budgetDecision` is the cap. The live status page counts requests and tokens for each model (`electron/model-usage.cjs`); tokens are an estimate (text length / 4) and no prompt is stored.

**The Models page** has five tabs (Chat, Voice, Local, Cloud, Limits) under the "In use now" strip (`src/lib/friday/model-sections.ts`). Rows read `Provider · Model` with `FREE`, `PAID`, `LOCAL` or `cost unknown`; a resting model stays visible and disabled with its reason. After a turn the message keeps `answeredBy`. "Test my free models" probes at most 8, only proven-free ones. The page chooses no model itself; `src/lib/friday/model-modes.ts` is a dry run of the main router. `src/lib/friday/brain/fleet-snapshot.ts` is the read-only view she answers questions about models from.

How a plan is run once the route is chosen (single, fallback, cascade, hedge, race, ensemble) is in [ARCHITECTURE.md](../ARCHITECTURE.md).

**FRIDAY Core** is her own local brain (llama.cpp with Gemma 4 or Qwen3.5 weights, `electron/friday-core.cjs`, `config/friday-core.json`). It is off (`brainCoreEnabled` false) until an A/B on the owner's PC, and setup never fetches it: the Models page and the Install Manager do. `pickVariant` chooses by total memory; an 8 GB PC fits none. Its key is made at each launch, kept in memory and handed over through the environment. The kernel accepts a Core row on loopback only. Tests: `kernel/tests/test_router_core_trust.py`, `kernel/tests/test_router_core_escalation.py`, `core/__tests__/friday-core-hardening.test.ts`. Origins and licences: [FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md), section 14.

## 7. Local launcher offers

FRIDAY never starts an installer by herself: `canRun` stays false until the official SHA-256 matches, Windows names a publisher, and the owner clicks. No digest, no Run button. `config/download-hosts.json` is the only list of download hosts, `config/local-runners.json` holds the choice of file (no version, no hash), `electron/local-library.cjs` builds the card, `electron/download-safety.cjs` is the state machine and `electron/model-download.cjs` the only door.

| Launcher | Digest | Notes |
| --- | --- | --- |
| Ollama | release asset digest | User scope, no administrator |
| Jan | release asset digest | No catalogue; models come from Hugging Face or an import |
| KoboldCpp | release asset digest | `http://127.0.0.1:5001` |
| llama.cpp | newest official release and its asset digest | The Models card, the Install Manager row and setup read the one choice |
| LM Studio | none published | The card links the official page; `lms get` pulls |
| GPT4All | none; Authenticode publisher "Nomic" and a first-seen hash with a notice | A decision of the owner |

A redirect is followed only inside the same host family. A gated Hugging Face repository stops before the first byte. Quitting pauses a download and keeps its `.part`. `hf-mirror.com` only with `FRIDAY_HF_MIRROR=1`.

## 8. Completeness matrix

Rows are the handlers in `electron/handlers/`. D is an automated test on this tree. P is built, with the missing proof named. N is not a route for that provider.

| Id | discover | classify | connect | select | route | stream | tools | vision | embed | audio | errors | quota | health | ui |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| openai, anthropic, groq, mistral, deepseek, nvidia, fireworks, deepinfra, cerebras, sambanova, moonshot, zhipu, huggingface, together, xai, perplexity, nebius, openrouter | D | D | P live key | D | D | P no live stream | P unverified flag | P unverified flag | N | N | D | P header | D breaker | D |
| gemini | D | D | P live key | D | D | D fake 429 and one SSE | P unverified flag | P unverified flag | N | N | D | D Retry-After | D breaker | D |
| cohere | D | D | P live key | D | D | P no live stream | P unverified flag | N | N chat list drops embed | N | D | P header | D breaker | D |
| ollama, lmstudio, llamacpp, vllm, localai, jan, koboldcpp, transformers, gpt4all, mlx, local | D | N local | P daemon | D | D | D fixture stream | D live else unverified | D live else unverified | N | N | D | N | D fixture down | D |

- **P live key:** `npm run models:check -- --live` writes `debug/reports/models-check-live.json` with keys removed. It reads each provider's key from the environment and never prints it.
- **P unverified flag:** the provider's list does not say whether a model has tools or vision, so the mark stays with the label unverified. Ollama's `/api/show` and LM Studio's list do say.
- **N embed, N audio:** they are not a chat route. Memory has its own embedder, speech its own ladder.
- **P daemon:** a local engine is routed only when its probe answers. Fixtures cover up, up with no model, down, a stale id, a stream and an error.

## 9. Research decisions

ADOPT is built as described, ADAPT is built in a smaller form on the existing path, REJECT is deliberately not built. A rule that rests on a pricing page carries that page's date in `electron/model-access.cjs`.

| Topic | Decision | Why, for FRIDAY |
| --- | --- | --- |
| Rules first, then cost and quality; fallback kept inside the same constraints | ADOPT | Hard filters run first, quality targets only change the score. Sources: [MLflow routing](https://mlflow.org/articles/llm-routing/), [TrueFoundry routing](https://truefoundry.com/blog/llm-routing). |
| Classify the error before any retry; advance only when another provider could succeed | ADOPT | 400/422 never retry or cool down; timeouts, 429, and 5xx may. Sources: [nRouter fallback chains](https://nrouter.ai/blog/engineering/provider-fallback-chains), [LiteLLM routing](https://docs.litellm.ai/docs/routing). |
| Separate fallback classes for context, policy, and other errors | ADAPT | [LiteLLM reliability](https://docs.litellm.ai/docs/proxy/reliability). Refusals and tool or schema failures move on; a content filter stops. |
| Same model on another endpoint before a different model; circuit breaker with recovery probe | ADAPT | Endpoint, sibling, family, then any allowed model; three retryable failures quarantine, one probe clears. No second router. |
| Retry-After on 429 | ADOPT | Cooldown uses the provider's value (capped at one hour). [OpenRouter limits](https://openrouter.ai/docs/api_reference/limits). |
| Quality modifiers on the existing score; multi-model roles on one shortlist | ADAPT | Optional `qualityTarget` and `strategy` on the one contract; execution stays in the existing parallel chat path. |
| Name heuristics as evidence | ADOPT as last resort | Vision and tools known only from a name guess are rejected unless a registry record or declared capability exists. |
| Learned or semantic routers; an LLM that picks the provider or lane; a silent quality or privacy downgrade | REJECT | Latency, cost, injection surface, and a route that changes between identical turns. Routing stays ordinary code behind both firewalls ([vLLM Semantic Router](https://arxiv.org/abs/2603.04444) stays out). |
| Groq Developer-plan table as free ids | REJECT | [Models](https://console.groq.com/docs/models) and [rate limits](https://console.groq.com/docs/rate-limits) price those ids. Priced ids stay `PAID`; the owner can declare the account free. |
| Gemini Standard "Free of charge" families; Z.ai Free rows | ADOPT | [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing) and [Z.ai pricing](https://docs.z.ai/guides/overview/pricing) name them. Prefixes absent from the page stay unknown; a paid project overrides ([billing](https://ai.google.dev/gemini-api/docs/billing)). |
| OpenRouter zero-price rule, `openrouter/free`, `:free` rows | ADOPT | [List models](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties), [Free Models Router](https://openrouter.ai/docs/cookbook/get-started/free-models-router-playground), [free variant](https://openrouter.ai/docs/guides/routing/model-variants/free). Every present price field must be zero; the suffix alone is not proof; FRIDAY adds no paid fallbacks. |
| OpenRouter provider object in the firewall | ADAPT | [Provider selection](https://openrouter.ai/docs/guides/routing/provider-selection). A privacy turn may send `data_collection: deny` and `allow_fallbacks: false`; host load-balancing is not built. [Privacy](https://openrouter.ai/docs/guides/privacy/logging) explains the data-policy 404. |
| Ordered model fallback lists | ADAPT | [Model fallbacks](https://openrouter.ai/docs/guides/routing/model-fallbacks). The next model comes from the existing code; a paid id joins only when owner, firewall, and budget allow. |
| NVIDIA catalogue from llms.txt | ADOPT | [build.nvidia.com/llms.txt](https://build.nvidia.com/llms.txt): free trial, no card; base `https://integrate.api.nvidia.com/v1`. Unlisted ids stay unknown. |
| Cohere trial keys and list shape | ADOPT | [List models](https://docs.cohere.com/reference/list-models), [rate limits](https://docs.cohere.com/docs/rate-limits). Deprecated models dropped; `next_page_token` not followed. |
| LM Studio loaded state and capabilities | ADOPT | [List](https://lmstudio.ai/docs/developer/rest/list), [OpenAI list](https://lmstudio.ai/docs/developer/openai-compat/models). Only loaded rows route; native chat stays unused (product chat is `/v1/chat/completions`). |
| Ollama show metadata | ADOPT | [Show model](https://docs.ollama.com/api-reference/show-model-details). Live capabilities and context; missing fields stay unverified. Ollama cloud is not a silent route. |
| OpenAI list as proof of tools, vision, or context; Responses API as chat path | REJECT | [List models](https://developers.openai.com/api/reference/resources/models/methods/list/) carries no such fields; chat stays on `/v1/chat/completions`. |
| Gemini native generateContent as chat path | REJECT | Chat stays on the `v1beta/openai` base; native pagination is normalised only when that shape appears ([models API](https://ai.google.dev/api/models)). |
| Hugging Face router suffixes | ADAPT | [Inference Providers](https://huggingface.co/docs/inference-providers/main/en/index). `:cheapest`, `:fastest`, or a provider pin only when asked; a bare id stays bare. |
| Embeddings or speech on the chat funnel | REJECT | Memory has its own local embedder and speech stays on the voice ladder; `baseRouting()` leaves rerank empty. |
| Unknown-cost model in automatic routing | REJECT without a cap | Stays out until the owner sets `spendCapUsd` or declares it. |
| Stale snapshot as a paid error; hand-editing a date without a page | REJECT | Fail closed stays; a marker miss leaves the last table. |
| Third-party silent installer flags; LM Studio direct exe pin; Ollama blob CDN wildcard | REJECT | Only documented flags, published digests, and same-family hosts are used. [Ollama Windows](https://docs.ollama.com/windows), [LM Studio download](https://lmstudio.ai/download). |
| KoboldCpp and GPT4All as local chat engines (2026-10-24) | ADOPT | [KoboldCpp wiki](https://github.com/LostRuins/koboldcpp/wiki) documents port 5001 and the OpenAI-compatible chat API; the GPT4All API server docs (mirrored with the [GPT4All repository](https://github.com/nomic-ai/gpt4all)) document port 4891 with `/v1/models` and `/v1/chat/completions`. Both are free and private like every local engine. |
| A model or provider named in the prompt (2026-10-24) | ADOPT | "use gpt-4o-mini", "gemini se pucho" or "ask claude" pins that turn through `promptRouting()` in `src/lib/friday/brain-engine.ts` (parser `src/lib/friday/brain/model-request.ts`). A bare mention is not a request. Both firewalls still decide in the main router. |
| Live model status and usage ledger (2026-10-24) | ADOPT | `models:live-status` joins the router's own health (cooldown, quarantine, failures, last error, next step) with a per-model count of requests and tokens kept in `electron/model-usage.cjs`. Provider usage fields do not reach the kernel bridge, so tokens are an estimate (text length / 4) and every figure says so; no prompt text is stored. |
| Naming a provider opens its unproven-cost models (2026-10-24) | ADAPT | "use Groq" is the owner's own choice of that provider, so with paid access on its unknown-cost chat models join the paid lane; with paid access off the answer says why. Automatic routing still never picks an unknown-cost model without a spend cap, and the billing firewall decides every request. |
| Non-chat models named before cost (2026-10-24) | ADOPT | An embedding or speech model reads "embedding-only" or "speech-only" instead of "cost unknown", and is not counted in "turn on paid access to see N more". |
| Newest verified-free id first; spend log beside budget caps | ADOPT | Version order is a sort on the verified list. An unverified newer id stays behind a proven older one; `budgetDecision` stays the cap. |
| Hugging Face account token on downloads | ADOPT | The stored `huggingface` key is sent to huggingface.co and hf.co only, for one download, so gated and private repositories open. It is never logged. |
| Cloud image generation (OpenAI, Together AI, xAI, Gemini, DeepInfra, Hugging Face `hf-inference`) | ADAPT | `electron/image-generation.cjs`. Every request passes the privacy gate and the billing gate first; only models whose capabilities say they draw are asked, free before paid; the answer must really be an image before it is kept in `<FRIDAY_ROOT>/assets/images`. Other providers' image routes are not built. |
| Model kinds from provider modalities | ADOPT | `architecture.input_modalities` and `output_modalities` (OpenRouter and the Hugging Face router), Hugging Face `pipeline_tag`, then curated names. A model that only outputs images, speech or video is never sent a chat turn. |
| DashScope, SiliconFlow, Hyperbolic, Novita, AI21, Reka, Inception, Azure OpenAI, Bedrock, Vertex, Replicate, Cloudflare Workers AI, GitHub Models | REJECT | No endpoint, price, or free tier was added without a read official page. Bedrock, Foundry, and Vertex stay off until the owner connects those accounts. |
| `transformers serve` as the Safetensors and PyTorch runner ([guide](https://github.com/huggingface/transformers/blob/main/docs/source/en/serve-cli/serving.md), 2026-10-24) | ADOPT | Offline, loopback only, own environment, port 8083 because vLLM has 8000. The PyTorch wheel index was not reachable when it was built, so the first real install is the proof. |
| Launcher files ([Ollama](https://github.com/ollama/ollama/releases), [Jan](https://github.com/janhq/jan/releases), [KoboldCpp](https://github.com/LostRuins/koboldcpp/releases), [llama.cpp](https://github.com/ggml-org/llama.cpp/releases), [Hub API](https://huggingface.co/docs/hub/api)) | ADOPT | The newest official release and its published digest, read at run time. |
| The asynchronous `safeStorage` functions ([Electron](https://www.electronjs.org/docs/latest/api/safe-storage), 2026-11-17) | ADOPT | Electron 46 removes the synchronous ones, and the new ones open what the old ones wrote. |
| A GitHub `Retry-After` as a wait (REST limits page, 2026-12-12) | ADOPT | A limit is not a refusal of the token. |

**Routing shapes and memory** (read 2026-12-07 unless a date stands there)

| Finding | Decision | In FRIDAY |
| --- | --- | --- |
| Ask a cheap model first and a stronger one when the answer is weak ([FrugalGPT](https://arxiv.org/abs/2305.05176)) | ADAPT | `cascade-up` and `cascade-down`, run by `electron/route-executor.cjs`; the test for a weak answer is a plain rule, and a paid step is refused without paid access |
| A trained router for each question ([RouteLLM](https://arxiv.org/abs/2406.18665)) | REJECT | A second router; the task table and measured first-word times do that work |
| Hedged requests (The Tail at Scale, CACM 2013; the page refused the read, so unverified) | ADAPT | A second leg after 1.2 s or the 95th percentile, only when free or allowed, never a cold local load |
| Ollama keeps a model 5 minutes, `keep_alive` per request, 3 loaded at most ([FAQ](https://docs.ollama.com/faq)) | ADOPT | One table by model class; idle ones unloaded. REJECT writing the owner's Ollama settings silently |
| Idle unload and least recently used first (LM Studio, llama-swap; not read again) | ADAPT | The class sweep in `electron/model-residency.cjs` |
| Ollama cuts a long prompt silently ([context length](https://docs.ollama.com/context-length), 2026-12-20) | ADOPT the fix | FRIDAY fits the prompt herself |
| Ollama's pages name no lowest version ([qwen3.5](https://ollama.com/library/qwen3.5), 2026-12-18) | ADAPT | Keep a working Ollama; no floor is invented |
| VS Code activation events; MCP `list_changed` ([tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)) | ADAPT; ADOPT | Manifests only at boot; a refreshed catalogue ([FRIDAY_MCP.md](FRIDAY_MCP.md)) |

**Models weighed** (Ollama library and Hugging Face pages read 2026-12-06). A candidate is listed as an alternative and never pulled by setup. It becomes a default only after FRIDAY's own test in Hindi, Hinglish and English.

| Candidate | Decision | Reason |
| --- | --- | --- |
| `qwen3.8:27b-q4_K_M`, `qwen3.8:27b-q8_0` (Apache-2.0) | ADOPT | Best on 24, 32 and 48 GB cards |
| Gemma 4 (`gemma4:e2b`, `e4b`, `12b`, `26b-a4b`, `31b`) | ADOPT where the table names it, else ADAPT | Stronger in Hindi on the [vendor's own table](https://huggingface.co/sarvamai/sarvam-105b-1711/raw/main/README.md) (2026-11-28); no independent number |
| `mimo-v2.6:9b` (MIT), `bonsai-2:9b`, `qwen4:35b-a3b`, `inkling-2-mini:26b-a5b-iq4_NL` (Apache-2.0) | ADAPT | Alternatives, waiting for the test |
| `gpt-oss:20b` (Apache-2.0) | ADOPT | Alternative on a 16 GB card |
| `glm-ocr` (MIT on the card metadata) | ADAPT | A catalogue row for reading pictures; the owner reads the card first |
| `qwen3-embedding:0.6b`, `microsoft/harrier-oss-v1-0.6b` | ADAPT | Embedders behind the recall test; a switch embeds every memory again |
| `google/embeddinggemma-2`, Qwen3-Reranker | ADAPT | Rows only; nothing uses them |
| Qwen3.8-Flash-Next, Voxtral, LFM3, Molmo3, Nemotron-3.5-Rerank, jina v5 | REJECT | Size, non-commercial or other licences, or vLLM only |
| llama.cpp CUDA for NVIDIA, Vulkan for AMD and Intel, native CPU on ARM (build guide, 2026-12-11) | ADOPT | ROCm and SYCL stay optional behind a health check |
| DirectML for ONNX Runtime on other cards | ADAPT | Microsoft names WinML as its successor; the daily read looks for a stable wheel |

Research about the fleet view and turn needs (2026-12-12) is recorded in [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md).

## 10. Provider status

<!-- docs-engine: generated provider status. Edit scripts/docs-engine.cjs, not this. -->

| Provider | Adapter | Discovery | Metadata normalised | Pricing verified | Entitlement verified | Request/response tested | Live verified |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `openai` | implemented | documented | yes | no | no | mocked | no |
| `anthropic` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `gemini` | implemented | documented | yes | no | no | mocked | no |
| `groq` | implemented | documented | yes | no | no | mocked | no |
| `mistral` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `cohere` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `deepseek` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `nvidia` | implemented | documented | yes | no | no | mocked | no |
| `fireworks` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `deepinfra` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `cerebras` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `sambanova` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `moonshot` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `zhipu` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `huggingface` | implemented | documented | yes | no | no | mocked | no |
| `together` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `xai` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `perplexity` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `nebius` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `openrouter` | implemented | documented | yes | no | no | mocked | no |
| `openai-compatible` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `ollama` | implemented | documented | yes | no | no | mocked | no |
| `lmstudio` | implemented | documented | yes | no | no | mocked | no |
| `llamacpp` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `vllm` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `localai` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `jan` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `koboldcpp` | implemented | documented | yes | no | no | mocked | no |
| `transformers` | implemented | documented | yes | no | no | mocked | no |
| `gpt4all` | implemented | documented | yes | no | no | mocked | no |
| `mlx` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `local` | implemented | existing-catalogue | yes | no | no | mocked | no |
| `huggingface-local` | download-manager | documented | yes | no | no | mocked | no |
| `cloudflare-workers-ai` | not-added | not-read | no | no | no | not-tested | no |
| `github-models` | not-added | not-read | no | no | no | not-tested | no |
| `dashscope` | not-added | not-read | no | no | no | not-tested | no |
| `siliconflow` | not-added | not-read | no | no | no | not-tested | no |
| `hyperbolic` | not-added | not-read | no | no | no | not-tested | no |
| `novita` | not-added | not-read | no | no | no | not-tested | no |
| `ai21` | not-added | not-read | no | no | no | not-tested | no |
| `reka` | not-added | not-read | no | no | no | not-tested | no |
| `inception` | not-added | not-read | no | no | no | not-tested | no |
| `azure-openai` | not-added | not-read | no | no | no | not-tested | no |
| `amazon-bedrock` | not-added | not-read | no | no | no | not-tested | no |
| `google-vertex` | not-added | not-read | no | no | no | not-tested | no |
| `replicate` | not-added | not-read | no | no | no | not-tested | no |
| `ollama-cloud` | not-added | not-read | no | no | no | not-tested | no |

<!-- docs-engine: end generated provider status -->


## 11. The facts of this PC and the graphics card

**One fact record.** `hardwareFacts` in `electron/hardware.cjs` holds memory, disks, processor (AVX, AVX2, AVX-512), every graphics card, driver, CUDA, Vulkan, network, power and a `health` summary with stable codes. A number appears only from a source; what was not measured is `null`. The 32-bit `AdapterRAM` is never trusted above 4 GB and sets `vramCapped`. Nothing branches on a card's name (a test greps for it). The largest usable card wins, a tie keeps CUDA; an integrated part counts 0.75 of the memory. Probes are asynchronous, limited and cached, and network latency is not measured in privacy mode. `hardware:facts` gives it to the window; the System page shows it live with "measuring", "not measured" and Retry.

**Graphics manager** (`electron/gpu-manager.cjs`): one state, one reason (`owner-cpu`, `owner-off`, `driver-fault`, `power-saving`, `no-adapter`, `integrated-only`, `vram-unread`, `vram-low`) and one sentence, read by the permission row, Doctor (`gpu-preference`, `graphics`), the voice page and the status bar.

- **Graphics acceleration** (Auto, On, Off) is kept in `gpu-mode.json` in the app's own profile and read before the app is ready (`electron/pre-ready.cjs`), so it holds from the next start. Auto follows the crash marker of the last start, On ignores it, Off disables acceleration.
- **Compute** (Auto, GPU, CPU) acts at once: CPU keeps speech and models off the card (`FRIDAY_STT_CUDA`, `FRIDAY_GPU_COMPUTE`). `FRIDAY_MAX_VRAM_GB` caps what she uses. The kernel reads the live state before each load (`kernel/gpu_budget.py`); a state older than 120 s is no news.
- **Placement:** layers go by free video memory after a reserve of 1 GB or 15 % of the card. Ollama gets `num_gpu` only for a partial or CPU placement; a whole model, or a card that is not measured, is placed by the engine.
- **Windows' own choice** ("Let Windows decide") is no warning. The row is off only for Power saving on a PC with a separate card, or after a driver fault. Windows is changed only by his press of "Use the fast graphics card", never by the portable EXE.
- **In routing,** `hardwareFit` puts a model that does not fit behind the ones that do; it never hides it and never changes what the firewalls allowed.

## 12. Hardware plan: chat models and the context window

One plan serves setup, Doctor and the router: `chatModelFor` in `electron/setup-plan.cjs`, with the tiers of `config/chat-tiers.json`. Total memory decides, free memory only warns or defers a pull. Under 8 GB of memory (`config/setup-thresholds.json`; an 8 GB PC reports about 7.7) setup stops before any download.

Every PC gets **two** models: `fast` (quick answers, voice) and `best`. The planner tries every pinned model whole on the card, split, and in memory, and takes the best-ranked one that fits and reaches the speed floor (8 tokens a second on the card or split, 4 in memory).

| PC | Fast | Best | Where the best runs |
| --- | --- | --- | --- |
| 8 GB, no card | `qwen3.5:0.8b` | `qwen3.5:2b-q4_K_M` | memory |
| 12 GB | `qwen3.5:2b` | `qwen3.5:4b` | memory |
| 16 and 24 GB | `qwen3.5:2b` | `qwen3.5:9b` | memory |
| 32 GB | `qwen3.5:2b` | `gemma4:26b-a4b-it-qat` | memory |
| 48 GB | `qwen3.5:2b` | `qwen3.6:35b-a3b` | memory |
| 64 GB | `qwen3.5:2b` | `qwen3.6:35b-a3b-q8_0` | memory |
| 16 GB with a 4 GB card | `qwen3.5:0.8b` | `qwen3.5:9b` | memory |
| 16 GB with a 6 GB card (the owner's PC) | `qwen3.5:2b` | `qwen3.5:9b` | split |
| 16 GB with 8 or 12 GB | `qwen3.5:2b` | `gemma4:12b` | split, whole from 12 |
| 32 GB with 16 GB | `qwen3.5:2b` | `gemma4:26b-a4b-it-qat` | split |
| 24 or 32 GB card | `qwen3.5:2b` | `qwen3.8:27b-q4_K_M` | whole |
| 48 GB card | `qwen3.5:2b` | `qwen3.8:27b-q8_0` | whole |

(A mid-class processor; a stronger one can take a bigger model at 24 GB. `core/__tests__/chat-tiers-table.test.ts` and `setup-plan-tiers.test.ts` pin the table and the rule that more memory never gives a worse pick, with one exception: a larger Q8 build wins only at half the speed or better.)

- **Memory is derived** (`rules.budget`): the weights x 1.03, the key-value cache, a compute buffer, the vision part, the share of Windows (2 to 4 GB) and what the voice plan reserves. A card keeps 1 GB or 10 %. A mixture of experts split over both is costed the way llama.cpp runs it.
- **Speed is measured after the pull.** Under the floor the plan is made again with the measurement and the slower model stays on disk (`<FRIDAY_ROOT>/runtime/chat-speed.json`).
- **What a PC cannot run** is a quiet row in `decisions`, never an offer.
- **The context window** (`numCtx`): a ladder from 2k to 64k, capped by memory (4k under 9 GB, 8k, 16k from 15 GB, 32k from 32, 64k from 48) and by the card. The cache is q8_0 above 16k, else f16. Ollama, FRIDAY Core and the kernel use the one number from `<FRIDAY_ROOT>/runtime/chat-ctx.json`; `FRIDAY_OLLAMA_NUM_CTX` overrides it, and `FRIDAY_LLAMA_SPEED=0` turns the plan's llama.cpp settings off. Another model than the planned one stays at 8192 at most.
- **Qwen3.5 thinks by default,** so `ollamaSettings.think` is false; `kernel/router.py` sends `think` true only at high effort.
- **Weak processors:** no AVX2, or Windows on ARM by emulation, caps the model at 2b; a native ARM build at 4b.
- **Cards:** NVIDIA needs compute capability 5.0 and driver 550 (570 up to 6.2), [Ollama's own rule](https://docs.ollama.com/gpu). AMD and Intel cards from 6 GB count through Vulkan, marked estimated.
- **The fingerprint** of the plan changes when the PC does; Doctor shows "This PC since setup" from `<FRIDAY_ROOT>/runtime/setup-plan.json`.

**llama.cpp build** (`electron/llama-runtime.cjs`): CUDA 13.5 (driver 580, compute capability 7.5), CUDA 12.4 (older drivers and cards), then Vulkan, then CPU; Windows on ARM gets the native CPU build. A build folder whose health check fails twice in a row is marked unhealthy and skipped (`noteHealth` in `electron/engine-install.cjs`); an owner's stop never counts. ROCm, SYCL, OpenVINO and OpenCL are optional builds beside Vulkan and stay only after a health check (`llama-server --version`, 20 s). A failed build is removed and the next step tried. A planned GPU build installs beside an installed CPU build. The newest official release and its digests are read at run time. `config/toolchain-versions.json` and `config/version-caps.json` hold the exceptions.

**ONNX Runtime and CUDA:** one CUDA family in the Python environment, the ear's (CUDA 12), also on newer drivers, because both families write the same files. It ends when CTranslate2 ships a CUDA 13 build (`cuda-12-family` in `config/version-caps.json`). A driver under 576 gets DirectML for ONNX Runtime. The three builds (CPU, DirectML, GPU) are never installed together; a failed switch puts the old wheel back from a hashed copy. Reasons and steps: [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md).

**The memory embedder** is `bge-m3` through Ollama. A candidate must beat it on held-out recall (`evaluate_candidate` in `kernel/embedder.py`), and a switch embeds every stored memory again.

## 13. Memory: governor, leases and idle times

- **The governor** (`electron/resource-governor.cjs`) hands out memory by priority: voice, chat, background, prefetch. A lease is granted when it fits after the reserve of the desktop (memory 1.5 GB; card 0.5 GB or 10 %). Otherwise it shrinks, pauses lower work, waits, or is refused with a reason. Downloads, installs, generations and loads run in bounded queues (2, 1, 1, 1).
- **Pressure.** High unloads idle Ollama models and the idle speech worker and holds background work. Critical also refuses new heavy work and shows one line. Voice is never paused; live Auto keeps its ear through high pressure. On battery it prefers smaller models and defers prefetch.
- **Leases** (`electron/load-lease.cjs`): voice waits 1.5 s, chat 3 s, a warm-up not at all. A refused model is not called unhealthy; the turn moves on with one plain line. **Voice always loads**, at the smallest installed size if it must. An unknown size loads as before.
- **A typed local turn** asks for a slot (`take_generation_lease` in `kernel/router.py`, 5 s): only Stop everything refuses it. The embedder and other owners use the background lane, where a refusal skips that candidate.
- **Idle times:** one table by model class in `config/chat-tiers.json` (`keepAliveByClass`) for Ollama's `keep_alive`, and `config/capability-ttl.json` for FRIDAY's own sweep (`electron/model-residency.cjs`), shorter on a smaller PC. A pinned or used model stays. `electron/model-prewarm.cjs` loads the one model he is about to need; a small PC never does.
- **A slow window:** a native notice after 4 s, the reload question at 8 s, one automatic reload after 90 s. A main process that lags by 250 ms pauses background work, never voice.
- **Known gaps:** the kernel's embedder has no lease of its own, battery saver is not read (Electron has no call for it), a cold Ollama warm-up can hold the load slot for 60 s.

## 14. Downloads, Ollama and the Install Manager

**Where a model comes from:** a local build on this PC (`friday-bundle.json`; off with `install.useLocalBuilds` or `FRIDAY_LOCAL_BUNDLES=0`), then the official source, then ModelScope, then the opt-in mirror. The size and SHA-256 of the official source always win. FRIDAY makes, hosts and releases no weights (owner's order, 2026-12-05).

**A working Ollama is kept** (`planOllamaUpdate` in `scripts/prefetch-models.cjs`). It is updated only below a floor the planned models need (`rules.ollamaMinVersion`, empty today because the pages name none), with `FRIDAY_OLLAMA_UPDATE_NEWEST=1`, or once when the registry refuses a pull with "requires a newer version of Ollama".

- One source is asked three times (15 and 45 s apart; Ollama resumes) before another road. The size counts what is already on disk. On a slow line the larger model is pulled last (`FRIDAY_DEFERRED_PULLS`, `<FRIDAY_ROOT>/runtime/deferred-pulls.json`).
- After a pull each model answers one prompt, the small one first, with the window the app will use, 240 s at least. Still loading is information, not a failure.

**The Install Manager** (`electron/installer-catalog.cjs`): every row says whether it fits (`classify` in `electron/engine-fit.cjs`: supported, limited, unsupported, with reasons and an alternative), what is installed, what is newest and where that was read. Only a measured fact can say unsupported. Sources are official only (GitHub releases, PyPI, Hugging Face, npm), 6 s each, cached in `<FRIDAY_ROOT>/cache/vendor-feeds.json`; offline the last answer is shown as stale. Every download is checked against the published digest and deleted on a mismatch; no digest means no install. Updates ask, except on Full autonomy. When everything fails the old install stays.

**CUDA libraries, FFmpeg (LGPL build, its own process) and stable-diffusion.cpp** are optional rows with the same rules. NVIDIA's libraries are proprietary, installed with hashes on the owner's PC and never bundled.

**Trainers** (`config/training-envs.json`): `friday-own` (PEFT) is the default; LLaMA-Factory is optional; Unsloth has an LGPL part, so it is a separate process and never bundled; a custom trainer's licence is the owner's to check. A row written by another model trains an adapter only when he switched that provider's `mayTrain` on; the default is off.

## 15. Not built

- A dedicated connector for Azure OpenAI, Bedrock and Vertex.
- Cohere's second list page; a live run of every provider with a real key.
- The real speed of the memory modules, summing several cards, an NPU, a measured split by layer.
- A Models row for `ollama pull`; writing FRIDAY's settings into the owner's own Ollama (needs his yes).
- One shared answer to "is this model installed" with one canonical tag.
- `next` speculative decoding (off until a measured gain) and `llama-server` flags for FRIDAY Core Pro (`q9b`).
- A reranker for memory; a second embedder.
- WinML in place of DirectML when it ships a stable wheel with a SHA-256.
- The phone does not get the Manual fallback policy or the strategy.
