// @vitest-environment jsdom
/** The Sandbox page pressed like the owner presses it: real projects, real files, real commands on a throwaway folder. */
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import "../../src/components/friday/OwnerQuestionDialog";
import { OwnerQuestionHost } from "../../src/components/friday/OwnerQuestionHost";
import { SandboxPage } from "../../src/components/friday/sandbox/SandboxPage";
import {
  engineState,
  plainReason,
  plainWarning,
  presetsFor,
} from "../../src/components/friday/sandbox/sandbox-model";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { brain } from "../../src/lib/friday/brain-engine";
import { runSandboxLab, sandboxSnapshot } from "../../src/lib/friday/sandbox-awareness";
import type { SandboxEngine } from "../../src/lib/friday/sandbox-lab";
import { mountInRouter } from "./helpers/dom-mount";
import {
  button,
  names,
  press,
  tab,
  type,
  until,
  wait,
  workshopDesktop,
} from "./helpers/workshop-desktop";

let desk: ReturnType<typeof workshopDesktop>;
let page: Awaited<ReturnType<typeof mountInRouter>>;
const said: string[] = [];
const project = (name: string) => path.join(desk.root, "sandbox", "projects", name);
const open = async (at = "/sandbox") => {
  page = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(SandboxPage),
      createElement(OwnerQuestionHost),
    ),
    at,
  );
  await wait();
};

beforeEach(() => {
  desk = workshopDesktop();
  said.length = 0;
  for (const level of ["success", "error", "info", "warning"] as const)
    vi.spyOn(toast, level).mockImplementation((text) => (said.push(String(text)), 1));
});
afterEach(async () => {
  await page.unmount();
  desk.close();
  vi.restoreAllMocks();
});

it("makes a project, edits and saves a file, makes and deletes one, and deletes the project after a question", async () => {
  await open();
  expect(names()).toContain("No sandbox project yet");
  expect(button("Create")!.disabled).toBe(true);
  await type("Name of the new project", "First try");
  await press("Create");
  await until(() => expect(button("package.json")).toBeTruthy());
  await press("package.json");
  await until(() => expect(button("Save")).toBeTruthy());
  await type("Text of package.json", "{}");
  await press("README.md");
  await press("●package.json");
  await press("Save");
  await until(() => expect(said).toContain("Saved package.json"));
  expect(fs.readFileSync(path.join(project("first-try"), "package.json"), "utf8")).toBe("{}");

  await press("New file");
  const field = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  field.setAttribute("aria-label", "the path");
  await type("the path", "../outside.txt");
  await press("Create");
  expect(document.body.textContent).toContain("Use a path inside the project.");
  await type("the path", "src/one.js");
  await press("Create");
  await until(() =>
    expect(fs.existsSync(path.join(project("first-try"), "src/one.js"))).toBe(true),
  );
  await press("Delete src/one.js");
  await press("Cancel");
  expect(fs.existsSync(path.join(project("first-try"), "src/one.js"))).toBe(true);
  await press("Delete src/one.js");
  await press("Delete");
  await until(() =>
    expect(fs.existsSync(path.join(project("first-try"), "src/one.js"))).toBe(false),
  );

  await press("Open folder");
  expect(desk.state.opened.at(-1)).toBe(project("first-try"));
  await press("Delete First try");
  await press("Delete");
  await until(() => expect(names()).toContain("No sandbox project yet"));
  expect(fs.existsSync(project("first-try"))).toBe(false);
}, 60_000);

it("runs a command and the checks, keeps the output per project, and stops a run", async () => {
  await open();
  await type("Name of the new project", "Runner");
  await press("Create");
  await tab("Run");
  await until(() => expect(button("Run tests")).toBeTruthy());
  expect(button("Cargo check")).toBeUndefined();
  await type("Command to run", 'node -e "console.log(40+2)"');
  await press("Run");
  const out = () => document.querySelector('[aria-label="Output"]')!.textContent!;
  await until(() => expect(out()).toContain("[exit 0"));
  expect(out()).toMatch(/^\$ node -e .*\n42/);
  expect(document.body.textContent).toContain("finished");
  expect(sandboxSnapshot()).toMatchObject({ lastExitOk: true, lastExitCode: 0, running: false });

  await press("Run checks");
  await until(() =>
    expect(document.querySelector('[aria-label="Checks"]')?.textContent).toMatch(/: ok$/),
  );

  await type("Command to run", 'node -e "setInterval(()=>console.log(1),50)"');
  await press("Run");
  await until(() => expect(out()).toContain("1\n1"));
  await tab("Logs");
  await tab("Run");
  await press("Stop");
  await until(() => expect(button("Run")).toBeTruthy());
  expect(document.body.textContent).toContain("stopped");

  const send = vi
    .spyOn(brain, "send")
    .mockReturnValue({ accepted: true, runId: "r" } as ReturnType<typeof brain.send>);
  await press("Ask about errors");
  expect(send.mock.calls[0]![0]).toBe("find the errors in the sandbox");
  expect(send.mock.calls[0]![1]).toMatchObject({ promptOrigin: "typed" });
  expect(String((send.mock.calls[0]![1] as { extra: string }).extra)).toContain("last exit: ");
}, 90_000);

