// @vitest-environment jsdom
/**
 * "MCP servers FRIDAY uses" on the Connectors page, with a fake bridge: a server is removed only after a yes, one row
 * works at a time, the keyboard keeps its place after a change, and the panel follows the main process by itself.
 */
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { McpServersPanel } from "../../src/components/friday/McpServersPanel";
import type { McpPendingTool, McpServer } from "../../src/lib/friday/connectors";
import { byLabel, click, mount, settle } from "./helpers/dom-mount";

const server = (id: string, name: string, extra: Partial<McpServer> = {}): McpServer => ({
  id,
  name,
  transport: "stdio",
  command: "node",
  args: [],
  cwd: "",
  url: "",
  envNames: [],
  envValues: [],
  stateful: false,
  enabled: true,
  autostart: false,
  source: "custom",
  startupTimeoutMs: 20_000,
  running: true,
  catalog: null,
  ...extra,
});
const waitingTool = (tool: string): McpPendingTool => ({
  serverId: "files",
  serverName: "Project files",
  tool,
  label: tool,
  title: "",
  kind: "changed",
  risk: "safe",
  changed: { description: true, inputs: false, hints: false },
  before: "Old words",
  description: "New words",
  inputs: "",
  answer: "",
  hints: "",
  cut: false,
  warnings: [],
  seen: `seen-${tool}`,
});

function bridge() {
  const state = {
    servers: [server("files", "Project files"), server("notes", "Notes", { running: false })],
    waiting: [waitingTool("read_file"), waitingTool("write_file")],
    changed: () => undefined as void,
    release: () => undefined as void,
  };
  const removeMcpServer = vi.fn(async (id: string) => {
    state.servers = state.servers.filter((s) => s.id !== id);
    return { ok: true };
  });
  const known: Record<string, unknown> = {
    isDesktop: true,
    listMcpServers: async () => ({ ok: true, servers: state.servers }),
    pendingMcpTools: async () => ({ ok: true, tools: state.waiting, total: state.waiting.length }),
    removeMcpServer,
    approveMcpTool: (_server: string, tool: string) =>
      new Promise((done) => {
        state.release = () => {
          state.waiting = state.waiting.filter((row) => row.tool !== tool);
          done({ ok: true });
        };
      }),
    onConnectorsChanged: (cb: () => void) => {
      state.changed = cb;
      return () => undefined;
    },
  };
  (window as unknown as { friday?: unknown }).friday = known;
  return { state, removeMcpServer };
}

/** Timers of the panel (its first read and the focus) run between two settles. */
const wait = async () => {
  await settle(4);
  await act(async () => {
    await new Promise((next) => setTimeout(next, 30));
  });
  await settle(4);
};
const ask = () => document.querySelector('[role="alertdialog"]');
const press = async (label: string) => {
  const node = byLabel(document.body, label);
  node?.focus();
  await click(node);
  await wait();
};

afterEach(() => {
  document.body.innerHTML = "";
  delete (window as unknown as { friday?: unknown }).friday;
});

it("removes a server only after the yes", async () => {
  const { removeMcpServer } = bridge();
  const view = await mount(createElement(McpServersPanel));
  await wait();
  await press("Remove Notes");
  expect(ask()?.textContent).toContain("Remove Notes?");
  expect(ask()?.textContent).toContain("saved keys");
  const answer = (text: string) =>
    Array.from(ask()?.querySelectorAll("button") ?? []).find((b) => b.textContent === text);
  await click(answer("Cancel"));
  await wait();
  expect(removeMcpServer).not.toHaveBeenCalled();
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(byLabel(document.body, "Remove Notes")),
  );
  await press("Remove Notes");
  await click(answer("Remove"));
  await wait();
  expect(removeMcpServer).toHaveBeenCalledExactlyOnceWith("notes");
  expect(byLabel(document.body, "Remove Notes")).toBeNull();
  // Its button is gone, so the keyboard goes on inside the panel.
  expect(view.container.contains(document.activeElement)).toBe(true);
  await view.unmount();
});

it("shows only the row that works as working, then moves on to the next waiting tool", async () => {
  const { state } = bridge();
  const view = await mount(createElement(McpServersPanel));
  await wait();
  await press("Approve read_file of Project files");
  expect(document.querySelectorAll(".animate-spin")).toHaveLength(1);
  const pressed = byLabel(document.body, "Approve read_file of Project files");
  expect(pressed?.querySelector(".animate-spin")).not.toBeNull();
  expect(
    byLabel(document.body, "Read the tools of Project files again")?.hasAttribute("disabled"),
  ).toBe(true);
  state.release();
  await wait();
  expect(pressed?.isConnected).toBe(false);
  expect(document.querySelector(".animate-spin")).toBeNull();
  // The focus moves in a timer of its own, a moment after the row is gone.
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(
      byLabel(document.body, "Approve write_file of Project files"),
    ),
  );
  await view.unmount();
});

it("follows a change made elsewhere without a reload", async () => {
  const { state } = bridge();
  const view = await mount(createElement(McpServersPanel));
  await wait();
  expect(view.container.textContent).toContain("Waiting for you (2)");
  state.servers = [...state.servers, server("tracker", "Issue tracker")];
  state.waiting = [];
  await act(async () => state.changed());
  await wait();
  expect(view.container.textContent).toContain("Issue tracker");
  expect(view.container.textContent).toContain("Nothing waiting");
  await view.unmount();
});
