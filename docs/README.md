# FRIDAY — Documentation Index

**Current shipping version: 1.3.5.7**
**Owner:** Devendra Singh Meena (`devendrarj25`)

📚 Every official document is listed once, under the question it answers. The table is generated from `scripts/docs-engine.cjs`. Do not hand-edit that table. After a document change, run `npm run docs:sync` then `npm run docs:check`.

One topic per file. If you need another topic, open its document. Do not paste its paragraphs here.

---
<!-- docs-engine: generated index. Edit scripts/docs-engine.cjs, not this. -->

## 1. Start here

| Document | Answers | For |
| --- | --- | --- |
| [README.md](../README.md) | What FRIDAY is, who owns it, how to get it, and which document to open next | everyone |
| [INSTALL.md](../INSTALL.md) | From-zero steps: install the published Setup or build the EXE with CMD (setup, doctor, build, per-PC GPU and CPU plans), open FRIDAY, install models, connect a provider API key, check it works, then update (CMD root update and in-app update for public and private repositories), reinstall and uninstall; plus every owner-facing CMD/npm command, troubleshooting, toolchain download fallbacks and the isolated runtime layout | owner |
| [docs/FRIDAY_USER_GUIDE.md](FRIDAY_USER_GUIDE.md) | How to use the running desktop app, section by section, plus troubleshooting | owner |
| [docs/FRIDAY_FEATURES.md](FRIDAY_FEATURES.md) | Every shipped capability, the file that implements it, and the test that covers it | owner, contributors |
| [docs/FRIDAY_SKILLS.md](FRIDAY_SKILLS.md) | Every built-in skill and system agent, how FRIDAY and her agents pick and combine skills, and how to manage them | owner, contributors |
| [docs/FRIDAY_IMPORT_FORMAT.md](FRIDAY_IMPORT_FORMAT.md) | JSON manifests for importing a skill, tool, module, plugin, workflow or agent, and what Import & Build does next | owner, contributors |

## 2. Architecture and data

| Document | Answers | For |
| --- | --- | --- |
| [ARCHITECTURE.md](../ARCHITECTURE.md) | The map and tree (which document and file owns what, whose each folder is, what is locked, every folder and file), and how FRIDAY is built: layers, IPC, kernel | owner, developers, contributors |
| [docs/FRIDAY_ARCHITECTURE_BASELINE.md](FRIDAY_ARCHITECTURE_BASELINE.md) | Where the code lies (generated source map) and the folder and subsystem baseline the architecture audit enforces | developers, contributors |
| [docs/FRIDAY_MASTER_FLOW.md](FRIDAY_MASTER_FLOW.md) | The owner operating loop and which live module owns each stage | developers, contributors |
| [docs/FRIDAY_STORAGE_CONTRACT.md](FRIDAY_STORAGE_CONTRACT.md) | Where every folder and file lies, whose it is and which file uses it (generated map), and what install, update, rollback and uninstall do with each | developers, contributors |
| [docs/FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md) | Local model engines, cloud providers, encrypted keys, billing firewall, and privacy egress | owner, developers |
| [docs/research/FRIDAY_BRAIN_INTELLIGENCE_RESEARCH.md](research/FRIDAY_BRAIN_INTELLIGENCE_RESEARCH.md) | What the best documented AI systems do that FRIDAY's Brain does not yet do, with sources, how each was read, and what is and is not adopted | owner, developers |
| [docs/research/FRIDAY_ULTIMATE_BRAIN_ARCHITECTURE.md](research/FRIDAY_ULTIMATE_BRAIN_ARCHITECTURE.md) | How the existing Brain maps onto the target cognitive lifecycle, which module owns each capability, and where the evolution attaches | owner, developers |
| [docs/research/FRIDAY_BRAIN_CAPABILITY_MATRIX.md](research/FRIDAY_BRAIN_CAPABILITY_MATRIX.md) | What the Brain does today against the thirteen capability groups, each marked done, partial, missing or the model's own | owner, developers |
| [docs/research/FRIDAY_BRAIN_BENCHMARK.md](research/FRIDAY_BRAIN_BENCHMARK.md) | How the Brain is measured, what a result may claim, the security gates, and what is not built | owner, developers |
| [docs/research/FRIDAY_BRAIN_GAP_ANALYSIS.md](research/FRIDAY_BRAIN_GAP_ANALYSIS.md) | What is partial, missing, outdated or duplicated in the Brain, what to integrate or not, and what each gap needs | owner, developers |
| [docs/research/FRIDAY_BRAIN_IMPLEMENTATION_ROADMAP.md](research/FRIDAY_BRAIN_IMPLEMENTATION_ROADMAP.md) | The phased plan for the Brain evolution with owners, dependencies, benchmark plan, risks and the recommended first phase | owner, developers |
| [docs/FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md) | What the voice upgrade adds, what it fixed, the provider and hardware rules, the cloud realtime pipe, and what is still unbuilt or unverified | owner, developers |
| [docs/FRIDAY_MASTER_ROADMAP.md](FRIDAY_MASTER_ROADMAP.md) | The target architecture for one Brain with replaceable capability engines, the hardware-detected model ladder, the capability-by-capability model map with licences, the cloud lane facts, the self-growth loop and the phased roadmap | owner, developers |
| [docs/FRIDAY_MCP.md](FRIDAY_MCP.md) | How FRIDAY speaks MCP as a local server and as a client, including pairing, scopes, and the exposed tools | owner, developers |