it("applies approved files after a yes, hands them to the Hub, and rolls them back", async () => {
  await open();
  await type("Name of the new project", "Up");
  await press("Create");
  await until(() => expect(button("README.md")).toBeTruthy());
  await tab("Proposed changes");
  expect(button("Approve & apply")!.disabled).toBe(true);
  await press("Compare");
  await until(() =>
    expect(document.querySelector('[aria-label="Approve README.md"]')).toBeTruthy(),
  );
  document.querySelector<HTMLInputElement>('[aria-label="Approve README.md"]')!.click();
  await wait();
  await press("Approve & apply (1)");
  expect(fs.readFileSync(path.join(desk.source, "README.md"), "utf8")).toBe("FRIDAY\n");
  await press("Apply");
  await until(() => expect(said.join()).toContain("Applied and verified"));
  expect(fs.readFileSync(path.join(desk.source, "README.md"), "utf8")).not.toBe("FRIDAY\n");

  await tab("History");
  await press("To Friday Hub");
  await until(() => expect(desk.called("devQueueChangeSet")).toHaveLength(1));
  expect(desk.called("devQueueChangeSet")[0]!.args[0]).toMatchObject({
    origin: "sandbox",
    files: ["README.md"],
  });
  await press("Rollback");
  await press("Roll back");
  await until(() =>
    expect(fs.readFileSync(path.join(desk.source, "README.md"), "utf8")).toBe("FRIDAY\n"),
  );
  await until(() => expect(button("Rollback")!.disabled).toBe(true));
}, 60_000);

it("says which check failed when an upgrade was rolled back by itself", async () => {
  desk.state.regression = {
    ok: false,
    checks: [{ id: "t", label: "Typecheck", ok: false, detail: "" }],
  };
  const error = vi.mocked(toast.error);
  await open();
  await type("Name of the new project", "Bad");
  await press("Create");
  await until(() => expect(button("README.md")).toBeTruthy());
  await tab("Proposed changes");
  await press("Compare");
  await until(() => expect(button("Select all (3)")).toBeTruthy());
  await press("Select all (3)");
  await press("Approve & apply (3)");
  await press("Apply");
  await until(() => expect(error).toHaveBeenCalled());
  expect(error.mock.calls.at(-1)).toEqual([
    "A check failed, so the changes were rolled back.",
    { description: "Failed: Typecheck" },
  ]);
}, 60_000);

it("shows engines and programs in plain words, installs one, and Back returns to the tab before", async () => {
  const engine = (over: Partial<SandboxEngine>): SandboxEngine =>
    ({
      id: "x",
      label: "X",
      kind: "container",
      isolation: "container",
      summary: "s",
      sources: ["x.org"],
      installed: false,
      ready: false,
      version: null,
      detail: "",
      launchOnly: false,
      ...over,
    }) as SandboxEngine;
  desk.state.engines = [
    engine({
      id: "docker",
      label: "Docker",
      installed: true,
      canStartService: true,
      detail: "installed but not running: failed to connect to the docker API",
    }),
    engine({ id: "podman", label: "Podman", detail: "spawn podman ENOENT" }),
    engine({ id: "windows-sandbox", label: "Windows Sandbox", needsElevation: true }),
  ];
  await open("/sandbox?section=isolation");
  await until(() => expect(document.body.textContent).toContain("Docker"));
  expect(document.body.textContent).not.toMatch(/ENOENT|Tried:/);
  await press("Start service");
  await until(() => expect(said).toContain("Docker started."));
  const install = [...document.querySelectorAll("li")].find((li) =>
    li.textContent!.includes("Windows Sandbox"),
  )!;
  [...install.querySelectorAll("button")].find((b) => b.textContent!.includes("Install"))!.click();
  await wait();
  expect(document.body.textContent).toContain("Turn on Windows Sandbox?");
  await press("Cancel");
  expect(desk.called("sandboxInstallEngine")).toHaveLength(0);

  await tab("Runtimes");
  await until(() => expect(button("Install Go")).toBeTruthy());
  expect(document.body.textContent).toContain("optional dev tool");
  await press("Install Go");
  await until(() => expect(said).toContain("Go is installed and verified."));
}, 60_000);

it("FRIDAY's own sandbox run works when the page is closed, and not only while it was never opened", async () => {
  await open();
  await type("Name of the new project", "Later");
  await press("Create");
  await until(() => expect(sandboxSnapshot().projectName).toBe("Later"));
  await page.unmount();
  const result = await runSandboxLab('node -e "console.log(7)"');
  expect(result).toMatchObject({ ok: true });
  expect(result.output).toContain("7");
  await open();
}, 60_000);

it("offers the commands that fit the files, and turns program errors into words", () => {
  const files = (...paths: string[]) => paths.map((name) => ({ path: name, dir: false }));
  const ids = (list: { id: string }[]) => list.map((row) => row.id);
  expect(ids(presetsFor(files("go.mod", "main.go")).fit)).toEqual(["gotest", "govet"]);
  expect(ids(presetsFor(files("package.json")).fit)).toContain("test");
  const { fit, more } = presetsFor(files("README.md"));
  expect(fit).toEqual([]);
  expect(more.length).toBeGreaterThan(20);
  expect(plainReason("spawn podman ENOENT")).toBe("Not installed");
  expect(plainReason("Go 1.25")).toBe("Go 1.25");
  expect(plainWarning("No OS isolation engine is available. Tried: x: spawn x ENOENT")).toMatch(
    /^No engine that keeps/,
  );
  expect(
    engineState({ eligible: false, excludedReason: "Windows Home" } as SandboxEngine),
  ).toMatchObject({
    word: "Not for this PC",
    says: "Windows Home",
  });
});
