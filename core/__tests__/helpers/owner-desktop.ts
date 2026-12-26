/**
 * FRIDAY's desktop without its window, for walks through the whole product.
 *
 * `window.friday` is the real electron/preload.cjs, and the calls it makes are answered by the real handlers cut out of
 * electron/main.cjs (tools, skills, plugins, agents, workflows and modules with their switches and life cycle, the one
 * approval gate, Stop everything, the owner's desk, saved state) over
 * the real electron modules and the shipped catalogue, on a throwaway workspace. Faked are only what a test must not
 * touch: Electron itself, the message boxes (`dialogs`), the internet (`web`), the kernel process (its file tools write
 * into the workspace, and only with the signed token main mints) and the model (`model`, `coder`).
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const REPO = path.resolve(__dirname, "../../..");
const require_ = createRequire(path.join(REPO, "electron/main.cjs"));
const source = (file: string) =>
  fs.readFileSync(path.join(REPO, file), "utf8").replace(/\r\n/g, "\n");

// Electron modules answer loose JSON; the walk pins what it reads.
type Any = any;
type Handler = (event: unknown, ...args: Any[]) => unknown;

/** The end of a function at the top level. */
const END = "\n}\n";
/** The parts of main.cjs that run here, each from one line of it up to another. */
const PARTS: [from: string, to: string][] = [
  ["let ownedPidRegistry = ", END],
  ["let toolRiskCache = ", "// Kernel call for non-streaming features"],
  ["function ownerPrefToggle(", "function ownerPrefField("],
  ["function applyOwnerPermissionOverlay(", 'ipcMain.on("window:busy"'],
  ["function stateFile(namespace) {", "/**\n * The memory vault:"],
  ["const autonomyReader = ", "// ---- install and update gate (main-side)"],
  ["function ownerAutonomyState() {", "// The governor starts running;"],
  // Whose a file is, what is missing or misplaced, tidying and repair.
  ["const folderRoots = () => ({", "// PC reliability: crashes, WER"],
  [
    "// Sliced (electron/capabilities.cjs listAsync)",
    'ipcMain.handle("capabilities:install-skill-zip"',
  ],
  [
    'ipcMain.handle("capabilities:install-tool-zip"',
    'ipcMain.handle("capabilities:install-agent-zip"',
  ],
  ["const pluginServices = {", "// ---- Tool permission gate ---"],
  // The Library and its collections.
  ['ipcMain.handle("library:list"', "const COLLECTION_FILES = "],
  ['ipcMain.handle("collections:list"', 'ipcMain.handle("collections:pick"'],
  ['ipcMain.handle("collections:export"', 'ipcMain.handle("projects:pick-folder"'],
  ['ipcMain.handle("projects:list"', "// ---- Screen awareness"],
  // Skills, tools and the life cycle of every kind, workflows, agents and modules: one stretch of main.cjs.
  ['ipcMain.handle("skills:list"', "// ---- Sandbox ---"],
  // The owner's services and the phones paired with them; none is connected in a fresh workspace.
  ['ipcMain.handle("connectors:list"', 'ipcMain.handle("connectors:oauth-start"'],
];

function mainParts(): string {
  const main = source("electron/main.cjs");
  return PARTS.map(([from, to]) => {
    const start = main.indexOf(from);
    const end = main.indexOf(to, start);
    if (start < 0 || end < 0) throw new Error(`main.cjs has no part "${from}" to "${to}"`);
    return main.slice(start, to === END ? end + END.length : end);
  }).join("\n\n");
}

export type Dialog = { message: string; detail: string; title: string };
export type ChatRequest = {
  requestId: string;
  prompt: string;
  system: string;
  toolHints?: string[];
  toolProposals?: boolean;
  history?: { role: string; text: string }[];
};
/** What the model says; a string, or a call to a tool it was offered, whose output it then repeats. */
export type ModelTurn = string | { tool: string; args: Record<string, unknown> };

export type OwnerDesktop = {
  /** Every question main put to the owner. */
  dialogs: Dialog[];
  /** The owner's answer to the next questions: a button number (0 is Allow once), "later" to leave one open. */
  answer: (dialog: Dialog) => number | Promise<number>;
  /** What the open and save dialogs return. */
  pick: string | null;
  /** What the owner copied last. */
  copied: string;
  /** The internet: a body for an address, or nothing when this PC cannot reach it. */
  web: (url: string) => unknown;
  webCalls: string[];
  /** Requests the model got, newest last. */
  asked: ChatRequest[];
  model: (request: ChatRequest) => ModelTurn;
  /** The coder model behind the tool forge. */
  coder: (messages: { role: string; content: string }[]) => string | Promise<string>;
  kernelCalls: { name: string; args: Record<string, unknown> }[];
  /** The channels the page asked for that this harness has no part of. */
  unanswered: Set<string>;
  opened: string[];
  friday: Any;
  /** The end of the app: what runs is stopped, and what waits to be saved is on the disk when it resolves. */
  close: () => Promise<void>;
};

