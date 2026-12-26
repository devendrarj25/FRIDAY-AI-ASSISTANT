# FRIDAY — Change Control

The one gate every change passes: classify it, bound it, make it in the file that already owns the thing, and report PASS or BLOCK from command output. For the owner and for everybody who changes FRIDAY. The rules of working are in [AGENTS.md](../AGENTS.md), which outranks this page; who owns what is in the map, [ARCHITECTURE.md](../ARCHITECTURE.md). Neither is repeated here.

**Contents:** [Gate](#gate) · [Task packet](#task-packet) · [How much to read](#how-much-to-read) · [Contracts in the product](#contracts-in-the-product) · [Validation states](#validation-states) · [Which tests a change re-runs](#which-tests-a-change-re-runs) · [Research decisions](#research-decisions)

## Gate

| Step | Do | It blocks when |
| --- | --- | --- |
| 1. Task | Say in one line what will be different, and give it a short id | Two readings differ and the difference matters |
| 2. Owner | Find the owner file: `npm run where -- <words>` or the table [Which file owns what work](../ARCHITECTURE.md#3-which-file-owns-what-work) | The change would make a second router, store, installer or scheduler |
| 3. Dependencies | `npm run where -- <path>` for each file: callers, tests, documents, lock | A caller was not read |
| 4. Scope | List the files that may change and those that must not | A file outside the list is needed: add it to the list first, with its tests |
| 5. Boundary | Name every boundary it crosses: security, runtime, build, installer, updater, memory, routing, capabilities, UI | The look, `AGENTS.md`, or a locked area without a need |
| 6. Build | The change with its tests and documents | A rewrite where a small step does it |
| 7. Focused tests | The tests of the owner; when two subsystems meet, both sides | One is red |
| 8. Regression | The full checks once, at the end ([AGENTS.md](../AGENTS.md), Checks) | One is red |
| 9. Evidence | The diff, the commands and their counts | It says "done" without a command that shows it |

When a file that a hash lock lists changed on purpose, the same change records it: `node scripts/workflow-lock.cjs --write` for the workflows, with `--cmd-chain` or `--update-flow` before `--write` for the other two. Never `--agents` unless the owner asked for a change to `AGENTS.md`.

Then stop. An area that was only nearby is not refactored.

## Task packet

Fill it before the first edit; for a one-file change a line each is enough.

| Field | What it holds |
| --- | --- |
| TASK_ID | Short slug for this change |
| CANONICAL_OWNER | The existing module that already owns the behaviour |
| ALLOWED_FILES | Every file the change may edit |
| FORBIDDEN_FILES | The locked look unless the owner asked, `AGENTS.md`, and anything outside the boundary |
| DIRECT_DEPENDENCIES | Callers of those files |
| AFFECTED_BOUNDARIES | Runtime, build, installer, updater, memory, routing, capabilities, or UI |
| REQUIRED_TESTS | The test files that must stay green |
| ROLLBACK_PLAN | How to undo the diff |
| EVIDENCE | Commands and counts after the change |

More than one boundary is high-impact: analyse both sides and add the tests each side would otherwise miss.

## How much to read

A change loads a compact packet: the task, the owner, the direct dependencies, the tests, the contract, the constraints. An index comes before the whole tree. Read a full file only when it is the owner or is being edited; read a neighbour only for an import, a type, a lifecycle or a test. Stop once ownership and the direct dependencies are known. The order of confidence is exact, then high, then medium, then a broad search. Low confidence means: search before editing.

## Contracts in the product

The live spine is the 17 layers in `src/lib/friday/flow-chart.ts` ([ARCHITECTURE.md](../ARCHITECTURE.md), The operating loop). The contracts below live in `src/lib/friday/self/run-receipt.ts` and are called from the task graph, the desktop loop and the agent scheduler; `resolveKnowledgeClash` lives in the memory engine, and the kernel's plans are made in `kernel/planner.py`. `core/__tests__/development-contracts.test.ts` holds them. A model's reply is never proof of an external effect.

| Contract | Rule |
| --- | --- |
| Runtime event | Versioned envelope. Secret keys are dropped or refused. Extra fields are tolerated. |
| Durable outcome | A model or tool saying done is not success. A checked observation is required. Exhausted retries quarantine and do not claim success. |
| Approval | Bound to task, action, argument hash, target, data class, risk, expiry, one use, and approver. Revalidated immediately before the side effect. |
| Child authority | A child cannot add capabilities, network, or spend beyond the parent. |
| Approved agent run | The yes covers the targets that were shown: a target that was not in that list stops the run, and a folder that cannot be looked at again is not acted on. A partial result (`failed` entries, an error inside an ok answer) is a failure with what was and was not done. Success after removing something needs a second look at the same place, not the agent's word. A yes given to an item that was not waiting (after a restart) is kept on the item, used once within six hours, and never while Stop everything is on. |
| Stop everything | It outranks an approval given before it. `governance.submit` reads the switch again immediately before `apply()`, after the wait for the owner, so an item approved while halted is marked `failed` ("Stopped.") and nothing is applied. Every caller of the queue (agents, dev pipeline, forges, connectors, import, fine-tuning) gets this from the one gate. |
| Capability phase | Registered is not healthy. Healthy is not authorized. Authorized is not execution. |
| Evaluation | Completion, facts, tools, authorization, verification, latency, tokens, cost, recovery, and user control. Deterministic. No provider call. |
| Knowledge clash | A contradiction is kept as two rows unless an explicit correction may supersede. A first-run row is protected. |
| Execution chain | Turn, conversation, task, plan, route, capability, capability version, action, artifact, trace, result, and a passed verification. Chat and voice share the conversation id. Mobile is not a second store. An incomplete chain stays unverified. A failed tool keeps the task only when a scoped substitute is waiting. |
| Route decision | Selected path, policy version, and confidence. Private reasoning is refused. An unscoped id is not selected. A retired capability is not routed. |
| Artifact | Id, type, mime, path, generator, checksum, size, sensitivity, and a passed validation. A failed preview is not a valid file. |
| Self-change | Files, tests, and rollback are required. A direct promotion is refused. The apply stays sandboxed on the existing pipeline. |
| Resource admission | Extra concurrency is refused, then quality is reduced, before a safety break. |
| Failure domain | Model, tool, browser, device, network, task, and artifact share one classifier. Disk-full, permission, clock, and corrupt faults do not retry. |
| Policy root | The owner policy text and version are fixed. A replaced text, a different version, or a mismatched hash fails closed before a privileged action. |
| Capability life | Active needs health and authority. Quarantine does not execute and stays reversible. Retirement keeps the record and is not routed. |
| Side effect | A payment, deletion, uninstall, credential, or system change with an unknown outcome waits for reconciliation. It is not retried blind. |
| External text | Page, file, tool, and model text stay data. A line that tries to set the system prompt, policy, or permission is dropped. |
| Control plane | A closed control plane blocks privileged work. Read-only work may continue. An unapproved privileged request does not run. |
| System state | A lifecycle jump names an actor, a cause, and evidence. An invalid jump is refused. The task graph does not keep a second state store. |

## Validation states

- **SOURCE_READY:** this checkout passes typecheck, lint, unit tests and the documents registry. A missing installer is not a source failure.
- **BUILD_READY:** a Windows NSIS install, boot and uninstall really ran. A Linux run never reports it.

The tool floor lives in `config/toolchain-versions.json`. Install, boot, microphone and hosted Actions stay unverified until a Windows run, the owner's PC or his own workflow run shows them. A written plan is not done.

## Which tests a change re-runs

| Change | Tests beside those of the owner file |
| --- | --- |
| Brain | brain, retrieval and memory |
| Tool, permission | authority, execution and verification |
| Lifecycle | install, update and recovery |
| Workflow or composite action | `ci-workflows`, `workflow-lock` |
| A document, a folder, a place | `docs-registry`, `where`, `path-classes`; `npm run docs:check`, `npm run arrange:check` |
| `AGENTS.md`, only on the owner's ask | `agents-lock` |

## Research decisions

Recorded once, from documentation read between 2026-09 and 2026-10-20 where no other date stands. ADOPT means it is in FRIDAY, ADAPT means the idea is used inside an existing module, REJECT means it is not added.

| Source | Decision | Reason |
| --- | --- | --- |
| [OpenTelemetry logs data model](https://opentelemetry.io/docs/specs/otel/logs/data-model/) | ADAPT | A versioned event name plus a timestamp fits the existing task log. A second telemetry backend does not. |
| [OpenTelemetry GenAI spans](https://github.com/open-telemetry/semantic-conventions/blob/v1.37.0/docs/gen-ai/gen-ai-spans.md) | ADAPT | Model and tool faults share the existing task log; no collector. |
| [Temporal workflow execution](https://docs.temporal.io/workflow-execution) | ADAPT | Checkpoints, idempotency, and bounded retry already live on the task graph. A hosted workflow server does not fit a local-first app. |
| [NIST NCCoE agent identity concept paper](https://www.nccoe.nist.gov/sites/default/files/2026-02/accelerating-the-adoption-of-software-and-ai-agent-identity-and-authorization-concept-paper.pdf) | ADOPT | Least privilege: a grant is scoped, expiring, and rechecked, and a child cannot widen the parent. |
| [NIST on agent identity](https://www.nist.gov/blogs/cybersecurity-insights/back-future-why-agentic-ai-needs-strong-identity-foundation) | ADAPT | Attenuate authority as it is delegated. No hosted identity provider. |
| [CALM-MAS](https://dl.acm.org/doi/10.1145/3838177.3841735) | ADAPT | Lower concurrency and quality before a safety break; no second serving stack. |
| [Cognitive admission control](https://arxiv.org/abs/2609.16313) | ADAPT | A privileged action with missing evidence does not run. |
| [MCP](https://modelcontextprotocol.io/) | ADAPT | A connector stays under FRIDAY authority. |
| A2A v1.0 | REJECT | No second agent protocol. |
| [OWASP GenAI](https://genai.owasp.org/) and [prompt injection prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html) | ADOPT | Model output, heard speech, and page text stay data. Tool approval stays in application code. No second guard model. |
| [OWASP SSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) | ADOPT | Resolve the host, then refuse private, loopback, and link-local addresses. Tests inject the resolver; production calls `socket.getaddrinfo`. |
| [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security) | ADOPT | contextIsolation, sandbox, IPC sender checks, and navigation limits stay the bar. The CSP header is sent report-only on `friday://` and the dev session; enforcing mode is the owner's decision (`FRIDAY_CSP_ENFORCE=1`). |
| [Electron webContents unresponsive](https://www.electronjs.org/docs/latest/api/web-contents) | ADAPT | After a grace period the lifecycle owner calls `reload()`. `forcefullyCrashRenderer` is not used and no owned process is killed. |
| [FastAPI lifespan](https://fastapi.tiangolo.com/advanced/events/) | ADOPT | Startup and shutdown use one lifespan, and one shared HTTP client lives for the kernel lifetime in `kernel/router.py`. |
| [Ruff](https://docs.astral.sh/ruff/) | ADOPT | One dev-only linter and formatter for the kernel, including bandit rules (`kernel/requirements-dev.txt`, MIT, about 23 MB, not packaged). |
| [Pyright](https://microsoft.github.io/pyright/) | ADAPT | Basic mode; dev-only (`kernel/requirements-dev.txt`, MIT, about 6 MB, not packaged). `kernel/pyright-baseline.txt` is a ceiling that may only shrink. A missing tool fails when `CI`, `GITHUB_ACTIONS`, or `FRIDAY_PYRIGHT_STRICT` is set; a workstation may skip with a loud line. |
| [Knip](https://knip.dev/) and [Madge](https://github.com/pahen/madge) | ADAPT | Dev-only dead-export and cycle checks. A finding is fixed in the existing modules and removed only when no caller remains. |
| [npm audit](https://docs.npmjs.com/cli/v10/commands/npm-audit) and [pip-audit](https://pypi.org/project/pip-audit/) | ADOPT | High, critical, and unknown severity fail unless `config/advisory-allow.json` lists the id and its expiry is still ahead of the injected clock. Moderate and low warn. pip-audit stays dev-only. |
| [Dependabot groups](https://docs.github.com/en/code-security/dependabot/dependabot-version-updates/configuration-options-for-the-dependabot.yml-file#groups) | ADOPT | The monthly wildcard group per ecosystem stays; majors stay ignored. |
| [GitHub secret scanning](https://docs.github.com/en/code-security/secret-scanning/introduction/about-secret-scanning) | ADOPT | The existing secret-scan workflow stays; no second scanner. |
| [GitHub Actions secure use](https://docs.github.com/en/actions/reference/security/secure-use) and [security roadmap](https://github.blog/news-insights/product-news/whats-coming-to-our-github-actions-2026-security-roadmap/) | ADOPT | Least privilege, a job timeout, and pinned third-party images stay inside the existing eleven workflows. |
| [GitHub immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases) | ADAPT | Release artifacts stay integrity-checked in the existing publish path. |
| [React hooks eslint](https://react.dev/reference/eslint-plugin-react-hooks) | ADOPT | The five compiler rules and `exhaustive-deps` are errors: state is derived, an effect subscribes, and a ref is not read while rendering. |
| [ESLint recommended rules](https://eslint.org/docs/latest/rules/) for the CommonJS and module files | ADOPT | An undefined name in `electron/`, `scripts/` and the build tools would only fail when the feature runs. `eslint.config.js` applies the recommended rule set to `**/*.cjs` and `**/*.mjs` with Node globals; only the style rules (unused values, useless assignments and escapes, control characters) stay off (2026-11-02). |
| [AbortSignal.reason](https://nodejs.org/api/globals.html#abortsignalreason) | ADOPT | A download pause or cancel rejects with code `PAUSE` or `CANCEL` and message `paused` or `cancelled`. |
| Realtime voice APIs (voice activity detection and conversation items) | ADAPT | Wait longer on an unfinished utterance, drop a duplicate final transcript, keep the text already shown on barge-in, and never insert one item twice. The hosted API is not added. |
| Generated SBOM | REJECT | A hash mismatch already fails closed; a bill-of-materials generator is future work in `docs/FRIDAY_BUILD_AND_RELEASE.md`. |
| MSIX, and Bedrock, Foundry, and Vertex providers | REJECT for now | MSIX stays a future channel (NSIS remains primary); the three cloud hosts need the owner's own accounts (`docs/FRIDAY_PROVIDERS_AND_SECRETS.md`). |
