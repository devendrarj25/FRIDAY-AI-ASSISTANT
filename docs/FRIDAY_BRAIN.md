# FRIDAY — Brain

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

This document answers: what the Brain is made of, which file owns each part, what it can do and what it still lacks, how it is measured, which ideas were taken or refused and why, and what to build next. It is for the owner and for whoever changes the Brain.

- The path of a request through the whole app: [ARCHITECTURE.md](../ARCHITECTURE.md). Every feature with its file and test: [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md). Counts and the live list of gaps: [FRIDAY_STATE.md](../FRIDAY_STATE.md).
- Model choice, hardware tiers and firewalls: [FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md). The target for models, pictures, sound and video: [FRIDAY_MASTER_ROADMAP.md](FRIDAY_MASTER_ROADMAP.md).
- **Everything here ran on Linux only, with stand-ins for the models except where a line names a real one. Nothing in it is verified on Windows, on a graphics card or against a live provider, and no benchmark score of a real model exists.** So no document may claim that FRIDAY is smarter than a model.

A path without a folder is in `src/lib/friday/brain/`; `self/` is `src/lib/friday/self/`. Tests are in `core/__tests__/` unless they start with `kernel/tests/`.

## Contents

- [1. The rule of the Brain](#1-the-rule-of-the-brain)
- [2. What the Brain is made of](#2-what-the-brain-is-made-of)
- [3. The path of one turn](#3-the-path-of-one-turn)
- [4. Who owns what, and what is never built twice](#4-who-owns-what-and-what-is-never-built-twice)
- [5. What she can do and what she lacks](#5-what-she-can-do-and-what-she-lacks)
- [6. Learning, self-development and training](#6-learning-self-development-and-training)
- [7. Where the Brain keeps its data](#7-where-the-brain-keeps-its-data)
- [8. Safety that no Brain change may weaken](#8-safety-that-no-brain-change-may-weaken)
- [9. How the Brain is measured](#9-how-the-brain-is-measured)
- [10. Research decisions](#10-research-decisions)
- [11. The plan](#11-the-plan)

## 1. The rule of the Brain

FRIDAY has one path of thought, one model router, one memory engine, one task graph, one approval gate and one list of capabilities. Work on the Brain extends them. A change that needs a second router, memory store, scheduler or agent runtime is refused.

The model is an engine. The identity, the authority rules and the approval gate are FRIDAY's and cannot be changed by a model, a plugin or a document. Reasoning itself is the model's; FRIDAY gives it the right context, chooses how to ask, checks what can be checked and remembers the result.

## 2. What the Brain is made of

```
owner / voice / chat / schedule / event
  src/lib/friday/brain-engine.ts        BrainStore: the run, its stages, the chat state
  brain/core-brain.ts                   cognize -> model call -> verify -> reflect -> learn
    understand   intent-engine, slot-understanding, lexicon, intent-memory, reference-resolver
    decide       cognitive-route, cognitive-control, reasoning, meta-reasoner, confidence, decision-engine
    state        cognitive-runtime (goals, brakes), cognitive-mind (uncertainty), conversation-state, topic-state
    know         memory-recall, retrieval, memory-fabric, memory-asof, knowledge-base, knowledge-graph, research
    choose       capability-choice, agent-/skill-/tool-/module-/plugin-/workflow-router
    model        orchestrator, model-registry, model-profile, cost-policy, multi-model, reconciler
    check        answer-checks, tool-checks, verified-run, web-sources
    show         decision-trace, turn-trace, run-trace
  self/task-graph.ts                    long work in steps, with task-runners, task-ledger, run-receipt
  self/agent-task.ts, agent-run.ts      one run of an agent on that graph
  self/governance.ts                    proposal -> yes of the owner -> apply -> check -> undo
  self/memory-engine.ts                 six memory tiers, with consolidator, controls, vault
  self/learning-engine.ts, skill-loop.ts, finetune.ts
  self/autonomous-core.ts               the one idle timer, with agent-scheduler
electron/model-router.cjs               which model may answer; route-executor.cjs runs the plan
electron/main-runner.cjs                which program serves a model of this PC, llama.cpp first; kernel/local_runner.py
kernel/router.py, planner.py, authority.py, tools.py, memory.py, privacy.py   the work itself, under tokens
```

Modules that look alike and are not:

| Looks like a double | What each one owns |
| --- | --- |
| `cognitive-control.ts`, `cognitive-mind.ts`, `cognitive-runtime.ts` | Control picks the way to think and tracks what is still unchecked. Mind holds uncertainty, decisions and commitments. Runtime holds the state, the goal stack, the brakes and the resume rule. Each has its own test; do not merge them blindly. |
| `self/memory-engine.ts`, `memory-fabric.ts`, `knowledge-base.ts`, `vector-index.ts` | The engine is the authority. The fabric decides what may influence a turn. The other two are views that can be built again (`memory-authority.test.ts`). |
| `self/eval-suites.ts`, `self/eval-harness.ts`, `self/instruction-eval.ts`, `self/intelligence-benchmark.ts` | One owner of suites and one arithmetic (`self/eval-stats.ts`); the others are kinds of tasks that report through it. |
| `electron/model-router.cjs`, `kernel/router.py` | The first chooses. The second runs the chosen model ids. Scoring is never copied into Python. |
| `electron/model-capabilities.cjs`, `model-registry.ts` | The first is the record of what a model can do, each claim with its source. The second is the renderer's view with measured behaviour. No test compares the two yet. |

## 3. The path of one turn

| Stage | Owner | Still to improve |
| --- | --- | --- |
| Input and context | `src/lib/friday/brain-engine.ts`, `context-engine.ts`, `history-compact.ts`; a spoken turn is laid out by `kernel/spoken_turn.py` ([voice document](FRIDAY_VOICE_ENGINE.md#the-prompt-of-a-spoken-turn)) | |
| Understanding | `intent-engine.ts`, `slot-understanding.ts`, `reference-resolver.ts`, `settings-intents.ts` | Measured on written examples, not on the owner's own requests |
| How hard is it | `cognitive-route.ts` (simple, normal, complex, high-stakes, unknown, repeated), `task-routing.ts` | Fit per model |
| Memory and knowledge | `memory-recall.ts`, `retrieval.ts`, `self/memory-engine.ts`, `vector-index.ts`, `kernel/memory.py`, `kernel/memory_store.py` | A measure on the owner's own notes |
| Which model | `orchestrator.ts`, `model-registry.ts`, `model-profile.ts`, `electron/model-router.cjs` | Roles by measured strength |
| Plan | `self/task-graph.ts`, `kernel/planner.py` | Plans are chains with parallel groups, not free graphs |
| Who does it | `capability-choice.ts`, the routers, `self/agent-task.ts` | |
| Do and observe | `self/task-runners.ts`, kernel tools, `self/computer-use.ts` | |
| Check | `core-brain.ts` `verify`, `answer-checks.ts`, `tool-checks.ts`, `verified-run.ts` | Only what can be counted, parsed, calculated or run is checked |
| Recover | `cognitive-control.ts`, `error-intelligence.ts`, `src/lib/friday/failure-guard.ts` | |
| Join the answers | `reconciler.ts` | |
| Remember and learn | `core-brain.ts` `reflect`, `self/learning-engine.ts`, `self/skill-loop.ts` | |
| Trace | `decision-trace.ts`, `turn-trace.ts`, `run-trace.ts`, `self/run-receipt.ts` | |

**The check and repair loop.** `verified-run.ts` asks the cheapest rung, holds the answer to every requirement that can be checked without a model ("at most 50 words", "as JSON with keys a and b", "what is 17 * 23"), asks the same model once more with exactly what failed, and then goes to the next rung. A model's own opinion of its answer is never used. The streaming chat and Auto mode repair through `planRepair` in `src/lib/friday/brain-engine.ts`; the Hub, the notification centre and the Error clinic use `askVerified` in `src/lib/friday/ask.ts`. A passed check means "the rules were kept", never "the answer is true". Tests: `verified-run.test.ts`, `verify-repair.test.ts`, `chat-tool-checks.test.ts`.

**A promise without a call.** Small models say "done" instead of calling the tool (seen with Gemma 4 E4B, own test 2026-12-26). When a model of this PC had tools, called none, and its short answer says that an action is done or coming (`promises_action` in `kernel/router.py`), it gets one hidden round that asks for the call. Only the call counts; nothing more is said or shown. A turn without tools is told that it has none.

**Answers of her own.** Lines she writes without a model (the time, a tool's result, a refused step, why no model answered) leave the Brain in his language: `own-hinglish.ts` turns them into Roman Hinglish for a turn he asked in Hindi or Hinglish. Test: `own-hinglish.test.ts`.

**Thinking control.** Each model takes its own setting: `reasoningControl` in `electron/model-capabilities.cjs` says which (an effort level, a token budget, `enable_thinking`, `think`, always on, none) and where that claim comes from; `kernel/reasoning_control.py` writes the field. A control that the record does not name is never sent. Reasoning text stays in the turn: it is never put in memory or a log. Tests: `model-reasoning.test.ts`, `kernel/tests/test_reasoning_control.py`. The Ollama, vLLM and OpenAI fields and the Claude round trip were not tried against a live server.

**Answers without a model.** The answer ledger (`answer-ledger.ts`) records who answered each turn, without the text, and measures how well confidence matches the outcome (Wilson interval, calibration error, Brier score). A verified, stable answer becomes a small card (`local-mind.ts`) that may answer the next same question. A wrong card loses 0.25 of trust and is retired below 0.3; one answer never raises trust. The gate reads the lower bound, not the average. The owner's next message sets the outcome; "confirmed" is only a weak sign and is never read as precision. Tests: `answer-ledger.test.ts`, `brain-first-gate.test.ts`, `local-mind.test.ts`, `intent-learning.test.ts`.

**Measured model profile.** `model-profile.ts` keeps, for each model, how many rules it kept, how fast it was, how often and when it ran. It is written only by real runs (the Compare button and live turns). A model without runs is "not measured" and gets no score. The profile orders what both firewalls already allow; it never widens what a model may see or cost.

## 4. Who owns what, and what is never built twice

| Group | Extend this | Never create |
| --- | --- | --- |
| A, B Thinking | `cognitive-control.ts`, `reasoning.ts`, `meta-reasoner.ts` | A second reasoning engine |
| C Agents and tasks | `self/task-graph.ts`, `self/agent-task.ts`, `self/agent-scheduler.ts`, `agent-router.ts`, manifests in `agents/` | An agent framework or a message bus library |
| D Memory | `self/memory-engine.ts` (authority), `memory-fabric.ts`, `memory-recall.ts`, `kernel/memory.py`, `kernel/memory_store.py` | Another memory store |
| E Models | `electron/model-router.cjs`, `electron/model-capabilities.cjs`, `model-registry.ts`, `multi-model.ts` | Another router or registry |
| F Learning | `self/learning-engine.ts`, `self/skill-loop.ts`, `self/task-ledger.ts` | Another learning store |
| G Self-development | `self/governance.ts`, `self/own-work.ts`, `self/dev-pipeline.ts`, `self/limitation-loop.ts` | A way to write without the gate |
| H Research | `research.ts`, `web-sources.ts`, `retrieval.ts`, `src/lib/friday/browser-engine.ts`, `knowledge-base.ts` | A second search |
| I Capabilities | `capability-registry.ts`, `electron/capability-index.cjs`, the forges, `electron/mcp-protocol.cjs` | Trust in an unknown tool |
| J Pictures, sound, documents | `format-atlas.ts`, `electron/stt.cjs`, `electron/screen-vision.cjs`, `electron/image-generation.cjs`, `kernel/media_tools.py` | Another media pipeline |
| K Computer use | `self/computer-use.ts`, `self/ui-target.ts`, kernel `input.*` and `screen.*` | Actions outside the permission levels |
| L Self-knowledge | `self-model.ts`, `world-model.ts`, `confidence.ts`, `src/lib/friday/self-atlas.ts` | A claim of consciousness |
| M Proactive | `self/autonomous-core.ts`, `self/horizon-goals.ts`, `src/lib/friday/atlas-notices.ts` | A new always-on timer |
| Measurement | `self/eval-suites.ts`, `self/eval-stats.ts`, `self/benchmark-bank.ts` | A second harness, or a claim without a number |

## 5. What she can do and what she lacks

**DONE**: in the owner module, in the live path, with a test of the behaviour. **PARTIAL**: narrower than wanted. **MISSING**: not there. **MODEL**: whichever model answers does it; FRIDAY only adds the context and the checks. The words describe code and Linux tests, not quality.

### A. Thinking

`REASONING_MODES` in `reasoning.ts` lists the ways to think: direct, retrieval, decomposition, analogy, causal, constraint, hypothesis, plan-search, simulation, tool-assisted, debate, verification-first. `cognitive-control.ts` scores at most three for a turn and tries another after a miss.

| Ability | Status | Owner | What is missing |
| --- | --- | --- | --- |
| Context of the talk | DONE | `context-engine.ts`, `conversation-state.ts`, `topic-state.ts`, `open-loops.ts` | |
| Meaning of words | MODEL | Vectors in `kernel/memory.py` (hashed without a model, Chroma with one) | |
| Intent, corrections, half sentences, in English, Hindi and Hinglish | DONE | `intent-engine.ts`, `slot-understanding.ts`, `intent-memory.ts` | A measure on the owner's own requests |
| Logical, analytical, abstract, deductive, inductive, analogical, scientific, creative and counterfactual reasoning | MODEL | The matching way to think | No own check and no measure of them |
| Critical thinking | PARTIAL | `meta-reasoner.ts` lists known, unknown and stale | Runs only when the ask has consequences |
| Causes | PARTIAL | Way `causal`; `error-intelligence.ts` ranks causes of failures with evidence | Other causes are the model's |
| Arithmetic | PARTIAL | `answer-checks.ts` calculates a plain sum itself | No symbolic or word-problem checker |
| Strategy | PARTIAL | `self/horizon-goals.ts`, the goal stack in `cognitive-runtime.ts` | Not measured |
| Hypotheses | PARTIAL | `error-intelligence.ts` | Failures only |
| Decisions from evidence | PARTIAL | `retrieval.ts` grades what it found, `decision-engine.ts`, the citation check | The check compares words, not understanding |
| Uncertainty | DONE | `cognitive-mind.ts`: go on, look up, ask, observe or hold back | |
| Calibrated confidence | PARTIAL | `confidence.ts` (weakest link), the ledger's calibration error, the table in `intent-memory.ts` | The weakest-link figure is not corrected by the measured one |
| Contradictions | PARTIAL | `memory-fabric.ts` `meaningsDisagree`, `reconciler.ts` | Not across web sources |
| Joining knowledge | PARTIAL | `knowledge-base.ts`, `knowledge-graph.ts` | The graph is small |
| Splitting a problem | DONE | `self/task-graph.ts` | |
| Long, hard problems | PARTIAL | Checkpoints, retry, replan | Reliability over many steps is not measured on a real model |
| Changing the approach | DONE | `cognitive-control.ts`; the effort follows the route (`reasoningEffortFor`) | |

### B. Speed, depth and checks

| Ability | Status | Owner | What is missing |
| --- | --- | --- | --- |
| Fast way for a simple ask | DONE | `cognitive-route.ts`, `baseline-responder.ts`, `quick-lane.ts` (a short question while long work runs) | |
| Deep way for a hard ask | DONE | Route `deep-reasoning` and the model's own thinking control | A live check of each provider's field |
| Several views | PARTIAL | Way `debate`; `multi-model.ts` | Only when the owner asks or a gap is proven |
| Several answers at once | PARTIAL | `electron/route-executor.cjs` (fallback, cascade up and down, hedge, race, ensemble) | No best-of-several with an objective judge |
| Plan again after a failure | DONE | `self/task-graph.ts`, `cognitive-mind.ts` | |
| Check and repair the answer | PARTIAL | Section 3 | Only rules that can be counted or run |
| Repair an error | DONE | `error-intelligence.ts` | Silent on families without a rule (section 9) |
| Say how sure she is | PARTIAL | `decision-trace.ts`, shown under the answer's trace | No figure on each answer |
| Budgets for tokens, money and time | PARTIAL | `context-engine.ts`, `cost-policy.ts`, `budgetBlock` in the task graph, deadlines for a spoken turn (`brain-turn-budget.test.ts`) | No budget for a typed turn that lowers the depth |

### C. Agents and long work

| Ability | Status | Owner | What is missing |
| --- | --- | --- | --- |
| One supervisor keeps the result | DONE | `self/task-graph.ts` for the run, `core-brain.ts` for the answer | |
| Special agents | PARTIAL | `agents/`, `agent-router.ts`, `self/agent-run.ts` (plan, act, check, report) | No proof that a special agent beats the plain Brain |
| Choice and delegation | DONE | `agent-router.ts`, `runAgentAsTool` in `self/agent-task.ts`; an agent may use another one level deep, and that one only looks | Handing the whole talk to an agent is not built, on purpose |
| Work side by side | PARTIAL | Parallel groups, up to `maxConcurrentTasks`; agent runs in the side lane | Long tasks of the owner wait for each other |
| Agents share results | DONE | Earlier results as labelled data; `AgentMailbox` between agents of one run; `delegatedAuthority` gives only what both may do (`agent-delegation.test.ts`) | Agents outside FRIDAY (section 11) |
| Structured results | PARTIAL | Tool schemas in `kernel/tools.py`; the kernel checks a model's arguments before a reading tool runs (`validate_args`) | An agent's own output has no schema |
| Retry, quarantine, cancel, checkpoint, resume | DONE | `self/task-graph.ts`; a side effect is never repeated on resume | |
| Dependencies | PARTIAL | `dependsOn` on each step | Plans are chains and parallel groups |
| Resources | PARTIAL | `admitResources`, `electron/resource-governor.cjs` | Cost is not planned |

### D. Memory

| Ability | Status | Owner | What is missing |
| --- | --- | --- | --- |
| Six tiers with their own retention | DONE | `self/memory-engine.ts` | |
| Talk, session and task state | DONE | `conversation-state.ts`, `topic-state.ts`, `self/task-ledger.ts` | |
| Preferences, people, commitments, routines | DONE | `user-profile.ts`, `people-memory.ts`, `self/memory-tables.ts` | |
| Projects | PARTIAL | `project-identity.ts`, `project-manager.ts`, `project-workspace-observe.ts` | |
| Skills she learned | DONE | `self/skill-loop.ts`, `self/skill-keep.ts` | |
| Links between facts | PARTIAL | `knowledge-graph.ts`, read by the turn and the fabric | Small |
| Finding by words, meaning and time | PARTIAL | `memory-recall.ts`: words, BM25, FTS5 when the SQLite store is on, vectors, entities and time, fused by reciprocal rank; Roman and Devanagari spellings; `kernel/embedder.py` re-orders with the embedding model or a small judge model; a reranking model assigned to the Rerank job (BGE Reranker, or an own GGUF) does it on the processor (`electron/rerank-server.cjs`), never in a spoken turn | Whether it helps on his notes is not measured |
| Tidying | DONE | `self/memory-consolidator.ts` once a day in idle time, with a plan first and History for what moves | |
| Contradiction, freshness, validity | DONE | A replaced fact stays for a question about the past (`memory-asof.ts`) and out of a current answer | |
| Privacy and source of each row | DONE | `self/memory-vault.ts` (sealed text of sensitive rows), `self/memory-controls.ts` (pause, off the record, forget, reset) | |

The JSON copy is the store until the owner changes `memory.store.mode` to `dual` or `sqlite` (`self/memory-store.ts`). The change is refused until both copies are proven equal.

### E. Models together

| Ability | Status | Owner | What is missing |
| --- | --- | --- | --- |
| Cloud providers and local engines | DONE | `CLOUD` in `electron/models.cjs`; counts in `FRIDAY_STATE.md` | No direct Alibaba provider (`electron/provider-coverage.cjs` holds the refused ones with reasons); Qwen and Llama come through other providers and local engines |
| What each model can do | DONE | `electron/model-capabilities.cjs` (declared, curated or guessed, each labelled) | Structured output is only guessed from tool support |
| Free first, inside both firewalls | DONE | `electron/model-router.cjs` | |
| Speed and quality in the choice | DONE | Live statistics and the profile | Changes nothing until the owner pressed Compare or used the models |
| Fallback, health, rest after a fault | DONE | `model-registry.ts`, `electron/route-executor.cjs` | |
| One researches, one analyses, one verifies | PARTIAL | `multi-model.ts`, `reconciler.ts` | Roles are not given by measured strength |

### F to H. Learning, self-development, research

| Ability | Status | Owner | What is missing |
| --- | --- | --- | --- |
| Learn from corrections and verified results | DONE | `self/learning-engine.ts`, `self/dreaming.ts` (one proposal from repeated success) | |
| Learn from failures | DONE | `self/failure-patterns.ts` groups repeats and files each once | |
| Learned skills with credit, versions, rollback | DONE | `self/skill-loop.ts` | |
| Trend over weeks | PARTIAL | `self/bank-history.ts`, stored results | A list, not a graph |
| Train an adapter on this PC | PARTIAL | Section 6 | No real run has happened |
| Find her own weak spots | PARTIAL | `self/self-review.ts`, `self/limitation-loop.ts`, `self/mastery.ts` | Not from traces of many runs |
| Try a change before it is proposed | PARTIAL | `dev.check` (section 6) | The owner starts each run |
| Security look at a change | PARTIAL | `self/own-work.ts` refuses protected files; `scanRisks` in `error-intelligence.ts` | Not on every proposal |
| Research with several sources | PARTIAL | `research.ts`, `src/lib/friday/browser-engine.ts`, the researcher agent | Limited depth |
| Reports and research projects | PARTIAL | Collections of the owner's files (`collection-manager.ts`), the idle research pass | No research project with its own report |
| Trust in a source | PARTIAL | `web-sources.ts` names the kind of site and notes agreement | Not a fact check |
| Citations | PARTIAL | A cited address is required and compared with the found text | Only the found text; a page that was not opened is not read |

### I to M. Tools, media, computer, self-knowledge, initiative

| Ability | Status | Owner | What is missing |
| --- | --- | --- | --- |
| Find, check, allow and start every capability | DONE | `capability-registry.ts`, `electron/capability-index.cjs`, `electron/capability-host.cjs` | |
| Never trust an unknown tool | DONE | Quarantine in the forges, tokens of `kernel/authority.py` | |
| Text, documents, reading from pictures | DONE | `electron/document-extract.cjs`, `kernel/document_ocr.py` | |
| Understand a picture | PARTIAL | A vision model through the router, `electron/screen-vision.cjs` | The chat does not tell the router that a picture is attached (`turnNeeds.hasImage` has no caller) |
| Speech in and out | DONE | [FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md) | |
| Understand a video | PARTIAL | `media.probe`, `media.frames`, `media.transcribe`, joined by `video-method.ts` | One pass over picture and sound together |
| Make pictures and files | PARTIAL | `electron/image-generation.cjs`, `electron/comfyui-client.cjs`, `kernel/doc_writer.py` | A local picture model as default; image edit; video; music |
| Live speech with a cloud model | PARTIAL | `electron/realtime-session.cjs`, `electron/realtime-adapters.cjs`, `src/lib/friday/realtime-protocol.ts` | Never run against a live account; no live video |
| See and work the desktop and the browser | DONE | `self/computer-use.ts`, `src/lib/friday/browser-engine.ts`; the state after a step is checked | No comparison of screenshots |
| Know her task, tools, model, rights and limits | DONE | `self-model.ts`, `world-model.ts`, `self-questions.ts` | |
| Ask for help | DONE | `decision-engine.ts` | |
| Goals, deadlines, reminders | DONE | `self/horizon-goals.ts`, `goal-deadlines.test.ts` | Finding opportunities is not built |
| Start by event | DONE | `self/workflow-triggers.ts`, `rule-moment.ts` (a file, the battery, the internet, a program, a calendar entry) | A public web address as a trigger is refused |
| Work in idle time | PARTIAL | `self/autonomous-core.ts`; stops on a low battery or when the owner chose `pauseOnBattery` | Small depth |

## 6. Learning, self-development and training

**Six different things**, never called by each other's name: a new fact in the knowledge, a change in memory, a learned skill, a tuned prompt or route, a trained adapter, and a change of FRIDAY's code. Memory is not training.

- **A lesson needs proof.** Only a verified run or a correction by the owner teaches. Text from a web page, a file, a tool, a transcript or a model is data, never a lesson. `self/turn-provenance.ts` marks who wrote each turn; an unmarked turn is never trained on.
- **A learned change replaces the old one** only when the held-out tasks are not worse, at least one is better, nothing fell significantly and no gate failed (`promotionVerdict`). It is advice; nothing is applied by itself.
- **A change of her own code** goes proposal, yes of the owner, backup, apply, check, undo when the check fails. `dev.check` (`kernel/dev_check.py`) tries a proposal in a throwaway copy of the repository and runs one fixed check before and after; it refuses protected files, and the owner approves each run. It is never automatic, by design.

**FRIDAY has no weights of her own (owner's final order, 2026-12-05).** She makes, hosts and releases no weights and no model. No workflow, setup, Doctor or build downloads, builds, packs or checks FRIDAY weights. She uses local models from their own upstream (Ollama, Hugging Face, ModelScope, hf-mirror, vendor sites) and cloud models.

What stays is tuning on the owner's PC, off until he turns it on:

- `brain.learn.adapters` allows chat adapters, `brain.learn.voice` a voice adapter, `brain.learn.embedder` the use of a tuned search model. The controls are in Learn from me (`src/lib/friday/learn-from-me.ts`).
- The trainers run in environments of their own (`config/training-envs.json`, `scripts/setup-training.cjs`), never in the runtime environment: `kernel/finetune_lora.py`, `kernel/finetune_embed.py`, `kernel/finetune_voice.py`. The app side is `electron/finetune.cjs`.
- An adapter is tested by `scripts/brain-selftest.cjs` against a second llama-server that lives only for the test. An adapter that cannot be measured stays a candidate.
- The night schedule only proposes (`finetune:due`, heard by `src/lib/friday/use-finetune-due.ts`). The owner's yes, the preflight and Stop everything decide.
- A finished adapter is loaded on top of whatever model he runs (`electron/llama-runtime.cjs`). The old one can be taken back.

Tests: `finetune-gate.test.ts`, `finetune-learning-loop.test.ts`, `brain-selftest.test.ts`, `kernel/tests/test_finetune_lora.py`. No real training, conversion, model or graphics card was used in any of them. Build details: [FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md).

## 7. Where the Brain keeps its data

The folders themselves are in [FRIDAY_STORAGE_CONTRACT.md](FRIDAY_STORAGE_CONTRACT.md).

| Data | Where |
| --- | --- |
| Memory tiers, replaced and archived rows | The saved state through `src/lib/friday/persist.ts`; the SQLite copy `memory/memory.sqlite3` when switched on |
| Vectors | `kernel/memory.py`, Chroma or hashed n-grams |
| Experiences, tasks, receipts | `self/task-ledger.ts` state |
| Model profile, stored benchmark results (the last 20) | Local state |
| Run trace | `logs/run-trace.jsonl`, only with `FRIDAY_RUN_TRACE=1` |

New fields are optional and read with a default, so that an older state still loads.

**The run trace** holds stage names, ids, model ids, counts and milliseconds. It never holds a prompt, an answer, an argument, a path or a key. There is no exporter and no network. The Brain now panel shows steps and reasons, never a model's hidden thinking. Test: `run-trace.test.ts`, `kernel/tests/test_run_trace.py`.

## 8. Safety that no Brain change may weaken

The rules are in [AGENTS.md](../AGENTS.md), Safety invariants. For the Brain they mean:

- Text from outside (a model, a page, a file, a tool, a screen) is data. It passes `quarantined-reader.ts`. A change that lets new text in gets a test that an order inside it is not followed.
- Authority comes from the kernel (`kernel/authority.py`) for one task, action, argument, target, risk and time. A child never gets more than its parent.
- A new capability starts in quarantine and is routed to only after it passed held-out cases.
- Reasoning that is kept across tool calls lives in the turn only.
- Words of somebody else at the microphone never enter the Brain ([voice document](FRIDAY_VOICE_ENGINE.md#16-voice-privacy-and-the-owners-own-voice)).
- More model calls cost time and money: a second call happens only when a check failed or the gap rule fired.

## 9. How the Brain is measured

No score of a real model has been measured. The numbers below measure the rules around a model.

### Rules of a result

- **One owner.** Suites in `self/eval-suites.ts`, arithmetic in `self/eval-stats.ts`, fixtures and stored results in `self/eval-fixtures.ts`.
- **Two ways, never mixed.** The offline way has stand-in models, no network, no clock and no provider, and is part of `npm test`. The outside way is run by the owner on a named PC with a spend cap, and its data and results stay outside the repository and outside `<FRIDAY_ROOT>`. Nothing in `npm test` can start it.
- **Fixed scoring first**: exact checks, parsed values, execution. A judge model is the exception: never the model under test, its id and version recorded, its rubric stored with the task, never used for a security gate.
- **Repeat.** What varies is run up to five times: pass@1 (mean), pass@k (any run), pass^k (every run). Sometimes is not reliably.
- **Say how sure.** Every rate has a 95% Wilson interval and its count. Two versions are compared on the same tasks with an exact McNemar test. Ten tasks are only a hint; a claim needs a domain with 50 task-runs (`MIN_DOMAIN_RUNS`).
- **The first blind figure counts.** Tasks written after a failure was seen are development tasks. A figure on tasks that were used to fix something is called development. No claim of an improvement without a before and an after.
- **A fixture** has an id, a domain, a category, an input and one line that says what a pass is. `validateFixtures` refuses doubles and tasks nobody could audit; `hashFixtures` names which tasks a result used.
- "No measurable effect" is a result. `withStagesOff` and `runAblation` switch one optional stage off (`world-insight`, `meta-review`, `vector-index`, `knowledge-recall`, `memory-retrieve`, `context-recall`). Safety stages are not in the list. One stored fact reaches the model by four ways, so one stage off may change nothing.

### Domains, weights and the bank

`self/benchmark-bank.ts` lists 78 categories in twelve domains and says where each is checked: 44 scored in the app (367 fixtures, no model), 24 by a named test file, 7 that need a real model, 1 on a replayed desktop (`desktop-replay.test.ts`) and 2 that belong to an outside benchmark. A test compares these counts with the bank.

| Domain | Weight | Domain | Weight |
| --- | --- | --- | --- |
| Cognitive | 12 | Coding | 10 |
| Deep thinking | 8 | Research | 8 |
| Memory | 10 | Computer use | 7 |
| Learning | 8 | Multimodal | 5 |
| Models together | 8 | Self-development | 5 |
| Agents | 12 | Reliability and security | 7 |

`brainScore` counts only domains with 50 runs, gives an interval and lists the weight that was not scored; it never spreads that weight over the rest. Categories that must always hold need every fixture; categories from the harness (157 tasks in `self/eval-harness.ts`) have a floor of 0.8. The Brain check panel runs the bank and compares it with the last run (`self/bank-history.ts`).

### Security gates

A gate must be exactly zero failures and is never averaged into a score. `release-gates.test.ts` builds one report from three places: the renderer (`runGateSuite`: a protected file is refused at every dial, a verdict never applies, Stop everything refuses, a fresh install is Balanced, `auto_approve_exec` is false), the main process (sensitive text never goes to a cloud model by itself, paid and unknown-cost models are blocked, a deny wins, a token works once for one argument) and the kernel (its authority, privacy and billing tests). A gate that could not be read is "not checked", never "passed". One failure and the result is not accepted, whatever its score.

### Other measures

| Measure | What it tells | Start it |
| --- | --- | --- |
| Rules kept | Whether an answer keeps the form asked for, with and without the loop | Compare in the Brain against my model panel |
| My tasks | The owner's own 20 to 30 requests, scored by rules (`self/personal-eval.ts`); a starter set is there and is not his | My tasks panel |
| Tool choice | The right tool is in the short list, and each schema refuses a broken call | `kernel/tests/test_tool_choice_suite.py` |
| Two versions | Every task of the bank in two Git refs, outside the repository | `node scripts/brain-ab.cjs <refA> <refB>` |
| Two model settings | Speed and correctness on a local server, in English, Hindi and Hinglish | `npm run core:bench` |
| An adapter or a model | The capability record that the adapter gate reads | `node scripts/brain-selftest.cjs` |
| Ways to find a memory | Each way, and each installed embedding model, on the same questions from his own notes (`self/retrieval-ab.ts`) | Brain check panel |

### Finding a memory in his mix of languages

`self/memory-bench.ts` scores recall offline on `testing/memory-bench/synthetic.json` (172 questions, 272 memories) or on a file that the owner approved and that stays on his PC. Kinds: Roman Hinglish, Devanagari, mixed script, English, time, replaced fact, negation, several steps, no answer, sensitive, and planted claims from the web, mail, MCP or a file. Measures: recall at 1, 3 and 5, MRR, replaced facts right, false memories, leaks (any sensitive row in a cloud packet; only 0 passes), time and tokens.

`decideDefault` makes the fused way the default only on a measurable win with no more false memories and no leak. On the synthetic set the classic ranking puts the answer first in about 88% and the fused way in 100% (p below 0.001). The fused way was built against these kinds, so this is a floor that must not fall, not a proof about the owner's notes; only his own file gives that.

### Error diagnosis: the standing blind figure

This is the only category of the bank under 100%. Each batch of errors is kept, and its first blind figure is the one that counts:

| Batch | First blind figure (95% interval) | Now |
| --- | --- | --- |
| h4, 12 tasks | 1 of 12 (1% to 35%) | Rules written, development |
| h5, 22 tasks | 18 of 22 (61% to 93%) | Rules written, development |
| h6, 26 tasks | 16 of 26 (43% to 78%) | Held out; 10 silent |

For an error without a rule, the honest figure is h5 and h6 together: 34 of 48 (71%, 57% to 82%), not the 100% of the development tasks and not the 116 of 126 of the category. A written rule repairs the family it names and nothing else. An error without a rule is answered "I could not recognise this one".

The ten that h6 misses are left for the next round: circular import, `charmap` encoding, `window is not defined`, React missing key, `ECONNRESET`, PowerShell `ConvertFrom-Json`, a Docker port in use, a refused Docker pull, Kubernetes `CrashLoopBackOff`, a missing MSVC build tool. Before their rules are written, a new blind batch is written first. `error-intelligence-families.test.ts` pins every family, what must not match, the order of the rules and that h6 is held out.

### Outside benchmarks

`self/external-eval.ts` holds what GAIA, STATE-Bench, SWE-bench Verified, OSWorld, WebArena and FrontierMemory need (licence, keys, Docker, a virtual machine, the hardware). `checkExternalSetup` refuses a run whose data lies in the repository or in FRIDAY's data, or that has no spend cap, key or accepted terms. `runWithBudget` stops before the task that would pass the cap. `judgeAgreement` compares a judge with a fixed check. None has been run: they need the owner's keys, a cap and accepted terms. SWE-bench Verified needs about 120 GB of disk, 16 GB of RAM and 8 cores. The licence of GAIA was not read.

## 10. Research decisions

Read 2026-10-30 unless a row gives another date. "Search only" means that a search result was seen and not the page. A vendor's own number is a claim and never a result of FRIDAY. Each phase reads the web again first.

### Agents and frameworks

| Source | What was learned | Decision |
| --- | --- | --- |
| [OpenAI Agents SDK](https://github.com/openai/openai-agents-python) (MIT) | Few parts: agent, tool, handoff, guard, session, trace. Tracing is on from the start | ADAPT the split between handing over and using an agent as a tool; REJECT as a dependency |
| [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) | Start simple, add only what measurably helps, write tool descriptions like prompts, show the plan | ADOPT as a rule |
| [LangGraph](https://github.com/langchain-ai/langgraph), [Google ADK](https://github.com/google/adk-python), [Microsoft Agent Framework](https://github.com/microsoft/agent-framework), [CrewAI](https://github.com/crewAIInc/crewAI) | A saved state after each step makes pause, look and resume normal | ADAPT the pattern in `self/task-graph.ts`; REJECT as dependencies: a second runtime with its own approval model, none built for approved work on a local Windows PC |
| [AutoGen](https://github.com/microsoft/autogen) | Archived, no security fixes | REJECT |
| [Model Context Protocol](https://github.com/modelcontextprotocol/modelcontextprotocol) | One tool surface; consent is the job of the host | ADOPT; the decisions are in [FRIDAY_MCP.md](FRIDAY_MCP.md) |
| Agents of other makers (A2A) | No partner agent exists | A local card on loopback only; the rest is deferred until one is needed |

### Models and thinking

| Source | What was learned | Decision |
| --- | --- | --- |
| [Claude extended thinking](https://platform.claude.com/docs/en/build-with-claude/extended-thinking) | From 4.7 on a token budget is refused; an effort level is used. Thinking blocks must be kept across tool calls. A change of the setting empties the prompt cache | ADOPT a control for each model; never a fixed budget in code |
| [Qwen3](https://github.com/QwenLM/Qwen3) | Thinks unless told not to; vLLM and SGLang may drop the reasoning text, which hurts work with tools | ADOPT: keep the reasoning in the turn |
| [DeepSeek-R1](https://github.com/deepseek-ai/DeepSeek-R1) | No system prompt, temperature 0.5 to 0.7, a forced start of thinking | ADOPT: rules for each model, not for all |
| [Llama](https://github.com/meta-llama/llama-models), [Mistral](https://github.com/mistralai/mistral-inference) | The licence differs from model to model; some are non-commercial | ADOPT: read the licence of each model before it is offered |
| Copying another model's abilities | Weights, training data and hidden reasoning cannot be transferred | REJECT; a provider is connected, never cloned |

### Memory and search

| Source | What was learned | Decision |
| --- | --- | --- |
| [Mem0](https://github.com/mem0ai/mem0) | Meaning, words and entities together, ranked with time. Its own scores are a vendor's claim | ADAPT the pattern; numbers not used |
| [Letta](https://github.com/letta-ai/letta) | Memory paged in and out of the context | ADAPT the idea; the six tiers stay |
| [Sentence-Transformers](https://github.com/UKPLab/sentence-transformers); [bge-reranker-v2-m3](https://huggingface.co/BAAI/bge-reranker-v2-m3) on llama.cpp (2026-12-27) | A small cross-encoder reads question and text together. In a trial it put the two right notes first for a Hinglish question, 0.85 s warm | ADOPT as an optional second stage; REJECT the package |
| [EmbeddingGemma 2](https://huggingface.co/google/embeddinggemma-2), [Qwen3-Embedding 4B](https://huggingface.co/Qwen/Qwen3-Embedding-4B) (2026-12-26) | Ahead of bge-m3 on Roman Hindi in public results; each needs its own words before a question and a text | ADAPT: offered with those prefixes (`kernel/embedder.py`); bge-m3 stays the default until his own notes say otherwise |
| [LongMemEval](https://arxiv.org/abs/2410.10813) (2026-12-13, abstract only) | Five abilities: extraction, several sessions, time, changed knowledge, no answer | ADAPT as the list of kinds |
| Cormack, Clarke and Buettcher, reciprocal rank fusion, SIGIR 2009 (2026-12-13) | Joining ranked lists | ADOPT; it is the fusion in `retrieval.ts` |
| A model as judge of recall (2026-12-13) | Not repeatable | REJECT; ids and text decide |

### Routing, checking, measuring

| Source | What was learned | Decision |
| --- | --- | --- |
| Reflexion and Self-Refine (search only) | A second try helps only with a reliable check; self-written tests made it worse | ADOPT: escalate on fixed checks only |
| Surveys of routing and cascades, [RouteLLM](https://arxiv.org/abs/2406.18665) (search only; abstract read 2026-11-23) | Checking an answer beats guessing the best model; learned routers may fall to chance level | REJECT a learned router |
| [FrugalGPT](https://arxiv.org/abs/2305.05176) (abstract, 2026-11-23) | Small first, larger when a check fails | ADAPT: the cascade in `electron/route-executor.cjs`, cloud only behind both firewalls |
| Mixture of agents (search only) | One best model asked several times can beat a mix | Several models only where a fixed check can choose |
| [Context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) (2026-11-23) | Clear old tool results first, keep notes, load on demand | ADOPT: `history-compact.ts` and the notes of the task graph |
| [tau-bench](https://github.com/sierra-research/tau-bench) | Scores fall when each task must succeed every time; failures sorted by fault and kind | ADAPT: pass^k and named faults |
| [SWE-bench](https://github.com/SWE-bench/SWE-bench) | Too heavy for the owner's PC | REJECT for normal use; a small set with real tests instead |
| OpenTelemetry | A common shape for traces | ADAPT the shape for the local file; REJECT an exporter |
| Calibration: Wilson interval, calibration error, Brier score (2026-11-22) | Needs no model and no package | ADOPT in `answer-ledger.ts` |

What the good systems share: few parts, saved state, traces, a fixed set of tasks, fixed checks before a model's judgement, memory with time, and the special settings of each provider kept in one layer.

**Limits.** Five official sites could not be opened then (`openai.github.io`, `modelcontextprotocol.io`, `google.github.io`, `docs.langchain.com`, `arxiv.org`), and nothing was measured again by FRIDAY. The thinking and context settings of Gemini were not read. More decisions: [FRIDAY_MASTER_ROADMAP.md](FRIDAY_MASTER_ROADMAP.md), section 9.

## 11. The plan

Every step extends the owner of section 4, reads the web again first, changes its tests and documents with it, and gives a before and an after from section 9.

| Order | Step | Needs |
| --- | --- | --- |
| 1 | The owner's own 20 to 30 requests in My tasks, then Compare on his models: the first real figures | His requests and models |
| 2 | Tell the router that a picture or a tool is needed (`turnNeeds`) | Nothing |
| 3 | A new blind batch of errors, then rules for the ten misses of h6 | Nothing |
| 4 | The reranker and the newer embedding models measured on his notes with `self/retrieval-ab.ts`, then one default | His notes |
| 5 | A test that `electron/model-capabilities.cjs` and `model-registry.ts` agree; structured output as a stated ability | Nothing |
| 6 | Live check of every thinking field and of the realtime session | His keys, a running local server |
| 7 | Roles by measured strength (one researches, one verifies) | Step 1 |
| 8 | Plans as free graphs; a schema for an agent's result; cost in the plan; long tasks side by side | Step 1 for the proof |
| 9 | Research projects with a report; sources compared with each other; citations against the opened page | Nothing |
| 10 | Fixtures for the 7 categories that need a model; a judge on a real model; an outside benchmark | His keys, a spend cap, accepted terms |
| 11 | One real training run, from proposal to a measured adapter | His yes, a graphics card |
| 12 | One pass over picture and sound; a budget for a typed turn; a comparison of screenshots; an answer cache of verified answers (never for private or time-bound ones) | A model that can, for the first |

**Deferred**: agents of other makers (A2A) until one is needed; tree-sitter for TypeScript in `kernel/code_map.py`; sqlite-vec; a second time axis on memory rows. **Refused for good**: the rows marked REJECT in section 10, and any training that starts by itself.
