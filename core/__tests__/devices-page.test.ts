// @vitest-environment jsdom
/**
 * Devices, pressed like the owner presses it: each button reaches the kernel's own door for that device, says how it
 * went, and what cuts a phone off asks first.
 */
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { DevicesPage } from "../../src/components/friday/devices/DevicesPage";
// Loaded with the first question in the app; here before the tests, so none waits for it.
import "../../src/components/friday/OwnerQuestionDialog";
import { OwnerQuestionHost } from "../../src/components/friday/OwnerQuestionHost";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { byLabel, click, mountInRouter, settle, visibleNames } from "./helpers/dom-mount";

function desktop() {
  const calls: [string, unknown][] = [];
  const state = {
    fail: "" as string,
    phones: [{ id: "p1", name: "My Pixel", pairedAt: 1, lastSeen: Date.now() }],
    url: "http://192.168.1.5:8765/companion" as string | null,
    remote: { enabled: false, available: true, url: null as string | null, detail: "Ready." },
  };
  const tools: Record<string, unknown> = {
    "android.list": {
      devices: [
        { serial: "A1", state: "device", model: "Pixel", authorized: true, hint: "" },
        {
          serial: "B2",
          state: "unauthorized",
          model: "Galaxy",
          authorized: false,
          hint: "Allow it on the phone",
        },
      ],
    },
    "bluetooth.list": {
      devices: [
        { address: "11", name: "Headset", connected: true, kind: "audio" },
        { address: "22", name: "Keyboard", connected: false, kind: "input" },
        { address: "33", name: "Mystery", connected: null, kind: "" },
      ],
    },
    "bluetooth.scan": {
      devices: [{ address: "44", name: "Speaker", connected: false, kind: "audio" }],
    },
    "network.discover": {
      mdns: [{ name: "Printer", address: "10.0.0.2", kind: "mdns" }],
      dlna: [{ name: "TV", address: "10.0.0.3", kind: "dlna", controlUrl: "http://10.0.0.3/c" }],
    },
  };
  const friday = {
    isDesktop: true,
    kernel: async (method: string, params: { name?: string; args?: unknown; id?: string } = {}) => {
      if (method === "tool.exec") {
        calls.push([params.name!, params.args]);
        if (state.fail === params.name) return { ok: false, error: "It is asleep." };
        return tools[params.name!] ?? { ok: true };
      }
      calls.push([method, params]);
      if (method === "companion.status")
        return { enabled: true, url: state.url, ip: "", port: 1, phones: state.phones };
      if (method === "companion.pair") return { code: "482913", expiresAt: Date.now() + 60_000 };
      if (method === "companion.revoke") state.phones = [];
      return { ok: true };
    },
    companionRemote: async () => state.remote,
    setCompanionRemote: async (on: boolean) => {
      calls.push(["remote", on]);
      return (state.remote = { ...state.remote, enabled: on, url: "https://pc.ts.net" });
    },
    setCompanionEnabled: async (on: boolean) => {
      calls.push(["companion", on]);
      return { enabled: on };
    },
  };
  Object.assign(window, { friday });
  return {
    state,
    calls,
    last: (name: string) => calls.filter((call) => call[0] === name).at(-1)?.[1],
  };
}

let page: Awaited<ReturnType<typeof mountInRouter>>;
const wait = async () => {
  await settle(4);
  await act(async () => {
    await new Promise((next) => setTimeout(next, 30));
  });
  await settle(4);
};
const open = async (section: string) => {
  page = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(DevicesPage),
      createElement(OwnerQuestionHost),
    ),
    `/devices?section=${section}`,
  );
  await wait();
};
const button = (name: string, within: ParentNode = document.body) =>
  Array.from(within.querySelectorAll<HTMLElement>("button")).find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === name,
  );
