# FRIDAY — Architecture Baseline (v1.2.5.7)

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

📐 **baseline locked** on the 1.2.5.7 checkout.

Folder and subsystem pins the architecture audit enforces. Runtime layers and the repository tree: [ARCHITECTURE.md](../ARCHITECTURE.md). Disk rules: [FRIDAY_STORAGE_CONTRACT.md](FRIDAY_STORAGE_CONTRACT.md).

## 1. Layout manifest

`config/project-structure.json` is generated. Source: `electron/friday-contract.cjs` `SOURCE_LAYOUT`. Regenerate: `node scripts/arrange-project.cjs --fix`. Check: `npm run arrange:check`.

| Tree           | Folders in `SOURCE_LAYOUT` today                                                                                             |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `code`         | 17 (`src/routes`, `src/lib/friday`, `core`, `electron`, `kernel`, `scripts`, `installer`, `updater`, `testing`, `system`, …) |
| `capabilities` | 53 (every `TREES` segment plus `*/manifests`)                                                                                |
| `data`         | 69 (`backup/*`, `brain-data/*`, `config/*`, …)                                                                               |

`FOLDERS` has 40 top-level keys. Program folder constant: `app` (`<root>\App`).

## 2. Drift detectors

`scripts/audit-architecture.cjs` (report; `--strict` fails on byte-identical duplicate runtime files):

- duplicate implementations
- conflicting same-filename bodies
- orphan modules
- legacy paths that must not return: `src/pages`, `src/lib/lovable`, `electron/updater-old`, `scripts/release.cjs`
- builder residue (`@lovable` in `package.json` / Vite)

## 3. `core/` is not the live runtime

Vitest and typed contracts live under `core/`. Renderer, Electron, and kernel must not import it as a second brain. Independence tests: `core/__tests__/project-independence.test.ts`.

## 4. Authoritative files (do not fork)

| Subsystem     | File                           |
| ------------- | ------------------------------ |
| Navigation    | `src/lib/friday/navigation.ts` |
| Update safety | `electron/update-safety.cjs`   |
| Identity      | `scripts/identity.cjs`         |
| Version       | `config/friday-version.json`   |
| Docs registry | `scripts/docs-engine.cjs`      |

## 5. Model load manager contract (the governor's static plan)

`electron/model-load-manager.cjs` (pure, tested in `core/__tests__/model-load-manager.test.ts`) is the run-time half of model placement. The planner sizes each role from TOTAL RAM and TOTAL VRAM only and never shrinks one model because another is large; it feeds the manager one `ModelSpec` per role (`role, id, weightBytes, kvFixedBytes, kvBytesPerToken, ctx, placement {gpu | cpu | hybrid with gpuLayers/totalLayers}, pinned, priority`) and a capacity (`ramTotalBytes, vramTotalBytes, gpuBandwidthGBs|null, ramBandwidthGBs|null, commitLimitBytes|null, reserveBytes`). `admit` returns `resident / evictable / queued / reasons`: pinned specs (the voice stack and the fast model) first, then by priority; the large chat model waits and `planLoad` loads it on demand by evicting the least recently used evictable model. It never changes a spec (no quant, context or placement change) and never reads free memory. `estimateTokensPerSecond` is `gpuBytes / BW_gpu + cpuBytes / BW_ram` per token and is null when a needed bandwidth is unknown. Research facts behind it (2026-12-06, unverified until run on the owner PC): llama.cpp hybrid placement through `-ngl`, `--fit`, `--fit-target`, `--n-cpu-moe`; the Windows commit limit bounds the total resident; RAM speed from `Win32_PhysicalMemory`.

Sequential load lane (Linux unit tests only, unverified on Windows): Core's start (`startCore` in `electron/models.cjs`, so the settings toggle, a kernel restart and `resumeCore` all take it) and the Ollama server's start (`startEngine("ollama")`) wait their turn in the governor's one-at-a-time model-load slot, through the lane `main.cjs` sets with `modelsApi.setLoadLane` (`load-lease.cjs` `runLoad`, chat priority, 120 s wait; a wait that ends or a full queue never blocks the start). A start that overruns its deadline has its child stopped and its slot freed. Stop everything (`governor.haltAll`, called from the `autonomy:halt-sync` handler) starts nothing and cancels a start still waiting. In `stt.cjs` only the pinned speech size (`DEFAULT_MODEL`) keeps the voice-first, never-give-up wait; any other size queues behind the other loads (chat priority, 30 s wait) and still runs when the wait ends. The standby engine (`llama-runtime.startStandby`) has no production caller yet, so it is not on the lane.

