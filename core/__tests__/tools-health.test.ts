/**
 * Toolkit health and the Install Manager: manifest v2's `requires`, `private`, `network`, `phrases` and `limits` are
 * read the same way everywhere; `toolpacks:health` says what each toolkit still needs (a program and its Install
 * Manager row, a Python module, Windows); an install or a scan clears that answer; a toolkit's request for a program
 * goes to the Install Manager queue, where it waits for the owner's OK, and is never downloaded silently.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const require_ = createRequire(import.meta.url);
type Action = {
  name: string;
  risk: string;
  requires: Record<string, unknown> | null;
  private: boolean;
  network: boolean;
  phrases: string[];
  limits: Record<string, number> | null;
  secretParams: string[];
};
const capabilities = require_("../../electron/capabilities.cjs") as {
  list: (roots: { appRoot?: string | null; workspaceRoot?: string | null }) => {
    items: {
      id: string;
      tree: string;
      actions?: Action[];
      toolRequires?: unknown;
      requires?: unknown;
    }[];
  };
  normalizeRequires: (raw: unknown) => Record<string, unknown> | null;
  installPack: (
    roots: { workspaceRoot: string },
    pack: Record<string, unknown>,
    hint: string,
  ) => { ok: boolean; id?: string; path?: string };
};
const tools = require_("../../electron/tools.cjs") as {
  list: (roots: unknown) => { tools: { id: string; tree: string; actions: Action[] }[] };
  resolveAction: (roots: unknown, id: string, input?: unknown) => Record<string, unknown>;
};
const runtime = require_("../../electron/toolkit-runtime.cjs") as {
  healthOf: (
    items: unknown[],
    opts?: { force?: boolean },
  ) => Promise<Record<string, Record<string, unknown>>>;
  clearCaches: () => void;
  catalogRow: (id: string) => { id: string; name: string; pkg: string } | null;
};

const temps: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-tools-health-"));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps.length = 0;
  runtime.clearCaches();
});

/**
 * The absolute path of a Python on this machine, or null. The health kit asks Python for a module, and with no
 * Python to ask every module is missing (the right answer), so a runner without FRIDAY's .venv names this one.
 */
function aPython(): string | null {
  for (const cmd of process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]) {
    const run = spawnSync(cmd, ["-c", "import sys; print(sys.executable)"], {
      encoding: "utf8",
      timeout: 20_000,
      windowsHide: true,
    });
    const exe = run.status === 0 ? String(run.stdout || "").trim() : "";
    if (exe && fs.existsSync(exe)) return exe;
  }
  return null;
}
const PYTHON = aPython();

/** A platform this test is not running on. */
const OTHER_OS = process.platform === "darwin" ? "win32" : "darwin";

const strict = (properties: Record<string, unknown> = {}) => ({
  type: "object",
  additionalProperties: false,
  required: [],
  properties,
});

function writeKit(appRoot: string) {
  const dir = path.join(appRoot, "tools", "knowledge", "health-kit");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "tool.json"),
    JSON.stringify({
      schema: 2,
      name: "Health Kit",
      version: "1.0.0",
      category: "knowledge",
      entry: "index.cjs",
      enabled: true,
      approvalPrompt: "FRIDAY wants to use the Health Kit. Allow this?",
      requires: { platform: ["win32", "linux", "darwin"], python: ["json"] },
      limits: { timeoutMs: 30_000 },
      actions: {
        convert: {
          summary: "Convert with a program that is not on this PC",
          risk: "safe",
          requires: { bins: [{ bin: "friday-no-such-bin-xyz", catalogId: "qpdf" }, "bad name!"] },
          phrases: ["convert this", "  ise   convert karo ", "इसे बदलो", "convert this", 7],
          limits: { maxOutputChars: 5, timeoutMs: 999_999_999 },
          params: strict(),
        },
        weather: {
          summary: "Ask a public API",
          risk: "safe",
          network: true,
          params: strict(),
        },
        unlock: {
          summary: "Unlock a file with the owner's password",
          risk: "write",
          secretParams: ["password", "not-a-param", "password"],
          params: strict({ path: { type: "string" }, password: { type: "string" } }),
        },
        passphrase: {
          summary: "Make a passphrase",
          risk: "safe",
          private: true,
          requires: { platform: ["plan9", OTHER_OS], secrets: ["datamuse.key", "../bad"] },
          params: strict(),
        },
      },
    }),
  );
  fs.writeFileSync(
    path.join(dir, "index.cjs"),
    "module.exports = { run: async (input, ctx) => ({ ok: true, action: ctx.action }) };\n",
  );
  return dir;
}

const kitOf = (roots: { appRoot: string; workspaceRoot: string | null }) =>
  capabilities.list(roots).items.find((item) => item.id === "tools/knowledge/health-kit")!;
