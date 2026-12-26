/** What the owner says about his projects as one command, in three scripts; work inside a project and talk are left. */
import { describe, expect, it } from "vitest";
import {
  parseProjectCommand,
  type ProjectCommand,
} from "../../src/lib/friday/brain/project-commands";

const ITEMS = [
  { id: "p1", name: "Labour app" },
  { id: "p2", name: "Site North" },
];
const CASES: [string, ProjectCommand][] = [
  ["what projects do I have?", { op: "list" }],
  ["mere projects dikhao", { op: "list" }],
  ["Library: mere projects dikhao", { op: "list" }],
  ["मेरे प्रोजेक्ट दिखाओ", { op: "list" }],
  ["create a project called Shop site", { op: "create", name: "Shop site" }],
  ["make a new python project named Reports", { op: "create", name: "Reports", kind: "python" }],
  ["Dukaan naam ka project banao", { op: "create", name: "Dukaan" }],
  ["दुकान नाम का प्रोजेक्ट बनाओ", { op: "create", name: "दुकान" }],
  ["use the Labour app project", { op: "use", id: "p1" }],
  ["switch to project Labour app", { op: "use", id: "p1" }],
  ["Labour app project kholo", { op: "use", id: "p1" }],
  ["stop using this project", { op: "leave" }],
  ["project band karo", { op: "leave" }],
  ["what is in the Site North project?", { op: "show", id: "p2" }],
  ["Site North project ka status batao", { op: "show", id: "p2" }],
  ["archive the Site North project", { op: "archive", id: "p2" }],
  ["bring back the Site North project", { op: "unarchive", id: "p2" }],
  ["don't touch the Labour app project", { op: "hands-off", id: "p1", on: true }],
  ["Labour app project ko haath mat lagao", { op: "hands-off", id: "p1", on: true }],
  ["turn off hands-off for the Labour app project", { op: "hands-off", id: "p1", on: false }],
  ["rename the Labour app project to Wages", { op: "rename", id: "p1", name: "Wages" }],
  [
    "note in the Labour app project: the rate is 700 a day",
    { op: "note", id: "p1", text: "the rate is 700 a day" },
  ],
  [
    "Labour app project me note karo ki rate 700 hai",
    { op: "note", id: "p1", text: "rate 700 hai" },
  ],
  ["delete the Site North project", { op: "remove", id: "p2" }],
  ["Site North project hatao", { op: "remove", id: "p2" }],
];

describe("projects in the owner's words", () => {
  it.each(CASES)("%s", (line, wanted) => {
    expect(parseProjectCommand(line, ITEMS)).toEqual(wanted);
  });
  it("an order about a project that is not there says so instead of guessing", () => {
    expect(parseProjectCommand("delete the Moon project", ITEMS)).toEqual({
      op: "unknown",
      name: "Moon",
    });
    expect(parseProjectCommand("Moon project kholo", ITEMS)).toEqual({
      op: "unknown",
      name: "Moon",
    });
  });
  it.each([
    "Project Labour app: create readme.md with hello",
    "my school project is due tomorrow",
    "what is a project manager",
    "delete the project",
    "tell me about project management methods",
    "in the Labour app project write a function that adds wages",
  ])("leaves this to the rest of the turn: %s", (line) => {
    expect(parseProjectCommand(line, ITEMS)).toBeNull();
  });
});
