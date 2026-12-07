# FRIDAY — Model Context Protocol

_FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models._

FRIDAY speaks MCP twice, through one module: `electron/mcp-protocol.cjs`. The desktop process is the server. The Connectors page is the client. Both use the same framing, versions, and error codes. There is no second protocol stack.

The server is off until you turn it on. A fresh install does not listen. The transports are a stdio launcher (`electron/friday-mcp.cjs`) and Streamable HTTP on `127.0.0.1` only. A public tunnel is not created.

## What you do

1. Open Connectors and turn the MCP server on. The install secret is shown once.
2. Choose a client, copy the snippet, or use Write it for me where that client has a documented file.
3. Start the client. It receives a short pairing code. Approve that code and the scopes in FRIDAY.
4. Paste the token the page shows once into the client's environment if the snippet still has the placeholder.
5. Revoke a client, or use Panic, from the same page. Panic is Stop everything plus the server off and every client revoked.

If FRIDAY is not running, the launcher writes one JSON-RPC error and a stderr line that says to open FRIDAY. It does not run tools. A minimized start is owner-configured and still does not run tools until the app is up.

## Scopes and gates

The default scope is read. The others are write, exec, memory, browser, sandbox, and files. A client cannot raise its own scope and cannot approve its own call.

A safe tool runs. A write or exec tool waits for an approval card unless the autonomy dial is Full. Always-allow exists for read and write only, never exec. Approvals expire. Stop everything halts in-flight calls. The undo journal records write and exec. The audit row names the client. Secrets are redacted. SENSITIVE text is not sent to a model, a search query, or an MCP client. Paid and unknown-cost models stay behind the billing firewall.

Shell strings, desktop input, the clipboard, the screen, and device control stay on the desktop. They are mapped so the risk table stays complete, and they are withheld from `tools/list`. No microphone tool and no speech tool is exposed. A notify tool appends text and does not speak.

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

## The client: servers started as the work needs

Any number of servers, custom or built in, are rows in `config/mcp-servers.json` (`electron/mcp-servers.cjs`): id, name, transport (stdio or loopback HTTP), command and args, folder, plain environment values, the names of secret variables, permissions, allow list, `stateful`, start time limit, call time limit, `maxConcurrent`, `samplingAllowed`, `trustReadOnly`, `enabled`. `autostart` is always false: nothing starts at boot and nothing starts to show a list. The old MCP connector is the first row, read from its own stored fields (nothing is copied). Secret values (an API key in a server's environment, an HTTP bearer) go to the secret store (`electron/credentials.cjs`, safeStorage) as `mcp.<id>.env.<NAME>` and `mcp.<id>.bearer`, never to the file, a log or a result.

`electron/mcp-sessions.cjs` starts a stdio server on its first tool call and keeps it while it is used. It is the `mcp` driver of `electron/capability-host.cjs`, so it follows `config/capability-ttl.json`: a server is stopped after 90 s idle (20 s on the smallest PC, half on battery; 5 min for a `stateful` one; 0 under memory pressure), at most 1, 2, 3 or 5 are live on a T0, T1, T2 or T3 PC (the least recently used idle one is stopped first, one that is in use never), a start waits in the governor's `app` lane with its time limit and cancels on Stop everything, one start is shared by every caller, a crash waits 1 s, 2 s, 4 s before the next start and after five in a row stays failed until the owner retries. A call is limited to `maxConcurrent` at once per server; its time limit starts again on each progress notice; a call that never reached a server that had just closed is sent once more, a call that did reach it never is. A request still pending when the child exits is rejected with the end of its stderr. HTTP servers are opened per call (no process to keep).

The child gets an allow-listed environment (PATH, system folders, temp, home, proxy, certificate and locale variables) plus what the row declares; FRIDAY's own variables and every other secret stay out. Each child is tracked by the app lifecycle (role `mcp`), so Stop everything and the app quit end it, the whole tree on Windows. Every request a server makes of FRIDAY is answered: `ping` and `roots/list`, a refusal for sampling and elicitation unless the owner allowed it (sampling then goes through the completion FRIDAY gives, after the privacy check), "method not found" for the rest.

The tool catalog (`electron/mcp-tool-index.cjs`) is read at the first start and again when the server's version changed, when it says its list changed, or on the owner's Refresh. It is `{ serverId, serverVersion, catalogHash, fetchedAt, tools[] }` with a risk class per tool (the server's annotations and FRIDAY's reading of the name and description, the stricter wins; a read-only hint counts as safe only for a server the owner marked `trustReadOnly`), kept in `config/mcp-servers.json` and shown while the server is stopped. A failed refresh keeps the old catalog and marks it stale. The description and inputs of each tool are pinned on first sight; a tool whose text changed is blocked until the owner approves it. A tool call returns only the isolated output (redacted, capped, `untrusted: true`, `instruction: false`), also on the connector path.

The model is shown a summary line per server and the full schema of only the best 5 to 12 tools for the request (BM25 over name, description and server), or every schema when the catalog is at most 30 tools and under a tenth of the model's context (`mcpToolExposure`).

Interfaces for the app: `connectors.mcpSessionsFor(root)` (`driver`, `registry`, `attachHost`), `connectors.useMcpHost(host)`, `connectors.stopMcp(why)` for the kill switch and quit, `listMcpServers`, `saveMcpServer`, `removeMcpServer`, `refreshMcpCatalog`, `approveMcpTool`, `mcpToolExposure`, `callMcpTool`. Linux unit tests only (a fake stdio server and a fake clock): the `.cmd` and npx launch, the tree kill with `taskkill /T`, and a real server on Windows are unverified.

## Limits

Windows quoting in the snippets uses the launcher path the app resolves. A real MCP client (a desktop app or editor) is verified only by the owner on the Windows PC, as are hosted Actions, the CMD pack, and a packaged boot.

Tool, resource, and prompt names below are generated. Edit the catalog, then run `npm run docs:sync`.

<!-- docs-engine: generated mcp surface. Edit scripts/docs-engine.cjs, not this. -->

Protocol `2026-07-28`. Kernel tools in the risk table: 79.

| Tool | Risk | Scopes |
| --- | --- | --- |
| `friday.ask` | safe | read |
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