Plan and Ollama settings (Linux unit tests only, unverified on Windows): the chat plan (`measureChatFacts`, `planningFacts` in `electron/models.cjs`) uses total RAM and video memory only, so it is identical at 2 GB and at 20 GB free; free memory is a live guard in the governor, never a plan input. The Ollama server FRIDAY starts gets `OLLAMA_NUM_PARALLEL=1` (an owner's own value wins). `ollamaKeepAliveFor` keeps a pinned model (-1) and caps an evictable one at 5 minutes (`FRIDAY_OLLAMA_KEEP_ALIVE` wins). An Ollama that already runs and was not started by FRIDAY is never restarted; `startEngine` answers `planEnvApplied: false` and its own settings stand (`planEnvStatus` in `electron/ollama-env.cjs`).

**Run-time wiring (2026-12-06, Linux unit tests only, unverified on Windows).** `electron/resource-governor.cjs` (with `electron/load-lease.cjs`) is the one run-time load manager and uses the manager above as its static plan: a lease that carries a `spec` is placed by `planLoad` from TOTAL memory (`capacityFromFacts` reads `ramGb`, `vramGb`, the commit limit and a 3 to 6 GB reserve), evicting the least recently used lower-priority resident (`actions.evictModel`); a model larger than the PC is refused at once (`exceeds-capacity`) and a model in use is never evicted (`blocked-by-pinned`). Free RAM and VRAM stay a live guard only: hold or defer background work, refuse a new heavy lease at critical, never shrink or move a planned model to the CPU (`fixed: true` offers one option only; local chat uses it). Per class job deadlines (`config` defaults: install and generation 30 min, model load 10 min, downloads none) abort the job, call its `onTimeout` (the caller stops its child process), free the slot, and requeue once when asked; each running job has one unref'd timer, no new always-on timer. `haltAll` (called from the stop-everything signal) aborts running jobs, cancels waiting ones, pauses leases and holds everything until `resumeAll`. `governor:status` gains data fields only: `halted`, `resident` (id, role, priority, inUse, lastUsed, bytes, tokensPerSecond or null), `queued[].code` and `jobs[].deadlineMs`. Kernel loaders ask the governor too (2026-12-06, Linux tests only, unverified on Windows): before `/api/embed`, `kernel/embedder.py` asks the desktop over the kernel-to-main socket (`governor.lease.ask`, answered by `governor.lease.decide`, ended by `governor.lease.release`) for a background slot in the one model-load lane, waits at most 5 s, and on a refusal or no answer keeps the original order without marking the model failed; with no desktop connected it goes on as before. The speech worker is started with `FRIDAY_GOVERNED=1` when the app holds load leases, and then `kernel/stt.py` `admit` does not count the planned size again: its own eviction runs only as the last-resort live guard at the critical memory line. Still open: the speech worker, embeddings and Core start do not carry a `spec` yet, and measured RAM and GPU bandwidth are not read, so `tokensPerSecond` stays null.

**One thread rule (2026-12-06, Linux unit tests only, unverified on Windows).** `recommendThreads` in `electron/cpu-topology.cjs` returns `split` = the interface's core (none on a hybrid chip, which hosts it on an efficiency core), the speech stack's share (half of the free cores, 1 to 4) and the language model's share (the rest, up to 16). `launchTuning` and `threadBudget(cpus, topology)` in `electron/llama-runtime.cjs` take `-t` from the model share, `electron/main.cjs` hands the kernel `FRIDAY_VOICE_CORES` (the speech share) which `kernel/voice_budget.py` uses as a ceiling on its core count, so the sum never passes the physical cores minus the interface's core; on one free core the roles take turns. Without a measured topology the old `threadBudget` is unchanged. The language model server and an Ollama engine FRIDAY starts run at below-normal priority (`lowerChild` in `electron/process-priority.cjs`, Windows only, best effort, never the window, off in the readiness harnesses). The Ollama server's own `num_thread` and the speech worker's live threads are not yet driven by this rule.

`electron/plan-platform.cjs` (pure, tested in `core/__tests__/setup-plan-platform.test.ts`) is the platform half of the one setup plan: the display-driver, VC++, WebView2, Node, Python, Git, Electron, pack and NPU rows, one row per toolkit entry (the PC fit gates `fitReason` and `gateFactsOf`, shared with `scripts/prefetch-toolkit.cjs`), and the per-drive budgets. `electron/setup-thresholds.cjs` reads `config/setup-thresholds.json` (disk lines, plan headroom, memory slack, training floors, driver floors) for the plan, `scripts/setup-training.cjs` and Doctor. A display driver is a notice with the vendor page, never an install. The driver floor table (`DRIVER_FLOORS` in `electron/llama-runtime.cjs`) is read from that same file and `nvidiaDriverNumber` (`electron/pc-identity.cjs`) normalises a Windows driver text before any CUDA level or GPU stack decision; Vulkan `null` is unknown and unusable in the chat planner and the llama chain alike.