const press = async (name: string, within?: ParentNode) => {
  const node = button(name, within);
  expect(node, name).toBeTruthy();
  expect(node!.hasAttribute("disabled"), `“${name}” is disabled`).toBe(false);
  await click(node);
  await wait();
};
const type = async (label: string, value: string) => {
  const field = byLabel(document.body, label) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

afterEach(async () => {
  await page.unmount();
  document.body.innerHTML = "";
  delete (window as { friday?: unknown }).friday;
  vi.restoreAllMocks();
});

it("opens an app and the screen of the phone that is meant, and says which phone waits for a yes", async () => {
  const { last } = desktop();
  await open("phone");
  expect(visibleNames(document.body)).toContain("Galaxy: Allow it on the phone");
  expect(button("Open")!.hasAttribute("disabled")).toBe(true);
  await type("App to open on Pixel", "Maps");
  await press("Open");
  expect(last("android.open_app")).toEqual({ app: "Maps", serial: "A1" });
  await press("Mirror screen");
  expect(last("android.mirror")).toEqual({ serial: "A1" });
});

it("tells connected, paired and not known apart, scans, and has media keys with names", async () => {
  const { last } = desktop();
  await open("bluetooth");
  const row = (name: string) =>
    Array.from(document.querySelectorAll("tr")).find((tr) => tr.textContent!.includes(name))!
      .textContent!;
  expect(row("Headset")).toContain("connected");
  expect(row("Keyboard")).toContain("paired");
  expect(row("Mystery")).toContain("not known");
  await press("Scan nearby");
  expect(row("Speaker")).toContain("44");
  for (const [label, command] of [
    ["Previous", "previous"],
    ["Play", "play"],
    ["Pause", "pause"],
    ["Next", "next"],
  ]) {
    await press(label!);
    expect(last("bluetooth.media")).toEqual({ command });
  }
});

it("finds what is on the network and casts only a real address", async () => {
  const { state, last } = desktop();
  const said = vi.spyOn(toast, "error");
  await open("wifi");
  await press("Discover devices");
  expect(button("Cast to TV")!.hasAttribute("disabled")).toBe(true);
  await type("Media URL to cast", "http://media.test/a.mp4");
  await press("Cast to TV");
  expect(last("network.cast")).toEqual({
    controlUrl: "http://10.0.0.3/c",
    mediaUrl: "http://media.test/a.mp4",
  });
  state.fail = "network.cast";
  await press("Cast to TV");
  expect(said).toHaveBeenCalledWith("It is asleep.");
});

it("keeps what he switched when a look that began before it answers after it", async () => {
  desktop();
  const api = (window as unknown as { friday: { companionRemote: () => Promise<unknown> } }).friday;
  const before = await api.companionRemote();
  const late: (() => void)[] = [];
  let reads = 0;
  // The first look answers; each later one still holds what was true before the switch.
  api.companionRemote = () =>
    (reads += 1) === 1
      ? Promise.resolve(before)
      : new Promise((resolve) => late.push(() => resolve(before)));
  await open("companion");
  await vi.waitFor(() => expect(late.length).toBeGreaterThan(0), { timeout: 20_000 });
  await click(
    byLabel(document.body, "Also reach FRIDAY off this network (private device network)"),
  );
  await wait();
  await act(async () => late.forEach((answer) => answer()));
  await wait();
  expect(document.body.textContent).toContain("Tailscale URL: https://pc.ts.net");
}, 30_000);

it("pairs a phone, switches the way from outside, and unpairs after a question", async () => {
  const { calls, last } = desktop();
  await open("companion");
  await press("New pairing code");
  expect(document.body.textContent).toContain("482913");
  await click(
    byLabel(document.body, "Also reach FRIDAY off this network (private device network)"),
  );
  await wait();
  expect(last("remote")).toBe(true);
  expect(document.body.textContent).toContain("Tailscale URL: https://pc.ts.net");
  await press("Revoke My Pixel");
  expect(calls.some((call) => call[0] === "companion.revoke")).toBe(false);
  // The question's dialog is loaded with the first question.
  await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
  await press("Revoke", document.querySelector('[role="alertdialog"]')!);
  expect(last("companion.revoke")).toEqual({ id: "p1" });
  expect(document.body.textContent).toContain("No phone paired yet.");
});

it("turns the companion on where it is missed", async () => {
  const { state, last } = desktop();
  state.url = null;
  await open("companion");
  expect(button("New pairing code")!.hasAttribute("disabled")).toBe(true);
  await press("Turn it on");
  expect(last("companion")).toBe(true);
  expect(document.body.textContent).toContain("Restart FRIDAY to open the address.");
});
