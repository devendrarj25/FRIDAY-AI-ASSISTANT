// @vitest-environment jsdom
/** Friday Hub pressed like the owner presses it: real packages, a real git checkout, GitHub answered by the test. */
import fs from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import "../../src/components/friday/OwnerQuestionDialog";
import { HubPage } from "../../src/components/friday/hub/HubPage";
import { OwnerQuestionHost } from "../../src/components/friday/OwnerQuestionHost";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { healthOf, hub } from "../../src/lib/friday/hub-engine";
import { mountInRouter } from "./helpers/dom-mount";
import {
  SKILL_FILES,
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
const open = async (at = "/hub") => {
  page = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(HubPage),
      createElement(OwnerQuestionHost),
    ),
    at,
  );
  await wait();
};
const text = () => document.body.textContent ?? "";
const placed = () => path.join(desk.root, "skills/custom/word-tally/skill.json");

beforeEach(() => {
  desk = workshopDesktop();
  said.length = 0;
  for (const level of ["success", "error", "info", "warning", "message"] as const)
    vi.spyOn(toast, level).mockImplementation((words, more) => {
      const detail = (more as { description?: unknown } | undefined)?.description;
      said.push([words, detail].filter(Boolean).join(": "));
      return 1;
    });
});
afterEach(async () => {
  await page.unmount();
  for (const row of hub.getSnapshot().resources) await hub.remove(row.id);
  desk.close();
  vi.restoreAllMocks();
});

it("brings a folder in, looks inside, keeps a typed change, installs it into its real place, switches and removes it", async () => {
  desk.state.picked = desk.folder("word-tally", SKILL_FILES);
  await open();
  await press("Folder");
  await until(() => expect(text()).toContain("waits for your yes"));
  await tab("Parts & files");
  await until(() => expect(button("index.mjs")).toBeTruthy());
  await press("index.mjs");
  await type(
    "Text of index.mjs",
    "export async function run() { return { ok: true, mine: 1 }; }\n",
  );
  await press("skill.json");
  await press("●index.mjs");
  await press("Save");
  await until(() => expect(said).toContain("Saved index.mjs"));
  await press("Analyse contents");
  await until(() =>
    expect(document.querySelector('[aria-label="Select skills/custom/word-tally"]')).toBeTruthy(),
  );
  expect(fs.existsSync(placed())).toBe(false);
  await press("Approve & install");
  await until(() =>
    expect(said.join()).toContain("word-tally is installed: Passed its own test and is on."),
  );
  expect(fs.existsSync(placed())).toBe(true);
  expect(fs.readFileSync(path.join(path.dirname(placed()), "index.mjs"), "utf8")).toContain("mine");

  await tab("Overview");
  expect(
    [...document.querySelectorAll("a")].some((a) =>
      a.getAttribute("href")?.includes("/skills?item=skills%2Fcustom%2Fword-tally"),
    ),
  ).toBe(true);
  await act(async () =>
    document.querySelector<HTMLElement>('[role="dialog"] [role="switch"]')!.click(),
  );
  await until(() => expect(desk.state.enabled["skills/custom/word-tally"]).toBe(false));
  desk.state.broken.add("skills/custom/word-tally");
  await press("Health test");
  await until(() =>
    expect(said.join()).toContain(
      "failed its test: 1 of 1 did not pass: word-tally (it threw: no)",
    ),
  );
  await press("Remove");
  await press("Remove");
  await until(() => expect(said).toContain("word-tally is removed."));
  expect(fs.existsSync(placed())).toBe(false);
}, 60_000);

it("says a wrong address, finds a package again, and shows an approval in To settle", async () => {
  desk.state.picked = desk.folder("word-tally", SKILL_FILES);
  await open();
  await type("GitHub address", "nonsense");
  await press("Clone & inspect");
  await until(() => expect(text()).toContain("does not look like a GitHub repository URL"));
  await press("Dismiss");
  await press("Folder");
  await until(() => expect(text()).toContain("word-tally waits for your yes"));
  await press("Close");
  await type("Search packages", "nothing like it");
  expect(names()).toContain("Nothing matches");
  await press("Clear filters");
  await press("Details of word-tally");
  await press("Reject");
  await press("Reject");
  await until(() => expect(hub.getSnapshot().resources).toEqual([]));
}, 60_000);

