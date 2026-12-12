/** App profiles: the shipped table passes its own schema, bad rows are dropped and named, and the hooks read it. */
import { describe, expect, it } from "vitest";
import {
  APP_ROUTES,
  aliasesFor,
  appProfiles,
  dangerNotes,
  launchPostcondition,
  parseAppProfiles,
  profileFor,
  routeOrder,
} from "../../src/lib/friday/self/app-profiles";
import { planDesktop } from "../../src/lib/friday/self/computer-use";

describe("the shipped table", () => {
  it("has no problems, unique ids and only known routes in the shared order", () => {
    const set = appProfiles();
    expect(set.problems).toEqual([]);
    expect(set.profiles.length).toBeGreaterThan(5);
    expect(new Set(set.profiles.map((p) => p.id)).size).toBe(set.profiles.length);
    for (const p of set.profiles) {
      const order = p.routes.map((r) => APP_ROUTES.indexOf(r));
      expect(order, p.id).toEqual([...order].sort((a, b) => a - b));
      expect(p.postconditions["launch"], p.id).toBeTruthy();
    }
  });

  it("carries no path, e-mail or key-looking text", () => {
    const text = JSON.stringify(appProfiles());
    expect(text).not.toMatch(/[A-Za-z]:\\|\/home\/|@[a-z]+\.|\bsk-/);
  });
});

describe("schema and migration", () => {
  it("migrates a bare array and drops a row with no id, name or exe", () => {
    const set = parseAppProfiles([
      { id: "a", name: "A", exe: ["A.EXE"], routes: ["uia", "nonsense"] },
      { id: "b", name: "B" },
      { id: "a", name: "Again", exe: ["a2.exe"] },
    ]);
    expect(set.version).toBe(1);
    expect(set.profiles.map((p) => p.id)).toEqual(["a"]);
    expect(set.profiles[0]).toMatchObject({ exe: ["a.exe"], routes: ["uia"] });
    expect(set.problems).toHaveLength(2);
  });

  it("reports an empty or unreadable table and an invalid title pattern", () => {
    expect(parseAppProfiles(null).problems).toContain("no profiles");
    const set = parseAppProfiles({
      profiles: [{ id: "x", name: "X", exe: ["x.exe"], titlePattern: "(" }],
    });
    expect(set.profiles[0]?.titlePattern).toBeNull();
    expect(set.problems.join(" ")).toMatch(/title pattern/);
  });

  it("a profile with no routes gets the default order", () => {
    expect(parseAppProfiles([{ id: "x", name: "X", exe: ["x.exe"] }]).profiles[0]?.routes).toEqual([
      ...APP_ROUTES,
    ]);
    expect(routeOrder(null)).toEqual([...APP_ROUTES]);
  });
});

describe("lookup", () => {
  it("finds by exe, by name and by window title", () => {
    expect(profileFor({ exe: "Chrome.exe" })?.id).toBe("browser");
    expect(profileFor({ name: "Notepad" })?.id).toBe("notes");
    expect(profileFor({ title: "Inbox - Outlook" })?.id).toBe("mail");
    expect(profileFor({ name: "unknown thing" })).toBeNull();
  });

  it("danger notes and aliases are advisory strings", () => {
    expect(dangerNotes("Terminal").join(" ")).toMatch(/asks first/);
    expect(aliasesFor("Untitled - Notepad", "Save")).toContain("Save");
    expect(aliasesFor("No Such App", "save")).toEqual([]);
  });
});

describe("planDesktop reads the launch postcondition", () => {
  it("uses the profile line for a known app and the old line for an unknown one", () => {
    expect(launchPostcondition("Notepad")).toBe("the Notepad window is open");
    expect(planDesktop("launch Notepad").actions[0]?.postcondition).toBe(
      "the Notepad window is open",
    );
    expect(planDesktop("launch Quantum Thing").actions[0]?.postcondition).toBe(
      "the window is open",
    );
  });
});
