# FRIDAY — Capability Import Format

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Current shipping version: 1.3.5.7**

📥 This is the reference for the JSON packs that **Add from file** and **From GitHub** accept on the Skills, Tools, Modules, Plugins, Workflows, and Agents pages (`src/components/friday/CapabilityImport.tsx`). It is written for the owner or anyone preparing a pack by hand: what the file must say, where FRIDAY writes it, and what happens after the import. Using those pages: [FRIDAY_USER_GUIDE.md](FRIDAY_USER_GUIDE.md). Catalog of what already ships: [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md). The generated list of shipped skills and agents: [FRIDAY_SKILLS.md](FRIDAY_SKILLS.md).

**Contents:** [1. The path of an import](#1-the-path-of-an-import) · [2. Envelope](#2-envelope) · [3. Which tree a pack belongs to](#3-which-tree-a-pack-belongs-to) · [4. Manifest files](#4-manifest-files) · [5. Fields per tree](#5-fields-per-tree) · [6. Extra sources](#6-extra-sources-same-writer) · [7. After the import](#7-after-the-import) · [8. Minimal examples](#8-minimal-examples) · [9. A tool in full](#9-a-tool-in-full)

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

| Tree      | Default segment | Allowed segments (`TREES`)                                                                                                                                                                      |
| --------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| skills    | `custom`        | `core`, `system`, `custom`, `installed`, `experimental`                                                                                                                                         |
| tools     | `custom`        | `system`, `filesystem`, `applications`, `browser`, `network`, `automation`, `developer`, `devices`, `data`, `documents`, `text`, `media`, `time`, `math`, `knowledge`, `productivity`, `custom` |
| agents    | `installed`     | `system`, `core`, `custom`, `installed`                                                                                                                                                         |
| modules   | `custom`        | `ai`, `system`, `automation`, `communication`, `developer`, `ui`, `custom`                                                                                                                      |
| plugins   | `installed`     | `installed`, `marketplace`, `disabled`, `sandbox`, `updates`                                                                                                                                    |
| workflows | `saved`         | `active`, `saved`, `templates`, `schedules`, `history`                                                                                                                                          |
| models    | `configs`       | `local`, `cloud`, `downloaded`, `configs`                                                                                                                                                       |

## 3. Which tree a pack belongs to

`resolveTree(pack, hint)` order of authority:

1. The pack's own `tree`, `kind`, or `type` (singular and display spellings such as `skill`, `ai-agent`, `plug-in`, `automation`, `flow`, `model` map to the real tree).
2. The pack's real content shape (`electron/pack-shape.cjs`).
3. The page the owner imported from (the hint).
4. Last resort, only when nothing declared a tree: a manifest file name (`skill.json`, `tool.json` …) or fields such as `steps` (workflow), `goal` or `persona` (agent), `hooks` with a `.cjs` entry (plugin), `code` or `inputs` (skill), `command` or `exec` (tool).

A Skills, Tools, Agents, or Modules page **refuses** a pack that is clearly another tree instead of rewriting it, and says which page it belongs on.

## 4. Manifest files

The writer creates one manifest per pack. The reader also accepts the alternative name.

| Tree      | Manifest written (also read as)   | Code next to it                               |
| --------- | --------------------------------- | --------------------------------------------- |
| skills    | `skill.json` (`manifest.json`)    | `skill.mjs` (ESM `run`)                       |
| tools     | `tool.json` (`manifest.json`)     | `index.cjs`, `index.mjs` or `main.py` (`run`) |
| agents    | `manifest.json` (`agent.json`)    | optional files listed on the pack             |
| modules   | `manifest.json` (`module.json`)   | `main.py` (`register` / `run` / `self_test`)  |
| plugins   | `plugin.json` (`manifest.json`)   | `index.cjs` with `hooks`                      |
| workflows | `workflow.json` (`manifest.json`) | `steps` (or `nodes`) in the JSON              |
| models    | `manifest.json` (`model.json`)    | none required                                 |

Every install also writes a short `README.md` in the pack folder. A pack may carry extra files as `files: [{ "path": "…", "content": "…" }]`; a path that would leave the pack folder is skipped.

## 5. Fields per tree

Shared fields: `id` or `slug`, `name`, `description` or `summary`, `version`, `category`, optional `permissions`, `risk` (`safe` default; `write` and `exec` are the other values), `author` (default `friday-marketplace`, or `imported` after heal), optional `selfTest` `{ export, input }`.

| Tree      | Fields that matter                                                                                                                                                                                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| skills    | `code` (an ESM module that exports `run`; heal adds the export or a stub), `inputs`, `capabilities` / `permissions`, `category`, `selfTest.input`                                                                                                                                    |
| tools     | `actions` (section 9) or, for a single action, `code` (becomes `index.cjs`), `inputs`, `permissions`, `approvalPrompt` (the question asked before it runs), `keywords`                                                                                                               |
| agents    | `role`, `skills` (ids the agent uses), optional `goal`, `persona`, `agents`, `tags`                                                                                                                                                                                                  |
| modules   | `entry` (default `main.py`), `permissions`, optional `ui` `{ page, icon }`                                                                                                                                                                                                           |
| plugins   | `hooks` (default `on-turn-complete`), `entry` (default `index.cjs`), `permissions`                                                                                                                                                                                                   |
| workflows | `steps` (or `nodes`), `schedule` (default `on demand`), `inputs`; a step is `{ id, label, kind, ref, risk }` with `kind` one of `skill`, `tool`, `agent`, `module`, `connector`, `note`; a tool step may add `action` and `args` (with `{{file}}`, `{{prompt}}`, `{{previous.x.0}}`) |
| models    | free-form `manifest` merged into `manifest.json`; model files themselves are imported on the Models page (Import & Connect)                                                                                                                                                          |

The eight plugin hooks are `on-app-start`, `on-app-quit`, `on-turn-start`, `on-turn-complete`, `on-error`, `on-idle`, `on-skill-run`, and `on-file-change` (`electron/plugins.cjs`).

## 6. Extra sources (same writer)

- **Add from file** opens a file dialog for one `.json` manifest (`capabilities:install-file`).
- **From GitHub** (`capabilities:install-github`) takes a repository, folder, or `.json` file URL and reads it through the GitHub connector's read-only actions. A folder is searched for `friday.pack`, `pack`, `manifest`, `capabilities`, `skill`, `tool`, `module`, `plugin`, `agent`, or `workflow` `.json` files (at most 25 files; other `.json` files are used only when none of those names exist). On the Skills page the sibling `skill.mjs` is fetched too, so a folder-shaped skill is not reduced to a stub. On the Tools page the button takes the same path as Git clone and brings the whole folder; a repository git cannot reach is read through the GitHub connector (text files only, at most 200 files of 1 MB in 60 folders, the rest listed as left out).
- **Zip, folder, and git clone** buttons on each type-specific page still call `installPack()`. On the Tools page you can also drop them (at most 20 items, 200 MB and 5,000 files each; no network path, no whole drive). Skills extra: `skill.json` / `skill.mjs` only. Tools extra: `tool.json` with `index.cjs`, `index.mjs` or `main.py`, and every helper and data file beside them; several tools in one source are installed, tested and reported one by one. Agents extra: agent `manifest.json` (`goal` / `persona` / `role` / `agents`). Modules extra: `entry` + `permissions`. Plugins extra: `hooks`. Workflows extra: `steps`. A folder holding several kinds keeps only the page's own kind and skips the rest; when nothing of the page's kind is left, the error names the kinds it found and the page they belong on.

IPC used by Import (quoted in `electron/main.cjs`): `capabilities:install-file`, `capabilities:install-github`.

## 7. After the import

A freshly imported pack is written **disabled** with `verification.status: "pending"`. `electron/capability-verify.cjs` then loads it in the same isolated sandbox the Skills use and, when the pack declares a `selfTest`, calls it. If a run fails because a program or package is missing, the name is matched against the Install Manager catalog and installed through the same jobs, then the test runs again; if it cannot be installed unattended the page shows step-by-step guidance and a retry. A pack that passes is enabled (of a tool, only its safe actions); one that fails stays installed and disabled with its real error, except a new version of a tool, which gives way to the version before it. A tool whose name is taken is never replaced without your answer: Replace, Keep both or Cancel. A tool without code is kept as a draft: off, never run, never reported as tested. An imported pack never enables itself.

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

## 9. A tool in full

**The quickest start** is **Tools**, **Add & create**, **Save a sample tool** in JavaScript or Python: a working folder with two actions, one setting and a short guide. Change it, then drop the folder back on the same page. New custom tool offers templates too (blank, text, file reader, web request, several actions).

**The folder.** `tool.json`, the entry file (`index.cjs`, `index.mjs` for ES modules, or `main.py` for Python) and any helper or data files. A JavaScript entry may lie in a subfolder. All of them are copied into the sandbox for the test and for every run, so `require("./lib/x.cjs")` or a data file beside the code works. Limits: 1 MB a file, 4 MB and 200 files a tool. Programs, links, `node_modules`, `dist` and `release` are left out and named. PowerShell tools are refused. `tool.json` may be UTF-8, with or without a mark, or UTF-16. A tool named only in Hindi gets a folder name such as `tool-1a2b3c4d`.

**ES modules.** A tool may be several module files: `index.mjs`, or `index.js` with `"type": "module"` in `package.json`. The entry is installed as `index.mjs`, so a helper must not import back from `./index.js`. A module in one file that needs no other is turned into `index.cjs`. A folder with `index.mjs` and no `tool.json` counts as a skill, not a tool.

**Put in by hand.** A tool folder copied into the workspace without an import is off until its test or your own switch, whatever its `tool.json` says about itself.

**`tool.json`:**

| Key                                                    | What it says                                                                                                                                                                                                                                                           |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema`, `name`, `version`, `description`, `category` | `2`, then the plain facts                                                                                                                                                                                                                                              |
| `entry`                                                | `index.cjs`, `index.mjs` or `main.py`                                                                                                                                                                                                                                  |
| `permissions`                                          | what it needs, for example `network`; FRIDAY adds `network` herself when the code uses the internet, and a tool without it is kept off the network                                                                                                                     |
| `approvalPrompt`                                       | the question before a run that asks                                                                                                                                                                                                                                    |
| `actions`                                              | one entry per action: `summary`, `risk` (`safe`, `write`, `exec`), `params` (a JSON schema with `additionalProperties: false`), `example` (used by the test), `phrases` (how a person asks for it; `{slot}` is a parameter name), and optionally `private`, `keywords` |
| `settings`                                             | at most 20 plain settings, `{ "key": { "type": "text", "label": "…", "default": "…" } }`; types `text`, `number` (`min`, `max`), `boolean`, `choice` (`options`). A name that looks like a password is refused                                                         |
| `requires.secrets`                                     | at most 4 keys, `[{ "id": "weather", "host": "api.example.com", "label": "Weather key", "header": "Authorization", "prefix": "Bearer" }]`. Needs the `network` permission; one https host a key; prefixes `Bearer`, `Token`, `Key`, `ApiKey`, `Api-Key` or none        |

Text in the manifest that reads like an order to a model keeps the tool out of every model's list until you clear the warning.

**JavaScript:**

```js
module.exports = {
  run(input, ctx) {
    if (ctx.action === "shout")
      return { ok: true, text: input.text.toUpperCase() + ctx.settings.ending };
    return { ok: true, words: input.text.trim().split(/\s+/).length };
  },
};
```

**Python** (`run(input)` or `run(input, ctx)`, where `ctx` is a dict):

```python
def run(input, ctx):
    if ctx["action"] == "shout":
        return {"ok": True, "text": input["text"].upper() + ctx["settings"]["ending"]}
    return {"ok": True, "words": len(input["text"].split())}
```

Answer with `{ "ok": true, … }`, or `{ "ok": false, "error": "why" }` when it did not work: that is recorded as a failed run.

**Keys.** The code never sees a key. It asks FRIDAY to send the request: `await ctx.secrets.fetch("weather", url, { method, headers, body, timeoutMs })` in JavaScript, `ctx["secrets"].fetch("weather", url, method="GET")` in Python. You type the key once in the tool's Settings. A run may send 20 such requests, 300 KB each, and read 1 MB an answer. During the test no key is used and the call answers `offline: true`; a tool that passes that on passes its test.

**Tiers.** FRIDAY reads every script and raises the tier when the code does more than it claims; she never lowers it. Starting programs, sockets, `eval` and unknown packages are exec. Python is always exec. A safe or write tool in JavaScript cannot start programs, and a safe one can write only in its own run folder; the runtime's own permission limits hold it to that. An exec or Python tool is not held by them. The reading is by patterns, so the sandbox and the approval question stay the protection.

**A new version** (import again, save in the page, or Update) is written with every switch off and tested. Raise the number in `version` yourself; a save in the page does it for you. Update reads a git, GitHub or pack address again; a tool from a folder or a zip is imported again. Exporting a tool gives a zip in this same format without switches, keys or setting values.
