# FRIDAY — Capability Import Format

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

**Current shipping version: 1.3.5.7**

📥 This is the reference for the packs that **Add & create** takes on the Skills, Tools, Modules, Plugins, Workflows, and Agents pages (`src/components/friday/capability/AddPanel.tsx`, `src/components/friday/CapabilityImport.tsx`). It is written for the owner or anyone preparing a pack by hand: what the file must say, where FRIDAY writes it, and what happens after the import. Using those pages: [FRIDAY_USER_GUIDE.md](FRIDAY_USER_GUIDE.md). Catalog of what already ships: [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md). The generated list of shipped skills and agents: [FRIDAY_SKILLS.md](FRIDAY_SKILLS.md).

**Contents:** [1. The path of an import](#1-the-path-of-an-import) · [2. Envelope](#2-envelope) · [3. Which tree a pack belongs to](#3-which-tree-a-pack-belongs-to) · [4. Manifest files](#4-manifest-files) · [5. Fields per tree](#5-fields-per-tree) · [6. Extra sources](#6-extra-sources-same-writer) · [7. After the import](#7-after-the-import) · [8. Minimal examples](#8-minimal-examples) · [9. A tool in full](#9-a-tool-in-full) · [10. The other kinds in full](#10-the-other-kinds-in-full)

## 1. The path of an import

Every source ends in the same writer, so validation and folder writing never fork.

| Step | What happens                                                                                                                                      | Owner file                                                                                                                                                           |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | The page (or GitHub, zip, folder, git clone) hands over one pack, an array, or `{ "packs": [ … ] }`.                                              | `src/components/friday/CapabilityImport.tsx`, `electron/main.cjs`                                                                                                    |
| 2    | The page's own gate keeps only that page's shape, heals missing fields, and refuses a pack for another page.                                      | `electron/skill-pack.cjs`, `electron/tool-pack.cjs`, `electron/agent-pack.cjs`, `electron/module-pack.cjs`, `electron/plugin-pack.cjs`, `electron/workflow-pack.cjs` |
| 3    | The shape gate compares the pack's real content with the page it came from.                                                                       | `electron/pack-shape.cjs`                                                                                                                                            |
| 4    | `resolveTree()` decides the tree, then `installPack()` writes `<FRIDAY_ROOT>/<tree>/<segment>/<slug>/`.                                           | `electron/capabilities.cjs`                                                                                                                                          |
| 5    | The pack is written off, then checked by the runtime of its own kind: every action, hook, step or example it declares really runs in the sandbox. | `electron/capability-verify.cjs`, `electron/capability-kinds.cjs`                                                                                                    |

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
| plugins   | `installed`     | `core`, `installed`, `marketplace`, `disabled`, `sandbox`, `updates`                                                                                                                            |
| workflows | `saved`         | `core`, `active`, `saved`, `templates`, `schedules`, `history`                                                                                                                                  |
| models    | `configs`       | `local`, `cloud`, `downloaded`, `configs`                                                                                                                                                       |

`core` of skills, plugins and workflows is FRIDAY's own. A pack that asks for it is written to the default segment, which is yours: an update never writes there.

## 3. Which tree a pack belongs to

`resolveTree(pack, hint)` order of authority:

1. The pack's own `tree`, `kind`, or `type` (singular and display spellings such as `skill`, `ai-agent`, `plug-in`, `automation`, `flow`, `model` map to the real tree).
2. The pack's real content shape (`electron/pack-shape.cjs`).
3. The page the owner imported from (the hint).
4. Last resort, only when nothing declared a tree: a manifest file name (`skill.json`, `tool.json` …) or fields such as `steps` (workflow), `goal` or `persona` (agent), `hooks` with a `.cjs` entry (plugin), `code` or `inputs` (skill), `command` or `exec` (tool).

A Skills, Tools, Agents, or Modules page **refuses** a pack that is clearly another tree instead of rewriting it, and says which page it belongs on.

## 4. Manifest files

The writer creates one manifest per pack. The reader also accepts the alternative name.

| Tree      | Manifest written (also read as)                      | Code next to it                                                                       |
| --------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------- |
| skills    | `skill.json` (`manifest.json`), or only a `SKILL.md` | `skill.mjs` (ESM `run`), or a `SKILL.md` with `scripts/`, `references/` and `assets/` |
| tools     | `tool.json` (`manifest.json`)                        | `index.cjs`, `index.mjs` or `main.py` (`run`)                                         |
| agents    | `manifest.json` (`agent.json`)                       | none for an agent with a goal; or code with `plan` and `run`                          |
| modules   | `manifest.json` (`module.json`)                      | `main.py`, `.cjs` or `.mjs` with one function per action                              |
| plugins   | `plugin.json` (`manifest.json`)                      | `index.cjs` or `.mjs` with its events, tools and commands                             |
| workflows | `workflow.json` (`manifest.json`)                    | `steps` (or `nodes`) in the JSON                                                      |
| models    | `manifest.json` (`model.json`)                       | none required                                                                         |

Every install also writes a short `README.md` in the pack folder. A pack may carry extra files as `files: [{ "path": "…", "content": "…" }]`; a path that would leave the pack folder is skipped. An import keeps every manifest field and file, up to 200 files and 4 MB; programs, links and `node_modules` are left out and named.

## 5. Fields per tree

Shared fields: `id` or `slug`, `name`, `description` or `summary`, `version`, `category`, optional `permissions`, `risk` (`safe` default; `write` and `exec` are the other values), `author` (default `friday-marketplace`, or `imported` after heal), optional `selfTest` `{ export, input }`.

| Tree      | Fields that matter                                                                                                                                                     |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| all six   | `aliases` (older ids that keep working, up to 200), `phrases` (sentences that ask for it, in any language), `keywords`                                                 |
| skills    | `code` (an ESM module that exports `run`), `inputs`, `capabilities` / `permissions`, `category`, `selfTest.input`; or `SKILL.md`                                       |
| tools     | `actions` (section 9) or, for a single action, `code` (becomes `index.cjs`), `inputs`, `permissions`, `approvalPrompt` (the question asked before it runs), `keywords` |
| agents    | `goal`, `tools` (its allow-list), `plan`, `done` (section 10); an old pack may list `skills` it runs                                                                   |
| modules   | `actions`, `data`, `views` (section 10); an old pack without `actions` becomes one action `run`                                                                        |
| plugins   | `hooks`, `permissions`, `tools`, `commands` (section 10), `entry` (default `index.cjs`)                                                                                |
| workflows | `steps` (or `nodes`), `inputs`, `triggers` (section 10); the text `schedule` is still read                                                                             |
| models    | free-form `manifest` merged into `manifest.json`; model files themselves are imported on the Models page (Add your own)                                                |

## 6. Extra sources (same writer)

- **Add from file** opens a file dialog for one `.json` manifest (`capabilities:install-file`).
- **From GitHub** (`capabilities:install-github`) takes a repository, folder, or `.json` file URL and reads it through the GitHub connector's read-only actions. A folder is searched for `friday.pack`, `pack`, `manifest`, `capabilities`, `skill`, `tool`, `module`, `plugin`, `agent`, or `workflow` `.json` files (at most 25 files; other `.json` files are used only when none of those names exist). On the Skills page the sibling `skill.mjs` is fetched too, so a folder-shaped skill is not reduced to a stub. On the Tools page the button takes the same path as Git clone and brings the whole folder; a repository git cannot reach is read through the GitHub connector (text files only, at most 200 files of 1 MB in 60 folders, the rest listed as left out).
- **Zip, folder, git clone and drop** end in the same `installPack()` (at most 20 items, 200 MB and 5,000 files each; no network path, no whole drive). Several packs in one source are installed, tested and reported one by one. A folder holding several kinds keeps only the page's own kind and skips the rest; when nothing of the page's kind is left, the error names the kinds it found and the page they belong on.
- **Paste a SKILL.md** on the Skills page takes a whole skill from a text.
- **An n8n export** on the Workflows page becomes a draft in the Builder; the nodes with no step here are named.
- **Import & Build** takes anything; a package with a manifest goes to the home of its kind.

IPC used by Import (quoted in `electron/main.cjs`): `capabilities:install-file`, `capabilities:install-github`.

## 7. After the import

A pack is written **off** and checked in the sandbox. If a run fails because a program or package is missing, the name is matched against the Install Manager catalog and installed through the same jobs, then the check runs again; if it cannot be installed unattended the page shows the steps and a retry.

- **After a passed check** only what only reads turns on. A pack that writes or runs programs, every Python pack, every workflow and a skill from outside wait for your switch.
- **After a failed check** it stays installed and off with its real error, except a new version, which gives way to the version before it.
- **A name that is taken** is never replaced without your answer: Replace, Keep both or Cancel.
- **A pack with nothing to run** is a draft: off, never run, never reported as tested.
- **The result of the check is kept in FRIDAY's own record**, with the hash of the files, not in the pack. A pack never turns itself on, and one that was put into the folder by hand, or changed afterwards, is off until its test.
- **Internet.** The first run of an added item that goes online asks once.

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

Both end up under `skills/custom/shout/` and `workflows/saved/weekly-note/` in the FRIDAY folder, off until the check passes; the workflow then waits for your switch.

A picture, a font or a sound you import goes to `library/imported/images`, `library/imported/fonts` or `library/imported/sounds` in the FRIDAY folder. What an older FRIDAY put into `resources/` stays there and is still yours.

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

## 10. The other kinds in full

**Save a sample** on Add & create gives a working folder of any kind. Change it and bring it back. The full readers are the files named with each kind.

**A skill as a method.** A folder with a `SKILL.md` in the [open form](https://agentskills.io/specification.md): front matter with `name` (small letters, digits and hyphens, at most 64) and `description` (at most 1,024 characters), then the instructions, and beside it `scripts/`, `references/` and `assets/`. `allowed-tools` is shown to you and gives no permission. JavaScript and Python scripts run only in the sandbox; shell scripts are listed, not run. Reader: `electron/skill-standard.cjs`.

**An agent** (`"schema": 2`; reader `electron/agent-spec.cjs`):

| Key                                      | What it says                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `goal`, `instructions`                   | the goal in one line, and the way of working for the model                                                                            |
| `tools`                                  | what it may use and nothing else: `tools/filesystem/files#find_duplicates`, a toolkit, a skill, module, workflow or agent; at most 60 |
| `plan`                                   | fixed steps that need no model: `{ id, use, args, after, when, unless }`                                                              |
| `done`                                   | what must be true at the end, such as `{ "type": "has", "step": "find" }`                                                             |
| `budget`                                 | `steps` (at most 24), `minutes` (60), `modelCalls` (20)                                                                               |
| `memory`, `folders`, `schedule`, `evals` | its notes, its default folder, a time in plain words, and examples for the check                                                      |

It needs a goal, tools, and either a plan or instructions.

**A plugin** (`"api": 2`; host `electron/plugins.cjs`):

| Key                 | What it says                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------- |
| `hooks`             | the events it hears, a name or `{ hook, when }`                                          |
| `permissions`       | words of the table below; an unknown word counts as running programs and fails the check |
| `uses`              | the tool actions it calls, each by name; needs the permission `tools`                    |
| `schedule`          | `{ id, at: "08:00" }` or `{ id, everyMinutes: 60 }`; needs the event `on-schedule`       |
| `tools`, `commands` | what it offers, each with `name`, `summary`, `risk`, `params`, `example`                 |
| `settings`          | plain settings, as for a tool                                                            |

The code gets the newest event and `batch` with all of them. It has no files, programs or internet of its own and asks through `ctx.friday`: `notify`, `card`, `tool`, `desk`, `memory`, `settings`, `storage`, `schedule`, `files`. Each call answers `{ ok, … }`.

| Permission (`electron/plugin-permissions.cjs`)                         | Asks you first |
| ---------------------------------------------------------------------- | -------------- |
| `fs.read`: may read files inside your FRIDAY folder                    | no             |
| `fs.write`: may write files inside your FRIDAY folder                  | yes            |
| `network`: may reach the internet                                      | yes            |
| `notify`: may show you a few short notices                             | no             |
| `desk`: may read your open tasks and add new ones                      | yes            |
| `memory`: may remember its own notes on this PC                        | no             |
| `memory.owner`: may search and add to what FRIDAY remembers            | yes            |
| `tools`: may ask FRIDAY to run a tool, under the same permission rules | no             |
| `tools.guard`: may stop a tool before it runs, never start one         | no             |
| `senses.window`: sees the title of the window in front                 | yes            |
| `senses.clipboard`: sees copied text, with secrets taken out           | yes            |
| `senses.downloads`: sees the names of new files in Downloads           | yes            |
| `senses.calendar`: sees the titles of your next events                 | yes            |
| `shell`: may start programs on this PC                                 | yes            |
| `host`: may do anything FRIDAY can do on this PC                       | yes            |

An added plugin asks first whatever it needs. Events (`electron/plugin-events.cjs`): `on-app-start`, `on-app-quit`, `on-turn-start`, `on-turn-complete`, `on-error`, `on-idle`, `on-skill-run`, `on-tool-run`, `on-workflow-run`, `on-agent-run`, `on-module-run`, `on-before-tool`, `on-file-change`, `on-download`, `on-clipboard`, `on-window`, `on-away`, `on-return`, `on-lock`, `on-unlock`, `on-power`, `on-network`, `on-calendar`, `on-meeting-start`, `on-meeting-end`, `on-voice-start`, `on-voice-end`, `on-project-switch`, `on-approval`, `on-notice`, `on-schedule`. An event of the PC reaches a plugin only while the sense behind it is on.

**A module** (`"schema": 2`; reader `electron/module-manifest.cjs`): `actions` (at most 24, each with `title`, `summary`, `risk`, `params`, `example`, and `preview` naming the action that looks first), `data` (collections of its own records), `views` (`form`, `tiles`, `table`, `chart`, `text`, described as data; HTML is refused), `uses` (the tools an action may ask for) and `permissions` (`fs.read`, `fs.write`, `git`, `shell`, `network`). A Python module takes `walk`, `read_text` and more from `friday_kit`. An added Python module asks at each run; one in JavaScript keeps the tier its code reads as.

**A workflow** (`"schema": 2`; reader `electron/workflow-model.cjs`):

```json
{
  "tree": "workflows",
  "schema": 2,
  "id": "new-bill",
  "name": "New bill",
  "inputs": [{ "name": "file", "label": "The bill", "type": "file", "required": true }],
  "triggers": [{ "kind": "file", "folder": "Bills", "pattern": "*.pdf" }],
  "steps": [
    {
      "id": "read",
      "label": "Read it",
      "kind": "tool",
      "ref": "tools/documents/pdf-studio",
      "action": "page_text",
      "args": { "path": "{{input.file}}" },
      "risk": "safe"
    },
    {
      "id": "tell",
      "label": "Say so",
      "kind": "notify",
      "title": "New bill",
      "text": "A new bill: {{input.file}}"
    }
  ]
}
```

- Kinds of step: `tool`, `skill`, `agent`, `module`, `plugin`, `connector`, `brain`, `ask`, `branch`, `for-each`, `wait`, `notify`, `workflow`, `stop`, `note`.
- Any step may add `if`, `retry` (safe steps only), `timeoutSeconds`, `onError` (`stop` or `continue`), `optional`, `expect`, and `undoStep`.
- Values: `{{input.x}}`, `{{steps.<id>.x}}`, `{{trigger.x}}`, `{{item}}`, `{{now.date}}`, and `||` for a fallback.
- Triggers: `schedule` (`"daily 9am"`, `"every monday"`, `"last working day of the month"`), `file`, `download`, `app-start`, `unlock`, `return`, `battery`, `network`, `clipboard`, `calendar`, `app`, `phrase`, `workflow`.
- `ifRunning` is `skip`, `wait` or `restart`; `notify` is `always`, `problems` or `never`; `onFail` holds steps for a failed run.
