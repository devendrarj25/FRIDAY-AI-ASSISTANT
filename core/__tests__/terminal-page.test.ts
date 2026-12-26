// @vitest-environment jsdom
/**
 * The Terminal page, driven by its own buttons: a typed line and its order in the console, the question above it, the
 * ready and saved commands, what ran, the shells, and the page's states.
 */
import { createElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalPage } from "../../src/components/friday/terminal/TerminalPage";
import { brain } from "../../src/lib/friday/brain-engine";
import { ops } from "../../src/lib/friday/ops-engine";
import {
  READY_COMMANDS,
  asksFirst,
  blanksOf,
  consoleLine,
  restoreTerminalCommands,
  savedCommands,
  savedTerminalCommands,
  shellFor,
} from "../../src/lib/friday/terminal-commands";
import { classifyConsoleInput } from "../../src/lib/friday/terminal-command";
import { byLabel, clearBridge, click, settle } from "./helpers/dom-mount";
import {
  button,
  dialog,
  fill,
  hearToasts,
  openPage,
  preparePage,
  textOf,
  until,
} from "./helpers/press-page";

const SHELLS = [
  { id: "cmd", label: "Command Prompt", bin: "cmd.exe", available: true, default: true },
  { id: "powershell", label: "PowerShell", bin: "powershell.exe", available: true },
  { id: "pwsh", label: "PowerShell 7", bin: "pwsh", available: false, reason: "not installed" },
];
type Out = { runId: string; phase: string; kind?: string; text?: string };
let output: (event: Out) => void = () => undefined;
let calls: Record<string, ReturnType<typeof vi.fn>>;
let said: string[];
let view: { unmount: () => Promise<void> };

function bridge() {
  calls = {
    // The answer comes back before the last line and the end of the output, as it can in the app.
    terminalExec: vi.fn(async (o: { runId: string; command: string }) => {
      setTimeout(() => {
        output({ runId: o.runId, phase: "output", kind: "out", text: `did ${o.command}` });
        output({ runId: o.runId, phase: "done" });
      }, 15);
      return o.command.includes("bad")
        ? { ok: false, code: 3, runId: o.runId, ms: 5 }
        : { ok: true, code: 0, runId: o.runId, ms: 5 };
    }),
    terminalRoot: vi.fn(async () => ({ root: "C:/f" })),
    terminalShells: vi.fn(async () => SHELLS),
    terminalCd: vi.fn(async (_cwd: string, to: string) => ({
      ok: true,
      cwd: to ? `C:/f/${to}` : "C:/f",
    })),
  };
  const known: Record<string, unknown> = {
    isDesktop: true,
    memoryVault: undefined,
    onTerminalOutput: (cb: typeof output) => {
      output = cb;
      return () => undefined;
    },
    ...calls,
  };
  (window as unknown as { friday?: unknown }).friday = new Proxy(known, {
    get: (target, key) => {
      if (typeof key !== "string") return undefined;
      if (key in target) return target[key];
      return /^on[A-Z]/.test(key) ? () => () => undefined : async () => null;
    },
    has: () => true,
  });
}

const text = () => textOf(document.body);
const press = async (name: string | RegExp, root?: ParentNode) => {
  const found = button(name, root);
  if (!found) throw new Error(`no button ${String(name)}`);
  await click(found);
  await settle(5);
};
const tab = async (key: string) => {
  await click(document.getElementById(`terminal-tab-${key}`));
  await settle(5);
};
const lines = () => [...byLabel(document, "Console output")!.children].map((line) => textOf(line));
const type = async (line: string) => {
  await fill(byLabel(document, "Command"), line);
  await press("Run");
};
const open = async (search = "") => {
  const store = ops as unknown as { state: object; rootReady: boolean };
  store.rootReady = false;
  store.state = {
    ...store.state,
    terminal: [],
    history: [],
    runs: [],
    pendingCommand: null,
    runningCommand: null,
    shells: [],
    shell: "cmd",
    cwd: "C:/f",
  };
  view = await openPage(createElement(TerminalPage), `/terminal${search}`);
  await settle(5);
};

beforeAll(preparePage);
beforeEach(() => {
  bridge();
  said = hearToasts();
});
afterEach(async () => {
  await view?.unmount();
  vi.restoreAllMocks();
  clearBridge();
  for (const row of savedCommands.get()) savedCommands.remove(row.id);
});

describe("ready commands", () => {
  it("each has its own id, reaches the shell as a command, and needs no double quote in PowerShell", () => {
    expect(new Set(READY_COMMANDS.map((one) => one.id)).size).toBe(READY_COMMANDS.length);
    for (const one of READY_COMMANDS) {
      expect(classifyConsoleInput(consoleLine(one.command)), one.id).toEqual({
        kind: "shell",
        text: one.command,
      });
      // Windows takes a PowerShell line inside one pair of double quotes (electron/terminal.cjs).
      if (one.shell === "powershell") expect(one.command, one.id).not.toContain('"');
    }
  });

  it("knows what a line still needs, what asks first, and which shell of this PC runs it", () => {
    expect(blanksOf("Test-NetConnection <site> -Port 443")).toEqual(["site"]);
    expect(blanksOf("git status")).toEqual([]);
    expect(asksFirst("git status")).toBe(false);
    expect(asksFirst("taskkill /pid 4")).toBe(true);
    expect(shellFor("powershell", SHELLS, "cmd")).toEqual({ shell: "powershell" });
    expect(shellFor("any", SHELLS, "powershell")).toEqual({ shell: "powershell" });
    expect(shellFor("unix", SHELLS, "cmd")).toEqual({
      missing: "Git Bash or WSL is not on this PC",
    });
  });

  it("keeps the owner's own lines, never one with a key, and carries them in the backup", () => {
    const secret = ["set API", "_KEY=", "sk", "-live", "-0123456789abcdef0123"].join("");
    expect(savedCommands.save({ label: "k", command: secret, shell: "cmd" })).toMatchObject({
      ok: false,
    });
    expect(savedCommands.save({ label: "", command: "dir", shell: "cmd" }).ok).toBe(false);
    expect(savedCommands.save({ label: "Files", command: "dir", shell: "cmd" }).ok).toBe(true);
    expect(savedCommands.save({ label: "Again", command: "dir", shell: "cmd" })).toEqual({
      ok: false,
      error: 'It is already saved as "Files".',
    });
    const file = JSON.parse(JSON.stringify(savedTerminalCommands())) as unknown;
    const gone = savedCommands.remove(savedCommands.get()[0]!.id)!;
    expect(restoreTerminalCommands(file)).toBe(1);
    expect(restoreTerminalCommands(file)).toBe(0);
    expect(restoreTerminalCommands({ saved: [null, 4, { command: secret }] })).toBe(0);
    savedCommands.putBack(gone);
    expect(savedCommands.get()).toHaveLength(1);
  });
});

