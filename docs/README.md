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
| [INSTALL.md](../INSTALL.md) | From zero to a running FRIDAY: install the published Setup or build the EXE with CMD, open her, add models and keys, check that it works, update, move, reinstall and uninstall; with every command, every switch, the logs and the quick fixes | owner |
| [docs/FRIDAY_USER_GUIDE.md](FRIDAY_USER_GUIDE.md) | How to use the running desktop app, section by section, plus troubleshooting | owner |
| [docs/FRIDAY_FEATURES.md](FRIDAY_FEATURES.md) | Every feature, the files that do it, the tests that hold it, every page, and the research decisions | owner, contributors |
| [docs/FRIDAY_CAPABILITIES.md](FRIDAY_CAPABILITIES.md) | Skills, tools, agents, plugins, workflows and modules: how each kind works, the manifest and import format, how a new one ships or is added, and the list of everything that ships | owner, contributors |

## 2. Architecture and data

| Document | Answers | For |
| --- | --- | --- |
| [ARCHITECTURE.md](../ARCHITECTURE.md) | The map and tree (which document and file owns what, whose each folder is, what is locked, every folder and file), and how FRIDAY works: layers, IPC, start and close, the operating loop, models, capabilities, memory, performance | owner, developers, contributors |
| [docs/FRIDAY_STORAGE_CONTRACT.md](FRIDAY_STORAGE_CONTRACT.md) | Where every folder and file lies, whose it is and which file uses it (generated map), and what install, update, rollback and uninstall do with each | developers, contributors |
| [docs/FRIDAY_PROVIDERS_AND_SECRETS.md](FRIDAY_PROVIDERS_AND_SECRETS.md) | Local engines, cloud providers, keys, firewalls, what is free, routing, the hardware plan, memory and downloads | owner, developers |
| [docs/FRIDAY_BRAIN.md](FRIDAY_BRAIN.md) | What the Brain is made of and who owns each part, what it can do and what it lacks, how it is measured, the research decisions with sources, and the plan | owner, developers |
| [docs/FRIDAY_VOICE_ENGINE.md](FRIDAY_VOICE_ENGINE.md) | How she hears, understands, speaks and wakes; cloud lanes, plan for each PC, model origins and licences, privacy, checks, research, what is not built | owner, developers |
| [docs/FRIDAY_MASTER_ROADMAP.md](FRIDAY_MASTER_ROADMAP.md) | Where FRIDAY is going: the target, one contract for every engine, the hardware ladder, the models chosen or refused by ability with licences, cloud services, what is still to come, open decisions of the owner and research decisions | owner, developers |
| [docs/FRIDAY_MCP.md](FRIDAY_MCP.md) | How FRIDAY speaks MCP as a local server and as a client, including pairing, scopes, and the exposed tools | owner, developers |

## 3. Build, version, release and update

| Document | Answers | For |
| --- | --- | --- |
| [docs/FRIDAY_BUILD_AND_RELEASE.md](FRIDAY_BUILD_AND_RELEASE.md) | How a Windows pack is made and what it holds, TEST beside Official, signing, how setup and Doctor work inside, where every tool, model and library comes from, how each update road works, and the research decisions behind it | owner |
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
| [FRIDAY_STATE.md](../FRIDAY_STATE.md) | What FRIDAY is today: snapshot, counts, binding decisions, the owner's runs, what is unverified, gaps, next work | contributors (current facts, after the working rules) |
| [AGENTS.md](../AGENTS.md) | Working rules: one pull request, the owner merges and starts workflows by hand, keep what works, same-change tests and docs | contributors and automation |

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
two documents, and when a document points at a link, heading, section, file, npm
script or test that is not there. The set is agreed (`MOST_DOCUMENTS`): a new fact
goes into the document that owns its subject. Version declarations are kept in step by
`scripts/release-engine.cjs`, which runs this engine on every release.

<!-- docs-engine: end generated index -->

