/** The Sandbox lab and the Hub's git reads: stopping a run ends it, ids stay in their folder, paths are whole. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
type Any = any;
const lab = require_("../../electron/sandbox-lab.cjs") as Any;
const dev = require_("../../electron/dev-workflow.cjs") as Any;
const budget = require_("../../electron/ipc-budget-table.cjs") as Any;

const temps: string[] = [];
const temp = () => {
  const dir = makeTemp("friday-lab-hub-");
  temps.push(dir);
  return dir;
};
afterEach(() => {
  while (temps.length) removeTemp(temps.pop()!);
});

describe("Sandbox lab", () => {
  it("Stop ends the command and not only its shell, and a second Stop says it is over", async () => {
    const root = temp();
    const { project } = lab.createProject(root, { name: "Ticker", template: "blank" });
    lab.setProjectEngine(root, project.id, "process");
    const alive = path.join(project.dir, "alive.txt");
    fs.writeFileSync(
      path.join(project.dir, "tick.mjs"),
      'import fs from "node:fs"; setInterval(() => fs.appendFileSync("alive.txt", "."), 50);\n',
    );
    const run = lab.runCommand(root, { id: project.id, command: "node tick.mjs", runId: "r1" });
    await expect.poll(() => fs.existsSync(alive), { timeout: 30_000 }).toBe(true);
    expect(lab.activeRuns()).toEqual(["r1"]);
    expect(lab.cancelRun("r1")).toEqual({ ok: true });
    const result = await run;
    expect(result.ok).toBe(false);
    expect(lab.activeRuns()).toEqual([]);
    expect(lab.cancelRun("r1")).toMatchObject({ ok: false });
    // The program itself is gone: nothing more is written.
    await new Promise((done) => setTimeout(done, 300));
    const size = fs.statSync(alive).size;
    await new Promise((done) => setTimeout(done, 300));
    expect(fs.statSync(alive).size).toBe(size);
  }, 60_000);

  it("an id that is no project name reaches no folder", () => {
    const root = temp();
    lab.createProject(root, { name: "One", template: "blank" });
    for (const id of ["", ".", "..", "../..", "one/../.."]) {
      expect(lab.removeProject(root, id), id).toMatchObject({ ok: false });
      expect(lab.listFiles(root, id).ok, id).toBe(false);
      lab.deleteFile(root, id, "one");
    }
    expect(lab.listProjects(root).projects.map((p: Any) => p.id)).toEqual(["one"]);
    expect(fs.existsSync(path.join(lab.paths(root).projects, "one", "README.md"))).toBe(true);
  });

  it("a source copy without a source leaves no half-made project", () => {
    const root = temp();
    expect(lab.createProject(root, { name: "Copy", template: "friday" }).ok).toBe(false);
    expect(fs.existsSync(path.join(lab.paths(root).projects, "copy"))).toBe(false);
  });

  it("an upgrade is rolled back once, and then says so", () => {
    const root = temp();
    const source = temp();
    fs.writeFileSync(path.join(source, "README.md"), "old");
    const { project } = lab.createProject(root, { name: "Up", template: "blank" });
    const applied = lab.applyToSource(root, project.id, source, ["README.md"]);
    expect(applied.ok).toBe(true);
    expect(lab.rollbackApply(root, applied.applyId)).toMatchObject({ ok: true });
    expect(fs.readFileSync(path.join(source, "README.md"), "utf8")).toBe("old");
    expect(lab.listApplies(root)[0].rolledBackAt).toBeGreaterThan(0);
    fs.writeFileSync(path.join(source, "README.md"), "later work");
    expect(lab.rollbackApply(root, applied.applyId)).toMatchObject({ ok: false });
    expect(fs.readFileSync(path.join(source, "README.md"), "utf8")).toBe("later work");
  });
});

describe("the Hub's changed files", () => {
  it("reads whole paths from git, the first one too", async () => {
    expect(
      dev.changedFiles(' M README.md\r\n?? new file.txt\nR  a.txt -> b.txt\nA  "q\\"x"\n'),
    ).toEqual([
      { state: "M", path: "README.md" },
      { state: "??", path: "new file.txt" },
      { state: "R", path: "b.txt" },
      { state: "A", path: 'q\\"x' },
    ]);
    const root = temp();
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
        cwd: root,
        stdio: "pipe",
      });
    git("init", "-b", "main");
    fs.writeFileSync(path.join(root, "README.md"), "1\n");
    git("add", "-A");
    git("commit", "-m", "one");
    fs.writeFileSync(path.join(root, "README.md"), "2\n");
    const space = await dev.workspace(root, root);
    expect(space.changes).toEqual([{ state: "M", path: "README.md" }]);
    expect((await dev.diff(root, { dir: root, file: space.changes[0].path })).diff).toContain("+2");
  });

  it("a step that runs tests, clones, pushes or waits for a window has no 30 second limit", () => {
    for (const channel of [
      "dev:validate",
      "dev:publish",
      "github:hub-select-connection",
      "github:hub-add-connection",
      "github:package-push",
      "sandbox-lab:apply",
      "sandbox-lab:import-folder",
      "sandbox-lab:install-engine",
      "sandbox-lab:start-engine",
      "factory:pick-source",
      "factory:save-as",
      "import:inspect",
      "hub:extract",
    ])
      expect(budget.CHANNEL_CLASS[channel], channel).toBe("long-job");
  });
});