/** The kernel's own tiers (kernel/tools.py RISK), as `tool.list` answers them. */
function kernelTiers(): { name: string; risk: string }[] {
  const text = source("kernel/tools.py");
  const start = text.indexOf("RISK = {");
  return [
    ...text.slice(start, text.indexOf("\n}", start)).matchAll(/"([\w.]+)":\s*"(safe|write|exec)"/g),
  ].map((m) => ({ name: m[1]!, risk: m[2]! }));
}

const SECRET = "owner-walkthrough";
/** What a scripted model reads back: the tool data of its prompt, without the fence. */
export function toolDataOf(system: string): string {
  return [...String(system ?? "").matchAll(/<<<TOOL_DATA\n([\s\S]*?)\nTOOL_DATA>>>/g)]
    .map((m) => m[1]!.trim())
    .join("\n");
}

/** Forgets every electron and tool module, as a new process would. */
function freshModules() {
  for (const key of Object.keys(require_.cache)) {
    const rel = path.relative(REPO, key);
    if (/^(?:electron|tools|scripts)[\\/]/.test(rel)) delete require_.cache[key];
  }
}

export function openDesktop(workspace: string): OwnerDesktop {
  freshModules();
  const desk: OwnerDesktop = {
    dialogs: [],
    answer: () => 1,
    pick: null,
    copied: "",
    web: () => undefined,
    webCalls: [],
    asked: [],
    model: ({ system }) => toolDataOf(system) || "I have no tool data for that.",
    coder: () => "",
    kernelCalls: [],
    unanswered: new Set(),
    opened: [],
    friday: null,
    close: async () => undefined,
  };

  // The one runtime every toolkit shares, built with the test doubles it takes.
  const runtimeModule = require_("./toolkit-runtime.cjs");
  Object.assign(
    runtimeModule,
    runtimeModule.createRuntime({
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      fetch: async (url: string) => {
        desk.webCalls.push(String(url));
        const body = desk.web(String(url));
        if (body === undefined) throw new Error("getaddrinfo ENOTFOUND");
        if (body instanceof Response) return body;
        return new Response(typeof body === "string" ? body : JSON.stringify(body), {
          headers: { "content-type": "application/json" },
        });
      },
      which: async () => null,
    }),
  );

  const handlers = new Map<string, Handler>();
  const syncHandlers = new Map<string, (event: { returnValue?: unknown }, ...a: Any[]) => void>();
  const listeners = new Map<string, Set<(event: unknown, payload: unknown) => void>>();
  const plain = <T>(value: T): T => (value === undefined ? value : structuredClone(value));
  const send = (channel: string, payload: unknown) => {
    if (closed) return;
    for (const listener of [...(listeners.get(channel) ?? [])]) listener({}, plain(payload));
  };
  let closed = false;

  const frame = { processId: 1, routingId: 1 };
  const webContents = { isDestroyed: () => false, mainFrame: frame, send };
  const win = {
    webContents,
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => true,
    showInactive: () => undefined,
    flashFrame: () => undefined,
  };
  const event = () => ({ sender: webContents, senderFrame: frame, returnValue: undefined });

  const paths = require_("./friday-paths.cjs");
  paths.setRoot(workspace);
  const settingsFile = path.join(workspace, "config", "walk-settings.json");
  const readSettings = () => {
    try {
      return JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    } catch {
      return {};
    }
  };
  const writeSettingsAsync = async (next: unknown) => {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(next));
  };

  const authority = require_("./tool-authority.cjs");
  const inside = (value: unknown) => {
    const full = path.resolve(workspace, String(value ?? ""));
    if (path.relative(workspace, full).startsWith("..")) throw new Error("outside the workspace");
    return full;
  };
  /** The kernel's file tools, behind its token check. */
  const kernelTools: Record<string, (args: Any) => unknown> = {
    "fs.mkdir": (a) => {
      fs.mkdirSync(inside(a.path), { recursive: true });
      return { ok: true, path: a.path };
    },
    "fs.write": (a) => {
      fs.mkdirSync(path.dirname(inside(a.path)), { recursive: true });
      fs.writeFileSync(inside(a.path), String(a.content ?? ""));
      return { ok: true, path: a.path, bytes: String(a.content ?? "").length };
    },
    "fs.copy": (a) => {
      fs.mkdirSync(path.dirname(inside(a.to)), { recursive: true });
      fs.copyFileSync(inside(a.from), inside(a.to), fs.constants.COPYFILE_EXCL);
      return { ok: true };
    },
    "fs.delete": (a) => {
      fs.rmSync(inside(a.path), { recursive: true });
      return { ok: true, path: a.path };
    },
  };
  const tiers = kernelTiers();
  const kernelRequest = async (method: string, params: Any = {}) => {
    if (method === "tool.list") return { tools: tiers };
    if (method === "settings.get") return { settings: { workspace_root: workspace } };
    if (method === "tool.sync_catalog" || method === "tool.sync_state") return { ok: true };
    if (method === "chat.complete")
      return { ok: true, text: await desk.coder(params.messages), modelId: "coder" };
    if (method === "tool.exec") {
      const run = kernelTools[params.name];
      if (!run) return { ok: false, error: `${params.name} is not part of this walk.` };
      if (!params.authorization) return { ok: false, error: "The kernel needs a signed OK." };
      desk.kernelCalls.push({ name: params.name, args: params.args });
      return run(params.args);
    }
    throw new Error(`${method} is not part of this walk.`);
  };

  const electron = {
    net: { isOnline: () => true },
    clipboard: {
      // As in Electron: both answer with a promise.
      readText: async () => desk.copied,
      writeText: async (text: string) => void (desk.copied = text),
    },
    powerSaveBlocker: { start: () => 1, stop: () => undefined, isStarted: () => false },
    Notification: { isSupported: () => false },
  };
  const requireMain = (id: string) => (id === "electron" ? electron : require_(id));
  const known: Record<string, unknown> = {
    require: requireMain,
    ipcMain: {
      handle: (channel: string, fn: Handler) => handlers.set(channel, fn),
      on: (channel: string, fn: Handler) => syncHandlers.set(channel, fn as never),
    },
    app: {
      getPath: () => workspace,
      getLocale: () => "en-IN",
      whenReady: () => new Promise(() => undefined),
    },
    shell: {
      openPath: async (target: string) => {
        desk.opened.push(target);
        return "";
      },
    },
    dialog: {
      showMessageBox: async (_w: unknown, box: Any) => {
        const seen = {
          message: String(box.message),
          detail: String(box.detail ?? ""),
          title: String(box.title ?? ""),
        };
        desk.dialogs.push(seen);
        return { response: await desk.answer(seen), checkboxChecked: false };
      },
      showOpenDialog: async () =>
        desk.pick ? { canceled: false, filePaths: [desk.pick] } : { canceled: true, filePaths: [] },
      showSaveDialog: async () =>
        desk.pick ? { canceled: false, filePath: desk.pick } : { canceled: true },
    },
    win,
    liveWin: () => win,
    send: (channel: string, payload: unknown) => {
      // main.cjs `send`: a changed catalogue is offered to the model again.
      if (channel === "capabilities:changed") known["toolCatalog"] = { tools: [] };
      send(channel, payload);
    },
    log: () => undefined,
    fs,
    path,
    paths,
    stateStore: require_("./state-store.cjs"),
    safeWrite: require_("./safe-write.cjs"),
    persistQueue: require_("./write-queue.cjs").createWriteQueue(),
    toolAuthority: authority,
    toolGate: require_("./tool-gate.cjs"),
    toolModelBridge: require_("./tool-model-bridge.cjs"),
    toolkitRuntime: runtimeModule,
    toolPack: require_("./tool-pack.cjs"),
    skillPack: require_("./skill-pack.cjs"),
    importer: require_("./importer.cjs"),
    connectors: require_("./connectors.cjs"),
    capabilityIndex: require_("./capabilities.cjs"),
    capabilityVerify: require_("./capability-verify.cjs"),
    fridayTools: require_("./tools.cjs"),
    fridaySkills: require_("./skills.cjs"),
    fridayAgents: require_("./agents.cjs"),
    fridayModules: require_("./modules.cjs"),
    plugins: require_("./plugins.cjs"),
    capabilityKinds: require_("./capability-kinds.cjs"),
    appLifecycle: require_("./app-lifecycle.cjs"),
    lazyModule: require_("./lazy-module.cjs").lazyModule,
    TOOL_AUTHORITY_SECRET: SECRET,
    getWorkspaceRoot: () => workspace,
    keyStoreRoot: () => workspace,
    capabilityRoots: () => ({ appRoot: REPO, workspaceRoot: workspace }),
    packagedCapabilityRoot: () => REPO,
    productVersion: () => "1.3.5.7",
    rootRegistry: require_("./root-registry.cjs"),
    readSettings,
    writeSettingsAsync,
    preferencesFile: () => path.join(workspace, "config", "preferences.json"),
    applyOwnerPreferenceEffects: () => undefined,
    latestPreferences: null,
    kernelReady: true,
    kernelRequest,
    scheduleKernelToolSync: () => undefined,
    closeRealtimeVoice: () => undefined,
    governor: null,
    toolCatalog: { tools: [], byWire: new Map() },
    toolCatalogTimer: null,
    toolCatalogRefreshTimer: null,
    toolCatalogHealthSource: null,
    toolSync: {},
    fridayLibrary: require_("./library.cjs"),
    fridayProjects: require_("./project-workspaces.cjs"),
    loadNamed: (_name: string, load: () => unknown) => load(),
    stopCapabilityWatch: null,
    startupTasks: { register: () => undefined },
    readinessTrace: { backgroundWorkAllowed: () => false },
    sendSessionKernel: () => undefined,
  };
  // A name main.cjs gets from a part that is not here fails by name, not as "undefined".
  const scope = new Proxy(known, {
    has: (target, key) => typeof key === "string" && (key in target || !(key in globalThis)),
    get: (target, key) => {
      if (typeof key !== "string") return undefined;
      if (!(key in target)) throw new Error(`The walk has no "${key}" of main.cjs`);
      return target[key];
    },
  });
  const boot = new Function(
    "scope",
    `with (scope) {\n${mainParts()}\nreturn { desktopToolCall, currentToolCatalog };\n}`,
  ) as (scope: unknown) => {
    desktopToolCall: (request: Any) => Promise<Any>;
    currentToolCatalog: () => Any;
  };
  const main = boot(scope);

  handlers.set("kernel:rpc", (_e, method, params) => kernelRequest(method, params));
  handlers.set("reminders:pull", () => require_("./reminder-engine.cjs").pull(workspace));
  handlers.set("app:version", () => "0.0.0.0");

  // The chat stream: the scripted model answers in two pieces, after the tool it asked for.
  const chat = async (request: ChatRequest) => {
    const { requestId } = request;
    desk.asked.push(request);
    await Promise.resolve();
    let text: string;
    const said = desk.model(request);
    if (typeof said === "string") text = said;
    else {
      const catalog = main.currentToolCatalog();
      known["toolCatalog"] = catalog;
      const wire = [...catalog.byWire.entries(), ...(catalog.proposalByWire?.entries() ?? [])].find(
        ([, row]: Any) => `${row.toolkitId ?? row.id}#${row.action}` === said.tool,
      )?.[0];
      const out = wire
        ? await main.desktopToolCall({ wire, args: said.args })
        : { ok: false, error: "that tool was not offered" };
      if (out.proposal) {
        send("chat:tool-proposal", { requestId, proposal: out.proposal });
        text = "Press the button to do it.";
      } else text = out.ok ? toolDataOf(String(out.output)) || String(out.output) : out.error;
    }
    const half = Math.ceil(text.length / 2);
    send("chat:delta", { requestId, text: text.slice(0, half), modelId: "local/walk" });
    send("chat:delta", { requestId, text: text.slice(half), modelId: "local/walk" });
    send("chat:done", { requestId, modelId: "local/walk" });
  };

  const ipcRenderer = {
    on: (channel: string, fn: (e: unknown, payload: unknown) => void) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel)!.add(fn);
    },
    removeListener: (channel: string, fn: (e: unknown, payload: unknown) => void) =>
      listeners.get(channel)?.delete(fn),
    invoke: async (channel: string, ...args: unknown[]) => {
      const handler = handlers.get(channel);
      if (closed) return null;
      if (!handler) {
        desk.unanswered.add(channel);
        return null;
      }
      return plain(await handler(event(), ...plain(args)));
    },
    send: (channel: string, payload: unknown) => {
      if (channel === "chat:send") void chat(plain(payload) as ChatRequest);
    },
    sendSync: (channel: string, ...args: unknown[]) => {
      const answer = event() as { returnValue?: unknown };
      syncHandlers.get(channel)?.(answer, ...plain(args));
      return answer.returnValue;
    },
  };
  new Function("require", "process", source("electron/preload.cjs"))(
    (id: string) =>
      id === "electron"
        ? {
            ipcRenderer,
            webUtils: { getPathForFile: () => "" },
            contextBridge: {
              exposeInMainWorld: (_name: string, api: unknown) => (desk.friday = api),
            },
          }
        : require_(id),
    process,
  );
  const jobs = require_("./toolkit-jobs.cjs") as { stopAll: (why: string) => unknown };
  const { plugins, persistQueue } = known as Any;
  desk.close = async () => {
    closed = true;
    jobs.stopAll("quit");
    listeners.clear();
    await Promise.all([plugins.stopAll("quit"), persistQueue.drain()]);
  };
  return desk;
}