it("goes from a changed file to a branch, a commit, a push and a pull request, each after a yes", async () => {
  fs.writeFileSync(path.join(desk.source, "README.md"), "FRIDAY\nmore\n");
  await open("/hub?section=changes");
  await until(() => expect(button("MREADME.md")).toBeTruthy());
  await press("MREADME.md");
  await until(() => expect(text()).toContain("+more"));
  expect(button("Commit working tree")!.disabled).toBe(true);
  expect(button("Commit & push branch")!.title).toBe("Create a branch first");
  await type("What this change does", "More words");
  await press("Create branch");
  await until(() => expect(said).toContain("On feature/more-words"));

  await press("Edit a file of the checkout");
  await until(() => expect(button("README.md")).toBeTruthy());
  await press("README.md");
  await type("Text of README.md", "FRIDAY\nmost\n");
  await press("Save");
  await press("Cancel");
  expect(fs.readFileSync(path.join(desk.source, "README.md"), "utf8")).toContain("more");
  await press("Save");
  await press("Write it");
  await until(() =>
    expect(fs.readFileSync(path.join(desk.source, "README.md"), "utf8")).toContain("most"),
  );

  await type("Commit message", "docs: more");
  await press("Commit working tree");
  await press("Commit");
  await until(() => expect(desk.git("log", "-1", "--pretty=%s").trim()).toBe("docs: more"));
  expect(button("Commit & push branch")!.title).toBe("Validate this checkout first");
  await press("Validate (audit · typecheck · tests)");
  await until(() => expect(button("Commit & push branch")!.disabled).toBe(false));
  await press("Commit & push branch");
  await press("Commit and push");
  await until(() => expect(said).toContain("Pushed feature/more-words"));
  await press("Prepare pull request");
  await press("Open it");
  await until(() => expect(said).toContain("Opened #7"));
  await press("Check PR status");
  await until(() => expect(text()).toContain("No pull request is open in a/b."));
}, 60_000);

it("keeps a GitHub refusal in the page, and a workflow starts only after a yes", async () => {
  desk.state.githubSays = "GitHub's rate limit is used up until 10:00.";
  await open("/hub?section=releases");
  await until(() => expect(text()).toContain("GitHub's rate limit is used up"));
  expect(said).toEqual([]);
  desk.state.githubSays = "";
  await press("Retry");
  await until(() => expect(button("Dispatch Nightly")).toBeTruthy());
  // FRIDAY's own release has its own steps above: her release workflow is not offered a second time.
  expect(button("Dispatch Release")).toBeUndefined();
  await press("Dispatch Nightly");
  await press("Cancel");
  expect(desk.called("githubHubDispatchWorkflow")).toHaveLength(0);
  await press("Dispatch Nightly");
  await press("Dispatch");
  await until(() => expect(said).toContain("Dispatched Nightly"));
  await press("Prepare release PR");
  await press("Cancel");
  expect(desk.called("githubBuildAndRelease")).toHaveLength(0);
}, 60_000);

it("reverts a commit on a branch of its own after a yes", async () => {
  fs.writeFileSync(path.join(desk.source, "README.md"), "changed\n");
  desk.git("commit", "-am", "a change to undo");
  await open("/hub?section=revert");
  const commit = () =>
    [...document.querySelectorAll("button")].find((b) =>
      b.textContent!.includes("a change to undo"),
    );
  await until(() => expect(commit()).toBeTruthy());
  await act(async () => commit()!.click());
  await until(() => expect(button("Create revert branch")!.disabled).toBe(false));
  await press("Create revert branch");
  await press("Create revert branch");
  await until(() => expect(desk.git("rev-parse", "--abbrev-ref", "HEAD")).toMatch(/^revert\//));
  // The new branch is there a moment before the opposite of the commit is on it.
  await until(() => expect(desk.git("log", "-1", "--format=%s")).toMatch(/^Revert /));
  expect(desk.git("show", "HEAD:README.md")).toBe("FRIDAY\n");
  // On Windows Git may write the file with the line ends of that system.
  expect(fs.readFileSync(path.join(desk.source, "README.md"), "utf8")).toMatch(/^FRIDAY\r?\n$/);
  await press("Run validation");
  await until(() => expect(button("Push & open PR to main")!.disabled).toBe(false));
}, 60_000);

it("adds, uses and removes a repository, and never leaves a token in the field", async () => {
  await open("/hub?section=repositories");
  await until(() => expect(text()).toContain("FRIDAY (this app)"));
  await press("Test FRIDAY (this app)");
  await until(() => expect(said.join()).toContain("No repository is set for it"));
  await type("Repository address", "not a repo");
  await type("Access token", "a-secret");
  await press("Add repository");
  await until(() => expect(said).toContain("Enter a repository as owner/name."));
  const field = (label: string) =>
    document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!.value;
  expect(field("Access token")).toBe("");
  expect(field("Repository address")).toBe("not a repo");
  expect(button("Package zip and push")!.disabled).toBe(true);
  await type("Repository address", "a/b");
  await press("Add repository");
  await until(() => expect(button("Remove a/b from Hub")).toBeTruthy());
  expect(button("Package zip and push")!.disabled).toBe(false);
  await press("Work on FRIDAY (this app)");
  await until(() => expect(desk.state.selected).toBe("self"));
  await press("Remove a/b from Hub");
  await press("Remove from Hub");
  await until(() => expect(button("Remove a/b from Hub")).toBeUndefined());
}, 60_000);

it("reads the health of a package only from checks that ran", () => {
  expect(healthOf([{ id: "skills/custom/a", ok: true, enabled: true }]).health).toBe("ready");
  expect(healthOf([{ id: "tools/custom/a", ok: true, waiting: true }]).message).toContain(
    "a waits for you",
  );
  expect(
    healthOf([
      { id: "x/a", ok: true },
      { id: "x/b", ok: false },
    ]).health,
  ).toBe("degraded");
  expect(healthOf([{ id: "x/b", ok: false, error: "line one\nline two" }])).toEqual({
    health: "failed",
    message: "1 of 1 did not pass: b (line one)",
  });
});
