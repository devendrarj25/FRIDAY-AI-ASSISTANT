# FRIDAY — Capability Import Format

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Current shipping version: 1.3.5.7**

📥 This is the reference for the JSON packs that **Add from file** and **From GitHub** accept on the Skills, Tools, Modules, Plugins, Workflows, and Agents pages (`src/components/friday/CapabilityImport.tsx`). It is written for the owner or anyone preparing a pack by hand: what the file must say, where FRIDAY writes it, and what happens after the import. Using those pages: [FRIDAY_USER_GUIDE.md](FRIDAY_USER_GUIDE.md). Catalog of what already ships: [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md). The generated list of shipped skills and agents: [FRIDAY_SKILLS.md](FRIDAY_SKILLS.md).

**Contents:** [1. The path of an import](#1-the-path-of-an-import) · [2. Envelope](#2-envelope) · [3. Which tree a pack belongs to](#3-which-tree-a-pack-belongs-to) · [4. Manifest files](#4-manifest-files) · [5. Fields per tree](#5-fields-per-tree) · [6. Extra sources](#6-extra-sources-same-writer) · [7. After the import](#7-after-the-import) · [8. Minimal examples](#8-minimal-examples)

## 1. The path of an import

Every source ends in the same writer, so validation and folder writing never fork.

| Step | What happens                                                                                                 | Owner file                                                                                                                                                           |
| ---- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | The page (or GitHub, zip, folder, git clone) hands over one pack, an array, or `{ "packs": [ … ] }`.         | `src/components/friday/CapabilityImport.tsx`, `electron/main.cjs`                                                                                                    |
| 2    | The page's own gate keeps only that page's shape, heals missing fields, and refuses a pack for another page. | `electron/skill-pack.cjs`, `electron/tool-pack.cjs`, `electron/agent-pack.cjs`, `electron/module-pack.cjs`, `electron/plugin-pack.cjs`, `electron/workflow-pack.cjs` |
| 3    | The shape gate compares the pack's real content with the page it came from.                                  | `electron/pack-shape.cjs`                                                                                                                                            |
| 4    | `resolveTree()` decides the tree, then `installPack()` writes `<FRIDAY_ROOT>/<tree>/<segment>/<slug>/`.      | `electron/capabilities.cjs`                                                                                                                                          |
| 5    | The pack is written disabled, then run once in the sandbox; only a pack that really ran is enabled.          | `electron/capability-verify.cjs`                                                                                                                                     |

Trees and their allowed `segment` names are defined once in `electron/friday-contract.cjs` (`TREES`); a `segment` that is not on that tree's list is replaced by the default below. Heal fills missing fields and **never sets `enabled: true`**.

## 2. Envelope

A payload may be one object, an array, or `{ "packs": [ … ] }`. Destination is `<FRIDAY_ROOT>/<tree>/<segment>/<slug>/`, where `<slug>` comes from `slug`, then `id`, then `name`, lower-cased to letters, digits, `.`, `_` and `-`. A pack with none of them is refused ("The pack needs an id").

Default `segment` when omitted or not allowed for the tree:

| Tree      | Default segment | Allowed segments (`TREES`)                                                                                                                                                   |
| --------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| skills    | `custom`        | `core`, `system`, `custom`, `installed`, `experimental`                                                                                                                      |
| tools     | `custom`        | `system`, `filesystem`, `applications`, `browser`, `network`, `automation`, `developer`, `devices`, `data`, `documents`, `text`, `media`, `time`, `math`, `health`, `custom` |
| agents    | `installed`     | `system`, `core`, `custom`, `installed`                                                                                                                                      |
| modules   | `custom`        | `ai`, `system`, `automation`, `communication`, `developer`, `ui`, `custom`                                                                                                   |
| plugins   | `installed`     | `installed`, `marketplace`, `disabled`, `sandbox`, `updates`                                                                                                                 |
| workflows | `saved`         | `active`, `saved`, `templates`, `schedules`, `history`                                                                                                                       |
| models    | `configs`       | `local`, `cloud`, `downloaded`, `configs`                                                                                                                                    |

## 3. Which tree a pack belongs to

`resolveTree(pack, hint)` order of authority:

1. The pack's own `tree`, `kind`, or `type` (singular and display spellings such as `skill`, `ai-agent`, `plug-in`, `automation`, `flow`, `model` map to the real tree).
2. The pack's real content shape (`electron/pack-shape.cjs`).
3. The page the owner imported from (the hint).
4. Last resort, only when nothing declared a tree: a manifest file name (`skill.json`, `tool.json` …) or fields such as `steps` (workflow), `goal` or `persona` (agent), `hooks` with a `.cjs` entry (plugin), `code` or `inputs` (skill), `command` or `exec` (tool).

A Skills, Tools, Agents, or Modules page **refuses** a pack that is clearly another tree instead of rewriting it, and says which page it belongs on.

## 4. Manifest files

The writer creates one manifest per pack. The reader also accepts the alternative name.

| Tree      | Manifest written (also read as)   | Code next to it                              |
| --------- | --------------------------------- | -------------------------------------------- |
| skills    | `skill.json` (`manifest.json`)    | `skill.mjs` (ESM `run`)                      |
| tools     | `tool.json` (`manifest.json`)     | `index.cjs` (`run`)                          |
| agents    | `manifest.json` (`agent.json`)    | optional files listed on the pack            |
| modules   | `manifest.json` (`module.json`)   | `main.py` (`register` / `run` / `self_test`) |
| plugins   | `plugin.json` (`manifest.json`)   | `index.cjs` with `hooks`                     |
| workflows | `workflow.json` (`manifest.json`) | `steps` (or `nodes`) in the JSON             |
| models    | `manifest.json` (`model.json`)    | none required                                |

Every install also writes a short `README.md` in the pack folder. A pack may carry extra files as `files: [{ "path": "…", "content": "…" }]`; a path that would leave the pack folder is skipped.

## 5. Fields per tree

Shared fields: `id` or `slug`, `name`, `description` or `summary`, `version`, `category`, optional `permissions`, `risk` (`safe` default; `write` and `exec` are the other values), `author` (default `friday-marketplace`, or `imported` after heal), optional `selfTest` `{ export, input }`.

| Tree      | Fields that matter                                                                                                                                                                      |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| skills    | `code` (an ESM module that exports `run`; heal adds the export or a stub), `inputs`, `capabilities` / `permissions`, `category`, `selfTest.input`                                       |
| tools     | `code` (becomes `index.cjs`), `inputs`, `permissions`, `approvalPrompt` (the question asked before it runs), `keywords`                                                                 |
| agents    | `role`, `skills` (ids the agent uses), optional `goal`, `persona`, `agents`, `tags`                                                                                                     |
| modules   | `entry` (default `main.py`), `permissions`, optional `ui` `{ page, icon }`                                                                                                              |
| plugins   | `hooks` (default `on-turn-complete`), `entry` (default `index.cjs`), `permissions`                                                                                                      |
| workflows | `steps` (or `nodes`), `schedule` (default `on demand`), `inputs`; a step is `{ id, label, kind, ref, risk }` with `kind` one of `skill`, `tool`, `agent`, `module`, `connector`, `note` |
| models    | free-form `manifest` merged into `manifest.json`; model files themselves are imported on the Models page (Import & Connect)                                                             |

The eight plugin hooks are `on-app-start`, `on-app-quit`, `on-turn-start`, `on-turn-complete`, `on-error`, `on-idle`, `on-skill-run`, and `on-file-change` (`electron/plugins.cjs`).

## 6. Extra sources (same writer)

- **Add from file** opens a file dialog for one `.json` manifest (`capabilities:install-file`).
- **From GitHub** (`capabilities:install-github`) takes a repository, folder, or `.json` file URL and reads it through the GitHub connector's read-only actions. A folder is searched for `friday.pack`, `pack`, `manifest`, `capabilities`, `skill`, `tool`, `module`, `plugin`, `agent`, or `workflow` `.json` files (at most 25 files; other `.json` files are used only when none of those names exist). On the Skills and Tools pages the sibling `skill.mjs` or `index.cjs` is fetched too, so a folder-shaped skill or tool is not reduced to a stub.
- **Zip, folder, and git clone** buttons on each type-specific page still call `installPack()`. Skills extra: `skill.json` / `skill.mjs` only. Tools extra: `tool.json` / `index.cjs`. Agents extra: agent `manifest.json` (`goal` / `persona` / `role` / `agents`). Modules extra: `entry` + `permissions`. Plugins extra: `hooks`. Workflows extra: `steps`. A folder holding several kinds keeps only the page's own kind and skips the rest; when nothing of the page's kind is left, the error names the kinds it found and the page they belong on.

IPC used by Import (quoted in `electron/main.cjs`): `capabilities:install-file`, `capabilities:install-github`.

## 7. After the import

A freshly imported pack is written **disabled** with `verification.status: "pending"`. `electron/capability-verify.cjs` then loads it in the same isolated sandbox the Skills use and, when the pack declares a `selfTest`, calls it. If a run fails because a program or package is missing, the name is matched against the Install Manager catalog and installed through the same jobs, then the test runs again; if it cannot be installed unattended the page shows step-by-step guidance and a retry. A pack that passes is enabled; one that fails stays installed and disabled with its real error. An imported pack never enables itself.

## 8. Minimal examples

A skill (`skill.json` fields plus its code in one file):

```json
{
  "tree": "skills",
  "id": "shout",
  "name": "Shout",
  "summary": "Upper-cases the text you give it.",
  "inputs": ["text"],
  "code": "export function run(input) { return String(input.text || '').toUpperCase(); }",
  "selfTest": { "input": { "text": "hi" } }
}
```

A workflow:

```json
{
  "tree": "workflows",
  "id": "weekly-note",
  "name": "Weekly note",
  "schedule": "on demand",
  "steps": [
    {
      "id": "s1",
      "label": "Write a local note",
      "kind": "note",
      "ref": "weekly-note",
      "risk": "safe"
    }
  ]
}
```

Both end up under `skills/custom/shout/` and `workflows/saved/weekly-note/` in the FRIDAY folder, disabled until the sandbox test passes.
