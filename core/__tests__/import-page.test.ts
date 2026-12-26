// @vitest-environment jsdom
/** Import, Upgrade & Build pressed like the owner presses it: real scans, repairs, installs and roll backs on disk. */
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import "../../src/components/friday/OwnerQuestionDialog";
import { ImportPage } from "../../src/components/friday/imports/ImportPage";
import { wantedPart } from "../../src/components/friday/imports/use-import-desk";
import { OwnerQuestionHost } from "../../src/components/friday/OwnerQuestionHost";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { handleImportIntent } from "../../src/lib/friday/import-chat";
import { imports } from "../../src/lib/friday/import-engine";
import { governance } from "../../src/lib/friday/self/governance";
import { restoredRun, upgrades, type UpgradeRun } from "../../src/lib/friday/upgrade-engine";
import { mountInRouter } from "./helpers/dom-mount";
import {
  SKILL_FILES,
  button,
  names,
  pick,
  press,
  tab,
  until,
  wait,
  workshopDesktop,
} from "./helpers/workshop-desktop";

let desk: ReturnType<typeof workshopDesktop>;
let page: Awaited<ReturnType<typeof mountInRouter>>;
const said: string[] = [];
const open = async (at = "/import") => {
  page = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(ImportPage),
      createElement(OwnerQuestionHost),
    ),
    at,
  );
  await wait();
};
const text = () => document.body.textContent ?? "";
const placed = (file = "skill.json") => path.join(desk.root, "skills/custom/word-tally", file);
const bring = async (name: string, files: Record<string, string>) => {
  desk.state.picked = desk.folder(name, files);
  await press("Upload whole folder");
  await until(() => expect(button("Install")).toBeTruthy());
};

beforeEach(() => {
  imports.clear();
  upgrades.clear();
  desk = workshopDesktop();
  said.length = 0;
  for (const level of ["success", "error", "info", "warning"] as const)
    vi.spyOn(toast, level).mockImplementation((words, more) => {
      const detail = (more as { description?: unknown } | undefined)?.description;
      said.push([words, detail].filter(Boolean).join(": "));
      return 1;
    });
});
afterEach(async () => {
  for (const item of governance.pending()) governance.reject(item.id);
  await page?.unmount();
  desk.close();
  vi.restoreAllMocks();
});

it("installs a folder after the owner's yes on this page, and takes it out again", async () => {
  await open();
  await bring("word-tally", SKILL_FILES);
  await press("Install");
  await until(() => expect(text()).toContain("waits for your yes"));
  expect(fs.existsSync(placed())).toBe(false);
  // The page does not stand still while it waits: other buttons still work.
  expect(imports.getSnapshot().busy).toBe(false);
  await press("Deny: Install import “word-tally” waits for your yes");
  await until(() => expect(text()).toContain("Not installed: You said no to it."));
  await press("Install");
  await until(() => expect(button("Allow")).toBeTruthy());
  await press("Allow");
  await until(() => expect(fs.existsSync(placed())).toBe(true));
  await until(() => expect(names()).toContain("Nothing imported yet"));

  await tab("Activity");
  await press("Rollback");
  await press("Roll back");
  await until(() => expect(fs.existsSync(placed())).toBe(false));
  expect(button("Rollback")!.disabled).toBe(true);
}, 60_000);

it("does not install a pack that fails its test, and says why", async () => {
  desk.state.broken.add("skills/custom/word-tally");
  await open();
  await bring("word-tally", SKILL_FILES);
  await press("Install");
  await until(() =>
    expect(said.join()).toContain("word-tally was not installed: word-tally: it threw: no"),
  );
  expect(governance.pending()).toEqual([]);
  expect(fs.existsSync(placed())).toBe(false);
  await pick("More for word-tally", "Verify packs");
  await until(() => expect(said.join()).toContain("did not pass: word-tally: it threw: no"));
  await pick("More for word-tally", "Remove import");
  await press("Remove");
  await until(() => expect(imports.list()).toEqual([]));
}, 60_000);

it("a run repairs what it can, tests, copies nothing before the yes, applies and rolls back for real", async () => {
  await open();
  await bring("word-tally", {
    ...SKILL_FILES,
    "skill.json": SKILL_FILES["skill.json"].replace(/}$/, ",}"),
    ".env": "NAME=1\n",
  });
  await press("Upgrade");
  await until(() => expect(text()).toContain("Tested. Nothing is copied yet."));
  const run = upgrades.getSnapshot().runs[0]!;
  expect(
    run.findings
      .filter((f) => f.fixed)
      .map((f) => f.file)
      .sort(),
  ).toEqual([".env", "skill.json"]);
  expect(run.placements.map((p) => p.to).sort()).toEqual([
    "skills/custom/word-tally/index.mjs",
    "skills/custom/word-tally/skill.json",
  ]);
  expect(fs.existsSync(placed())).toBe(false);
  await press("Apply upgrade");
  await press("Apply");
  await until(() => expect(button("Allow")).toBeTruthy());
  await press("Allow");
  await until(() => expect(JSON.parse(fs.readFileSync(placed(), "utf8")).name).toBe("word-tally"));
  await until(() => expect(button("Roll back")!.disabled).toBe(false));
  await press("Roll back");
  await press("Roll back");
  await until(() => expect(fs.existsSync(placed())).toBe(false));
  expect(upgrades.getSnapshot().runs[0]!.status).toBe("rolled-back");
}, 60_000);

