// @vitest-environment jsdom
/** The owner's projects by chat, on real folders: what is said is what happened, a deletion waits for his yes, undo works. */
import fs from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { projectManager } from "../../src/lib/friday/brain/project-manager";
import { manageSection, sectionNamed } from "../../src/lib/friday/brain/section-managers";
import { collections } from "../../src/lib/friday/collections";
import { projectWorkspaces } from "../../src/lib/friday/project-workspace-engine";
import { filesDesktop } from "./helpers/files-desktop";

let desk: ReturnType<typeof filesDesktop>;
const say = async (line: string) => (await manageSection([line]))!;
const stored = () =>
  desk.projects.list().items as { name: string; archived: boolean; rootPath: string }[];

beforeEach(() => {
  desk = filesDesktop();
  projectWorkspaces.resetForTests();
  collections.resetForTests();
});
afterEach(() => desk.close());

it("makes, uses, protects, notes, renames, archives and takes the last change back", async () => {
  expect(sectionNamed("mere projects dikhao")).toBe(true);
  expect((await say("what projects do I have")).text).toMatch(/no project yet/);
  const made = await say("create a python project called Wages");
  expect(made.text).toMatch(/Made the project Wages\. It is in use now/);
  expect(stored()[0]).toMatchObject({ name: "Wages", kind: "python" });
  expect(fs.existsSync(stored()[0]!.rootPath)).toBe(true);
  expect((await say("create a project called wages")).ok).toBe(false);

  await say("Wages project ko haath mat lagao");
  expect(projectWorkspaces.list()[0]).toMatchObject({ handsOffAuto: true });
  await say("note in the Wages project: a mason gets 900 a day");
  expect((await say("what is in the Wages project")).text).toMatch(/hands-off[\s\S]*1 fact/);
  const renamed = await say("rename the Wages project to Labour app");
  expect(renamed.text).toMatch(/now called Labour app/);
  expect(await renamed.undo!()).toMatchObject({ ok: true });
  expect(projectWorkspaces.list()[0]!.name).toBe("Wages");

  await say("project band karo");
  expect(desk.projects.list().activeId).toBeNull();
  await say("archive the Wages project");
  expect((await say("mere projects dikhao")).text).toMatch(/no project yet/);
  expect((await say("Wages project kholo")).text).toMatch(/in use[\s\S]*out of the archive/);
});

it("deletes only after a yes, and another subject is not one", async () => {
  await say("create a project called Old");
  const asked = await say("delete the Old project");
  expect(asked.text).toMatch(/Recycle Bin[\s\S]*Say yes/);
  expect(stored()).toHaveLength(1);
  expect(await projectManager.answer("what is the time")).toBeNull();
  expect(await projectManager.answer("yes")).toBeNull();
  await say("Old project hatao");
  expect((await say("haan")).text).toMatch(/is deleted/);
  expect(stored()).toHaveLength(0);
});

it("leaves work inside a project and ordinary talk to the rest of the turn", async () => {
  await say("create a project called Site");
  for (const line of [
    "Project Site: create readme.md with hello",
    "my school project is due tomorrow",
  ])
    expect(await manageSection([line])).toBeNull();
});