const actionOf = (roots: { appRoot: string; workspaceRoot: string | null }, name: string) =>
  kitOf(roots).actions!.find((action) => action.name === name)!;

describe("manifest v2 flags", () => {
  it("reads requires (the action's keys over the toolkit's), private, network, phrases and limits", () => {
    const appRoot = temp();
    writeKit(appRoot);
    const roots = { appRoot, workspaceRoot: null };
    const kit = kitOf(roots);
    expect(kit.toolRequires).toEqual({ platform: ["win32", "linux", "darwin"], python: ["json"] });
    // The older pack-dependency list stays an array and is not confused with the object.
    expect(kit.requires).toEqual([]);
    const convert = actionOf(roots, "convert");
    expect(convert.requires).toEqual({
      platform: ["win32", "linux", "darwin"],
      python: ["json"],
      bins: [{ bin: "friday-no-such-bin-xyz", catalogId: "qpdf" }],
    });
    expect(convert.phrases).toEqual(["convert this", "ise convert karo", "इसे बदलो", "7"]);
    // Limits are clamped and inherit the toolkit's.
    expect(convert.limits).toEqual({ timeoutMs: 30 * 60_000, maxOutputChars: 1000 });
    expect(actionOf(roots, "weather")).toMatchObject({
      network: true,
      private: false,
      limits: { timeoutMs: 30_000 },
    });
    const pass = actionOf(roots, "passphrase");
    expect(pass.private).toBe(true);
    expect(pass.requires).toEqual({
      platform: [OTHER_OS],
      python: ["json"],
      secrets: ["datamuse.key"],
    });
    // Only real parameters can be marked secret; an action without the key has none.
    expect(actionOf(roots, "unlock").secretParams).toEqual(["password"]);
    expect(actionOf(roots, "weather").secretParams).toEqual([]);
    expect(tools.resolveAction(roots, "tools/knowledge/health-kit#unlock", {})).toMatchObject({
      secretParams: ["password"],
    });
    expect(capabilities.normalizeRequires(["tools/x/y"])).toBeNull();
    expect(capabilities.normalizeRequires({ network: "yes" })).toBeNull();
  });

  it("keeps the detection flags on an imported pack, never a secret it names, and still starts it off", () => {
    const workspaceRoot = temp();
    const saved = capabilities.installPack(
      { workspaceRoot },
      {
        tree: "tools",
        name: "Imported",
        category: "custom",
        entry: "index.cjs",
        code: "module.exports = { run: async () => ({ ok: true }) };",
        approvalPrompt: "FRIDAY wants to run Imported. Allow this?",
        actions: {
          go: {
            summary: "Go",
            risk: "safe",
            private: true,
            network: true,
            phrases: ["go now"],
            requires: { bins: [{ bin: "jq", catalogId: "jq (JSON)" }], secrets: ["github.token"] },
            params: strict(),
          },
        },
      },
      "tools",
    );
    expect(saved.ok).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(path.join(saved.path!, "tool.json"), "utf8"));
    expect(manifest.actions.go).toMatchObject({
      default: "off",
      private: true,
      network: true,
      phrases: ["go now"],
      requires: { bins: [{ bin: "jq", catalogId: "jq (JSON)" }] },
    });
    expect(manifest.actions.go.requires.secrets).toBeUndefined();
  });
});

describe("toolpacks:health", () => {
  it.skipIf(!PYTHON)(
    "names the missing program with its Install Manager row, and resolveAction carries the answer",
    async () => {
      const before = process.env["FRIDAY_PYTHON"];
      process.env["FRIDAY_PYTHON"] = PYTHON!;
      try {
        await healthOfTheKit();
      } finally {
        if (before === undefined) delete process.env["FRIDAY_PYTHON"];
        else process.env["FRIDAY_PYTHON"] = before;
      }
    },
  );

  async function healthOfTheKit() {
    const appRoot = temp();
    writeKit(appRoot);
    const roots = { appRoot, workspaceRoot: null };
    const items = tools
      .list(roots)
      .tools.filter((item) => item.id === "tools/knowledge/health-kit");
    const health = await runtime.healthOf(items, { force: true });
    const kit = health["tools/knowledge/health-kit"]!;
    expect(kit["ok"]).toBe(false);
    expect(kit["missing"]).toEqual([
      { bin: "friday-no-such-bin-xyz", catalogId: "qpdf", name: "qpdf" },
    ]);
    expect(kit["network"]).toBe(true);
    const actions = kit["actions"] as Record<string, Record<string, unknown>>;
    expect(actions["weather"]!["ok"]).toBe(true);
    expect(actions["passphrase"]!["platformOk"]).toBe(false);
    // A missing program never hides the action: it stays listed and switchable.
    expect(tools.list(roots).tools[0]!.actions.map((a) => a.name)).toContain("convert");
    const resolved = tools.resolveAction(roots, "tools/knowledge/health-kit#convert", {});
    expect(resolved["health"]).toMatchObject({ ok: false, missing: [{ catalogId: "qpdf" }] });
    expect(resolved).toMatchObject({ private: false, network: false });
    expect(tools.resolveAction(roots, "tools/knowledge/health-kit#passphrase", {})).toMatchObject({
      private: true,
    });
    runtime.clearCaches();
    expect(
      tools.resolveAction(roots, "tools/knowledge/health-kit#convert", {})["health"],
    ).toBeNull();
  }

  it("knows every Install Manager row a shipped toolkit may name", () => {
    for (const id of [
      "FFmpeg",
      "qpdf",
      "Pandoc",
      "yt-dlp",
      "ImageMagick",
      "aria2",
      "SQLite",
      "GitHub CLI",
    ])
      expect(runtime.catalogRow(id), id).toMatchObject({ id });
    expect(runtime.catalogRow("scrcpy")!.pkg).toBe("scrcpy (phone screen mirroring)");
  });
});