it("a run stops on a fault nobody repaired and on FRIDAY's own failing tests, and never says ready", async () => {
  await open();
  await bring("broken", { ...SKILL_FILES, "index.mjs": "export const = 1;\n" });
  await press("Upgrade");
  await until(() => expect(upgrades.getSnapshot().runs[0]!.status).toBe("failed"));
  expect(text()).toContain("1 fault(s) are left in the files");
  expect(text()).toMatch(/SyntaxError/);
  expect(button("Apply upgrade")!.disabled).toBe(true);
  expect(await upgrades.apply(upgrades.getSnapshot().runs[0]!.id)).toMatchObject({ ok: false });

  desk.state.ownTests = { ok: false, steps: [{ name: "Typecheck", ok: false, detail: "TS2322" }] };
  imports.remove(imports.list()[0]!.id);
  desk.state.picked = desk.folder("settings", { "theme.json": '{"x":1}' });
  await tab("Import");
  await press("Upload whole folder");
  await until(() => expect(button("More for settings")).toBeTruthy());
  await press("Upgrade");
  await until(() =>
    expect(upgrades.getSnapshot().runs[0]!.message).toContain("own checks fail: Typecheck"),
  );
  expect(upgrades.getSnapshot().runs[0]!.log.join("\n")).toContain("TS2322");
}, 60_000);

it("the switches of a run are kept, and without a backup nothing pretends to roll back", async () => {
  await open();
  const toggle = (name: string) =>
    document.querySelector<HTMLElement>(`[role="switch"][aria-label="${name}"]`)!;
  toggle("Keep rollback snapshot").click();
  await wait();
  await page.unmount();
  await open();
  expect(toggle("Keep rollback snapshot").getAttribute("aria-checked")).toBe("false");
  await bring("word-tally", SKILL_FILES);
  await press("Upgrade");
  await until(() => expect(button("Apply upgrade")?.disabled).toBe(false));
  await press("Apply upgrade");
  expect(text()).toContain("this cannot be rolled back");
  await press("Apply");
  await until(() => expect(button("Allow")).toBeTruthy());
  await press("Allow");
  await until(() => expect(upgrades.getSnapshot().runs[0]!.status).toBe("applied"));
  expect(button("Roll back")!.title).toBe("No backup was kept");
  localStorage.removeItem("friday.upgrade-options.v1");
}, 60_000);

it("builds another project as a zip, keeps it, and brings it back in", async () => {
  await open("/import?section=build");
  await tab("Other app / project");
  await tab("ZIP archive");
  expect(button("Build other ZIP")!.title).toContain("Choose a folder");
  desk.state.picked = desk.folder("notes", { "package.json": '{"name":"notes"}' });
  await press("Choose other project folder");
  await press("Build other ZIP");
  await until(() => expect(button("Keep")).toBeTruthy());
  expect(desk.called("startBuild")[0]!.args[1]).toMatchObject({
    identity: "other",
    name: "notes",
    version: "2.0.0",
    sourceDir: desk.state.picked,
  });
  await press("Keep");
  await until(() => expect(text()).toContain("1 in downloads/kept-builds"));
  await press("Reveal");
  expect(desk.state.opened.at(-1)).toContain("notes-2.0.0.zip");
}, 60_000);

it("the target asks for a part of an import: only that part goes in", async () => {
  expect(wantedPart({ target: "Workspace", areas: [{ area: "skills", files: 2 }] })).toEqual({
    areas: [],
    inside: 2,
    outside: 0,
  });
  expect(
    wantedPart({
      target: "Skills",
      areas: [
        { area: "skills", files: 2 },
        { area: "brain", files: 3 },
      ],
    }),
  ).toEqual({ areas: ["skills"], inside: 2, outside: 3 });
  await open();
  await tab("Skills");
  await bring("mixed", {
    "word-tally/skill.json": SKILL_FILES["skill.json"],
    "word-tally/index.mjs": SKILL_FILES["index.mjs"],
    "letter.md": "# Hi",
  });
  await press("Install");
  await until(() => expect(text()).toContain("Install only the Skills part of mixed?"));
  await press("Install that part");
  await until(() => expect(button("Allow")).toBeTruthy());
  await press("Allow");
  await until(() => expect(fs.existsSync(placed())).toBe(true));
  expect(fs.existsSync(path.join(desk.root, "brain-data/knowledge/letter.md"))).toBe(false);
}, 60_000);

it("FRIDAY answers about the newest import, and says at once that an install waits", async () => {
  await open();
  await bring("first", { "a.md": "# a" });
  desk.state.picked = desk.folder("word-tally", SKILL_FILES);
  await tab("Import");
  await press("Upload whole folder");
  await until(() => expect(imports.list()).toHaveLength(2));
  const reply = await handleImportIntent("install it", imports.list());
  expect(reply.text).toMatch(/^word-tally passed its test and waits for your yes/);
}, 60_000);

it("a run of an earlier version, which only pretended, is shown as a plan", () => {
  const old = {
    id: "1",
    status: "applied",
    stages: [{ id: "deps" }, { id: "types" }],
    findings: [],
    placements: [],
    log: [],
    languages: [],
  } as unknown as UpgradeRun;
  expect(restoredRun(old)).toMatchObject({
    status: "plan-only",
    message: expect.stringContaining("nothing was tested or copied"),
  });
  const mine = {
    ...old,
    scanId: "s",
    status: "testing",
    stages: [{ id: "inspect" }],
  } as unknown as UpgradeRun;
  expect(restoredRun(mine).status).toBe("failed");
  expect(restoredRun({ ...mine, status: "waiting" }).status).toBe("ready");
});
