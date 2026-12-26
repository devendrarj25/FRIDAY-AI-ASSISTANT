# FRIDAY — Model Context Protocol

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

🔌 **What this document is.** How FRIDAY speaks the Model Context Protocol: the desktop app is the MCP server that other tools (a desktop assistant, an editor, a command-line agent) can pair with, and the Connectors & MCP page is the MCP client that starts other servers as the work needs them. It is written for the owner who wants to connect a client safely and for contributors who change `electron/mcp-*.cjs`. This file is also served to a paired client as the resource `friday://docs/FRIDAY_MCP.md`.

FRIDAY speaks MCP twice, through one module: `electron/mcp-protocol.cjs`. The desktop process is the server. The Connectors & MCP page is the client. Both use the same framing, versions, and error codes. There is no second protocol stack.

The server is off until you turn it on. A fresh install does not listen. The transports are a stdio launcher (`electron/friday-mcp.cjs`) and Streamable HTTP on `127.0.0.1` only. A public tunnel is not created.

**Contents**

- [What you do](#what-you-do)
- [Scopes and gates](#scopes-and-gates)
- [Awareness resources and the live desk server](#awareness-resources-and-the-live-desk-server)
- [The client: servers started as the work needs](#the-client-servers-started-as-the-work-needs)
- [Research decisions](#research-decisions)
- [Limits](#limits)
- [Tools, resources and prompts (generated)](#tools-resources-and-prompts-generated)

## What you do

1. Open Connectors & MCP, the tab **FRIDAY as MCP server**, and turn the server on. The install secret is shown once.
2. Choose a client, copy the snippet, or use Write it for me where that client has a documented file.
3. Start the client. It receives a short pairing code. Approve that code and the scopes in FRIDAY.
4. Paste the token the page shows once into the client's environment if the snippet still has the placeholder.
5. Revoke a client, or use Panic, from the same page. Panic is Stop everything plus the server off and every client revoked.

If FRIDAY is not running, the launcher writes one JSON-RPC error and a stderr line that says to open FRIDAY. It does not run tools. A minimized start is owner-configured and still does not run tools until the app is up.

## Scopes and gates

The default scope is read. The others are write, exec, memory, browser, sandbox, and files. A client cannot raise its own scope and cannot approve its own call.

A safe tool runs. A write or exec tool waits for an approval card unless the autonomy dial is Full. Always-allow exists for read and write only, never exec. An approval covers one exact call (tool and arguments) once, and it expires. The approval card shows the arguments with secrets masked. Stop everything halts in-flight calls. The undo journal records write and exec. The audit row names the client. Secrets are redacted. SENSITIVE text is not sent to a model, a search query, or an MCP client. Paid and unknown-cost models stay behind the billing firewall.

Shell strings, desktop input, the clipboard, the screen, and device control stay on the desktop. They are mapped so the risk table stays complete, and they are withheld from `tools/list`. No microphone tool and no speech tool is exposed. A notify tool appends text and does not speak.

### FRIDAY's toolkits over MCP

`electron/mcp-toolkits.cjs` decides what a client may see. Tests: `core/__tests__/mcp-toolkits.test.ts`, `core/__tests__/mcp-platform.test.ts`.

- `friday.tools.search` lists the toolkit actions that are on, with risk, the scopes each one needs, whether this client has them, readiness and parameters.
- `friday.tools.call` takes `{ tool, action, arguments }`. The scope and the approval come from the action it names, not from the name of the call: read, write or exec, plus files, memory, browser or sandbox for what the action touches. After the approval in the MCP panel the desktop's own gate still applies, so the owner may be asked twice. It can never be always allowed.
- Never available: private and sensitive actions, the actions models may not start, PC control, the shell, the clipboard, screen, camera and devices, and anything that would go around a withheld kernel tool. A result that used the owner's books says only that the action ran, and a result that looks sensitive (a password, a card, an identity number) is withheld, from a toolkit and from a kernel tool alike.
- `friday.files.read` and `friday.files.write` follow the toolkits' file rules: a link out of the workspace, a key file and FRIDAY's `security` folder are refused (`electron/workspace-file.cjs`).
- `friday.run_task` hands a task to the kernel, waits up to 20 s and then answers with the state the kernel reports (running, waiting for approval, done, failed, cancelled). `friday.task.result` reads it later. Only the client that started a task can cancel it; Stop everything ends it.

## Awareness resources and the live desk server

A paired client with the `read` scope can read what FRIDAY knows about herself and this PC. All of it is read-only data, tagged `friday-local`, `instruction: false` and SENSITIVE (it describes this PC and stays on it), and scrubbed of user paths, e-mail addresses, phone numbers, key-looking text and secret-named fields before it leaves (`electron/mcp-awareness.cjs`, which keeps no list of its own and composes what the desktop owners pass in).

| Resource and tool topic | What it holds | Scope |
| --- | --- | --- |
| `friday://self` | Product and version, packaged or portable, kernel state, the folder map from `config/project-structure.json`, shown relative to the FRIDAY root | `read` |
| `friday://capabilities` | The kernel tool count, exposed tools by risk, the withheld tools with the reason, and the MCP tool names | `read` |
| `friday://pc` | OS, CPU class, GPU names and memory, RAM and disk figures, and counts of installed and running programs (never their names) | `read` and `files` |
| `friday://models` | Models the router may use: local or cloud, free or paid class, vision, tools, context, ready. Paid and unknown-cost models stay hidden until paid access is on | `read` |
| `friday://catalog` | Names of agents, skills, modules and workflows, and one live row per toolkit: shipped or added, on, off or broken, how many actions are on, ask or are off, and what it still needs. A subscribed client is told when it changes | `read` |
| `friday://inventory` | The root index (`<root>/inventory.json`, schema 2): what is installed in the FRIDAY folder, on this PC and in Ollama's store, each item's home, state, version and update, and setup's record; paths root-relative or scrubbed. Served from the index as it is, without a rebuild (2026-12-20) | `read` and `files` |
| `friday://doctor` | The Doctor rows when the desktop is connected, scrubbed; otherwise it says it was not checked | `read` |

The tool `friday.awareness` with `topic` set to `self`, `capabilities`, `pc`, `models`, `catalog` or `inventory` answers the same bodies (`friday://doctor` is a resource only, not a topic). A part that is not wired or fails answers `not read` and never a guess.

The desk server is built from the desktop's own owners: the kernel gate (`authorizeToolCall` then `tool.exec`), Doctor diagnostics, the browser search and page reader, the isolated sandbox, and the model board. It stays off until the owner turns it on. Turning it on opens one listener on `127.0.0.1` with an OS-chosen port and puts the port and install secret into the launcher environment (`FRIDAY_MCP_PORT`, `FRIDAY_MCP_INSTALL`); turning it off, panic and quitting FRIDAY close it. The model-asking tool `friday.ask` is not connected, because the chat brain runs in the page and not in the main process.

Protocol 2026-07-28 runs beside the older handshake: `server/discover` before pairing, per-request `_meta` version negotiation, `resultType`, `ttlMs` and `cacheScope` on list and read results (`tools/list` caches for 60 s), a code-point sorted tool list so the order is the same on every PC, and `ping` and `logging/setLevel` refused only in 2026. The client re-reads a server's catalog on `notifications/tools/list_changed`, keeps a declared `outputSchema`, and marks a result whose `structuredContent` does not match it (`schemaMismatch`). A server's annotations only make policy stricter.

Registry discovery is data. The desk action `registry-search` reads the official MCP Registry on request and returns candidates (name, description, version, status, https remotes) marked untrusted and not installable. Nothing is added or started from it; the owner adds a server through the normal connector flow with the start command shown first.

## The client: servers started as the work needs

Any number of servers, custom or built in, are rows in `config/mcp-servers.json` (`electron/mcp-servers.cjs`): id, name, transport (stdio or loopback HTTP), command and args, folder, plain environment values, the names of secret variables, permissions, allow list, `stateful`, start time limit, call time limit, `maxConcurrent`, `samplingAllowed`, `trustReadOnly`, `enabled`. `autostart` is always false: nothing starts at boot and nothing starts to show a list. The old MCP connector is the first row, read from its own stored fields (nothing is copied). Secret values (an API key in a server's environment, an HTTP bearer) go to the secret store (`electron/credentials.cjs`, safeStorage) as `mcp.<id>.env.<NAME>` and `mcp.<id>.bearer`, never to the file, a log or a result.

`electron/mcp-sessions.cjs` starts a stdio server on its first tool call and keeps it while it is used. It is the `mcp` driver of `electron/capability-host.cjs`, so it follows `config/capability-ttl.json`: a server is stopped after 90 s idle (20 s on the smallest PC, half on battery; 5 min for a `stateful` one; 0 under memory pressure), at most 1, 2, 3 or 5 are live on a T0, T1, T2 or T3 PC (the least recently used idle one is stopped first, one that is in use never), a start waits in the governor's `app` lane with its time limit and cancels on Stop everything, one start is shared by every caller, a crash waits 1 s, 2 s, 4 s before the next start and after five in a row stays failed until the owner retries. A call is limited to `maxConcurrent` at once per server; its time limit starts again on each progress notice; a call that never reached a server that had just closed is sent once more, a call that did reach it never is. A request still pending when the child exits is rejected with the end of its stderr. HTTP servers are opened per call (no process to keep).

The child gets an allow-listed environment (PATH, system folders, temp, home, proxy, certificate and locale variables) plus what the row declares; FRIDAY's own variables and every other secret stay out. Each child is tracked by the app lifecycle (role `mcp`), so Stop everything and the app quit end it, the whole tree on Windows. Every request a server makes of FRIDAY is answered: `ping` and `roots/list`, a refusal for sampling and elicitation unless the owner allowed it (sampling then goes through the completion FRIDAY gives, after the privacy check), "method not found" for the rest.

The tool catalog (`electron/mcp-tool-index.cjs`) is read at the first start and again when the server's version changed, when it says its list changed, or on the owner's Refresh. It is `{ serverId, serverVersion, catalogHash, fetchedAt, tools[] }` with a risk class per tool (the server's annotations and FRIDAY's reading of the name and description, the stricter wins; a read-only hint counts as safe only for a server the owner marked `trustReadOnly`), kept in `config/mcp-servers.json` and shown while the server is stopped. A failed refresh keeps the old catalog and marks it stale. The title, description, inputs, answer shape and hints of each tool are pinned on first sight; a tool whose definition changed is blocked until the owner approves it. A pin from an earlier version is completed quietly. A tool whose text reads like an order or hides characters is not shown to a model until it is approved. The MCP connector's tools are pinned as `mcp__<name>` everywhere; older pins and catalogs are moved on first use. A tool call returns only the isolated output (redacted, capped, `untrusted: true`, `instruction: false`), also on the connector path.

The model is shown a summary line per server and the full schema of only the best 5 to 12 tools for the request (BM25 over name, description and server), or every schema when the catalog is at most 30 tools and under a tenth of the model's context (`mcpToolExposure`).

### The tab "MCP servers"

On Connectors & MCP (`/connectors?section=servers`; `src/components/friday/connectors/McpServersSection.tsx`, `src/components/friday/McpServersPanel.tsx`). It has four views:

- **My servers:** one row each: Running, Stopped or Off, how many tools it has, and **Read tools**. A server you added also has Turn on, Turn off (which stops it at once) and Remove; the MCP connector's own row is removed with Disconnect. Its details list the tools, each with a switch, and the prompts and resources the server offers, shown as text from outside.
- **Ready to add:** 18 servers (`src/lib/friday/mcp-presets.ts`), started in their newest version by npx or uvx; nothing is bundled. Two of them are public addresses. The packages were not run here.
- **Add your own:** a command or an address. An address outside this PC needs a yes that names it.
- **Find:** a search in the public registry.

A server is saved first and its tools are read right after, so a wrong command shows at once. By chat: "which mcp servers are ready to add", "add the Wikipedia mcp server" (waits for your yes).

Each server you added is also one service, `mcp:<server>`, and its tools are the actions of that service. Chat uses a reading tool when you name the server, a workflow can have it as a step, and **Without you** says whether scheduled work may read there. A tool that is off is neither offered nor run. Tests: `core/__tests__/connector-services.test.ts`, `core/__tests__/connectors-page.test.ts`, `core/__tests__/mcp-approve.test.ts`.

Tools that wait for you stand below, each with the reason, the new description, inputs, answer shape and hints, and the old description. The old inputs and hints cannot be shown, because only their hashes are kept. **Approve** covers exactly the definition on screen: if the server changes the tool again, the approval is refused and the new text appears. Approving never runs a tool, and running one still asks as before. The `connectors:mcp-*` channels answer FRIDAY's own window only, and `connectors:changed` is also sent when a server changes its tool list by itself.

Interfaces for the app: `connectors.mcpSessionsFor(root)` (`driver`, `registry`, `attachHost`), `connectors.useMcpHost(host)`, `connectors.stopMcp(why)` for the kill switch and quit, `listMcpServers`, `saveMcpServer` (changes only the fields it is given), `removeMcpServer`, `refreshMcpCatalog`, `pendingMcpTools`, `approveMcpTool`, `onMcpCatalog`, `mcpToolExposure`, `callMcpTool`. Linux unit tests only (a fake stdio server and a fake clock): npx and other `.cmd` files start through cmd.exe with every word quoted, and that launch, the tree kill with `taskkill /T`, and a real server on Windows are unverified.

## Research decisions

Read from the current specification, the SDK pages, and each client's own setup page. ADOPT means built as described, ADAPT means built in reduced form, REJECT means deliberately not built.

| Idea | Source | Decision | Reason | Where |
| --- | --- | --- | --- | --- |
| Current revision 2026-07-28 | modelcontextprotocol.io/specification/2026-07-28/changelog and blog.modelcontextprotocol.io/posts/2026-07-28/ | ADOPT | It is the current revision. Older revisions stay for negotiation. | `electron/mcp-protocol.cjs` |
| No protocol session id; state is an ordinary argument | same changelog, SEP-2567 | ADOPT | A session header is not part of this revision. | server results |
| `server/discover` plus per-request `_meta` | modelcontextprotocol.io/specification/2026-07-28/server/discover | ADOPT | Replaces initialize for a 2026 peer. | server and client handshake |
| Keep `initialize` for 2024-11-05 through 2025-11-25 | changelog compatibility note | ADAPT | The echo fixture and desktop apps still send initialize. | `handleMessage` |
| `resultType` complete or input_required | changelog, SEP-2322 | ADOPT | Sampling and elicitation prompts are an input-required result. | approval and prompts |
| Tool annotations | blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/ | ADOPT | Hints follow the kernel risk tier. They are not a grant. | catalog |
| Streamable HTTP on loopback, Origin checked, no wildcard CORS | specification security and transport pages | ADOPT | DNS rebinding and a reflected Origin are refused. | `handleHttp` |
| Official TypeScript server SDK 2.x | npm `@modelcontextprotocol/server` | REJECT | It speaks only 2026-07-28 and is ESM. The echo fixture still speaks initialize. | not a dependency |
| Legacy SDK 1.32.1 | npm `@modelcontextprotocol/sdk` | REJECT | It stops at 2025-11-25 and needs zod. One first-party layer covers both eras. | not a dependency |
| MCP Inspector as a required check | modelcontextprotocol.io inspector docs | REJECT | It is a networked dev tool. The offline fake client is the check. | `core/__tests__/mcp-platform.test.ts` |
| Public tunnel | not required by the desktop clients below | REJECT | Loopback and stdio reach every listed desktop client. | not built |
| Read-only tools while FRIDAY is closed | launcher behaviour | REJECT | A closed app must not run tools. | `electron/friday-mcp.cjs` |
| Held `subscriptions/listen` | modelcontextprotocol.io/specification/2026-07-28/basic/patterns/subscriptions | ADOPT | The first frame is `notifications/subscriptions/acknowledged`. The socket stays open for later change notices, each tagged with `io.modelcontextprotocol/subscriptionId`. A disconnect closes it. | `electron/mcp-server.cjs` |
| Desktop extension bundle | [mcpb MANIFEST.md](https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md), manifest 0.3 | ADOPT | The 2026-07-28 post did not name a file format. The mcpb repository specifies a zip named `.mcpb` with `manifest_version` `0.3`. FRIDAY packs the existing stdio launcher. Snippets stay the install path for clients that do not read `.mcpb`. | `scripts/mcp-bundle.cjs` |
| A2A agent card | a2a-protocol.org v1.0 agent card | ADAPT | A local card is served on loopback only. No public host. | `GET /.well-known/agent-card.json` |
| Claude Desktop config | code.claude.com MCP local servers page: `%APPDATA%\Claude\claude_desktop_config.json`, key `mcpServers` | ADOPT | Quit the app after saving. An MSIX install may redirect the file. | snippet `claude-desktop` |
| Claude Code config | code.claude.com/docs/en/mcp: project `.mcp.json`, key `mcpServers`, `type` stdio | ADOPT | User scope is `%USERPROFILE%\.claude.json`, not a second path. | snippet `claude-code` |
| Cursor config | cursor.com/docs/mcp: `%USERPROFILE%\.cursor\mcp.json`, key `mcpServers` | ADOPT | A project file overrides the global name. | snippet `cursor` |
| VS Code config | code.visualstudio.com/docs/agents/reference/mcp-configuration: `.vscode/mcp.json`, key `servers` | ADOPT | Windows has no sandbox. Portable files use `mcpServers`. | snippet `vscode` |
| Windsurf path | the VS Code discovery table names `~/.codeium/windsurf/mcp_config.json` | ADAPT | The key was not confirmed on a Windsurf page, so the snippet is copy only. | snippet `windsurf` |
| Zed config | zed.dev/docs/ai/mcp: key `context_servers` | ADOPT | The command is absolute. Zed does not inherit a login shell. | snippet `zed` |
| Cline config | docs.cline.bot MCP overview: `%USERPROFILE%\.cline\data\settings\cline_mcp_settings.json` | ADAPT | The IDE button opens the extension file if that path is wrong. | snippet `cline` |
| Continue config | docs.continue.dev: `.continue/mcpServers/friday.yaml` | ADOPT | The block is YAML. A `.cmd` spawn bug was reported fixed upstream. | snippet `continue` |
| Gemini CLI config | geminicli.com/docs/tools/mcp-server/: `%USERPROFILE%\.gemini\settings.json` | ADOPT | `trust` stays false. | snippet `gemini-cli` |
| Codex CLI config | developers.openai.com/codex/config-reference: `%USERPROFILE%\.codex\config.toml` | ADOPT | Keys are flat `mcp_servers` entries. A project file loads only when trusted. | snippet `codex-cli` |

### Research records, 2026-12-12

| Idea | Source | Decision | Reason | Where |
| --- | --- | --- | --- | --- |
| 2026-07-28 changelog: deterministic `tools/list`, `ttlMs` and `cacheScope` on list and read results, `server/discover`, `ping` and `logging/setLevel` removed | [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog), fetched | ADAPT | Built beside the 2025-11-25 handshake; the tasks extension and MRTR retries are not built. | `electron/mcp-server.cjs` |
| Security best practices: exact start command consent, scrubbed child environment, SSRF guard, no token passthrough | [security best practices](https://modelcontextprotocol.io/specification/latest/basic/security_best_practices), already applied; page not re-read this pass | ADOPT | Existing guards stay; the registry reader refuses non-https and local remotes. | `electron/mcp-protocol.cjs`, `electron/mcp-servers.cjs` |
| Tool annotations are untrusted hints | [tools spec 2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/server/tools) | ADOPT | A read-only hint counts only for a server the owner trusts; the stricter reading wins. | `electron/mcp-tool-index.cjs` |
| MCP Registry as read-only discovery | [registry](https://registry.modelcontextprotocol.io/v0/servers), response shape fetched; licence and status policy unverified | ADAPT | Candidates are data, never installed. | `discoverRegistry` |
| Windows agentic connectors with per-tool privilege and audit identity | learn.microsoft.com agentic security, search snippet only | unverified | Not read; the existing per-client scopes and audit stay. | not built |

## Limits

A new tool without a warning is pinned on first sight and does not wait for an approval. A part of an awareness resource is given whole up to 64,000 characters.

Windows quoting in the snippets uses the launcher path the app resolves. A real MCP client (a desktop app or editor) is verified only by the owner on the Windows PC, as are hosted Actions, the CMD pack, and a packaged boot.

This document is the one the server hands to a paired client as `friday://docs/FRIDAY_MCP.md`; when FRIDAY is packaged it is read from the app's resources (`docs/FRIDAY_MCP.md`), in development from the checkout.

## Tools, resources and prompts (generated)

Tool, resource, and prompt names below are generated. A tool is declared in `electron/mcp-catalog.cjs` (`FRIDAY_TOOLS`: risk, scopes, input) and answered in `electron/mcp-server.cjs`; then run `npm run docs:sync`. `electron/mcp-protocol.cjs` is the shared wire only, and a toolkit action needs no tool of its own ([FRIDAY's toolkits over MCP](#fridays-toolkits-over-mcp)).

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