describe("main wiring", () => {
  const main = fs.readFileSync(path.join(process.cwd(), "electron/main.cjs"), "utf8");
  const preload = fs.readFileSync(path.join(process.cwd(), "electron/preload.cjs"), "utf8");
  const budget = fs.readFileSync(path.join(process.cwd(), "electron/ipc-budget-table.cjs"), "utf8");
  const slice = (from: string, to: string) => {
    const start = main.indexOf(from);
    expect(start, from).toBeGreaterThan(-1);
    return main.slice(start, main.indexOf(to, start));
  };

  it("exposes health, usage, run history, jobs and settings transfer through main, the preload and the budget", () => {
    for (const channel of [
      "toolpacks:health",
      "toolpacks:usage",
      "toolpacks:runs-clear",
      "toolpacks:jobs",
      "toolpacks:jobs-stop",
      "toolpacks:settings-export",
      "toolpacks:settings-import",
    ]) {
      expect(main, channel).toContain(`ipcMain.handle("${channel}"`);
      expect(preload, channel).toContain(`"${channel}"`);
      expect(budget, channel).toContain(`"${channel}"`);
    }
    for (const event of [
      "toolpacks:jobs-changed",
      "toolpacks:health-changed",
      "toolpacks:runs-changed",
      "installer:enqueue-request",
    ])
      expect(preload, event).toContain(`on("${event}")`);
  });

  it("clears the health answer whenever the Install Manager catalogue changes", () => {
    const send = slice("function send(channel, payload) {", "\n}\n");
    expect(send).toContain('if (channel === "installer:catalog-changed") clearToolkitHealth();');
    const clear = slice("function clearToolkitHealth()", "\n}\n");
    expect(clear).toContain("toolkitRuntime.clearCaches()");
    expect(clear).toContain('"toolpacks:health-changed"');
  });

  it("asks the Install Manager for a missing program and never installs it from main", () => {
    const ask = slice("function requestToolInstall(catalogId", "\n}\n");
    expect(ask).toContain("toolkitRuntime.catalogRow(catalogId)");
    expect(ask).toContain('send("installer:enqueue-request"');
    expect(ask).not.toMatch(/tools:run|runToolJob|winget|download/);
  });

  it("lets only FRIDAY's own window clear the history or move settings files", () => {
    for (const channel of [
      "toolpacks:runs-clear",
      "toolpacks:settings-export",
      "toolpacks:settings-import",
    ])
      expect(slice(`ipcMain.handle("${channel}"`, "\n});"), channel).toContain("fromMainWindow(e)");
    expect(slice('ipcMain.handle("toolpacks:settings-import"', "\n});")).toContain(
      "fridayTools.sanitizeToolSettings",
    );
  });

  it("hands shipped toolkits the services, the call depth and the online state", () => {
    const invoke = slice("async function invokeCatalogTool(", "\n}\n");
    expect(invoke).toContain("services: await toolkitServices()");
    expect(invoke).toContain("online: isPcOnline");
    expect(invoke).toContain("depth,");
  });

  it("masks a secret parameter in the approval question and keeps a private action's error out of the journal", () => {
    const invoke = slice("async function invokeCatalogTool(", "\n}\n");
    expect(invoke).toContain("maskSecretParams(call.args, call.secretParams)");
    expect(invoke).toMatch(
      /gateToolCall\(`\$\{call\.toolkitId\}#\$\{call\.action\}`, call\.risk, asked,/,
    );
    expect(invoke).toContain("fillApprovalPrompt(call.approvalPrompt, asked)");
    expect(invoke).toContain("private: call.private");
    const resolve = slice("function resolveCatalogAction(", "\n}\n");
    expect(resolve).toContain("private: found.private === true");
    expect(resolve).toContain("secretParams:");
    const mask = slice("function maskSecretParams(", "\n}\n");
    expect(mask).not.toContain("console");
  });
});