describe("the Terminal page", () => {
  it("runs a typed line; its output stands before the exit line, and the run is in History", async () => {
    await open();
    await type("git status");
    await until(() => lines().some((line) => line.startsWith("exit 0")), "the end");
    expect(lines()).toEqual(["> git status", "did git status", "exit 0 · 5ms"]);
    await tab("history");
    expect(text()).toContain("worked");
    await press("Run again: git status");
    await until(() => calls["terminalExec"]!.mock.calls.length === 2, "the second run");
  });

  it("asks nothing for its own built-ins, and moves without a question", async () => {
    await open();
    await type("cd logs");
    await settle(4);
    expect(ops.getSnapshot()).toMatchObject({ pendingCommand: null, cwd: "C:/f/logs" });
    await press("Home");
    expect(ops.getSnapshot().cwd).toBe("C:/f");
  });

  it("puts the question on top of every section; a no runs nothing, a yes runs it once", async () => {
    await open();
    await type("mkdir x");
    expect(text()).toContain("Pending approval");
    const card = button("Allow once")!;
    const console_ = byLabel(document, "Console output")!;
    expect(card.compareDocumentPosition(console_) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // A second one never takes the place of the first without an answer.
    await type("mkdir y");
    expect(ops.getSnapshot().pendingCommand?.command).toBe("mkdir x");
    await tab("shells");
    await press("Deny");
    expect(calls["terminalExec"]).not.toHaveBeenCalled();
    await tab("console");
    await type("mkdir x");
    await press("Allow once");
    expect(calls["terminalExec"]).toHaveBeenCalledTimes(1);
    expect(calls["terminalExec"]!.mock.calls[0]![0]).toMatchObject({ origin: "owner" });
  });

  it("runs a ready command in the shell it needs, and waits for the words it misses", async () => {
    await open("?section=commands");
    await press(/^Show all .* of Network/);
    expect(button("Run: Can this PC reach a site?")!.disabled).toBe(true);
    await press("Put in the console: Can this PC reach a site?");
    expect((byLabel(document, "Command") as HTMLInputElement).value).toBe(
      "!Test-NetConnection <site> -Port 443",
    );
    expect(ops.getSnapshot().shell).toBe("powershell");
    await tab("commands");
    await press("Run: PC in short");
    await press("Allow once");
    expect(calls["terminalExec"]!.mock.calls[0]![0]).toMatchObject({ shell: "powershell" });
  });

  it("saves the line under a name, changes it, removes it and puts it back", async () => {
    await open();
    await fill(byLabel(document, "Command"), "ipconfig");
    await press("Save");
    await fill(dialog()!.querySelector("input"), "My addresses");
    await press("Save", dialog()!);
    expect(savedCommands.get()[0]).toMatchObject({ label: "My addresses", command: "ipconfig" });
    await tab("commands");
    await press("Change: My addresses");
    await fill(dialog()!.querySelector("input"), "ipconfig /all");
    await press("Next", dialog()!);
    await press("Save", dialog()!);
    expect(savedCommands.get()[0]!.command).toBe("ipconfig /all");
    await press("Remove: My addresses");
    expect(savedCommands.get()).toEqual([]);
    expect(said.at(-1)).toContain('"My addresses" is removed');
  });

  it("asks why a command failed, with the command and its exit code", async () => {
    await open();
    await type("git bad");
    await press("Allow once").catch(() => undefined);
    await until(() => ops.getSnapshot().runs.length === 1, "the run");
    await tab("history");
    await press("Failed (1)");
    const send = vi.spyOn(brain, "send").mockReturnValue({ accepted: true, runId: "r" } as never);
    await press("Ask why it failed: git bad");
    expect(send).toHaveBeenCalledWith(
      expect.stringMatching(/^Why did that fail in the terminal\? git bad .*exit 3/),
      expect.objectContaining({ promptOrigin: "typed" }),
    );
    expect(button("Close")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("switches the shell, and says so when the terminal cannot start, with a Retry that works", async () => {
    await open("?section=shells");
    await press("Use PowerShell");
    expect(ops.getSnapshot().shell).toBe("powershell");
    expect(button("Install PowerShell 7")).not.toBeNull();
    await view.unmount();
    calls["terminalShells"]!.mockRejectedValueOnce(new Error("no answer"));
    await open();
    await until(() => text().includes("The terminal could not start"), "the error");
    await press("Retry");
    await until(() => !text().includes("The terminal could not start"), "the start");
    expect(ops.getSnapshot().shells).toHaveLength(3);
  });

  it("in a browser it says that this is only a preview", async () => {
    clearBridge();
    await open();
    expect(text()).toContain("This is only a preview of the terminal");
  });
});
