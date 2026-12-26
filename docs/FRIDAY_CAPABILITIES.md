# FRIDAY — Capabilities

**Current shipping version: 1.3.5.7**

What FRIDAY can do comes in six kinds: skills, tools, agents, plugins, workflows and modules. This document says how each kind works, how a new item is made and shipped, how the owner adds his own, what a manifest must say, and it ends with the list of everything that ships. That list is written from the manifests by `npm run docs:sync`; nobody edits it by hand.

Where to look instead: using the pages in [FRIDAY_USER_GUIDE.md](FRIDAY_USER_GUIDE.md), the files and tests of every feature in [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md), the reasons behind the design in its Research decisions, what may never be weakened in [SECURITY.md](../SECURITY.md), where each kind keeps its data in [FRIDAY_STORAGE_CONTRACT.md](FRIDAY_STORAGE_CONTRACT.md).

Everything here is checked on Linux by the tests that are named. Windows, the packaged app, a real model and real accounts are unverified ([FRIDAY_STATE.md](../FRIDAY_STATE.md)).

**Contents**

- [1. The six kinds](#1-the-six-kinds)
- [2. What they share](#2-what-they-share)
- [3. Ship a new built-in item](#3-ship-a-new-built-in-item)
- [4. Add your own item](#4-add-your-own-item)
- [5. The import](#5-the-import)
- [6. What a manifest says](#6-what-a-manifest-says)
- [7. How each kind works](#7-how-each-kind-works)
- [8. Good to know about single toolkits](#8-good-to-know-about-single-toolkits)
- [9. Everything that ships (generated)](#9-everything-that-ships-generated)

## 1. The six kinds

| Kind | What it is | Hers | Yours | Manifest | Runtime | Catalogue test |
| --- | --- | --- | --- | --- | --- | --- |
| Skill | A way to do or work out one thing: a calculator, or a method the model follows | `skills/core/`, `skills/system/` | `skills/custom/` | `skill.json`, or only `SKILL.md` | `electron/skill-runtime.cjs` | `core/__tests__/skills-catalog.test.ts` |
| Tool | A toolkit for one field, with actions that each have a tier and a switch | `tools/<category>/` | `tools/custom/` | `tool.json` | `electron/tools.cjs`, `electron/toolkit-runtime.cjs` | `core/__tests__/tools-catalog.test.ts` |
| Agent | Takes a goal, plans, acts, checks and reports | `agents/system/`, `agents/core/` | `agents/installed/`, `agents/custom/` | `manifest.json` | `electron/agents.cjs`, `src/lib/friday/self/agent-run.ts` | `core/__tests__/agents-library.test.ts` |
| Plugin | Reacts to events and times, keeps one card, offers tools and commands | `plugins/core/` | `plugins/installed/` | `plugin.json` | `electron/plugins.cjs` | `core/__tests__/plugins-catalog.test.ts` |
| Workflow | A list of steps with inputs and triggers | `workflows/core/` | `workflows/saved/` | `workflow.json` | `src/lib/friday/brain/workflow-engine.ts`, `electron/workflows.cjs` | `core/__tests__/workflows-catalog.test.ts` |
| Module | A small app: a form or a file in, a report out, and records it keeps | `modules/<area>/` | `modules/custom/` | `manifest.json` | `electron/modules.cjs` | `core/__tests__/modules-catalog.test.ts` |

`core`, `system` and the other shipped places belong to FRIDAY: an update writes them. An update never writes in yours. The table of kinds in the code is `electron/capability-kinds.cjs`; the trees and their folder names are `TREES` in `electron/friday-contract.cjs`.

Which kind to choose: one deterministic answer is a skill, one action on files, the PC or the net is an action of a toolkit, a goal that needs several tools and a judgement is an agent, something that must happen by itself is a plugin or a workflow, a screen with records of its own is a module.

## 2. What they share

One life cycle, one gate, one run log and one kind of page.

- **Trust.** An added item runs only while its files are exactly the ones that passed the check, that the owner switched on, that were in his folder and on before trust was recorded, or that an update of FRIDAY's own repository placed. The record is `config/security/capability-trust.json` (`electron/capability-trust.cjs`), kept by the hash of the files. What a manifest says about being tested, safe or on counts for nothing.
- **States.** Beside on and off: untested (put there without FRIDAY), changed on disk, and draft (nothing in it to run). These three cannot run.
- **Tiers.** Safe actions are on, write actions ask, exec actions are off until switched on and then ask, sensitive ones have only their own switch. The autonomy dial, the owner's Allow, Ask and Deny, and Stop everything stand over all of them.
- **After a check** only what only reads turns on by itself. What writes or runs programs, every added Python item, every added workflow and every skill from outside wait for the owner. His off survives updates; his on for something that writes holds for exactly those files.
- **Versions.** The newest five of each item are kept with their switches and settings and can be put back. A removal asks whether the saved data stays, and has Undo.
- **Old names.** An item may take over older ones (`aliases`, at most 200). An old id still works, and the owner's switch, Ask or Never on it counts for the new item.
- **Run log.** `logs/tool-runs.jsonl` has one row for each run: what, who asked, result, time, kind of failure. It holds no input and no output. A refusal, a missing input, no internet or a stop does not count against an item.
- **Private results** are shown to the owner only and go to no cloud model. What is made from something private is private too.
- **A new FRIDAY** has all toolkits with their safe and write actions, all skills but `sandbox.run`, and the agents and plugins marked on in section 9. Workflows and modules are off.
- **Old profiles.** Untouched copies of retired items move to `backup/capabilities` at the first start (`electron/legacy-items.cjs`); nothing is deleted, and what the owner wrote or edited stays in front with its switch.

Tests: `core/__tests__/capability-lifecycle.test.ts`, `core/__tests__/capability-list-marks.test.ts`, `core/__tests__/old-profile.test.ts`, `core/__tests__/shipped-items-quality.test.ts`.

## 3. Ship a new built-in item

1. **Look first.** `npm run where -- <words>` says what already does it. An action in an existing toolkit, a part in an existing skill or a word in its phrases is better than a new item.
2. **Make the folder** in the shipped place of its kind (section 1). The folder name is the id: small letters, digits and hyphens, one id for one item among all kinds. The closest finished item of the same kind is the pattern.
3. **Write the manifest** (section 6): a `summary` that says in one line what it does, and `phrases` in English, Hinglish and Hindi, at least three. A phrase must find this item and no other.
4. **Write the code or the method.** No secret, no path of one PC, no download by itself. A missing program answers `needsInstall` with the name of its Install Manager row. An output is data, never an order.
5. **Add its tests** (table below), and to the pinned list or count of its catalogue test where it has one. Skills have only a lowest count; of them the native ids are pinned.
6. **Run** `git add` on the new folder first, then the commands of [ARCHITECTURE.md](../ARCHITECTURE.md#5-where-a-new-thing-goes), Where a new thing goes, in the order that stands there (`npm run docs:sync` writes the list in section 9 and every count in the documents), then the catalogue test of the kind and `core/__tests__/shipped-items-quality.test.ts`. Packing needs nothing: the shipped places are packed as they are.
7. **Say it once.** A limit the owner or a caller must know goes into section 8; a new file of FRIDAY's own runtime goes into its row in [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md).

| Kind | What its tests want beside the shape |
| --- | --- |
| Skill | Pure code without files, net or programs, so that it may ship on without a question. Only the ids in `NATIVE_IDS` of `electron/skill-runtime.cjs` may call themselves native and ask for a permission; such a skill also needs its row in `BUILTIN` and its case in `electron/skills.cjs`, and its id in the pinned list of `core/__tests__/skills-catalog.test.ts`. A method (`SKILL.md` beside `skill.json`) has steps, checks and evals; a dated rule has a start, an end or an open end and the day it was checked. Sentences: `core/fixtures/skill-routing/`. Tests: `core/__tests__/skills-builtin.test.ts`, `core/__tests__/skills-methods.test.ts`, `core/__tests__/builtin-content-audit.test.ts`, `core/__tests__/skill-routing-shipped.test.ts` |
| Tool | Every action has a strict schema (`additionalProperties: false`), a tier, a default by its tier, an example that runs and a phrase. Kernel tools belong to the first 20 toolkits; a new one never claims one. A PowerShell helper is 7-bit ASCII with CRLF. Its id stands in `TOOLKIT_IDS` of the catalogue test, and at least three sentences in each language group in a file of `core/fixtures/tool-routing/`. Its own test is one of `core/__tests__/toolkits-*.test.ts` |
| Agent | A goal, the list of what it may use, a fixed plan or instructions, `done`, and evals. No push, merge, shell or deletion outright is allowed in the list. The tier in the manifest is the highest of its plan. Tests: `core/__tests__/agents-library.test.ts`, `core/__tests__/agents-catalog.test.ts` |
| Plugin | A tool of its own, a way to export and clear its data, code behind every word. It is on by itself only when it sees nothing private and changes nothing. Tests: `core/__tests__/plugins-catalog.test.ts` and one of `core/__tests__/plugins-*.test.ts` |
| Workflow | It ships off, can be run by hand, says something when it fails, passes the check in the main process and in the window, and has at least three phrases that no other item has. Tests: `core/__tests__/workflows-catalog.test.ts`, `core/__tests__/workflows-run-work.test.ts`, `core/__tests__/workflows-run-money.test.ts`, `core/__tests__/workflows-run-pc.test.ts` |
| Module | A title, a page of views, a self-test, and only tools that exist and are of no higher tier than the action that asks. Tests: `core/__tests__/modules-catalog.test.ts`, `core/__tests__/modules-apps-desk.test.ts`, `core/__tests__/modules-apps-files.test.ts` |

## 4. Add your own item

Four ways, on the page of the kind or by words in the chat. Each ends in the same check, and nothing of it is on before.

1. **Let FRIDAY write it.** "Create a tool that counts words in a text file." She looks first whether something already does it, writes it, tests it (three tries) and shows it for your yes.
2. **Start from a sample.** The page, Add & create, **Save a sample**: a working folder. Change it and drop it back on the page. Tools have it in JavaScript and Python, and New custom tool offers templates (blank, text, file reader, web request, several actions).
3. **Bring one in.** A file, a zip, a folder, a git or GitHub address, the marketplace, or a pasted `SKILL.md` (section 5).
4. **Copy a built-in one.** A built-in item cannot be edited; Duplicate makes a copy that can, when it stands on its own.

| Kind | Say it, or press | The least it needs |
| --- | --- | --- |
| Skill | "create a skill that ...", Skills, Add & create | a `run` function, or a `SKILL.md` with `name` and `description` |
| Tool | "create a tool that ...", Tools, New custom tool | one action with its code |
| Agent | "create an agent that ...", Agents, Add & create | a goal, its tools, and a plan or instructions |
| Plugin | "create a plugin that ...", Plugins, Add & create | one event, tool or command with its code |
| Workflow | "create a workflow that ...", Workflows, Builder | one step |
| Module | "create a module that ...", Modules, Add & create | one action and one view |

A folder you put into the workspace by hand is listed and off until **Test**, whatever its manifest says. A new version (import again, save in the page, or Update) is tested the same way; when it fails, the last good one is back and the text you typed stays. Update can read a git, GitHub or pack address again; what came from a folder or a zip is imported again. Export gives a zip in this same format without switches, keys or setting values.

## 5. The import

Every source ends in the same writer, so checking and writing never fork.

| Step | What happens | Owner file |
| --- | --- | --- |
| 1 | The page (or GitHub, zip, folder, git clone, drop) hands over one pack, an array, or `{ "packs": [ … ] }` | `src/components/friday/CapabilityImport.tsx`, `src/components/friday/capability/AddPanel.tsx`, `electron/tool-desk.cjs` |
| 2 | The gate of the page keeps only that page's shape, fills missing fields and refuses a pack for another page | `electron/skill-pack.cjs`, `electron/tool-pack.cjs`, `electron/agent-pack.cjs`, `electron/module-pack.cjs`, `electron/plugin-pack.cjs`, `electron/workflow-pack.cjs` |
| 3 | The real content of the pack is compared with the page it came from | `electron/pack-shape.cjs` |
| 4 | `resolveTree()` decides the tree, `installPack()` writes `<FRIDAY_ROOT>/<tree>/<segment>/<slug>/` | `electron/capabilities.cjs` |
| 5 | The pack is written off, then every action, hook, step or example it declares really runs in the sandbox | `electron/capability-verify.cjs`, `electron/capability-kinds.cjs` |

Filling in missing fields never sets `enabled: true`. `<slug>` comes from `slug`, then `id`, then `name`, in small letters, digits, `.`, `_` and `-`. A pack with none of them is refused ("The pack needs an id"); one named only in Hindi gets a folder name such as `tool-1a2b3c4d`.

**The folder below the tree** (`segment`). One that is missing or not on the list becomes the default. `core` of skills, plugins and workflows is FRIDAY's own; a pack that asks for it goes to the default, which is yours.

| Tree | Default segment | Allowed segments (`TREES`) |
| --- | --- | --- |
| skills | `custom` | `core`, `system`, `custom`, `installed`, `experimental` |
| tools | `custom` | `system`, `filesystem`, `applications`, `browser`, `network`, `automation`, `developer`, `devices`, `data`, `documents`, `text`, `media`, `time`, `math`, `knowledge`, `productivity`, `custom` |
| agents | `installed` | `system`, `core`, `custom`, `installed` |
| modules | `custom` | `ai`, `system`, `automation`, `communication`, `developer`, `ui`, `custom` |
| plugins | `installed` | `core`, `installed`, `marketplace`, `disabled`, `sandbox`, `updates` |
| workflows | `saved` | `core`, `active`, `saved`, `templates`, `schedules`, `history` |
| models | `configs` | `local`, `cloud`, `downloaded`, `configs` |

**Which tree a pack belongs to**, in this order: its own `tree`, `kind` or `type` (`skill`, `ai-agent`, `plug-in`, `automation`, `flow` and the like are understood); its real content; the page it was imported from; last, a file name (`skill.json`, `tool.json` …) or a field such as `steps` (workflow), `goal` or `persona` (agent), `hooks` with a `.cjs` entry (plugin), `code` or `inputs` (skill), `command` or `exec` (tool). The Skills, Tools, Agents and Modules pages refuse a pack that is clearly another kind and name the page it belongs on.

**Sources**

- **Add from file** (`capabilities:install-file`) takes one `.json` manifest.
- **From GitHub** (`capabilities:install-github`) takes a repository, a folder or a `.json` address and reads it through the read-only actions of the GitHub connector. A folder is searched for `friday.pack`, `pack`, `manifest`, `capabilities`, `skill`, `tool`, `module`, `plugin`, `agent` or `workflow` `.json` files (at most 25; other `.json` files only when none of these is there). On the Skills page the `skill.mjs` beside it comes too. On the Tools page the whole folder is cloned; a repository git cannot reach is read through the connector (text files, at most 200 of 1 MB in 60 folders, the rest named as left out).
- **Zip, folder, git clone and drop:** at most 20 items, 200 MB and 5,000 files each; no network path, no whole drive. Several packs in one source are installed, tested and reported one by one. A folder with several kinds keeps the kind of the page and names the others.
- **Paste a SKILL.md** on the Skills page takes a whole skill from a text.
- **An n8n export** on the Workflows page becomes a draft in the Builder; the nodes with no step here are named.
- **Import & Build** takes anything; a package with a manifest goes to the home of its kind.

An import keeps every manifest field and file, up to 200 files, 1 MB a file and 4 MB in all. Programs, links, `node_modules`, `dist` and `release` are left out and named. `files: [{ "path": "…", "content": "…" }]` carries extra files in a JSON pack; a path that would leave the folder is skipped. A picture, a font or a sound goes to `library/imported/images`, `fonts` or `sounds`.

**After the import**

- If a run fails because a program or package is missing, its Install Manager row is installed through the usual jobs and the check runs again; if that cannot be done unattended, the page shows the steps and a retry.
- After a failed check the item stays, off, with its real error. A failed new version gives way to the one before it.
- A name that is taken is never replaced silently: Replace, Keep both or Cancel.
- A pack with nothing to run is a draft: never run, never reported as tested.
- The first run of an added item that goes online asks once.
- A text in a manifest that reads like an order to a model keeps the item out of every model's list until the owner clears the warning.

## 6. What a manifest says

| Kind | Manifest written (also read as) | Code beside it |
| --- | --- | --- |
| skills | `skill.json` (`manifest.json`), or only a `SKILL.md` | `skill.mjs` (ESM `run`), or a `SKILL.md` with `scripts/`, `references/` and `assets/` |
| tools | `tool.json` (`manifest.json`) | `index.cjs`, `index.mjs` or `main.py` with `run` |
| agents | `manifest.json` (`agent.json`) | none for an agent with a goal; or code with `plan` and `run` |
| modules | `manifest.json` (`module.json`) | `main.py`, `.cjs` or `.mjs` with one function per action |
| plugins | `plugin.json` (`manifest.json`) | `index.cjs` or `.mjs` with its events, tools and commands |
| workflows | `workflow.json` (`manifest.json`) | none: `steps` (or `nodes`) in the JSON |
| models | `manifest.json` (`model.json`) | none; model files are imported on the Models page, Add your own |

**Every kind:** `id` or `slug`, `name`, `summary` or `description`, `version`, `category`, `permissions`, `risk` (`safe` by default, `write`, `exec`), `author`, `aliases` (older ids), `phrases` (sentences that ask for it, in any language), `keywords`, and `selfTest` with `{ export, input }` for the check.

### A skill

As one JSON pack:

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

As a method: a folder with a `SKILL.md` in the [open form](https://agentskills.io/specification.md): front matter with `name` (small letters, digits and hyphens, at most 64) and `description` (at most 1,024 characters), then the instructions, and beside it `scripts/`, `references/` and `assets/`. `allowed-tools` is shown and gives no permission. JavaScript and Python scripts run only in the sandbox; shell scripts are listed, not run. Reader: `electron/skill-standard.cjs`.

### A tool

Reader: `electron/tool-pack.cjs`. Test: `core/__tests__/tool-pack-import.test.ts`.

| Key | What it says |
| --- | --- |
| `schema`, `name`, `version`, `description`, `category` | `2`, then the plain facts |
| `entry` | `index.cjs`, `index.mjs` or `main.py` |
| `permissions` | what it needs, such as `network`; FRIDAY adds `network` herself when the code uses the internet, and a tool without it is kept off the net |
| `approvalPrompt` | the question before a run that asks |
| `actions` | one entry per action: `summary`, `risk`, `params` (a JSON schema with `additionalProperties: false`), `example` (used by the test), `phrases` (`{slot}` is a parameter), and optionally `private`, `keywords` |
| `settings` | at most 20 plain settings, `{ "key": { "type": "text", "label": "…", "default": "…" } }`; types `text`, `number` (`min`, `max`), `boolean`, `choice` (`options`). A name that looks like a password is refused |
| `requires.secrets` | at most 4 keys, `[{ "id": "weather", "host": "api.example.com", "label": "Weather key", "header": "Authorization", "prefix": "Bearer" }]`. Needs `network`; one https host a key; prefixes `Bearer`, `Token`, `Key`, `ApiKey`, `Api-Key` or none |

A tool with one action may have `code` (it becomes `index.cjs`) in place of `actions`.

```js
module.exports = {
  run(input, ctx) {
    if (ctx.action === "shout")
      return { ok: true, text: input.text.toUpperCase() + ctx.settings.ending };
    return { ok: true, words: input.text.trim().split(/\s+/).length };
  },
};
```

```python
def run(input, ctx):  # run(input) is enough when ctx is not needed
    if ctx["action"] == "shout":
        return {"ok": True, "text": input["text"].upper() + ctx["settings"]["ending"]}
    return {"ok": True, "words": len(input["text"].split())}
```

- Answer with `{ "ok": true, … }`, or `{ "ok": false, "error": "why" }` when it did not work: that is recorded as a failed run.
- Helper and data files lie beside the entry and are copied into the sandbox for the test and every run, so `require("./lib/x.cjs")` works. PowerShell tools are refused. `tool.json` may be UTF-8, with or without a mark, or UTF-16.
- **ES modules:** `index.mjs`, or `index.js` with `"type": "module"` in `package.json`. It is installed as `index.mjs`, so a helper must not import from `./index.js`. A folder with `index.mjs` and no `tool.json` counts as a skill.
- **Keys.** The code never sees one. It asks FRIDAY to send the request: `await ctx.secrets.fetch("weather", url, { method, headers, body, timeoutMs })`, in Python `ctx["secrets"].fetch("weather", url, method="GET")`. The owner types the key once in the tool's Settings. A run may send 20 such requests, 300 KB each, and read 1 MB an answer. During the test no key is used and the call answers `offline: true`; a tool that passes that on passes its test.
- **Tiers.** FRIDAY reads every script and raises the tier when the code does more than it claims; she never lowers it. Starting programs, sockets, `eval` and unknown packages are exec, and Python always is. A safe or write tool in JavaScript cannot start programs, and a safe one writes only in its own run folder: the runtime's permission limits hold it to that. An exec or Python tool is not held by them. The reading goes by patterns, so the sandbox and the question stay the protection.

### An agent

`"schema": 2`; reader `electron/agent-spec.cjs`. It needs a goal, tools, and a plan or instructions.

| Key | What it says |
| --- | --- |
| `goal`, `instructions` | the goal in one line, and the way of working for the model |
| `tools` | what it may use and nothing else: `tools/filesystem/files#find_duplicates`, a toolkit, a skill, module, workflow or agent, every enabled skill of a field (`category:<name>`) or of all (`*`); at most 60 |
| `plan` | fixed steps that need no model: `{ id, use, args, after, when, unless }` |
| `done` | what must be true at the end, such as `{ "type": "has", "step": "find" }` |
| `budget` | `steps` (8 unless said, at most 24), `minutes` (5, at most 60), `modelCalls` (6, at most 20) |
| `memory`, `folders`, `schedule`, `evals` | its notes, its default folder, a time in plain words, and examples for the check |

### A plugin

`"api": 2`; host `electron/plugins.cjs`.

| Key | What it says |
| --- | --- |
| `hooks` | the events it hears, a name or `{ hook, when }` |
| `permissions` | words of the table below; an unknown word counts as running programs and fails the check |
| `uses` | the tool actions it calls, each by name; needs the permission `tools` |
| `schedule` | `{ id, at: "08:00" }` or `{ id, everyMinutes: 60 }`; needs the event `on-schedule` |
| `tools`, `commands` | what it offers, each with `name`, `summary`, `risk`, `params`, `example` |
| `settings` | plain settings, as for a tool |

The code gets the newest event and `batch` with all of them. It has no files, programs or internet of its own and asks through `ctx.friday`: `notify`, `card`, `tool`, `desk`, `memory`, `settings`, `storage`, `schedule`, `files`. Each call answers `{ ok, … }`.

| Permission (`electron/plugin-permissions.cjs`) | Asks you first |
| --- | --- |
| `fs.read`: may read files inside your FRIDAY folder | no |
| `fs.write`: may write files inside your FRIDAY folder | yes |
| `network`: may reach the internet | yes |
| `notify`: may show you a few short notices | no |
| `desk`: may read your open tasks and add new ones | yes |
| `memory`: may remember its own notes on this PC | no |
| `memory.owner`: may search and add to what FRIDAY remembers | yes |
| `tools`: may ask FRIDAY to run a tool, under the same permission rules | no |
| `tools.guard`: may stop a tool before it runs, never start one | no |
| `senses.window`: sees the title of the window in front | yes |
| `senses.clipboard`: sees copied text, with secrets taken out | yes |
| `senses.downloads`: sees the names of new files in Downloads | yes |
| `senses.calendar`: sees the titles of your next events | yes |
| `shell`: may start programs on this PC | yes |
| `host`: may do anything FRIDAY can do on this PC | yes |

An added plugin asks first whatever it needs. Events (`electron/plugin-events.cjs`): `on-app-start`, `on-app-quit`, `on-turn-start`, `on-turn-complete`, `on-error`, `on-idle`, `on-skill-run`, `on-tool-run`, `on-workflow-run`, `on-agent-run`, `on-module-run`, `on-before-tool`, `on-file-change`, `on-download`, `on-clipboard`, `on-window`, `on-away`, `on-return`, `on-lock`, `on-unlock`, `on-power`, `on-network`, `on-calendar`, `on-meeting-start`, `on-meeting-end`, `on-voice-start`, `on-voice-end`, `on-project-switch`, `on-approval`, `on-notice`, `on-schedule`. An event of the PC reaches a plugin only while the sense behind it is on.

### A module

`"schema": 2`; reader `electron/module-manifest.cjs`.

- `actions`: at most 24, each with `title`, `summary`, `risk`, `params`, `example`, and `preview` naming the action that looks first.
- `data`: collections of its own records. `views`: `form`, `tiles`, `table`, `chart`, `text`, described as data; HTML is refused.
- `uses`: the tools an action may ask for. `permissions`: `fs.read`, `fs.write`, `git`, `shell`, `network`.
- A Python module takes `walk`, `read_text` and more from `friday_kit` (`electron/module-kit/friday_kit.py`). An added Python module asks at each run; one in JavaScript keeps the tier its code reads as.

### A workflow

`"schema": 2`; reader `electron/workflow-model.cjs`.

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

- Kinds of step: `tool`, `skill`, `agent`, `module`, `plugin`, `connector`, `brain`, `ask`, `branch`, `for-each`, `wait`, `notify`, `workflow`, `stop`, `note`. At most 200 steps.
- Any step may add `if`, `retry` (safe steps only), `timeoutSeconds`, `onError` (`stop` or `continue`), `optional`, `expect` and `undoStep`.
- Values: `{{input.x}}`, `{{steps.<id>.x}}`, `{{trigger.x}}`, `{{item}}`, `{{now.date}}`, and `||` for a fallback.
- Triggers: `schedule` (`"daily 9am"`, `"every monday"`, `"last working day of the month"`), `file`, `download`, `app-start`, `unlock`, `return`, `battery`, `network`, `clipboard`, `calendar`, `app`, `phrase`, `workflow`. The older text field `schedule` is still read.
- `ifRunning` is `skip`, `wait` or `restart`; `notify` is `always`, `problems` or `never`; `onFail` holds steps for a failed run.

## 7. How each kind works

### Tools

1. **A request arrives** from the page, from words in chat or voice, a workflow step, a model or an MCP client.
2. **One action is named.** `resolveAction` turns it into one toolkit, one action and checked arguments. A question, a "do not", a story, quoted or pasted text, and text FRIDAY composed herself never order a change.
3. **The gate decides** (section 2, Tiers).
4. **It runs.** A shipped toolkit runs in the main process with narrow services, an added tool in the sandbox, a kernel-backed action in the kernel with a signed token.
5. **The answer is data,** never an instruction. A result from the books, or one with a password or an identity number in it, is not given to a cloud model.
6. **The run is written down.** Three failures in a row, or half of at least 5 runs, pause the automatic use for 10 minutes; then one trial is allowed. A file or thing the owner named that is not there does not count. His own Run is never paused.

When no model can be reached, FRIDAY says the result, a refusal, a missing program or no internet herself in plain lines. An order her toolkit does is asked about once, by the gate; a typed line that waits for a yes is remembered for 2 minutes. Under the Full dial a destructive line still stops for that yes.

A model may use safe actions by itself. A write action it asks for appears under the reply as a box with the question, every argument and **Run**; nothing runs before the press. This is shown only in the typed chat on this PC, at most 4 a reply, never for an exec action.

**How FRIDAY manages them,** in chat and voice, without a model: list, why, check, test, fix, install what is missing, pin, history, failed, unused, create, edit, rename, show the code, versions, roll back, export, duplicate, update, and open the page at one. A question never changes one. Off, a safe action on, a pin, a test and an export happen at once; everything that adds, changes or removes waits for approval. An action that keeps failing becomes one repair item in Self-management; she applies nothing by herself, and nothing at all while Stop everything is on.

### Skills

- **Three forms:** code (`skill.json` and `skill.mjs`, in the sandbox: offline, no files, no programs), instructions (a method the model follows; a script of it can work out figures first), native (FRIDAY does it herself behind her gate: `docs.extract`, `tender.read`, `web.read` and `web.search` in `skills/core/`, and the five in `skills/system/`, of which download and organise ask before every run).
- **Several tools in one skill.** A request that names one tool runs it (`part` picks one). Otherwise every tool whose topic fits runs, the first answer leads and the others stand under `also`. A tool with nothing to do is left out.
- **Choosing.** Skill management comes first ("disable the secret scan skill"). Then the router reaches a skill by name, id, trigger phrase or enough of its words. Only enabled safe skills run by themselves. Two clear requests in one line run both, at most three; "then", "also" and "along with" chain. A skill that had nothing to do is dropped and the turn goes on as chat.
- **Length.** A method gives at most about 2,500 tokens to one turn; a longer one is opened by the parts the request speaks about. Without a model it gives what its script worked out, or its steps.
- **Indian rules** (income tax, capital gains, GST) stand in dated tables with their source, and the answer names the year used. Nothing is filed, paid or logged in to.
- **Learned skills** come into use after they worked for at least two different requests and can be kept as a skill of their own.
- **The Skill library toolkit** (`tools/productivity/skill-library`) lets the model reach a skill nobody named. It sees only skills that are on and never starts one that changes something.

**Prompts** (Skills, Prompts): 63 built-in ones in 10 groups, each with a name in three scripts and a `/word` for the chat, and the owner's own, which live with the Snippets toolkit (`electron/prompt-library.cjs`).

### Agents

- An agent uses only what its list names. From a whole field of skills the skill router picks the best few. A skill that is off is run by no agent.
- At most three run at once, beside the owner's own long tasks.
- Without a model an agent runs its fixed plan, or what the words ask for; one that rests on instruction skills shows the method only.
- It looks first. What it would change waits as an exact list; the owner ticks what it may touch, and it looks again before it acts.
- A second look can only lower the verdict. A report with a number that no result holds is not used.
- A run at its own time only looks. After a restart a finished step is not repeated, and a change that was under way is never repeated.
- No agent pushes, merges, runs a workflow of the repository, uses a shell, ends a program, deletes a file outright or sends a mail.
- File agents compare whole files, never overwrite, use the Recycle Bin and can undo the last 50 runs.

### Plugins

- A plugin runs in a closed process without files, programs or internet of its own; everything else it asks of FRIDAY.
- A shipped one whose permissions need no question works at once. Switching on several at once asks nothing: those that need a yes stay silent until it is given under Events and permissions, Your yes.
- Limits: 4 notices an hour and 12 a day for each, 12 an hour for all, none in a meeting or in quiet hours; 30 tool calls a minute; 1 MB of storage; 20 times, at least 5 minutes apart. One whose events fail four times in a row rests for 30 minutes.
- It runs one command at a time; a command that waits for the owner's yes lets the next one go on. Events run strictly one after another.
- What works by itself needs its sense: clipboard, downloads, window in front, idle, calendar or calls. A sense is off until the owner turns it on.
- Data is in `plugins/data/`; Export and Clear are commands of each.

### Workflows

- **Preview** does the reading steps, changes nothing and tells nobody. A run started by a time or an event reads, and a step that changes something waits for the owner. **Run** asks once with the exact list of changes, at most 40; the yes covers those calls once each and ends with the run. At Full autonomy nothing is asked; the owner's Ask or Never on an action wins.
- After a failed step nothing more is changed. Only safe steps are retried. After three failures in a row it does not start by itself any more.
- A trigger starts nothing until the workflow is on; those that watch need their sense. No public webhook exists. Times are checked every minute, also while the window is hidden; a missed run happens once and says when it was due.
- 20 runs of each are kept for 90 days, without private answers. Undo works where a step has one.
- After Stop everything a run that waited for its time does not start again; one that waits for the owner's answer stays.
- No shipped workflow sends mail, posts, pays, files a return, deletes for good or pushes code.

### Modules

- Each run is a process of its own. A module reads only the folders the owner allows or picks, never a credential file, and never writes FRIDAY's own folders. A safe action cannot write, start a program or go online.
- An action may ask for the tools its manifest names, never of a higher tier than its own, at most 4 rounds and 40 calls, each through the gate.
- Records are in `data/modules/` and stay through an update. Hisab, Bills and Renewals and the invoices keep no second book: they show Money Desk and Bill Radar.
- What changes files is looked at first and then runs with exactly those values.

## 8. Good to know about single toolkits

What an answer, a caller or the owner must know and the name does not say. A missing program answers `needsInstall` with its Install Manager row; nothing downloads by itself. Private toolkits (owner only): every action of Money Desk and Contacts & Messages, the holdings of Mutual Funds, `validate` of India Codes, and `find`, `expand` and `list_links` of Snippets.

| Toolkit | To know |
| --- | --- |
| Archives | Never overwrites unless told |
| Backup & Sync | Robocopy or a Node copy. An exclusion that is a switch, a drive or a network path is refused; mirror refuses a folder too big to list whole |
| Code & File Search | Ripgrep or a Node walker. Credential files and FRIDAY's `security` folder are never read |
| PDF Studio | qpdf, merge and split without it; a scan is read with Tesseract, else the bundled RapidOCR |
| Spreadsheets | A ZIP bomb is refused from the directory alone; dates stay dates; adding rows to a workbook read only in part is refused |
| Format Converter | Pandoc or LibreOffice, either one. Office to Markdown goes LibreOffice to HTML, then Pandoc or markitdown |
| Charts & Diagrams | Graphviz with file loading off; DOT that names a file is refused |
| Database Explorer | SQLite read-only; `execute` writes a `.bak` first; `ATTACH` and `VACUUM INTO` are refused |
| Generators & Codes | The EFF large wordlist (CC BY 3.0, about 100 KB) is bundled |
| HTTP API Client | Private and local addresses only when the owner allows them in Details, FRIDAY's own ports never; a hard limit of 20 s |
| Weather, Holidays, Alerts, Maps, Space | One home city, set in Details |
| Knowledge & Dictionary | MediaWiki, Wiktionary, Datamuse; Datamuse needs a key from 2027-02-01 (`datamuse.key` in the Secrets Vault) |
| News & Feeds | An OPML import is capped at 2 MB |
| Math, Units & Currency | Frankfurter v2: daily reference rates, not market quotes |
| Calculator & Time | Working days are in Holidays |
| Windows Settings | Volume and brightness to a level, or up and down by 10 points; the answer has before and after |
| Task Scheduler | The `\FRIDAY\` folder only |
| Event Logs | The Security log is refused |
| Image Studio | Pillow; ImageMagick only for named formats |
| Audio & Video Studio | FFmpeg; yt-dlp with `--ignore-config` |
| Media Studio | `transcode` stays in the allowed folders and replaces a file only with `overwrite` |
| Screen Recorder | Stops when screen vision is turned off |
| Downloads Manager | Every redirect is checked; aria2 only when asked |
| Now Playing | Windows' own media controls: Windows knows the browser, not the site, and only apps that register appear |
| Work Setups | Refuses scripts, shells with arguments, network paths and credential files; never starts anything as administrator; closing is a polite request. Quiet, sound level and model are put back on close |
| Instant PC Search | Asks the index Windows keeps; walks the readable folders when it is off, and says so. Never lists credential files, app data or browser profiles |
| Recycle Bin | Restores without overwriting, also what FRIDAY deleted or wrote over. Emptying shows count and size first |
| Bulk Rename | A preview shows every clash; one problem and nothing is renamed; the last 50 can be undone |
| Private Files | `.friday` files with AES-256-GCM and scrypt. A lost password cannot be recovered. Sign-in codes are shown to the owner only |
| File Safety | Defender's own scanner, told to report and leave the file. Never turns protection off, never adds an exclusion |
| Windows Repair | Fixed Microsoft repairs only; long ones run as a job; the administrator prompt is the owner's |
| Developer Environment | This user's variables only, with 20 undo steps. `.env` values are never shown. Hosts edits touch only FRIDAY's own block |
| Local Share | One home-network address, a random link, each file once, ten minutes. It is plain HTTP on the Wi-Fi, and the answer says so |
| Security Advisories | Only package names and versions leave the PC. No exploit code. A service that fails is never read as "nothing found" |
| Package Lookup | npm, PyPI, NuGet, crates.io, Maven Central, Go, RubyGems. PyPI and Go have no search, and the answer says so |
| Papers | arXiv, Crossref and, with a key, OpenAlex. Citations are made on this PC |
| Books & Shows | Open Library and TVmaze. No films; many Indian channels are missing |
| Tasks & Day Planner | The same tasks as the Tasks page. Plans and reviews change nothing |
| Snippets & Quick Links | No key hook: used when asked. A text that looks like a password is refused |
| Money Desk | The same books as Hisab-kitab, in rupees. It cannot pay and cannot see whether a payment came |
| Contacts & Messages | A message opens ready to send; the owner presses Send |
| Study Cards | FSRS 6; old SM-2 decks are read as they are. Cards written by a model are drafts until the owner keeps them |
| Holidays | Offline, by Indian state. Dates that follow the moon can move by a day; India's movable dates are complete for 2001 to 2035 only |
| Alerts & Earthquakes | USGS, NDMA SACHET, GDACS and NASA EONET, only when asked. No replacement for official warnings; names 112 |
| Maps & Routes | OpenStreetMap: no live traffic, tolls or closures. The words asked for leave the PC |
| Space | The moon phase is worked out on this PC. No satellite passes |
| Food Facts | Volunteer data; the pack label wins. Never calls a food safe |
| Mutual Funds | AMFI and MFapi.in. Exit load, tax and stamp duty are not counted. No advice, no buying or selling |
| Crypto Prices | CoinPaprika. No wallet, key, trade or polling |
| World Data | World Bank figures, each with its year and origin |
| India Codes | The branch list (about 36 MB) is downloaded on request for offline use. A correct form never proves that a code exists |
| Slides Studio | Works on `.pptx` without PowerPoint and keeps the old version. A PDF needs LibreOffice |
| Creator Kit | Needs FFmpeg. The source file is never changed |
| Radio | Needs ffplay, part of FFmpeg. One station at a time, no recording |

The tests that hold them: `core/__tests__/toolkits-files-docs.test.ts`, `core/__tests__/toolkits-data-dev.test.ts`, `core/__tests__/toolkits-knowledge.test.ts`, `core/__tests__/toolkits-windows.test.ts`, `core/__tests__/toolkits-media.test.ts`, `core/__tests__/toolkits-pcwin.test.ts`, `core/__tests__/toolkits-pccare.test.ts`, `core/__tests__/toolkits-dev.test.ts`, `core/__tests__/toolkits-desk.test.ts`, `core/__tests__/toolkits-world.test.ts`, `core/__tests__/toolkits-money.test.ts`, `core/__tests__/toolkits-creator.test.ts`, `core/__tests__/toolkits-samples.test.ts`, and the `kernel/tests/test_toolkit_py_*.py` files for the Python helpers.

## 9. Everything that ships (generated)

<!-- docs-engine: generated capability list. Edit scripts/docs-engine.cjs, not this. -->

### Skills (96)

Folder: `skills/core/<id>`, the native ones of the PC `skills/system/<id>`. Off in a new FRIDAY: `sandbox.run`.

| Skill | Id | Field | Form | What it does | Tools inside | Say it like |
| --- | --- | --- | --- | --- | --- | --- |
| Date and time tools | `cal-date-time` | calendar | code | Days between dates, working days, age, timestamps and time zones | Hours between two times, Date calculator, Working days, Age calculator, Timestamp converter, Time zone converter, Time difference with cities | days from {date} until {date2} in weeks and months |
| Calendar and planner | `cal-planner` | calendar | code | Calendar event files, cron schedules and day plans | Calendar event file, Day planner blocks, Cron explainer, Timebox plan | plan my day with these tasks |
| Job application kit | `job-application-kit` | career | instructions | Fits a resume and cover letter to one job advert without inventing anything | 30-60-90 outline, About-section blurb, Cover letter skeleton, Portfolio outline, Reference request draft, STAR resume bullet, STAR story expander | tailor my resume to this job |
| Mock interview | `mock-interview` | career | instructions | Holds a live practice interview for a job, promotion, college or visa, one question at a time with follow-ups, then scores it by a fixed rubric and makes a practice plan | Interview question list | take my interview for {role} |
| Offer comparison India | `offer-comparison-india` | career | instructions | Compares two or more Indian job offers as money that is really left in a year, with variable pay, bond, notice period, city cost and growth | Job compare table, Offer review questions | compare these two job offers |
| Code change kit | `code-change-kit` | coding | code | Commit message, changelog, next version, diff numbers, dependencies, gitignore, API and PR checks, test cases | API contract checklist, Changelog drafter, Commit message drafter, Dependency list summarizer, Diff stats summarizer, gitignore coverage notes, Pull-request checklist, SemVer bump suggestion, Test-case prompt builder | write a commit message for {change} |
| Message writer | `message-writer` | communication | instructions | Writes short work and private messages that get an answer | Thank you message, Apology message, Polite chase email, Email draft from bullets, Follow-up email, Intro blurb, Meeting request draft, Short async update, Stand-up status | write a mail to {person} about {topic} |
| Site papers | `site-papers` | construction | instructions | Writes construction site papers | Daily site log template, Project phase checklist, RFI and submittal checklist, Electrical isolation checklist, General site safety checklist, Working-at-height checklist, Change-order fields | write today's site log |
| Site quantity estimator | `site-quantity-estimator` | construction | code | Concrete, bricks, steel, tiles, paint, stairs and more from sizes said in a sentence | Brick and block count, Concrete volume estimator, Material cost rollup, Drywall sheet count, Excavation volume, Formwork area takeoff, Lumber cut list, Paint coverage estimator, Rebar length takeoff, Roofing squares estimator, Slope and grade calculator, Simple span educational aid, Stair rise/run helper, Tile quantity with waste, Waste factor planner | how much concrete for a slab {size} |
| Kitchen helper | `kitchen-helper` | cooking | code | Scales recipes, plans the week, merges shopping lists and knows what replaces what | Baker's percentages, Cook-time sketch, Recipe grocery merge, Leftover idea list, Seven-day meal slots, Mise en place list, Recipe scaler, Spice pairing notes, Pantry substitution notes, Servings split, Leftover meal slots, Pantry grocery merge | scale this recipe from {from} to {to} people |
| Shorts from long video | `shorts-from-long` | creator | instructions | Finds the parts of a long video that stand alone and prepares them as shorts | none | make shorts from this long video |
| YouTube video kit | `youtube-video-kit` | creator | instructions | Topic to hook, timed script, shots, five titles, description, tags and chapters | none | write a youtube video script on {topic} |
| Extract and compare | `dat-extract-tools` | data | code | Extract entities, compare lists, count frequency, key-value to JSON | Extract entities, List compare, Frequency count, Key-value to JSON | extract all emails from this text |
| Table and statistics | `dat-table-tools` | data | code | Profile and convert CSV tables and compute statistics | CSV profile, Table converter, Number statistics, CSV to Markdown, Column summary, Repeated ids, Histogram, Compare two id lists, Empty cells, Moving average, Outliers by z-score, Step by step change, Column types | convert this csv to json |
| Data story | `data-story` | data | instructions | Turns a table into three findings with charts, numbers and honest caveats | none | what story does this data tell |
| Spreadsheet detective | `spreadsheet-detective` | data | instructions | Finds why a sheet is wrong: text numbers, broken totals, doubles, mixed dates | none | why is the total wrong in this sheet |
| Command and Windows help | `dev-command-help` | dev | code | Explain commands, git recipes, Windows shortcuts and Run commands | Command explainer, Git recipes, Windows reference | what does this command do {command} |
| Decode and hash | `dev-decode-tools` | dev | code | Decode JWT and base64, inspect UUIDs, check hashes | Token decoder, UUID inspector, Hash check, New UUID | decode this jwt token |
| Encode and numerals | `dev-encode-tools` | dev | code | Base64, URL, HTML, hex encoding, Roman numerals and number words | Text encoder, Roman numerals, Number words | base64 encode {text} |
| JSON tools | `dev-json-tools` | dev | code | Repair broken JSON and read values by path | JSON repair, JSON path query, JSON keys | repair this broken json |
| Project file checks | `dev-project-checks` | dev | code | Env file audit, commit message lint and version compare | Env file audit, Commit message lint, Version compare | audit this env file |
| Regex and diff | `dev-text-tools` | dev | code | Test regular expressions and compare two texts | Regex tester, Text diff, Regex explainer | test this regex on {text} |
| API builder | `api-builder` | developer | instructions | Designs an API contract first, checks it, then builds handler, tests and errors | none | design an api for {thing} |
| Bug hunter | `bug-hunter` | developer | instructions | Finds a bug the calm way: reproduce, halve, one cause, smallest fix, a test | none | find the bug in this code |
| Code review helper | `code-review` | developer | code | Reviews pasted code or a diff: security, errors, speed, types, SQL, names and tangled functions | TypeScript any finder, Branch-complexity hotspots, Environment-variable audit, Error-handling taxonomy, License header check, Naming consistency notes, OWASP-inspired static checklist, Performance checklist, Refactor planning notes, SQL review checklist, Stale comment finder, TODO triage | review this code |
| Color contrast | `dev-color-contrast` | developer | code | WCAG contrast ratio of two colors | none | contrast ratio of {fg} on {bg} |
| Release guide | `release-checklist` | developer | instructions | Gets a version out safely: number, notes, checks and the way back | none | prepare the release of my app |
| Repo onboarding | `repo-onboarding` | developer | instructions | Gets you into a new code base: run it, map it, make a first safe change | none | help me understand this repo |
| Run code safely | `sandbox.run` | developer | native | Runs a piece of Node or Python code in the sandbox and gives back what it printed | none | run this code in the sandbox {code} |
| Text tools | `doc-text-tools` | doc | code | Clean lists, count words, change naming case, build a Markdown contents list | Text cleaner, Word count and reading time, Naming case converter, Markdown contents list, Checklist from text, Safe file name | count the words and reading time of this text |
| Extract document text | `docs.extract` | documents | native | Read real text and rows out of CSV, XLSX, DOCX and text-based PDFs, or pasted document text | none | extract the text of {file} |
| Exam form photo kit | `exam-form-photo-kit` | documents | instructions | Makes a photo, signature or PDF fit an Indian exam or government form to the exact KB and pixels | none | make my photo {size} kb for the form |
| Government form helper | `govt-form-helper` | documents | instructions | Prepares the papers for common Indian government forms | none | what documents do i need for a passport |
| Read a tender | `tender.read` | documents | native | Extract stated tender/RFP clauses (scope, eligibility, deadline, BOQ) from a document, URL or pasted text | none | pull the eligibility and the deadline out of the tender text {file} |
| Organise a folder | `file.organise` | files | native | Sorts the loose files of a folder into subfolders by type; shows the plan first | none | organise the loose files of {folder} by type |
| Capital gains India | `capital-gains-india` | finance | instructions | Works out Indian capital gains from a broker CSV or one property sale | none | work out my capital gains |
| Family budget reset | `family-budget-reset` | finance | instructions | Finds where a family's money goes from two or three months of bank or UPI statements, ties the sums, names the five largest leaks and makes a budget for next month | none | find leaks in my spending |
| Investment and tax | `fin-invest-tax` | finance | code | CAGR and ROI, break-even, inflation and India income tax | CAGR and ROI, Break-even, Inflation, India income tax, CAGR, Growth year by year | income tax on {income} salary |
| Freelancer tax and GST | `freelancer-tax-gst` | finance | instructions | Answers a freelancer's or small business owner's tax questions in India with dated limits | none | how much freelance tax on {receipts} |
| Insurance policy reader | `insurance-policy-reader` | finance | instructions | Reads an Indian health or other insurance policy and tells what it really covers | none | read my insurance policy |
| Income tax return prep | `itr-prep-india` | finance | instructions | Prepares an Indian income tax return without filing it | none | which itr form should i file |
| Loan prepay advisor | `loan-prepay-advisor` | finance | instructions | Shows what a loan prepayment really saves in India | none | should i prepay my loan or invest |
| Salary slip explainer | `salary-slip-explainer` | finance | instructions | Explains an Indian payslip or CTC in plain words | none | explain my salary slip |
| Health and fitness | `health-calc` | health | code | BMI, calories, heart-rate zones, running pace and water intake | BMI, Calories, Heart-rate zones, Running pace, Water intake | what is my bmi {weight} kg {height} cm |
| Health report explainer | `health-report-explainer` | health | instructions | Explains a lab report by its own ranges and prepares questions for the doctor | none | explain my blood test report |
| Wellbeing planner | `wellbeing-planner` | health | code | Sleep, water, breaks, stretching, a training week, food labels, logs and a first aid box | First-aid kit checklist, Food-label decode, Habit tracker grid, Hydration reminder math, Screen-break schedule, Sleep-debt sketch, Stretch sequence, Symptom log template, Vaccine record template, Workout split template | how much sleep debt do i have |
| Home planner | `home-planner` | home | code | Chores, cleaning rhythm, money envelopes, packing, plants, water and appliance life | Appliance lifespan notes, Budget envelopes, Weekly chore roster, Cleaning cadence, Trip packing list, Plant watering table, Water-use sketch | make a chore roster for {people} |
| Finance calculator | `in-finance-calc` | india | code | Loan EMI, SIP, fixed and recurring deposit, PPF, percent and bill split | EMI calculator, Fixed deposit calculator, Recurring deposit and PPF, Bill splitter, Percentage calculator | monthly instalment and total interest for {amount} |
| Indian ID check | `in-id-check` | india | code | Check PAN, GSTIN, IFSC, UPI, Aadhaar numbers | none | is this gstin valid {value} |
| GST and invoice | `in-tax-invoice` | india | code | GST, invoice totals and rupees in words | GST calculator, Invoice total, Rupees in words | add {rate}% gst to {amount} |
| Hinglish detector | `lang-hinglish-detect` | language | code | Detect Hindi, Hinglish or English language | none | which language is this text |
| Business papers | `business-papers` | law | instructions | Drafts the small papers a solo or small business in India needs | Contractor kickoff checklist, Invoice terms bullets, IP inventory template, Recording-consent note, Privacy-notice headings, Records retention table, RFP clarifying questions | draft payment terms for my invoices |
| Consumer complaint | `consumer-complaint` | law | instructions | Builds an Indian consumer complaint step by step with dates | none | file a consumer complaint against {company} |
| Contract red flags | `contract-redflags` | law | instructions | Reads a freelance, service or non-disclosure contract for the side that does the work | NDA section outline | check this contract for red flags |
| Rent agreement review | `rent-agreement-review` | law | instructions | Reviews an Indian rent or leave and licence agreement before signing | Rental question list | review my rent agreement |
| RTI writer | `rti-writer` | law | instructions | Writes a precise Right to Information application and the first appeal in India | none | write an rti about {topic} |
| Trip and home cost | `life-calc` | life | code | Fuel and trip cost, electricity cost of appliances | Trip cost, Electricity cost, Walking time, Trip budget a day, Tip table, Packing weight | fuel cost of a {km} km road trip |
| Market study numbers | `market-study` | markets | code | RSI, averages, drawdown, risk and reward, P/E and order terms, worked out on your numbers | Portfolio allocation mixer, Beta and volatility glossary, Bollinger band explainer, Break-even after costs, Candlestick pattern explainer, Dollar-cost average schedule, Dividend yield calculator, Trade expectancy math, MACD explainer, Max drawdown from a curve, Order-type glossary, P/E and PEG helper, Position size calculator, Two-series return correlation, Risk/reward ratio, RSI formula explainer, Sharpe ratio from returns, Simple moving average, Support and resistance from highs/lows, Tax-lot terminology | work out the rsi of {prices} |
| Math tools | `math-tools` | math | code | Calculator, primes, combinations, equations, geometry and fractions | Calculator, Number theory, Combinatorics, Equation solver, Geometry, Fractions and ratios | solve the equation {equation} |
| Action tracker | `off-action-tracker` | office | code | Reads tasks out of notes: who, by when, how far, the late ones first | none | make an action tracker from these notes |
| Meeting agenda | `off-agenda-builder` | office | code | Shares the minutes of a meeting among its topics, decisions first | none | make a {minutes} minute meeting agenda |
| Unit and size converter | `ops-convert` | ops | code | Convert units, data sizes, download time and number bases | Unit converter, Data size converter, Download time, Number base converter, Site units, Kitchen units | convert {n} km to miles |
| File and path check | `ops-file-path-check` | ops | code | File type risk and Windows path problems | File type check, Windows path check | is this file type safe {file} |
| Log and error doctor | `ops-log-doctor` | ops | code | Triage logs and decode Windows, winget and MSI exit codes | Log triage, Exit code decoder | find the errors in this log |
| Network lookup | `ops-network-tools` | ops | code | Ports, IP addresses, subnets and HTTP status codes | Port lookup, IP address inspector, CIDR calculator, HTTP status explainer | which service uses port {port} |
| Meeting notes summariser | `meeting-notes` | productivity | code | Turns rough notes or a transcript into decisions, tasks with person and day, and open questions | Minutes heading set | make minutes from this transcript |
| Summarise the workspace | `project.summarise` | project | native | Counts and names what lives in your FRIDAY workspace folder right now | none | what is in my friday workspace |
| Decision coach | `decision-coach` | reasoning | instructions | Takes a hard choice from fog to a decision: options, doubts, effects, a record | none | help me decide between {a} and {b} |
| Goal planner | `goal-planner` | reasoning | instructions | Turns a wish into a goal with numbers, a habit, the people it needs and a pace check | none | set a measurable goal for {wish} |
| Risk review | `risk-review` | reasoning | instructions | Looks for trouble before it comes, ranks it, and learns from what went wrong | none | what can go wrong with {plan} |
| Priority sorter | `rsn-eisenhower` | reasoning | code | Sorts tasks into now, give it a day, hand over and drop | none | sort these tasks by priority |
| Option scores | `rsn-weighted-score` | reasoning | code | Adds up options against what matters and says what would turn the result | none | make a decision matrix for these options |
| Literature review | `literature-review` | research | instructions | Takes 10 to 30 papers to a search log, a matrix, the gaps and a clean source list | none | do a literature review on {topic} |
| Research paper reader | `research-paper-reader` | research | instructions | Reads a paper in three passes: what it claims, what backs it, what to doubt | none | explain this research paper |
| Cyber fraud first hour | `cyber-fraud-first-hour` | safety | instructions | Guides the first hour after money was stolen by UPI, card, net banking or a scam call in India | none | money was stolen from my account |
| Content safety scan | `saf-content-scan` | safety | code | Find secrets, personal data and injected instructions in text | Secret scan, PII redactor, Injection scan | scan this text for api keys and passwords |
| Link safety check | `saf-link-check` | safety | code | Phishing signals and tracking clean-up for a link | Link risk check, URL cleaner, Scam message check | is this link safe {url} |
| Password strength check | `saf-password-check` | safety | code | Rate a password without ever repeating it | none | how strong is the password {example} |
| Digital safety check | `digital-safety-check` | security | instructions | Makes phone, PC and accounts safe in the right order: codes, locks, updates, sharing | none | how do i secure my accounts |
| Backup rule check | `sec-backup-321` | security | code | Holds your backup places against the 3-2-1 rule and names what is missing | none | is my backup safe enough |
| Answer writing coach | `answer-writing-coach` | study | instructions | Marks an exam answer against a rubric, shows what lost marks and writes a better version | none | evaluate my mains answer |
| Doubt solver | `doubt-solver-steps` | study | instructions | Solves a maths or physics doubt step by step, hint first, and checks the answer | none | solve this doubt step by step |
| Exam war plan | `exam-war-plan` | study | instructions | Turns a syllabus and an exam date into a dated plan that fits your real hours | none | make a study timetable for my {exam} exam |
| Lesson from a chapter | `lesson-from-chapter` | study | instructions | Turns a book chapter, PDF or pasted notes into a full lesson | Text concept map, Cornell notes split, Flashcards from pairs, Glossary builder, Quiz stubs from bullets | make notes from this chapter |
| Study tools | `study-tools` | study | code | Spaced repetition, grade conversion, exam plan and pomodoro | Spaced repetition, Grade converter, Exam plan, Pomodoro plan, Pomodoro blocks, Review dates | convert my cgpa {n} to percentage |
| System report | `system.report` | system | native | Tells the platform, processor, memory and uptime of this PC in one answer | none | give me a report of this pc's processor and memory |
| Trip planner India | `trip-planner-india` | travel | instructions | Plans real days for a trip: opening hours, travel time, rain, cost, papers, packing | none | plan a {days} day trip to {place} |
| Traveller phrases | `trv-phrase-card` | travel | code | Ten sentences for a trip in thirteen languages, with how to say them | none | useful phrases for a trip to {place} |
| Download a file | `web.download` | web | native | Downloads one file from a web address into FRIDAY's downloads folder, after your yes | none | download the file {url} |
| Read a page | `web.read` | web | native | Open a URL and return its readable text and links through FRIDAY's built-in browser engine | none | read the page {url} |
| Web search | `web.search` | web | native | Search the public web and return ranked titles, URLs and snippets through FRIDAY's built-in browser engine | none | search the web for {topic} |
| Negotiation coach | `negotiation-coach` | work | instructions | Prepares a salary, rent, price or hard talk: range, first line, steps, role play | none | help me negotiate my salary |
| Presentation builder | `presentation-builder` | work | instructions | Builds a deck from the story up: one claim a slide, notes, and a check before it is made | none | build a presentation on {topic} |
| Writing analysis | `doc-writing-analysis` | writing | code | Readability, keywords, summary, meeting actions and SEO check | SEO on-page check, Meeting actions, Readability, Summary, Keywords, Cliche hunt, Quotes in a text, Reading ease | check the readability of this text |
| Hindi and Hinglish writer | `hindi-hinglish-writer` | writing | instructions | Writes natural Hindi or Hinglish in the right tone, letters and applications too | none | write this in natural hindi |
| Writing coach | `writing-coach` | writing | instructions | Outlines, tightens and sharpens your text: headlines, blurbs, FAQs, letters, memos | none | tighten this draft |

### Toolkits (83, 767 actions)

The folder is the id. An action that asks waits for the owner's yes; one that is off waits for its switch, and then asks.

| Toolkit | Folder | What it does | On | Asks | Off |
| --- | --- | --- | --- | --- | --- |
| Apps & Windows | `tools/applications/apps-windows` | Find where a program is installed; list, start, focus and close windows (each asks first) | `which` | none | `list_windows`, `launch`, `focus`, `close` |
| Window Layout | `tools/applications/window-layout` | Monitors, open windows, snap zones, move between monitors, always on top and saved layouts | `monitors`, `layouts` | `windows`, `save_layout`, `delete_layout` | `snap`, `move`, `resize`, `minimize`, `restore`, `pin_on_top`, `apply_layout` |
| Work Setups | `tools/applications/work-setups` | Save the apps, folders, files and links of a task as a named setup, then open and arrange them all with one sentence | `list_setups`, `show_setup`, `preview` | `capture`, `save_setup`, `rename_setup`, `delete_setup`, `export_import` | `launch_setup`, `close_setup` |
| Clipboard | `tools/automation/clipboard-manager` | Read and write the clipboard and keep a searchable clipboard history; each call asks because the clipboard holds private data | none | `read`, `write`, `history`, `history_add`, `history_clear` | none |
| Desktop Control | `tools/automation/desktop-control` | Read the screen and drive the keyboard and mouse; off until you turn each action on, and every call asks | none | none | `read_screen_text`, `perceive_ui`, `type` (sensitive), `hotkey` (sensitive), `click` (sensitive), `scroll` (sensitive), `drag` (sensitive) |
| Browser Pilot | `tools/browser/browser-pilot` | Open and screenshot pages in FRIDAY's own browser, act on a page, and read that browser's bookmarks and history (asks first) | `open`, `live_open`, `screenshot`, `cookie_count` | `bookmarks`, `history` | `interact`, `cookie_dump` (sensitive) |
| Web Research | `tools/browser/web` | Search the web, research a question, read a page's text and links, preview a URL and download a file | `search`, `research`, `extract_text`, `extract_links`, `preview` | `download` | none |
| Charts & Diagrams | `tools/data/charts` | Bar, line, pie, scatter and area charts, flowcharts, mind maps and Graphviz diagrams | `preview_svg` | `chart`, `chart_from_csv`, `dot`, `flowchart`, `mindmap` | none |
| Crypto Prices | `tools/data/crypto-prices` | Cryptocurrency prices, daily history and the largest coins, in rupees and dollars. Read only | `price`, `search`, `history`, `top` | none | none |
| Data Toolkit | `tools/data/data-toolkit` | Parse CSV, TSV, NDJSON and JSON; merge and flatten JSON; read a JSON file; query a SQLite file read-only | `csv`, `tsv_preview`, `ndjson_preview`, `json`, `json_merge`, `json_file`, `sqlite_query` | none | none |
| Database Explorer | `tools/data/database` | Look inside SQLite databases and query CSV files with SQL, read-only unless you say so | `tables`, `schema`, `sample`, `query`, `explain`, `csv_query` | `export_csv`, `create`, `import_csv`, `execute` | none |
| Generators & Codes | `tools/data/generators` | Strong passwords and passphrases, QR codes, barcodes, placeholder text and colour checks | `password`, `passphrase`, `strength`, `qr_preview`, `barcode_preview`, `lorem`, `color` | `qr`, `barcode` | none |
| HTTP API Client | `tools/data/http-client` | Call web APIs: GET and HEAD freely, POST, PUT, PATCH and DELETE after asking, with saved requests | `get`, `head`, `collections`, `run_saved`, `curl_import` | `request`, `save` | none |
| Mutual Funds | `tools/data/mutual-funds` | Search Indian mutual funds, their NAV, history and returns, replay a SIP on the real NAVs, and keep your own holdings on this PC | `search`, `nav`, `history`, `returns`, `sip_backtest`, `compare`, `holdings_list`, `holdings_value` | `holdings_add`, `holdings_remove` | none |
| Regex Lab | `tools/data/regex-lab` | Test, match, replace, split and explain regular expressions, safely | `test`, `match_all`, `replace`, `split`, `explain`, `escape`, `build` | none | none |
| World Data | `tools/data/world-data` | Country statistics from the World Bank: GDP, population, inflation, life expectancy and 1,500 more, compared and over the years | `indicator`, `compare`, `series`, `find_indicator`, `country_profile` | `to_csv` | none |
| Developer Environment | `tools/developer/dev-env` | Fix “command not found”: PATH, environment variables, profiles, .env checks, new projects and hosts entries | `path_doctor`, `profiles`, `env_file_check` | `path_add`, `path_remove`, `path_dedupe`, `set_var`, `unset_var`, `save_profile`, `apply_profile`, `undo_last`, `new_project` | `hosts_edit` |
| Dev Runner | `tools/developer/dev-runner` | npm scripts, Python and pip, Docker status; tests, lint, typecheck, audits and code runs are off until you turn them on | `npm_scripts`, `paths`, `python_resolve`, `pip_list`, `pip_show`, `pip_freeze`, `docker_status` | `pip_install`, `pip_uninstall`, `npm_install`, `docker_pull` | `run_tests`, `lint`, `typecheck`, `dep_audit`, `dev_check`, `sandbox_run`, `python`, `node_run`, `npm_run`, `cpp_build`, `cpp_run`, `java_compile`, `java_run`, `ci_run`, `docker_run` |
| Git & Code | `tools/developer/git-code` | Git status, diff, log, branches and remotes; a code map and impact; commit asks; push and merge are off | `status`, `diff`, `log`, `show`, `branches`, `remotes`, `stashes`, `code_map`, `code_impact`, `project_summary`, `changelog_draft`, `github_config` | `commit` | `push` (sensitive), `merge` (sensitive) |
| GitHub | `tools/developer/github` | Your GitHub repositories, issues, pull requests, checks, Actions runs and releases | `auth_status`, `repo`, `issues`, `issue`, `prs`, `pr`, `pr_checks`, `runs`, `releases`, `search_repos` | `issue_create`, `issue_comment`, `pr_create` | `run_workflow` (sensitive), `pr_merge` (sensitive) |
| Package Lookup | `tools/developer/package-lookup` | Find and compare software packages on npm, PyPI, NuGet, crates.io, Maven Central, Go and RubyGems: newest version, licence, dependencies and downloads | `search`, `latest`, `info`, `versions`, `compare`, `downloads`, `licence` | none | none |
| Security Advisories | `tools/developer/security-advisories` | Look up a CVE and how urgent it is, check whether a package version or a whole lock file has known vulnerabilities, and see when software goes out of support | `cve`, `package_vulns`, `scan_lockfile`, `exploited_list`, `exploit_likelihood`, `end_of_life` | none | none |
| Shell | `tools/developer/shell` | Run a Command Prompt or PowerShell command, or a shell in the FRIDAY folder; off until you turn it on, and every call asks | none | none | `cmd` (sensitive), `powershell` (sensitive), `workspace` (sensitive) |
| Devices | `tools/devices/devices-hub` | Find phones, Bluetooth and same-WiFi devices; open apps, tap, send files, play media and cast (each off and asks) | `android_list`, `bluetooth_list`, `bluetooth_scan`, `network_discover` | none | `android_open_app`, `android_input` (sensitive), `android_transfer`, `android_mirror`, `bluetooth_media`, `bluetooth_send_file`, `cast` |
| Printers | `tools/devices/printers` | Printers, the default printer and the queue; print a file, cancel a job or change the default (each asks) | `printers`, `default_printer`, `queue` | `print`, `cancel_job`, `set_default` | none |
| Documents | `tools/documents/documents` | Read PDF, Word, Excel and CSV files; make documents and merge, split or clean them | `extract`, `docx_text`, `pdf_text`, `xlsx_sheets`, `csv_preview`, `mime` | `make`, `work` | none |
| Format Converter | `tools/documents/format-convert` | Convert data and documents between formats | `formats`, `data`, `to_markdown`, `detect` | `data_file`, `document`, `markdown_to_pdf`, `tex_to_pdf` | none |
| PDF Studio | `tools/documents/pdf-studio` | Read, OCR, merge, split, render, rotate, extract, compress, watermark and protect PDFs | `info`, `page_text`, `ocr` | `render_pages`, `rotate`, `extract_pages`, `merge`, `split`, `reorder`, `images_to_pdf`, `compress`, `watermark`, `protect`, `unlock` | none |
| Slides Studio | `tools/documents/slides-studio` | Make and edit PowerPoint presentations: outline to deck, change, add, remove and order slides, replace text, speaker notes, join decks, take pictures out, PDF | `outline`, `read_deck` | `make_deck`, `edit_slide`, `add_slide`, `remove_slide`, `reorder`, `replace_text`, `set_notes`, `merge_decks`, `extract_images`, `export_pdf` | none |
| Spreadsheets | `tools/documents/spreadsheets` | Read, total, filter and pivot Excel and CSV files, and write new ones | `sheets`, `read`, `stats`, `filter`, `pivot`, `dedupe_preview` | `to_csv`, `from_csv`, `append_rows`, `convert` | none |
| Archives | `tools/filesystem/archives` | List, extract and create zip, tar and tar.gz archives inside the FRIDAY folder | `list` | `extract`, `create` | none |
| Backup & Sync | `tools/filesystem/backup-sync` | Back up and compare folders, with Robocopy on Windows | `plan`, `compare`, `history`, `verify` | `backup`, `snapshot_zip` | `mirror` |
| Bulk Rename | `tools/filesystem/bulk-rename` | Rename many files at once: find and replace, numbers, dates, photo details, clean-up, Hindi names or a list. Preview first, undo any time | `preview`, `history` | `replace`, `number`, `date_prefix`, `from_exif`, `change_case`, `clean_names`, `transliterate_names`, `from_list`, `undo_last` | none |
| Code & File Search | `tools/filesystem/code-search` | Fast regex search across your folders, with ripgrep when installed | `grep`, `files`, `count`, `symbols`, `todo_scan`, `replace_preview` | `replace` | none |
| Disk Space Analyzer | `tools/filesystem/disk-analyzer` | See where your disk space went and free it safely | `drives`, `folder_sizes`, `largest_files`, `old_files`, `by_type`, `empty_folders`, `temp_report` | `recycle`, `clean_temp` | none |
| Files | `tools/filesystem/files` | List, read, search, hash and organise files inside the FRIDAY folder; write, copy, move and delete with backups | `list`, `tree`, `read`, `stat`, `identify`, `search`, `hash`, `find_duplicates`, `text_stats` | `write`, `mkdir`, `copy`, `move`, `rename`, `replace`, `organize`, `delete` | none |
| Instant PC Search | `tools/filesystem/pc-search` | Find any file on this PC in about a second by name, words inside, type, date or size, even when the spelling is off | `find`, `find_content`, `by_type`, `recent`, `by_date`, `by_size`, `similar_name`, `index_status` | `open_location` | none |
| Private Files | `tools/filesystem/private-files` | Lock a file or folder with a password, open it again, and get two-step sign-in codes | `check_encrypted`, `otp_list` | `encrypt_file`, `decrypt_file`, `encrypt_folder`, `otp_add` | `otp_code` (sensitive) |
| Recycle Bin | `tools/filesystem/recycle-bin` | See, search and restore deleted files, bring back FRIDAY's own backup copies, and remove only the old items for good | `list`, `search`, `size`, `friday_backups` | `restore`, `restore_last`, `restore_backup` | `empty_old`, `empty_all` |
| Alerts & Earthquakes | `tools/knowledge/alerts` | Earthquakes near you, official Indian disaster warnings, disasters worldwide and open natural events | `earthquakes_near`, `earthquakes_recent`, `india_warnings`, `global_disasters`, `natural_events` | none | none |
| Books & Shows | `tools/knowledge/books-shows` | Search books, authors and ISBNs, and TV series with their episodes, next air date and schedule, and keep a reading and watching list on this PC | `book_search`, `book_by_isbn`, `author_books`, `show_search`, `show_episodes`, `next_episode`, `tv_schedule`, `list` | `list_add`, `list_remove` | none |
| Collections | `tools/knowledge/collections` | Finds the passages of your own collections that answer a question, with the name of each file | `list`, `sources`, `search` | none | none |
| Food Facts | `tools/knowledge/food-facts` | Nutrition, ingredients, allergens and Nutri-Score of packaged food by barcode, a comparison and a category search | `by_barcode`, `compare`, `search_category`, `allergens` | none | none |
| India Codes | `tools/knowledge/india-codes` | Bank branches by IFSC or place, post offices by PIN code or name, and a private format check of IFSC, PAN, GSTIN, UPI ids and PIN codes | `ifsc`, `find_branch`, `pincode`, `find_pincode`, `validate` | `download_branches` | none |
| Knowledge & Dictionary | `tools/knowledge/knowledge` | Wikipedia summaries and search, on this day, Wikidata facts, dictionary meanings, synonyms, rhymes, spelling and Hindi transliteration | `summary`, `search`, `sections`, `on_this_day`, `fact`, `define`, `synonyms`, `antonyms`, `sounds_like`, `rhymes`, `means_like`, `spell`, `transliterate` | none | none |
| Maps & Routes | `tools/knowledge/maps-routes` | Find an address or PIN code, get distance, time and turns by car, bicycle or on foot, and open it on the map | `find`, `reverse`, `route`, `distance_straight`, `travel_compare` | `open_map` | none |
| News & Feeds | `tools/knowledge/news-feeds` | Headlines on any topic, and your own RSS and Atom feeds: read, search, refresh and move them in OPML | `feeds`, `read`, `headlines`, `search_feeds`, `refresh` | `add_feed`, `remove_feed`, `opml_import`, `opml_export` | none |
| Papers | `tools/knowledge/papers` | Search scientific papers, read abstracts, resolve a DOI, see the newest work on a topic, and make APA, MLA and BibTeX citations | `search`, `paper`, `by_doi`, `recent_in_topic`, `cite`, `bibtex` | `save_pdf` | none |
| Space | `tools/knowledge/space` | Rocket launches, asteroids that pass near Earth, solar storms and aurora, and the moon's phase | `launches`, `asteroids`, `solar_weather`, `moon_phase` | none | none |
| Study Cards | `tools/knowledge/study-cards` | Flash-card decks that stay on this PC: daily review with spaced repetition, quizzes and draft cards from your notes | `decks`, `make_from_text`, `due_today`, `quiz`, `progress` | `make_deck`, `add_card`, `review`, `import_csv`, `export_csv`, `delete_card`, `delete_deck` | none |
| Weather | `tools/knowledge/weather` | Current weather, forecasts, rain checks, air quality and sunrise for any place, from Open-Meteo | `current`, `forecast`, `hourly`, `rain_check`, `air_quality`, `sun`, `geocode` | none | none |
| Calculator & Time | `tools/math/calc-time` | Sum, average, round, clamp and percent; dice, coins, random numbers and UUIDs; the time and date now; parse, format and shift dates; days between two dates | `calc`, `random`, `dice`, `coin`, `now`, `date`, `between`, `duration` | none | none |
| Math, Units & Currency | `tools/math/math-units` | Evaluate expressions, statistics, regression, linear systems and matrices, factors, EMI and SIP, unit conversion and currency reference rates with their history | `evaluate`, `stats`, `regression`, `solve_linear`, `matrix`, `factor`, `gcd_lcm`, `percent_change`, `emi`, `sip`, `convert`, `currency`, `rates`, `rate_history` | none | none |
| Audio & Video Studio | `tools/media/av-studio` | Probe and measure audio or video; trim, convert, extract audio, normalise, join, fade, speed up, compress, resize, GIF, subtitles, speech to a file, and media downloads (edits ask) | `info`, `loudness` | `trim`, `convert`, `extract_audio`, `normalize`, `merge`, `fade`, `speed`, `volume`, `compress_video`, `resize_video`, `gif`, `burn_subtitles`, `subtitles`, `speak_to_file`, `download` | none |
| Creator Kit | `tools/media/creator-kit` | For video creators: cut silences, make 9:16 clips, YouTube chapters, clean voice, music under speech, intro and outro, styled captions, thumbnail frames, upload check | `find_silence`, `find_scenes`, `chapters`, `upload_check` | `cut_silence`, `vertical_clip`, `clean_voice`, `duck_music`, `join_with_intro`, `captions_style`, `best_frames`, `split_parts` | none |
| Image Studio | `tools/media/image-studio` | Read an image's size, metadata (GPS flagged), text and colours; resize, convert, crop, rotate, compress, strip metadata, watermark or batch a folder (edits ask) | `info`, `metadata`, `ocr`, `colors` | `resize`, `convert`, `crop`, `rotate`, `flip`, `compress`, `strip_metadata`, `thumbnail`, `contact_sheet`, `batch`, `watermark` | none |
| Now Playing | `tools/media/media-control` | See what is playing in Spotify, a browser, VLC or any app, and play, pause, skip, seek, shuffle or change its speed | `now_playing`, `sessions`, `play`, `pause`, `next`, `previous`, `seek`, `shuffle_repeat`, `speed`, `pause_all` | none | none |
| Media Studio | `tools/media/media-studio` | Screen sources and state, probe and transcribe audio or video; convert, cut frames, capture the screen or camera and make images (each asks) | `sources`, `state`, `probe`, `transcribe` | `convert`, `frames`, `transcode`, `screen_capture`, `camera_capture`, `camera_clip`, `image_generate` | none |
| Radio | `tools/media/radio` | Find internet radio stations by name, language, country or music, keep favourites and listen, with a sleep timer | `search`, `top`, `by_language`, `stop`, `now_playing`, `favourites` | `favourite_add`, `favourite_remove` | `play` |
| Screen Recorder | `tools/media/screen-recorder` | Record the screen, a display, a region or a window to MP4 (asks; needs screen vision on), stop it, see the status and recordings, trim the last one | `sources`, `stop`, `status`, `recordings` | `start`, `trim_last` | none |
| Downloads Manager | `tools/network/downloads` | A download queue: add a file (asks), list, pause, resume, cancel, verify a SHA-256, open the folder, history | `list`, `pause`, `resume`, `cancel`, `verify`, `history`, `clear_finished` | `add`, `open_folder` | none |
| Local Share | `tools/network/local-share` | Send a file to your phone, or from your phone to this PC, over your own Wi-Fi with a QR code | `share_status`, `share_stop` | none | `share_file`, `receive_file` |
| Network Doctor | `tools/network/network-doctor` | Check the connection, local addresses, DNS, TLS, HTTP and a TCP port; a capped connect-only port check stays off | `diagnostics`, `snapshot`, `local_ip`, `dns`, `tls`, `http_head`, `tcp_check`, `url_parts` | none | `port_check` (sensitive) |
| Contacts & Messages | `tools/productivity/contacts` | Your address book on this PC: numbers, birthdays, vCard import and export, and drafts for WhatsApp, SMS and mail | `find`, `show`, `birthdays`, `find_duplicates` | `add`, `edit`, `remove`, `import_vcard`, `export_vcard`, `merge`, `draft_whatsapp`, `draft_sms`, `draft_mail` | none |
| Language Studio | `tools/productivity/language-studio` | Summarise, rewrite, proofread and translate; draft emails, replies and letters; save or open drafts in your mail app | `summarize`, `rewrite`, `proofread`, `translate`, `detect_language`, `email`, `reply`, `letter` | `save_eml`, `open_mail` | none |
| Money Desk | `tools/productivity/money-desk` | Daily expenses, udhaar, budgets, bank statement import, UPI collect QR and an invoice register, in your own books | `summary`, `search_entries`, `udhaar_balance`, `import_preview`, `budget_status`, `invoice_list` | `upi_request_qr`, `add_expense`, `fix_entry`, `udhaar_add`, `udhaar_settle`, `import_statement`, `budget_set`, `invoice_register`, `export_csv` | none |
| Notes & Memory | `tools/productivity/notes-memory` | Recall what FRIDAY remembers, keep notes, remember and forget facts, through FRIDAY's own memory | `recall`, `recent`, `note_list`, `status` | `remember`, `forget`, `note_add` | none |
| Skill library | `tools/productivity/skill-library` | Finds the skill that fits a request among the ones that are on, opens its method or its inputs, and uses it | `find`, `open`, `use` | none | none |
| Snippets & Quick Links | `tools/productivity/snippets` | Saved prompts for FRIDAY and saved texts with fields and dates to fill, and quick links with a search slot | `list`, `find`, `expand`, `list_links` | `copy`, `save`, `delete`, `save_link`, `open_link`, `import`, `export` | none |
| Tasks & Day Planner | `tools/productivity/task-planner` | Your to-do list: add, repeat, finish, move, change, tick steps, ready lists, plan the day, review the week, split a goal, export to a calendar | `list_tasks`, `ready_lists`, `plan_day`, `week_review`, `break_down` | `add_task`, `complete`, `reopen`, `edit`, `postpone`, `step`, `start_list`, `remove`, `export_ics` | none |
| Event Logs | `tools/system/event-logs` | Recent errors, boot history, app crashes, blue screens, update results and reliability records, read-only | `recent_errors`, `query`, `boot_history`, `app_crashes`, `bluescreens`, `updates`, `reliability`, `explain` | none | none |
| File Safety | `tools/system/file-safety` | Is this file safe? Its real type, signature, origin and a Microsoft Defender scan, plus restore points | `inspect_file`, `verify_signature`, `where_from`, `threat_history`, `protection_status`, `restore_points` | `scan_path`, `quick_scan`, `update_definitions` | `make_restore_point`, `unblock_file` |
| Apps & Packages | `tools/system/packages` | Search, inspect, list and update apps with winget; installs ask and Install Manager tools go to its queue | `search`, `show`, `installed`, `upgrades`, `health`, `alt_search` | `export` | `install`, `upgrade`, `uninstall` |
| Secrets Vault | `tools/system/secrets-vault` | List and check FRIDAY's stored secrets, save or delete one (asks); reading a value is off and owner-only | `list_ids`, `has` | `set`, `delete` | `get_value` (sensitive) |
| System Monitor | `tools/system/system-monitor` | This PC's health, hardware, OS, disk, processes, sensors, security posture and FRIDAY's own inventory | `overview`, `hardware`, `os`, `disk`, `processes`, `sensors`, `security`, `env_report`, `env_var`, `versions`, `friday_inventory` | none | none |
| Processes, Services & Startup | `tools/system/task-manager` | The busiest programs, process details and tree, listening ports, services, startup apps and file locks | `top`, `find`, `details`, `tree`, `ports`, `services`, `service`, `startup_apps`, `file_locks` | `startup_disable`, `startup_enable` | `kill`, `service_start`, `service_stop`, `service_restart` |
| Task Scheduler | `tools/system/task-scheduler` | Read every scheduled task and its history; create and manage FRIDAY's own tasks in the \FRIDAY\ folder | `tasks`, `task`, `history` | `enable`, `disable`, `delete` | `run_now`, `create` (sensitive) |
| Windows Repair | `tools/system/windows-repair` | A plain checkup of this PC and Microsoft's own repairs: system files, Windows image, DNS, printing, Explorer and Store apps | `diagnose`, `driver_problems`, `pending_reboot`, `repair_status` | `flush_dns`, `restart_explorer` | `image_check`, `image_scan`, `image_repair`, `system_files_check`, `clear_print_queue`, `repair_store_app`, `disk_check` |
| Windows Settings | `tools/system/windows-settings` | Volume, brightness, power plan, battery, dark or light mode, displays, Wi-Fi status and keep awake | `volume`, `brightness`, `power_plans`, `battery`, `theme`, `display`, `wifi_status`, `wifi_networks`, `allow_sleep` | `set_volume`, `mute`, `set_brightness`, `set_power_plan`, `set_theme`, `open_page`, `keep_awake` | none |
| Text Toolkit | `tools/text/text-toolkit` | Encode, decode, slug, wrap, sort, diff, count, extract and hash text, all in memory | `encode`, `decode`, `case`, `slug`, `wrap`, `lines`, `diff`, `extract`, `count`, `strip`, `template`, `query_parse`, `hash` | none | none |
| Holidays | `tools/time/holidays` | Public holidays by state and country, long weekends, stock market holidays and working-day maths, all offline | `list`, `next`, `is_holiday`, `long_weekends`, `market_holidays`, `workdays_between`, `add_workdays`, `countries` | none | none |
| Reminders & Calendar | `tools/time/reminders` | List, add and finish reminders on the personal desk; read events out of an .ics calendar | `list`, `due`, `read_ics` | `add`, `remove` | none |
| Timers & Alarms | `tools/time/timers` | Timers, a stopwatch and pomodoro cycles that end with a notification; alarms that persist; local notifications | `timer`, `timers`, `cancel`, `stopwatch`, `pomodoro`, `alarms`, `notify` | `alarm`, `remove_alarm` | none |

### Agents (30)

Changes speaks of the agent's own plan; a tool that writes asks in any case.

| Agent | Folder | New FRIDAY | What it does | Changes |
| --- | --- | --- | --- | --- |
| Downloads cleanup | `agents/core/downloads-cleanup` | off | Lists old and double files in Downloads and moves the ones you agree to into the Recycle Bin | after a yes |
| Duplicate file cleaner | `agents/core/duplicate-file-cleaner` | off | Finds files that are the same to the last byte and removes the extra copies you agree to | after a yes |
| Folder backup copier | `agents/core/folder-backup-copier` | off | Copies a small folder to a dated backup and never writes over an older one | after a yes |
| Folder growth keeper | `agents/core/folder-growth-keeper` | off | Says how much a folder grew since the last time | after a yes |
| Folder report | `agents/core/folder-report` | off | Says what is in a folder by what the files are for, and what needs care | reads only |
| Junk cleaner | `agents/core/junk-cleaner` | off | Finds what programs left behind in a folder and removes what you agree to | after a yes |
| Loose file sorter | `agents/core/loose-file-sorter` | off | Puts the loose files of a folder into folders by kind, with undo | after a yes |
| Photo year sorter | `agents/core/photo-year-sorter` | off | Puts loose photos into one folder per year, with undo | after a yes |
| Project checkup | `agents/core/project-checkup` | off | Checks each software project in a folder for what is missing or in the way | reads only |
| Safety checkup | `agents/core/safety-checkup` | off | Finds by name what could leak a secret or run by surprise | reads only |
| Automation Builder | `agents/system/automation-builder` | on | Finds what FRIDAY already has for a chore you repeat, breaks it into steps and says how to turn them into a workflow | reads only |
| Checker (hidden) | `agents/system/checker` | on | Checks a result another agent gave: is the file there, does the link answer, is a secret in it | reads only |
| Chief of Staff | `agents/system/chief-of-staff` | on | Plans your day from your own tasks, reminders and what is late, and reviews your week | after a yes |
| Creator Producer | `agents/system/creator-producer` | on | Checks a video for upload and makes captions, a cut without silences, a vertical clip or thumbnail frames after your yes | after a yes |
| Data Analyst | `agents/system/data-analyst` | on | Reads a sheet you name and says its size, totals, groups and double rows, with the rows counted a second way | reads only |
| Document Maker | `agents/system/document-maker` | on | Turns your notes or a file into a deck, a PDF, a Word file, a letter or a clean text, and reads the result back | after a yes |
| Everyday Helper | `agents/system/everyday-helper` | on | Does the small everyday jobs: sums, dates, units, kitchen, home, health figures and decisions, with the skill or tool that fits | reads only |
| File Librarian | `agents/system/file-librarian` | on | Finds, sorts and tidies the files of a folder; shows the plan first and moves nothing without your yes | after a yes |
| Job Hunter | `agents/system/job-hunter` | on | Reads your resume and a job page side by side, and drafts letters and interview practice from your own facts | reads only |
| Money Keeper | `agents/system/money-keeper` | on | Shows where your money went, compares with last month and your limits, and notes a new expense after your yes | after a yes |
| Paperwork Helper | `agents/system/paperwork-helper` | on | Drafts an RTI, complaint or application, gives rent agreement questions, and checks and shrinks a PDF or photo for a form | after a yes |
| PC Mechanic | `agents/system/pc-mechanic` | on | Measures a slow or troubled PC, names the likely cause, and frees space after your yes with the figures before and after | after a yes |
| Repo Watcher | `agents/system/repo-watcher` | on | Says what is new in your GitHub repository: open pull requests, issues, runs, releases and known flaws in the lock file | reads only |
| Researcher | `agents/system/researcher` | on | Answers a question from several web pages, names each source with its link, and says what is not known | reads only |
| Security Guard | `agents/system/security-guard` | on | Says in plain words whether a file, link, message or this PC looks safe, and on what evidence | after a yes |
| Site and Tender Engineer | `agents/system/site-engineer` | on | Reads a tender, BOQ or bill you name and works out quantities and site logs, each figure with where it came from | reads only |
| Software Engineer | `agents/system/software-engineer` | on | Finds the place of a fault in your project, proposes the smallest change as a diff and runs the tests, each change after your yes | after a yes |
| Study Coach | `agents/system/study-coach` | on | Shows the cards to revise today and your weak spots, and makes study cards from a chapter you name | reads only |
| Tax and GST Clerk | `agents/system/tax-clerk` | on | Works out GST and income tax with the year it used, checks GSTIN and PAN, and lists invoices that are still open | reads only |
| Travel Planner | `agents/system/travel-planner` | on | Plans a trip from real distances, travel times, weather, holidays and exchange rates; it books nothing | reads only |

### Plugins (29)

Folder: `plugins/core/<id>`.

| Plugin | Id | New FRIDAY | What it does | Permissions |
| --- | --- | --- | --- | --- |
| Backup Watcher | `backup-watcher` | on | Reminds you when a backup is due, checks the copies, and backs up when you say so | `notify`, `tools` |
| Battery and Heat Guard | `battery-heat-guard` | on | A word at 20 and at 80 percent, how long the charge lasts, how hot the PC is and what uses the power | `notify`, `tools` |
| Bill and Renewal Radar | `bill-radar` | on | EMI, rent, recharge, insurance, domains and subscriptions: a word 7, 3 and 1 day before, and what they cost a year | `notify` |
| Break and Eye Coach | `break-coach` | on | Knows how long you have been at the PC and says once when a break is due; also water, eyes and late nights | `fs.read`, `notify` |
| Business Desk | `business-desk` | off | Late payments with a ready reminder, and the usual GST, TDS and advance tax dates | `notify`, `tools` |
| Clipboard Brain | `clipboard-brain` | off | Find what you copied: links, numbers, addresses, codes. Passwords and one-time codes are never kept | `senses.clipboard`, `tools` |
| Commit & Secret Guard | `commit-secret-guard` | off | Stops a commit or push that carries a key, a private file or a huge file | `notify`, `tools`, `tools.guard`, `fs.read` |
| Creator Desk | `creator-desk` | off | Your upload calendar, title checks, and a check with captions for each new export | `notify`, `tools`, `senses.downloads` |
| Day Brief | `day-brief` | on | One card in the morning and one in the evening: tasks, reminders, birthdays, holiday, weather, unpaid invoices | `notify`, `tools` |
| Download Sorter | `download-sorter` | off | Looks at each new download, proposes a folder and a clean name, moves it on your word, and can undo | `notify`, `senses.downloads`, `tools` |
| Expense Catcher | `expense-catcher` | off | A copied bank message or a downloaded bill becomes a draft; your yes puts it into your books | `notify`, `senses.clipboard`, `senses.downloads`, `tools` |
| Focus Guard | `focus-guard` | off | A focus session with a goal: it tells you what pulled you away and gives a score | `notify`, `senses.window`, `tools` |
| Folder Watch | `folder-watch` | on | What changed in the FRIDAY folder, a word when many files change at once, and what clutters it | `fs.read`, `notify` |
| FRIDAY Insight | `friday-insight` | on | How FRIDAY is doing: your requests, speed, failures and what keeps failing, with a week review | `fs.read`, `notify` |
| Habit Coach | `habit-coach` | off | Up to five habits, a tick a day, a streak that forgives one missed day, and a reminder at the right hour | `notify` |
| Light & Night Shift | `light-night-shift` | off | Dark mode and a dimmer screen after sunset, light in the morning | `notify`, `tools` |
| Meeting Mate | `meeting-mate` | off | Before a call your last notes, after it a place for what was agreed, and tasks from it | `notify`, `senses.calendar`, `desk`, `tools` |
| Network Watch | `network-watch` | off | Notes every internet outage, says why it is down, and notices a dropped VPN | `notify`, `tools` |
| Notification Curator | `notification-curator` | off | One digest of what FRIDAY did by herself, instead of many small notices | `notify` |
| PC Health Guardian | `pc-health-guardian` | on | A weekly health score of this PC, with what to fix | `notify`, `tools` |
| Price & Release Watch | `price-release-watch` | off | Tells you when a fund, a release, a package, a security hole or a page moved | `notify`, `tools` |
| Privacy Guard | `privacy-guard` | off | Notices when you copy or send a password, card, Aadhaar, PAN or UPI ID | `notify`, `tools`, `tools.guard`, `senses.clipboard`, `senses.window` |
| Project Resume | `project-resume` | off | Brings you back into a project: open files, branch, last failure and your next step | `notify`, `tools`, `fs.read`, `senses.window` |
| Reading Queue | `reading-queue` | off | Save a link, know its length and gist, and get a good pick for ten free minutes | `notify`, `senses.clipboard`, `tools` |
| Scam Shield | `scam-shield` | off | Tells whether a message, link or call story looks like a fraud, and what to do | `notify`, `senses.clipboard` |
| Screen-Time Ledger | `screen-time-ledger` | off | Hours for each program, site and project, a week in bars, and a word when your own limit is up | `notify`, `senses.window` |
| Site Watch | `site-watch` | off | Tells you when your website is down, slow or its certificate ends | `notify`, `tools` |
| Smart Paste | `smart-paste` | off | Turns the copied text into plain text, a table, a list, Markdown, another language or good spelling, ready to paste | `tools` |
| Study Companion | `study-companion` | off | Exam countdown, a plan for today, due cards, quizzes and a study streak | `notify`, `tools` |

### Workflows (56)

Folder: `workflows/core/<id>`. All are off until the owner turns one on.

| Workflow | Id | Shelf | What it does |
| --- | --- | --- | --- |
| Advance tax quarter | `advance-tax-quarter` | business | Works out the advance tax to pay by the 15th in the new regime, from the income you say. Pays nothing |
| Late payment reminders | `follow-up-draft-queue` | business | Invoices that are past their date, and a polite reminder for each customer, opened in WhatsApp for you to send |
| GST return calendar | `gst-return-calendar` | business | The GST dates of this month for your kind of filing, your sales invoices beside them, and a task for each. Files nothing |
| Tax papers folder | `tax-papers-folder` | business | Looks for the papers of your tax return on this PC, says what is missing and copies what is there into one folder |
| Dependency security | `dependency-security` | code | Known security holes in the packages your project uses, worst first, with what to update |
| Project tour | `developer-onboard-scan` | code | Explains a code project you do not know: what it is, how to start it, its commands and what is missing |
| GitHub week | `github-week-if-connected` | code | Open issues, pull requests, the last runs and the newest release of one repository, with what needs you |
| Before commit check | `pre-commit-check` | code | Looks for keys in the changed code, runs the tests, writes the commit text and commits after your yes |
| Project morning | `project-morning` | code | Branch, changed files, last commits, open notes in the code and pull requests of your project, with the next step |
| Ready to release | `release-readiness-chain` | code | What a project still needs before a release, and a draft of the change notes as a file |
| Video to publish kit | `video-publish-kit` | creator | Checks an exported video, writes captions, takes 3 frames, cuts a 9:16 clip and drafts titles and a description |
| Evening wrap-up | `evening-wrapup` | daily | What got done, what stays open, and a yes from you moves the rest to tomorrow |
| Focus block | `focus-block-start` | daily | One goal, a timer, and at the end a question: done? Then it ticks the task off |
| Morning briefing | `morning-briefing` | daily | Today on one card: tasks, reminders, calendar, holiday, rain, bills and headlines |
| Week ahead | `sunday-planning-chain` | daily | Events, holidays, tasks, bills and free days of the coming week on one card, and up to three goals from you as tasks |
| My week in review | `weekly-life-review` | daily | Wins, slips, money and the screen of next week, kept as a note |
| Backup to my drive | `backup-on-drive` | files | Copies a folder to your backup drive when the drive is there, checks the copies and tells you |
| Backup restore test | `backup-restore-test` | files | Opens files from your last backup and compares them with the originals, so you know it can be trusted |
| Downloads auto-sort | `downloads-auto-sort` | files | Looks at each new download, warns about a risky one and files the rest by its kind. Undo puts it back |
| Folder growth | `folder-growth-snapshot` | files | How big the folders are now against the last look, so you see what grows before the drive is full |
| Big and duplicate files | `huge-file-census` | files | The biggest files, copies of the same file and what was not touched for a year, and the ones you name go to the Recycle Bin |
| Clean file names | `iso-naming-audit` | files | Shows file names with odd signs, double spaces and brackets as clean names, and renames after your yes. Undo puts them back |
| Folder register | `stale-document-review` | files | Counts a folder by file type, finds the newest and the oldest papers and saves the register as an Excel file |
| Folder tidy-up | `workspace-cleanup` | files | One messy folder: loose files go into folders by kind, empty folders and old files are named. Moves after your yes |
| Warranty and document expiry | `document-expiry` | home | Finds the end dates you told FRIDAY (passport, licence, PUC, insurance, warranty) and sets a reminder 30 days before each |
| Government form photo kit | `form-photo-kit` | home | Cuts your photo to the exact pixels a form asks for and under its KB limit, and checks the result |
| Weekly meal plan | `meal-week-plan` | home | Seven days of meals for your family and the grocery list, as a note and a shopping task |
| Photo sort | `photo-sort` | home | Names the photos of a folder by the day they were taken, and lists the copies. Undo puts the old names back |
| Trip pack | `trip-pack` | home | Weather, route, holidays, your notes and a packing list for a trip, saved as a file that opens without internet |
| EMI and card due guard | `due-date-guard` | money | Looks every morning at the bills you gave FRIDAY and speaks up 5 days before, 2 days before and on the day |
| Fund report | `fund-report` | money | What your mutual funds are worth and what they returned. Facts only, no advice |
| Bill PDF to books | `invoice-to-register` | money | Reads a bill you received, checks its GSTIN, lets you correct the figures, notes it in your books and files the PDF by month and vendor |
| Month-end hisab | `month-end-hisab-close` | money | Income, spending, udhaar, late invoices and missed budgets of the month in one file, with the entries as CSV |
| Monthly bills | `monthly-bills` | money | Electricity, water, gas or internet: last month beside this month, a UPI code to scan, and the entry in your books after you paid |
| Bank statement import | `statement-import` | money | A statement in your Statements folder is read, shown by category and added to your books after your yes |
| Udhaar follow-up | `udhaar-follow-up` | money | Who owes you what, and a polite WhatsApp message for each, opened for you to send |
| Internet down helper | `internet-down-helper` | pc | Says which part of the connection failed and what to do. Clears the DNS cache after your yes when that is the cause |
| Low disk rescue | `low-disk-rescue` | pc | When the drive is almost full: what fills it, and the temp files go to the Recycle Bin after your yes |
| Weekly PC health | `weekly-pc-health` | pc | Space, crashes, pending restart, updates, antivirus and startup load of this PC on one card |
| Paisa kat gaya: first hour | `fraud-first-hour` | safety | Money was taken from you by fraud: what to do in the first hour, a folder for the proof and a complaint text ready to paste |
| Privacy sweep | `privacy-sweep` | safety | Loose Aadhaar and PAN scans, key files and startup programs on this PC. Only reads; nothing leaves the PC |
| Site papers of the week | `construction-weekly-pack` | site | Finds this week's RA bills, work orders, drawings, measurement sheets and site reports by name and says what is missing |
| Site safety check | `safety-checklist-chain` | site | Eight safety questions for a building site, a dated record of the answers and a task for what is not right |
| Site daily report | `site-daily-report` | site | Labour, material, work done and problems of the day, with a sheet of the photos and the weather, in one Word file |
| Tender check | `tender-check` | site | Reads a tender PDF: last date, EMD, value, who may bid, and the questions before you decide. Sets a reminder after your yes |
| Chapter to revision kit | `chapter-revision-kit` | study | A chapter as PDF becomes short notes as a Word file and a deck of cards you check first |
| Exam countdown | `exam-countdown` | study | Days left, chapters left, how many a week that makes, and a task for this week |
| Study daily | `study-daily` | study | Up to five cards that are due today: answer them, grade yourself, and see your weak topics |
| Action items from notes | `action-item-harvest` | work | Finds the tasks in a note or a pasted text and adds them to your list after you looked at them |
| Job posting to application | `career-prep-chain` | work | Reads a job posting, compares it with your CV and writes a cover letter and likely questions as a Word file. Applies nowhere |
| Notes and links index | `knowledge-vault-index` | work | Goes through a folder of notes, lists every note and every link in them and saves one index file |
| Important mail digest | `mail-digest` | work | Only the unread mails that need you, with a draft for the first one that opens in your mail program. Sends nothing |
| Meeting pack | `meeting-pack` | work | Ten minutes before an event: your last notes, open tasks and the people, on one card |
| Recording to minutes | `recording-to-minutes` | work | Turns a meeting recording into text on this PC, then minutes, and tasks after you checked them |
| Research brief | `research-brief` | work | Looks a topic up in several sources, writes a dated brief with its links and saves it as a Word file |
| Topic watch | `topic-watch` | work | Every morning only what is new about a topic you follow. Silent when nothing is |

### Modules (17)

All are off until the owner turns one on.

| Module | Folder | What it does | Actions |
| --- | --- | --- | --- |
| Bills and Renewals | `modules/automation/bills-and-renewals` | Every due date in one table: EMI, rent, recharge, insurance, licence, domain, and what they cost a year | `overview`, `add`, `paid`, `history`, `remove` |
| Creator Studio | `modules/automation/creator-studio` | Your videos from idea to upload: the calendar, a check of title and file, captions, clips, chapters and thumbnails | `overview`, `add`, `move`, `drop`, `ready`, `captions`, `clip`, `thumbnails`, `chapters` |
| Document Desk | `modules/automation/document-desk` | Bring a file, get it as you need it: join, cut, make smaller, read scanned text, turn into PDF, photo for a form | `look`, `form_photo_look`, `form_photo`, `join`, `cut`, `shrink`, `read`, `to_pdf`, `convert`, `clean` |
| Hisab | `modules/automation/hisab` | Your month in one view: spent, received, budgets, udhaar, bills to come and invoices still open. Add an entry in one line | `overview`, `add`, `udhaar`, `settle`, `budget`, `find`, `correct`, `statement_look`, `statement`, `save` |
| Invoice and GST Register | `modules/automation/invoice-gst-register` | Your invoices and purchase bills by month: who still has to pay, the GST you owe and the GST you may take back | `overview`, `invoice`, `mark`, `purchase`, `gstin`, `document_look`, `document`, `me` |
| Job Board | `modules/automation/job-board` | Every application in one table: stage, next step, who to ask, and whether your CV fits the advert | `overview`, `add`, `move`, `follow_up`, `fit`, `task` |
| Site Register | `modules/automation/site-register` | Construction sites in order: daily reports, labour, drawing revisions, quantities with rates and running account bills | `overview`, `project`, `day`, `report`, `drawing`, `measure`, `bill_look`, `bill`, `received` |
| Study Room | `modules/automation/study-room` | What to study today: cards that are due, minutes for each exam, weak spots, a quiz and a focus timer | `overview`, `exam`, `exam_remove`, `cards_look`, `cards`, `due`, `grade`, `quiz`, `focus`, `log` |
| Meeting Room | `modules/communication/meeting-room` | Your meetings with their notes, who has to do what, the minutes ready to share, and a paper for the next one | `overview`, `note`, `minutes`, `prepare`, `done`, `tasks`, `recording` |
| Reading Desk | `modules/communication/reading-desk` | Pages saved to read later with their gist, the news of your feeds, a pick for the free minutes, and a proper citation | `overview`, `save`, `open`, `choose`, `find`, `done`, `remove`, `feed`, `cite` |
| Data Workbench | `modules/developer/data-workbench` | Open a CSV, Excel, JSON, SQLite or other data file: what is in it, filter, group, chart, compare and save | `open`, `filter`, `group`, `ask`, `compare`, `gather`, `save_look`, `save`, `picture`, `json_look`, `json_save` |
| Project Doctor | `modules/developer/project-doctor` | One look at a project: what it is made of, tests, licence, secrets, what is missing, a score and the next fix | `checkup`, `part`, `flaws`, `new_project` |
| Project import | `modules/repo-import` | Bring a Git project onto this PC and see at once what it is and how to start it | `preview`, `apply` |
| Backup Centre | `modules/system/backup-centre` | What is protected, how old the last good copy is, whether it can be read back, and one button to back up | `overview`, `add`, `plan`, `run`, `verify`, `restore_look`, `restore`, `snapshot`, `remove`, `seal_look`, `seal`, `seal_check`, `journal_add`, `journal_check` |
| Folder Studio | `modules/system/folder-studio` | One folder in full: what takes the space, doubles, empty folders, old and big files, and it cleans up after your yes | `scan`, `duplicates`, `clear_doubles`, `find`, `recycle_look`, `recycle`, `rename_look`, `rename`, `undo_names`, `text_check` |
| PC Health | `modules/system/pc-health` | How your PC is doing: a score, every check with its fix, the drives, old programs and the score of the last weeks | `overview`, `updates`, `update`, `fix_look`, `fix` |
| Personal Papers | `modules/system/personal-papers` | Your passport, licence, policies and warranties: where each one lies, when it ends, and what is missing for a job | `overview`, `add`, `where`, `remind`, `check` |

<!-- docs-engine: end generated capability list -->
