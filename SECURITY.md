# FRIDAY — Security Policy

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Current shipping version: 1.3.5.7**

**Owner:** Devendra Singh Meena (`devendrarj25`). Official repository:
https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT.

This file says which line receives fixes, what the app refuses to do, which
GitHub secret names exist, how the repository's own automation is kept safe, and
how to report a flaw in private. It is for the owner, for anyone who reads the code
for a flaw, and for anyone who changes it. How a provider key is stored is
[docs/FRIDAY_PROVIDERS_AND_SECRETS.md](docs/FRIDAY_PROVIDERS_AND_SECRETS.md). The
rules for any tool that works on this repository are [AGENTS.md](AGENTS.md).

**Contents:** [Supported versions](#supported-versions) · [Scope](#scope) · [What the app keeps closed](#what-the-app-keeps-closed) · [Agent risks](#agent-risks-owasp-top-10-for-agentic-applications-december-2025) · [Awareness, MCP and self-write](#awareness-mcp-and-self-write-2026-12-12-linux-fixtures-only-unverified-on-windows) · [Toolkits and added tools](#toolkits-and-added-tools-2026-12-25-linux-tests-only-unverified-on-windows) · [Added items, plugins and unattended work](#added-items-plugins-and-unattended-work-2026-12-26-linux-tests-only-unverified-on-windows) · [Channels](#channels-2026-12-26-stand-ins-only) · [GitHub Secrets](#github-secrets) · [Repository automation](#repository-automation) · [Update integrity](#update-integrity) · [Reporting](#reporting)

## Supported versions

Only the current public line receives security fixes. Older builds are not
maintained. When a fix ships, it ships in that current line.

| Version           | Security fixes |
| ----------------- | -------------- |
| 1.3.5.7 (current) | Yes            |
| Older releases    | No             |

## Scope

FRIDAY is one owner's Windows app. The useful report is a flaw in this
repository: the desktop bridge, secret storage, update checks, workflow
permissions, or a kernel tool that runs without the approval the code
requires. A missing feature, a design choice recorded in
[FRIDAY_STATE.md](FRIDAY_STATE.md), and a public issue that describes an
exploit are outside this policy.

## What the app keeps closed

The renderer does not spawn arbitrary processes. `electron/preload.cjs`
exposes an allowlisted `window.friday` bridge. Every channel that bridge
calls has a handler in the main process. Chat and tools go through the
main process. Exec-tier kernel tools (`kernel/tools.py`) wait for desktop
approval. `config/kernel.yaml` sets `automation.auto_approve_exec: false`.

Stop everything and the shell gate: the agent shell classifier splits the line into arguments the way sh, PowerShell and cmd would and checks each against a per-command rule table (allowed flags, value flags, positionals); anything else is exec: unknown or quoted flags, URLs, UNC paths, shell metacharacters, chains other than `&&`, and network commands (ping, Test-Connection, npm view, winget, choco and scoop search); in a folder with its own repo or project files only cmd built-ins pass; both copies run one shared case-table test. Main learns the halt synchronously over `autonomy:halt-sync`; a corrupt or unreadable autonomy state file reads as halted and only the main window's main frame can send `autonomy:halt-sync`; restart and shutdown asks refuse while halted, before and after the ask; the Brain stops with Stop everything and Approve while halted denies. Boot memory merge runs once under a lock, and ids forgotten during a merge stay forgotten. Detail: [docs/FRIDAY_MASTER_FLOW.md](docs/FRIDAY_MASTER_FLOW.md). UNVERIFIED on Windows.

Each FRIDAY window sets `contextIsolation`, turns `nodeIntegration` off, and
sets `sandbox`. `no-sandbox` is only the boot self-test switch. The window
may navigate to `friday://app` or the dev-server origin
(`electron/navigation-policy.cjs`). A new window is denied and opened
outside the app. The session grants `media` and denies every other
permission. The packaged page sends a report-only Content-Security-Policy
(`electron/csp.cjs`). Enforcing mode stays off unless `FRIDAY_CSP_ENFORCE=1`.
Violations show in the Doctor.

The privacy firewall (`electron/privacy-firewall.cjs`) hard-stops SENSITIVE
data: secrets, keys, and identity or financial numbers. Other content may use
an already-connected provider.

The billing firewall (`electron/billing-firewall.cjs`) does not make a paid
model a silent default.

Raw key, pointer, OCR and clipboard actions in `kernel/control.py` check UI
Automation first (`_secure_guard`, `kernel/uia_tree.py` `secure_refusal`). A
secure prompt, a focused password field (read directly from the focused
element) or a password under the pointer stops the action. A password node with
unknown bounds blocks pointer actions, and a cut tree with an unreadable focus
refuses keys and screen reads. Typing is split into 8-character chunks and the
focus is checked again between chunks. Without `comtypes`, `perceive` does not
fall back to OCR. `fs.write` keeps a before-copy of an existing file under
`<workspace>/.friday-trash/before-write/` and returns an undo handle; the
Recycle Bin toolkit lists these copies and puts one back after asking. Tests: `kernel/tests/test_control_secure_guard.py`,
`kernel/tests/test_control_secure_depth.py`. Real UI Automation password
detection and the hit-test pixel space are unverified on the owner's PC.

`kernel/env_guard.py` `guard_public_url` refuses a non-public address after
resolving the host. Production uses `socket.getaddrinfo`. A test passes a
fake resolver. The kernel suite refuses a public DNS lookup or a public
connect unless that test's node id is listed in `kernel/tests/NETWORK_ALLOW.txt`.

Publisher identity cannot be changed from Settings or chat
(`src/lib/friday/brain/identity.ts` `lockedIdentityFields`).

## Agent risks (OWASP Top 10 for Agentic Applications, December 2025)

Each risk has a control in this repository and a test that fails if the control goes. The titles of ASI01, ASI02,
ASI06, ASI09 and ASI10 were read from the OWASP project's published list on 2026-10-31; the titles of ASI03,
ASI04, ASI05, ASI07 and ASI08 are given from memory and were not re-read, so check them against the official page.

| Risk                                     | Control                                                                                                                                                                                                                    | Test                                                                                                                            |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| ASI01 Agent goal hijack                  | Text from a page, file, screen, mail or tool is data. Order-like lines are cut by the quarantined reader in the app and in the kernel before a model reads them; the approval gate and the argument policy stand behind it | `core/__tests__/quarantined-reader.test.ts`, `kernel/tests/test_quarantine.py`, `core/__tests__/turn-spine.test.ts`             |
| ASI02 Tool misuse                        | Every tool call is checked against its schema, then against a deterministic argument policy, then needs a signed single-use authorization for anything above the safe tier                                                 | `kernel/tests/test_arg_policy.py`, `kernel/tests/test_authority.py`                                                             |
| ASI03 Identity and privilege abuse       | An approval is bound to one action, one target and one argument hash, expires, is checked again right before the action and is used up                                                                                     | `core/__tests__/code-context.test.ts`, `core/__tests__/governance-gate.test.ts`                                                 |
| ASI04 Agentic supply chain               | Installers are pinned to a published digest, advisories are audited, optional modules are recorded with their source; an added item of any kind runs only with the exact files that passed its check                       | `core/__tests__/vendor-sources.test.ts`, `core/__tests__/advisory-audit.test.ts`, `core/__tests__/capability-lifecycle.test.ts` |
| ASI05 Unexpected code execution          | Code runs only in a scratch sandbox or after exec-tier approval; own-source changes are tried on a throwaway copy first                                                                                                    | `kernel/tests/test_sandbox_runner.py`, `kernel/tests/test_dev_check.py`                                                         |
| ASI06 Memory and context poisoning       | Writes pass admission (replay, poison, identity and sensitive-attribute rules); an old fact is invalidated with its reason, never silently overwritten; a forgotten fact stays forgotten in projections                    | `core/__tests__/memory-knowledge-fabric.test.ts`, `core/__tests__/memory-as-of.test.ts`                                         |
| ASI07 Insecure inter-agent communication | A message between agents is data, length-capped, labelled as another agent's text, and the sender must be enrolled                                                                                                         | `core/__tests__/agent-delegation.test.ts`                                                                                       |
| ASI08 Cascading failures                 | One repair per run, bounded retries, Stop everything halts all work, the failed turn says what happens next                                                                                                                | `core/__tests__/verify-repair.test.ts`, `core/__tests__/failure-text.test.ts`                                                   |
| ASI09 Human-agent trust exploitation     | She never claims to be human, labels what is verified and what is not, and reports a result only when a check passed                                                                                                       | `core/__tests__/benchmark-bank.test.ts`, `core/__tests__/docs-honesty.test.ts`                                                  |
| ASI10 Rogue agents                       | Governance gates every self-change; the files that decide whether she may act are protected from self-development; changes are undoable                                                                                    | `core/__tests__/governance-gate.test.ts`, `core/__tests__/project-governance.test.ts`                                           |

## Awareness, MCP and self-write (2026-12-12; Linux fixtures only, unverified on Windows)

- The MCP server is off until the owner turns it on and is loopback only. The awareness resources (`friday://self`, `friday://capabilities`, `friday://pc`, `friday://models`, `friday://catalog`, `friday://doctor`) are read-only, tagged SENSITIVE and `instruction: false`, and scrubbed of user paths, e-mail addresses, phone numbers and token-shaped text. Program names are never exposed on `friday://pc`. Table and scopes: [docs/FRIDAY_MCP.md](docs/FRIDAY_MCP.md); layers: [ARCHITECTURE.md](ARCHITECTURE.md).
- The self-write set refuses the protected policy files, tests, the evaluator, lock records, the rulebook and the version file after the path is reduced to its canonical form, at every autonomy dial (`src/lib/friday/self/governance.ts`).
- Tests: `core/__tests__/mcp-awareness-resources.test.ts`, `core/__tests__/pc-awareness-scrub-adversarial.test.ts`, `core/__tests__/protected-files-writable-set.test.ts`, `core/__tests__/self-write-escape.test.ts`. Not run on a real Windows PC or against a live MCP client.

## Toolkits and added tools (2026-12-25; Linux tests only, unverified on Windows)

- An added tool is pinned: the SHA-256 of its manifest and files is taken when it passes the sandbox test and compared with the bytes about to run. A difference switches it off until it is tested again. The pin notices an edit; it does not stop somebody who can also rewrite FRIDAY's own records.
- Its tier is read from every script at install, on every listing and at every run, and only goes up. A safe tool gets no right to write outside its run folder or to start a program, by the runtime's own permission switch. Without a container engine the sandbox is a guarded process, not a separate system: an exec or Python tool the owner allows then runs with his own rights. A tool without the `network` permission is kept off the network by the runner.
- A tool folder put in the workspace by hand stays off until its test or the owner's own switch. What its `tool.json` says about a check, a choice or a cleared warning is ignored.
- A tool never holds a key. The main process sends the request to the one https host the key was given for.
- Text in a tool's or an MCP tool's definition that reads like an order, or hides characters, keeps it from every model until the owner clears it.
- A model can start safe actions only. A change it asks for is shown with its arguments and waits for the owner's press. The books, private and sensitive output, and a result that holds a password, a card or an identity number are not given to a cloud model, also not later in a chat turn's history; the check reads through JSON up to three layers. A safe network action whose arguments hold such a secret is refused.
- No tool opens a key file (`.env`, `*.pem`, `*.ppk`, `.netrc`, `.npmrc`, `.pypirc`, `.pgpass`, `.git-credentials`, `id_rsa` and its kin), FRIDAY's `security` folder or her own stores (`friday.*.v*.json`, `friday.sqlite3`, `memory.sqlite3`), and a link that leads out of the allowed folders is refused. A kernel folder copy or archive leaves links and key files out and lists them.
- An outside MCP client gets the same file rules, and no result that looks sensitive, whichever tool read it.
- A tool of an outside MCP server whose definition changed does not run until the owner approves exactly the text on screen; one that reads like an order is kept from the models until then ([docs/FRIDAY_MCP.md](docs/FRIDAY_MCP.md)).
- Stop everything ends the programs of a running toolkit action, a running added tool (its Docker or Podman container too), a waiting desk request and a command of the kernel; a mirror or backup stops between two files. A request already sent is not called back, and a kernel file job may still finish.
- An approval question names the files it is about (the first five) and drops hidden characters that turn a name around.
- An MCP approval covers one exact call, once. Before, it could be used again for other arguments until it expired.
- An address is checked when a toolkit's direct connection is really made, so a name that changes its address after the check is refused. Behind a proxy the proxy looks the name up, and only the earlier check applies. A page or a download that a toolkit, a skill or an MCP client asks the browser for is checked before every redirect, and so is every request of a page rendered out of sight; there the check comes before the request, not again when it connects, and the owner's visible tab follows redirects by itself. The owner's own Browser page may open local addresses.
- Local Share is off until the owner turns it on, listens on one private address for at most ten minutes, serves each file once and is not encrypted on the Wi-Fi.
- Tests: `core/__tests__/tool-lifecycle.test.ts`, `core/__tests__/tool-hardening.test.ts`, `core/__tests__/tool-pack-import.test.ts`, `core/__tests__/mcp-toolkits.test.ts`, `core/__tests__/toolkit-runtime.test.ts`, `core/__tests__/desk-services.test.ts`, `core/__tests__/tool-attacks.test.ts`, `core/__tests__/tool-safety.test.ts`, `core/__tests__/browser-public-only.test.ts`, `core/__tests__/mcp-approve.test.ts`, `kernel/tests/test_tool_turn.py`, `kernel/tests/test_tool_attacks.py`. What is still open: [FRIDAY_STATE.md](FRIDAY_STATE.md), Known gaps, Security.

## Added items, plugins and unattended work (2026-12-26; Linux tests only, unverified on Windows)

What holds for an added tool above holds for an added skill, agent, plugin, workflow and module too. The one record of what may run is `config/security/capability-trust.json`; it is never committed or packed.

- **What turns on by itself.** After its check only an item that only reads. Writing, starting programs, every added Python item, every workflow and a skill from outside wait for the owner. His yes for something that writes holds for exactly those files.
- **The internet.** The first run of an added skill, module or agent that goes online asks once, like an added tool.
- **Update content.** Only unchanged content from FRIDAY's own repository runs as placed. Content of another repository, or changed while staged, stays off until its check passes.
- **What an update finds.** Once, when this version starts over the work of an earlier FRIDAY, an item that lay in the folder before the program was put there and was on stays on: by the owner's word, never as tested, and only while its files stay the same. The time comes from the disk (change and creation time of every file and folder of it), not from the item or its archive. One that came later, and every item in a folder no FRIDAY had worked in, waits for its check, also when its manifest names a passed one.
- **Damaged record.** Without `config/capabilities.json` and its `.bak`, added items come up off and untested. Nothing is deleted.
- **Plugins** run in a closed process with no files, programs or internet of their own. The permission table is `electron/plugin-permissions.cjs`; a word it does not know counts as running programs. A guard may only stop or warn, within 1.5 seconds; one that is too slow stops nothing. A sensitive event leaves the main process only in its documented fields, with secrets taken out.
- **Work with nobody there.** The yes given when a plugin was switched on covers one file or setting change of the actions it named, never a program or control of the PC, and nothing under Ask every time. A workflow or agent started by a time or an event reads; what it would change waits.
- **A list of changes.** A workflow or an agent asks once with the exact calls. The yes covers those, once each, and ends with that run. An agent looks again before it acts.
- **Modules** read only the folders the owner allows or picks. A safe action cannot write, start a program or go online.
- **Answers from outside** (a phone, a page, a transcript) are answered and start nothing that changes something, at any autonomy level.
- **Changes of FRIDAY herself** ask a second time after a worse Brain check, at every Allow button in the app.
- **Private results.** A result made from something private is private too. The answers of a private question in a workflow are kept out of the run log, the saved record and every service. Private passages of a collection stay on this PC.
- **Rules** are read by every model, so a rule that looks like a password, key or private number is refused. A rule never gives a permission.
- **Stop everything** also ends a run that waits for its time; it does not start again after Resume.
- **Known weak spot:** the first command of a sandbox project installs a missing isolation engine without a question (`allowEngineInstall` in `electron/sandbox-lab.cjs`).
- Tests: `core/__tests__/capability-lifecycle.test.ts`, `core/__tests__/capability-races.test.ts`, `core/__tests__/added-online-first-run.test.ts`, `core/__tests__/one-yes-one-change.test.ts`, `core/__tests__/content-turn-changes-nothing.test.ts`, `core/__tests__/plugin-rules.test.ts`, `core/__tests__/plugin-private-and-data.test.ts`, `core/__tests__/agent-gate.test.ts`, `core/__tests__/workflow-main.test.ts`.

## The folder, the package and the uninstall (2026-12-26; Linux and Wine only, unverified on Windows)

- Nothing of the owner's goes into an EXE. The packed lists are positive, a file no list of FRIDAY's knows is left out and named, and the build fails when a packed place holds one all the same (`scripts/pack-plan.cjs`, `scripts/verify-build.cjs`).
- An archive cannot write into the owner's places whatever it claims: `mayPlace()` asks the table of this PC as well as the archive's own.
- FRIDAY's own files in the installed program are held to the size and SHA-256 the build recorded, and a repair takes only a copy with that hash. This finds damage; it does not stop somebody who can also rewrite the record.
- Erasing refuses a drive, a network share, Windows, Program Files, the user profile and every folder that holds one of the user's own; it never follows a link, names what FRIDAY does not know, and keeps it without a yes of its own.
- The voiceprint lies encrypted in `security/voiceprint.json`. What FRIDAY tells other programs about their folders (`OLLAMA_MODELS`, `HF_HOME`) is set for the programs she starts, never in Windows.

## Channels (2026-12-26; stand-ins only)

Writing to FRIDAY from Telegram, Slack or Discord is off until the owner turns a channel on. No real account was used in the tests. Owner file: `electron/channels.cjs`.

- FRIDAY asks the service for messages; she opens no port and no public address. WhatsApp is not offered as a channel, because it needs one.
- Only paired people are read. A pairing code has 8 characters, one use and ten minutes, and is void after five wrong tries. A stranger gets no answer and nothing of the message is kept.
- A message is data. Only an order (`do …`) from a person the owner allowed it to, confirmed word for word with a 6-digit code, may change something, and then only through the gate. Orders are off by default.
- A guest is answered by a model that gets nothing of the owner's: no memory, no rule book, no file, no tool.
- An answer that holds private details waits for a yes before it leaves the PC.
- Risky approvals, and changes of FRIDAY herself after a worse Brain check, are decided on the PC only. Taking a right back voids the codes that wait on it.
- At most 10 messages a minute and 60 an hour from one person. A message older than 15 minutes is not answered as new. No message text is written to disk.
- Restored from a backup file, paired people come back paused and without the right to give orders.
- Tests: `core/__tests__/channels.test.ts`, `core/__tests__/channels-host.test.ts`.

## GitHub Secrets

| Name                                   | Use                                                      |
| -------------------------------------- | -------------------------------------------------------- |
| `WINDOWS_SIGNING_CERTIFICATE_BASE64`   | Authenticode when Official / Test EXE signing is enabled |
| `WINDOWS_SIGNING_CERTIFICATE_PASSWORD` | PFX password for that certificate                        |

Do not put tokens in Markdown, workflow logs, or chat. Workflows use least privilege per job (`permissions:` in each YAML). Auto-merge is disabled.
Dependabot and Safe Merge both wait for an explicit owner action.

## Repository automation

The repository's own workflows are part of its attack surface, so they are kept narrow. The catalog and the reasons are in [docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md); the path into `main` is [docs/FRIDAY_MERGE_FLOW.md](docs/FRIDAY_MERGE_FLOW.md). Hosted runs are unverified from this checkout.

- **Who may start a workflow.** Only the owner, `github-actions[bot]` and `dependabot[bot]`; every entry job checks the actor first and refuses anyone else, a fork contributor included ([docs/FRIDAY_GITHUB_ACTIONS.md](docs/FRIDAY_GITHUB_ACTIONS.md), section 1.1).
- **The owner runs workflows.** Nobody except the owner runs, reruns, cancels or dispatches a workflow, merges or closes a pull request, deletes a branch, enables auto-merge or edits `main` ([AGENTS.md](AGENTS.md) → Actions, pull, and merge). A merge goes through Safe Merge, which fails closed and needs the owner to type `MERGE`.
- **Least privilege.** The default token is read-only; a job raises only the scopes it needs, and a token that can write never reaches the pull request's own code. Every job has a time limit. No third-party action is used: every `uses:` is this repository's own, and the tools a workflow downloads are pinned by version or digest.
- **Hash locks.** The workflow files, the Windows CMD chain, the update flow and `AGENTS.md` are recorded by SHA-256, and editing a locked file fails `npm test` until the same change records the new hashes. Which files, and what a bot pull request needs: [AGENTS.md](AGENTS.md) → Locked and verified and Automation that keeps `main` current.
- **Dependencies.** Dependabot opens pull requests only, weekly for npm and the kernel and daily for GitHub Actions; security updates are ungrouped and immediate. The advisory audit fails on high, critical and unknown severity unless `config/advisory-allow.json` lists the id with an expiry that is still ahead. Nothing merges itself.
- **Secrets and provenance.** The secret scan (gitleaks) runs in PR Validation and Security Scan; `npm run check:provenance` fails a commit or pull request that carries an attribution line, a tool-named author or a file a tool leaves behind.

## Update integrity

A GitHub release update checks SHA256 against `friday-update.json` and
`SHA256SUMS.txt` before install. Rollback is described in
[docs/FRIDAY_STORAGE_CONTRACT.md](docs/FRIDAY_STORAGE_CONTRACT.md) and
`electron/update-safety.cjs`. User data under the FRIDAY root is not deleted
by an update.

## Reporting

Do not file a public GitHub issue for a live vulnerability. Do not include a
proof of concept in a public place, and never paste a real secret, token or key
into any report. No comment, review or issue is posted on GitHub unless the
owner asks for it in that message ([AGENTS.md](AGENTS.md) → Identity and provenance).

Use the private report form:
https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT/security/advisories/new

That form asks for a summary, what is affected, how to reproduce it, and the
impact. The owner reads it. A fix, when one is made, ships on the current
line. The report itself stays private. If the form is unavailable, still do
not open a public issue. The non-sensitive hardening form under
`.github/ISSUE_TEMPLATE/` is only for work that is not an exploitable flaw.
