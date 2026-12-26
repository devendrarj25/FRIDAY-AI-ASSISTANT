# FRIDAY — Model Context Protocol

FRIDAY speaks MCP twice, through one module, `electron/mcp-protocol.cjs`: the desktop app is a **server** that another program (a desktop assistant, an editor, a command-line agent) can pair with, and the page Connectors & MCP is a **client** that starts other servers when the work needs them. This document is for the owner who connects a program and for whoever changes `electron/mcp-*.cjs`. A paired client can read it as `friday://docs/FRIDAY_MCP.md`; it is packed with the app for that.

The server is off until the owner turns it on. It is reached by a stdio launcher (`electron/friday-mcp.cjs`) or Streamable HTTP on `127.0.0.1`, never by a public address. All of this is tested on Linux with stand-ins; a real client, a real server, `npx` and `.cmd` starts, the tree kill and the packaged app are unverified on Windows.

**Contents**

- [Connect a program to FRIDAY](#connect-a-program-to-friday)
- [Scopes and gates](#scopes-and-gates)
- [What a client can read](#what-a-client-can-read)
- [The desk server](#the-desk-server)
- [Servers FRIDAY uses](#servers-friday-uses)
- [Change something here](#change-something-here)
- [Research decisions](#research-decisions)
- [Tools, resources and prompts (generated)](#tools-resources-and-prompts-generated)

## Connect a program to FRIDAY

1. Open Connectors & MCP, the tab **FRIDAY as MCP server**, and turn the server on. The install secret is shown once.
2. Choose a client and copy the snippet, or use Write it for me where that client has a documented file.
3. Start the client. It receives a short pairing code. Approve that code and the scopes in FRIDAY.
4. Paste the token the page shows once into the client's environment if the snippet still has the placeholder.
5. Revoke a client, or use Panic, from the same page. Panic is Stop everything plus the server off and every client revoked.

If FRIDAY is not running, the launcher writes one JSON-RPC error and a stderr line that says to open FRIDAY. It does not run tools. A minimized start is owner-configured and still does not run tools until the app is up.

## Scopes and gates

The default scope is `read`. The others are `write`, `exec`, `memory`, `browser`, `sandbox` and `files`. A client cannot raise its own scope and cannot approve its own call.

- **Safe runs, the rest asks.** A write or exec tool waits for an approval card unless the autonomy dial is Full. Always-allow exists for read and write only, never for exec.
- **An approval covers one exact call** (tool and arguments) once, and it expires. The card shows the arguments with secrets masked.
- **Stop everything** halts calls in flight. The undo journal records write and exec, and the audit row names the client.
- **Private stays here.** Secrets are redacted. SENSITIVE text goes to no model, no search query and no client. Paid and unknown-cost models stay behind the billing firewall.
- **Withheld.** Shell strings, desktop input, clipboard, screen and device control are in the risk table but not in `tools/list`. There is no microphone tool and no speech tool; the notify tool writes text and does not speak.

**FRIDAY's toolkits over MCP** (`electron/mcp-toolkits.cjs`; tests `core/__tests__/mcp-toolkits.test.ts`, `core/__tests__/mcp-platform.test.ts`)

- `friday.tools.search` lists the toolkit actions that are on: risk, scopes and whether this client has them, readiness, parameters.
- `friday.tools.call` takes `{ tool, action, arguments }`. Scope and approval come from the action it names, not from the name of the call. After the approval in the MCP panel the desktop's own gate still applies, so the owner may be asked twice. It can never be always allowed.
- Never available: private and sensitive actions, the ones no model may start, PC control, the shell, clipboard, screen, camera and devices, and anything that would go around a withheld kernel tool. A result that used the owner's books says only that the action ran; one that looks sensitive (a password, a card, an identity number) is withheld.
- `friday.files.read` and `friday.files.write` follow the toolkits' file rules (`electron/workspace-file.cjs`): a link out of the workspace, a key file and FRIDAY's `security` folder are refused.
- `friday.run_task` hands a task to the kernel, waits up to 20 s and answers with its state; `friday.task.result` reads it later. Only the client that started a task can cancel it.

## What a client can read

All of it is data, tagged `friday-local`, `instruction: false` and SENSITIVE, and scrubbed of user paths, addresses, phone numbers and key-looking text before it leaves (`electron/mcp-awareness.cjs`, which keeps no list of its own). A part that is not wired or fails answers `not read` and never a guess; one resource is at most 64,000 characters.

| Resource and topic | What it holds | Scope |
| --- | --- | --- |
| `friday://self` | Product and version, packaged or portable, kernel state, the folder map relative to the FRIDAY root | `read` |
| `friday://capabilities` | Number of kernel tools, exposed tools by risk, withheld ones with the reason, the MCP tool names | `read` |
| `friday://pc` | Windows, processor class, graphics cards, RAM and disk figures, numbers (never names) of installed and running programs | `read` and `files` |
| `friday://models` | Models the router may use: place, class, vision, tools, window, ready. Paid and unknown-cost ones stay hidden until paid access is on | `read` |
| `friday://catalog` | Names of agents, skills, modules and workflows, and one live row per toolkit. A subscribed client is told when it changes | `read` |
| `friday://inventory` | The root index `<root>/inventory.json`: what is installed where, with state, version and update; served as it is | `read` and `files` |
| `friday://doctor` | The Doctor rows, or that Doctor was not asked. A resource only | `read` |

The tool `friday.awareness` with `topic` answers the same bodies, except `friday://doctor`.

## The desk server

It is built from the desktop's own owners: the kernel gate (`authorizeToolCall`, then `tool.exec`), Doctor, the browser search and page reader, the isolated sandbox and the model board. Turning it on opens one listener on `127.0.0.1` with a port chosen by Windows and puts port and install secret into the launcher's environment (`FRIDAY_MCP_PORT`, `FRIDAY_MCP_INSTALL`). Turning it off, Panic and quitting close it. `friday.ask` is not connected, because the chat brain runs in the page and not in the main process.

**Protocol.** Revision 2026-07-28 runs beside the older handshake: `server/discover` before pairing, version negotiation in each request's `_meta`, `resultType`, `ttlMs` and `cacheScope` on lists and reads (`tools/list` for 60 s), a sorted tool list that is the same on every PC. `ping` and `logging/setLevel` are refused only in 2026.

**Registry.** The desk action `registry-search` reads the official MCP Registry on request and returns candidates marked untrusted. Nothing is added or started from it.

## Servers FRIDAY uses

**The rows** are in `config/mcp-servers.json` (`electron/mcp-servers.cjs`): id, name, transport (stdio or loopback HTTP), command and arguments, folder, plain environment values, names of secret variables, permissions, allow list, `stateful`, time limits, `maxConcurrent`, `samplingAllowed`, `trustReadOnly`, `enabled`. `autostart` is always false: nothing starts at boot or to show a list. Secret values go to the secret store as `mcp.<id>.env.<NAME>` and `mcp.<id>.bearer`, never to the file, a log or a result.

**Starting and stopping** (`electron/mcp-sessions.cjs`, the `mcp` driver of `electron/capability-host.cjs`)

- A stdio server starts on its first call; one start is shared by every caller and can be cancelled. HTTP servers are opened per call.
- It stops after 90 s idle (20 s on the smallest PC, half on battery, 5 min for a `stateful` one, at once under memory pressure). At most 1, 2, 3 or 5 are live on a T0, T1, T2 or T3 PC; the longest unused idle one goes first (`config/capability-ttl.json`).
- A crash waits 1, 2, then 4 s; after five in a row it stays failed until the owner retries. Requests still open when it exits are rejected with the end of its stderr.
- A call's time limit starts again on each progress notice. A call that never reached a closing server is sent once more; one that did reach it never is.
- The child gets an allow-listed environment (PATH, system folders, temp, home, proxy, certificates, language) plus what its row declares. FRIDAY's own variables and every other secret stay out. Stop everything and quitting end the whole tree.
- A server's own requests are answered: `ping` and `roots/list`; sampling and elicitation are refused unless the owner allowed them, and sampling then passes the privacy check.

**The tool catalogue** (`electron/mcp-tool-index.cjs`) is read at the first start, when the version or the list changed, and on Refresh. It is kept and shown while the server is stopped; a failed refresh keeps the old one and marks it stale.

- Each tool has a risk class: the stricter of the server's hints and FRIDAY's reading. A read-only hint counts only for a server marked `trustReadOnly`.
- Title, description, inputs, answer shape and hints are pinned on first sight. A tool whose definition changed is blocked until the owner approves it. A text that reads like an order or hides characters is shown to no model before that. A new tool without a warning is pinned and does not wait.
- An answer is isolated: redacted, capped, `untrusted: true`, `instruction: false`; one that does not match its declared `outputSchema` is marked `schemaMismatch`.
- The model sees one line per server and the full schema of the best 5 to 12 tools for the request, or all when there are at most 30 and they take under a tenth of its window (`mcpToolExposure`).

**The tab MCP servers** (`/connectors?section=servers`; `src/components/friday/connectors/McpServersSection.tsx`, `src/components/friday/McpServersPanel.tsx`)

- **My servers:** Running, Stopped or Off, the number of tools, **Read tools**, Turn on, Turn off (stops it at once), Remove. The details have a switch per tool and the server's prompts and resources, shown as text from outside.
- **Ready to add:** 18 servers (`src/lib/friday/mcp-presets.ts`), started in their newest version by npx or uvx; nothing is bundled, and the packages were not run here.
- **Add your own:** a command or an address. An address outside this PC needs a yes that names it.
- **Find:** a search in the public registry.
- **What waits for you:** the reason, the new definition and the old description. **Approve** covers exactly the definition on screen; if the server changes it again, the approval is refused. Approving never runs a tool.

A server is saved first and its tools are read right after, so a wrong command shows at once. By chat: "which mcp servers are ready to add", "add the Wikipedia mcp server" (waits for your yes). Each server is also one service, `mcp:<server>`: chat uses a reading tool when you name the server, a workflow can have it as a step, and **Without you** says whether scheduled work may read there. The `connectors:mcp-*` channels answer FRIDAY's own window only.

Tests: `core/__tests__/mcp-sessions.test.ts`, `core/__tests__/mcp-tool-index.test.ts`, `core/__tests__/mcp-connector-path.test.ts`, `core/__tests__/mcp-approve.test.ts`, `core/__tests__/connector-services.test.ts`, `core/__tests__/connectors-page.test.ts`.

## Change something here

- **A tool of the server** is declared in `electron/mcp-catalog.cjs` (`FRIDAY_TOOLS`: risk, scopes, input) and answered in `electron/mcp-server.cjs`; then run `npm run docs:sync`, which writes the lists below and `config/mcp-surface.json`. A toolkit action needs no tool of its own.
- **The wire** (framing, versions, error codes) is `electron/mcp-protocol.cjs` for both sides. There is no second stack.
- **A resource** is composed in `electron/mcp-awareness.cjs` from what its owner passes in.
- **The app reaches the servers** through `electron/connectors.cjs`: `mcpSessionsFor(root)`, `useMcpHost(host)`, `stopMcp(why)`, `listMcpServers`, `saveMcpServer` (changes only the fields it is given), `removeMcpServer`, `refreshMcpCatalog`, `pendingMcpTools`, `approveMcpTool`, `mcpToolExposure`, `callMcpTool`.
- **A snippet for a client** is in `electron/mcp-launch.cjs`; the source of each is in the table below.

Tests of the server: `core/__tests__/mcp-platform.test.ts`, `core/__tests__/mcp-threat.test.ts`, `core/__tests__/mcp-client.test.ts`, `core/__tests__/mcp-protocol-2026.test.ts`, `core/__tests__/mcp-awareness-resources.test.ts`, `core/__tests__/mcp-launch.test.ts`.

## Research decisions

ADOPT is built as described, ADAPT in a smaller form, REJECT is left out on purpose.

| Idea | Source | Read | Decision | Reason | Where |
| --- | --- | --- | --- | --- | --- |
| Current revision 2026-07-28 | [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog) and blog.modelcontextprotocol.io/posts/2026-07-28/ | 2026-10-10 | ADOPT | The current revision, beside the older handshake. The tasks extension and MRTR retries are not built. | `electron/mcp-protocol.cjs` |
| No protocol session id; state is an ordinary argument | same changelog, SEP-2567 | 2026-10-10 | ADOPT | A session header is not part of this revision. | server results |
| `server/discover` plus per-request `_meta` | modelcontextprotocol.io/specification/2026-07-28/server/discover | 2026-10-10 | ADOPT | Replaces initialize for a 2026 peer. | server and client handshake |
| Keep `initialize` for 2024-11-05 through 2025-11-25 | changelog compatibility note | 2026-10-10 | ADAPT | The echo fixture and desktop apps still send initialize. | `handleMessage` |
| `resultType` complete or input_required | changelog, SEP-2322 | 2026-10-10 | ADOPT | Sampling and elicitation prompts are an input-required result. | approval and prompts |
| Tool annotations | blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/ and [tools spec](https://modelcontextprotocol.io/specification/2025-06-18/server/tools) | 2026-10-10 | ADOPT | Hints follow the kernel risk tier and grant nothing. A server's read-only hint counts only when the owner trusts it; the stricter reading wins. | catalog, `electron/mcp-tool-index.cjs` |
| Streamable HTTP on loopback, Origin checked, no wildcard CORS | specification security and transport pages | 2026-10-10 | ADOPT | DNS rebinding and a reflected Origin are refused. | `handleHttp` |
| Official TypeScript server SDK 2.x | npm `@modelcontextprotocol/server` | 2026-10-10 | REJECT | It speaks only 2026-07-28 and is ESM. The echo fixture still speaks initialize. | not a dependency |
| Legacy SDK 1.32.1 | npm `@modelcontextprotocol/sdk` | 2026-10-10 | REJECT | It stops at 2025-11-25 and needs zod. One first-party layer covers both eras. | not a dependency |
| MCP Inspector as a required check | modelcontextprotocol.io inspector docs | 2026-10-10 | REJECT | It is a networked dev tool. The offline fake client is the check. | `core/__tests__/mcp-platform.test.ts` |
| Public tunnel | not required by the desktop clients below | 2026-10-10 | REJECT | Loopback and stdio reach every listed desktop client. | not built |
| Read-only tools while FRIDAY is closed | launcher behaviour | 2026-10-10 | REJECT | A closed app must not run tools. | `electron/friday-mcp.cjs` |
| Held `subscriptions/listen` | modelcontextprotocol.io/specification/2026-07-28/basic/patterns/subscriptions | 2026-10-10 | ADOPT | The first frame is `notifications/subscriptions/acknowledged`. The socket stays open for later change notices, each tagged with `io.modelcontextprotocol/subscriptionId`. A disconnect closes it. | `electron/mcp-server.cjs` |
| Desktop extension bundle | [mcpb MANIFEST.md](https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md), manifest 0.3 | 2026-10-10 | ADOPT | The 2026-07-28 post did not name a file format. The mcpb repository specifies a zip named `.mcpb` with `manifest_version` `0.3`. FRIDAY packs the existing stdio launcher. Snippets stay the install path for clients that do not read `.mcpb`. | `scripts/mcp-bundle.cjs` |
| A2A agent card | a2a-protocol.org v1.0 agent card | 2026-10-10 | ADAPT | A local card is served on loopback only. No public host. | `GET /.well-known/agent-card.json` |
| Claude Desktop config | code.claude.com MCP local servers page: `%APPDATA%\Claude\claude_desktop_config.json`, key `mcpServers` | 2026-10-10 | ADOPT | Quit the app after saving. An MSIX install may redirect the file. | snippet `claude-desktop` |
| Claude Code config | code.claude.com/docs/en/mcp: project `.mcp.json`, key `mcpServers`, `type` stdio | 2026-10-10 | ADOPT | User scope is `%USERPROFILE%\.claude.json`, not a second path. | snippet `claude-code` |
| Cursor config | cursor.com/docs/mcp: `%USERPROFILE%\.cursor\mcp.json`, key `mcpServers` | 2026-10-10 | ADOPT | A project file overrides the global name. | snippet `cursor` |
| VS Code config | code.visualstudio.com/docs/agents/reference/mcp-configuration: `.vscode/mcp.json`, key `servers` | 2026-10-10 | ADOPT | Windows has no sandbox. Portable files use `mcpServers`. | snippet `vscode` |
| Windsurf path | the VS Code discovery table names `~/.codeium/windsurf/mcp_config.json` | 2026-10-10 | ADAPT | The key was not confirmed on a Windsurf page, so the snippet is copy only. | snippet `windsurf` |
| Zed config | zed.dev/docs/ai/mcp: key `context_servers` | 2026-10-10 | ADOPT | The command is absolute. Zed does not inherit a login shell. | snippet `zed` |
| Cline config | docs.cline.bot MCP overview: `%USERPROFILE%\.cline\data\settings\cline_mcp_settings.json` | 2026-10-10 | ADAPT | The IDE button opens the extension file if that path is wrong. | snippet `cline` |
| Continue config | docs.continue.dev: `.continue/mcpServers/friday.yaml` | 2026-10-10 | ADOPT | The block is YAML. A `.cmd` spawn bug was reported fixed upstream. | snippet `continue` |
| Gemini CLI config | geminicli.com/docs/tools/mcp-server/: `%USERPROFILE%\.gemini\settings.json` | 2026-10-10 | ADOPT | `trust` stays false. | snippet `gemini-cli` |
| Codex CLI config | developers.openai.com/codex/config-reference: `%USERPROFILE%\.codex\config.toml` | 2026-10-10 | ADOPT | Keys are flat `mcp_servers` entries. A project file loads only when trusted. | snippet `codex-cli` |
| Security best practices: exact start command consent, scrubbed child environment, SSRF guard, no token passthrough | [security best practices](https://modelcontextprotocol.io/specification/latest/basic/security_best_practices), already applied; page not read again | 2026-12-12 | ADOPT | Existing guards stay; the registry reader refuses non-https and local remotes. | `electron/mcp-protocol.cjs`, `electron/mcp-servers.cjs` |
| MCP Registry as read-only discovery | [registry](https://registry.modelcontextprotocol.io/v0/servers), response shape fetched; licence and status policy unverified | 2026-12-12 | ADAPT | Candidates are data, never installed. | `discoverRegistry` |
| Windows agentic connectors with per-tool privilege and audit identity | learn.microsoft.com agentic security, search snippet only | 2026-12-12 | not decided | Not read; the existing per-client scopes and audit stay. | not built |

## Tools, resources and prompts (generated)

<!-- docs-engine: generated mcp surface. Edit scripts/docs-engine.cjs, not this. -->

Protocol `2026-07-28`. Kernel tools in the risk table: 80.

| Tool | Risk | Scopes |
| --- | --- | --- |
| `friday.ask` | safe | read |
| `friday.awareness` | safe | read |
| `friday.browser.act` | exec | exec, browser |
| `friday.browser.read` | safe | read, browser |
| `friday.calendar.list` | safe | read |
| `friday.doctor` | safe | read |
| `friday.files.read` | safe | read, files |
| `friday.files.search` | safe | read, files |
| `friday.files.write` | write | write, files |
| `friday.memory.forget` | write | write, memory |
| `friday.memory.read` | safe | read, memory |
| `friday.memory.remember` | write | write, memory |
| `friday.memory.search` | safe | read, memory |
| `friday.models` | safe | read |
| `friday.notify` | write | write |
| `friday.plan` | safe | read |
| `friday.reminders.list` | safe | read |
| `friday.run_task` | exec | exec |
| `friday.sandbox.run` | exec | exec, sandbox |
| `friday.status` | safe | read |
| `friday.task.result` | safe | read |
| `friday.tasks.list` | safe | read |
| `friday.thread.append` | write | write |
| `friday.thread.read` | safe | read |
| `friday.tools.call` | exec | read |
| `friday.tools.search` | safe | read |
| `friday.web.search` | safe | read |
| `kernel.archive.create` | write | write, files |
| `kernel.archive.extract` | write | write, files |
| `kernel.archive.list` | safe | read, files |
| `kernel.ci.run` | exec | exec, sandbox |
| `kernel.code.impact` | safe | read |
| `kernel.code.map` | safe | read |
| `kernel.cpp.build` | exec | exec, sandbox |
| `kernel.cpp.run` | exec | exec, sandbox |
| `kernel.dev.check` | exec | exec |
| `kernel.doc.work` | write | write |
| `kernel.docker.pull` | write | write |
| `kernel.docker.run` | exec | exec, sandbox |
| `kernel.docker.status` | safe | read |
| `kernel.friday.inventory` | safe | read |
| `kernel.fs.copy` | write | write, files |
| `kernel.fs.delete` | write | write, files |
| `kernel.fs.extract` | safe | read, files |
| `kernel.fs.find` | safe | read, files |
| `kernel.fs.identify` | safe | read, files |
| `kernel.fs.info` | safe | read, files |
| `kernel.fs.list` | safe | read, files |
| `kernel.fs.make` | write | write, files |
| `kernel.fs.mkdir` | write | write, files |
| `kernel.fs.move` | write | write, files |
| `kernel.fs.read` | safe | read, files |
| `kernel.fs.write` | write | write, files |
| `kernel.git` | write | write |
| `kernel.git.branch` | write | write |
| `kernel.git.commit` | write | write |
| `kernel.git.diff` | safe | read |
| `kernel.git.log` | safe | read |
| `kernel.git.push` | exec | exec |
| `kernel.git.status` | safe | read |
| `kernel.http.fetch` | write | write |
| `kernel.java.compile` | exec | exec, sandbox |
| `kernel.java.run` | exec | exec, sandbox |
| `kernel.media.convert` | write | write |
| `kernel.media.frames` | write | write |
| `kernel.media.probe` | safe | read |
| `kernel.media.transcribe` | safe | read |
| `kernel.node.run` | exec | exec, sandbox |
| `kernel.npm.install` | write | write |
| `kernel.npm.run` | exec | exec, sandbox |
| `kernel.pip.freeze` | safe | read |
| `kernel.pip.install` | write | write |
| `kernel.pip.list` | safe | read |
| `kernel.pip.show` | safe | read |
| `kernel.pip.uninstall` | write | write |
| `kernel.python.exec` | exec | exec, sandbox |
| `kernel.sandbox.run` | exec | exec, sandbox |
| `kernel.sqlite.query` | safe | read |
| `kernel.test.run` | exec | exec, sandbox |

Resources:

- `friday://status`
- `friday://doctor`
- `friday://activity`
- `friday://thread/recent`
- `friday://tasks`
- `friday://self`
- `friday://capabilities`
- `friday://pc`
- `friday://models`
- `friday://catalog`
- `friday://inventory`
- `friday://memory/{id}`
- `friday://workspace/{path}`
- `friday://docs/{name}`

Prompts:

- `daily_brief`
- `plan_goal`
- `summarize_folder`
- `meeting_prep`
- `review_code`

Withheld kernel tools stay on the desktop:

- `android.input` — Typing on another device stays on the desktop.
- `android.list` — A device list is not an MCP tool.
- `android.mirror` — Showing another device's screen is not an MCP tool.
- `android.open_app` — Controlling another device stays on the desktop.
- `android.transfer` — Copying to another device stays on the desktop.
- `app.close` — Closing another application stays on the desktop.
- `app.focus` — Focusing another application stays on the desktop.
- `app.launch` — Launching another application stays on the desktop.
- `app.list_windows` — Window titles stay on the desktop.
- `app_restart` — Restarting FRIDAY stays on the desktop, after the owner approves.
- `app_shutdown` — Shutting FRIDAY down stays on the desktop, after the owner approves.
- `bluetooth.list` — A device list is not an MCP tool.
- `bluetooth.media` — Media keys on another device stay on the desktop.
- `bluetooth.scan` — A nearby-device scan is not an MCP tool.
- `bluetooth.send_file` — Sending a file to another device stays on the desktop.
- `clipboard.read` — The clipboard can hold a secret.
- `clipboard.write` — The clipboard can hold a secret.
- `input.click` — Desktop input is not an MCP tool.
- `input.drag` — Desktop input is not an MCP tool.
- `input.hotkey` — Desktop input is not an MCP tool.
- `input.scroll` — Desktop input is not an MCP tool.
- `input.type` — Desktop input is not an MCP tool.
- `network.cast` — Casting to another device stays on the desktop.
- `network.discover` — A network scan is not an MCP tool.
- `screen.perceive` — Screen capture can read a credential prompt.
- `screen.read_text` — Screen capture can read a credential prompt.
- `shell.cmd` — Arbitrary shell strings are not an MCP tool.
- `shell.powershell` — Arbitrary shell strings are not an MCP tool.

<!-- docs-engine: end generated mcp surface -->