## 3. Build, version, release and update

| Document | Answers | For |
| --- | --- | --- |
| [docs/FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md) | CMD, TEST, and Official packs, the TEST Windows identity, and how an installed copy chooses Stable or Test | owner |
| [VERSIONING.md](../VERSIONING.md) | The one public version, the npm encoding, counters that keep counting, and when a failed or auto run keeps its number | owner, contributors |
| [RELEASE.md](../RELEASE.md) | Click-by-click Official, TEST, and local CMD release steps with pre-flight checks | owner |
| [docs/FRIDAY_GITHUB_ACTIONS.md](FRIDAY_GITHUB_ACTIONS.md) | Every repository workflow: filename, trigger, inputs, permissions, how to run it | owner, contributors |

## 4. Repository governance

| Document | Answers | For |
| --- | --- | --- |
| [docs/FRIDAY_MERGE_FLOW.md](FRIDAY_MERGE_FLOW.md) | How a change reaches main, how Safe Merge, cleanup, and Repository Control behave, and why an official release stays a separate step | owner, contributors |
| [docs/FRIDAY_CHANGE_CONTROL.md](FRIDAY_CHANGE_CONTROL.md) | How a change is classified, bounded, tested, and recorded, and which product module owns each development contract | owner, contributors |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | How a human contributor branches, verifies, and updates documents in the same PR | developers, contributors |
| [SECURITY.md](../SECURITY.md) | Threat model, GitHub Secrets, workflow least privilege, and how to report a flaw | owner, developers |
| [LICENSE](../LICENSE) | Ownership, personal-use rights, contribution, no-redistribution and attribution terms | everyone |
| [CHANGELOG.md](../CHANGELOG.md) | Published What's New for each version, in plain language, on the current public line | everyone |
| [AUDIT.md](../AUDIT.md) | What is verified versus not, with the command or release that is the evidence | owner, contributors |

## 5. Working rules and state

| Document | Answers | For |
| --- | --- | --- |
| [FRIDAY_STATE.md](../FRIDAY_STATE.md) | Live briefing: architecture snapshot, counts, decisions, gaps, next priorities | contributors (current facts, after the working rules) |
| [AGENTS.md](../AGENTS.md) | Working rules: one pull request, the owner runs every workflow and merges, keep what works, same-change tests and docs | contributors and automation |

## 6. Document roles

Every registered document is the **canonical** write-up for its topic unless
the table below says otherwise. Generated files are not registered. Per-release
notes keep the version they were published with.

| Role | Meaning | Documents |
| --- | --- | --- |
| history | Published What's New, in plain language, on the current public line; once published, a section is not rewritten | `CHANGELOG.md` |
| developer | Contributor, audit, and repository-governance procedure | `docs/FRIDAY_MERGE_FLOW.md`, `docs/FRIDAY_CHANGE_CONTROL.md`, `CONTRIBUTING.md`, `AUDIT.md` |
| session | Working rules and the live project briefing | `FRIDAY_STATE.md`, `AGENTS.md` |
| legal | Licence and ownership terms | `LICENSE` |

Generated (not registered): `docs/README.md` (this index) and
`releases/notes/vX.Y.Z.md` (per-release What's New). Transient:
`release-notes.md` at the repo root during publish — never a committed document.

## 7. Release notes

`releases/notes/vX.Y.Z.md` holds the published What's New for each release; the
same body is prepended to [../CHANGELOG.md](../CHANGELOG.md) by the release
workflow. These files are generated per release and are deliberately not part
of the registry.

## 8. How this index stays true

This section and the documentation map in [../README.md](../README.md) are both
generated from the single registry in `scripts/docs-engine.cjs`. Adding, renaming
or removing a document means editing that registry and running `npm run docs:sync`;
`npm run docs:check` (and `core/__tests__/docs-registry.test.ts`) fail when a
Markdown file is unregistered, missing, thin, wrongly titled, or duplicated across
two documents. Version declarations are kept in step separately by
`scripts/release-engine.cjs`, which runs this engine on every release.

<!-- docs-engine: end generated index -->

